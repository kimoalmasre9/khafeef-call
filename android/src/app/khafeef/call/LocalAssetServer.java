package app.khafeef.call;

import android.content.res.AssetManager;

import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * خادم محلي خفيف جداً داخل التطبيق على 127.0.0.1 فقط
 * لتقديم ملفات الواجهة داخل بيئة Secure Context المطلوبة لـ WebRTC و getUserMedia.
 */
final class LocalAssetServer {
    private static final String ASSET_ROOT = "www";
    private final AssetManager assets;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private ServerSocket serverSocket;
    private volatile boolean running;
    private int port;

    LocalAssetServer(AssetManager assets) {
        this.assets = assets;
    }

    synchronized int start() throws IOException {
        if (running) return port;
        serverSocket = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
        port = serverSocket.getLocalPort();
        running = true;

        Thread acceptThread = new Thread(this::acceptLoop, "khafeef-asset-server");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return port;
    }

    synchronized void stop() {
        running = false;
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
            }
            serverSocket = null;
        }
        pool.shutdownNow();
    }

    private void acceptLoop() {
        while (running) {
            try {
                final Socket socket = serverSocket.accept();
                pool.execute(() -> handleClient(socket));
            } catch (IOException e) {
                if (!running) break;
            }
        }
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(5000);
            BufferedReader reader = new BufferedReader(
                new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII)
            );
            OutputStream out = s.getOutputStream();

            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;

            // قراءة بقية الترويسات
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                // لا حاجة لتخزين الترويسات
            }

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                sendSimple(out, "400 Bad Request", "text/plain", new byte[0]);
                return;
            }

            String rawTarget = parts[1];
            int qIdx = rawTarget.indexOf('?');
            String rawPath = qIdx >= 0 ? rawTarget.substring(0, qIdx) : rawTarget;
            String decoded = URLDecoder.decode(rawPath, "UTF-8");

            if ("/favicon.ico".equals(decoded)) {
                out.write("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }

            if (decoded.isEmpty() || "/".equals(decoded)) {
                decoded = "/index.html";
            }

            // حماية من تجاوز المسار
            String clean = decoded.replace('\\', '/');
            if (clean.contains("..")) {
                sendSimple(out, "403 Forbidden", "text/plain", new byte[0]);
                return;
            }
            if (clean.startsWith("/")) {
                clean = clean.substring(1);
            }

            byte[] content = readAsset(ASSET_ROOT + "/" + clean);
            if (content == null) {
                sendSimple(out, "404 Not Found", "text/plain", new byte[0]);
                return;
            }

            sendSimple(out, "200 OK", mimeFor(clean), content);
        } catch (IOException ignored) {
        }
    }

    private byte[] readAsset(String assetPath) {
        try (InputStream in = new BufferedInputStream(assets.open(assetPath));
             ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192];
            int n;
            while ((n = in.read(chunk)) != -1) {
                buffer.write(chunk, 0, n);
            }
            return buffer.toByteArray();
        } catch (IOException e) {
            return null;
        }
    }

    private static void sendSimple(OutputStream out, String status, String mime, byte[] body) throws IOException {
        String headers = "HTTP/1.1 " + status + "\r\n"
            + "Content-Type: " + mime + "\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Cache-Control: no-cache\r\n"
            + "X-Content-Type-Options: nosniff\r\n"
            + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        if (body.length > 0) {
            out.write(body);
        }
        out.flush();
    }

    private static String mimeFor(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html; charset=utf-8";
        if (lower.endsWith(".css")) return "text/css; charset=utf-8";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (lower.endsWith(".json")) return "application/json; charset=utf-8";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }
}
