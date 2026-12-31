'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_PEERS_PER_ROOM = 2;
const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_PAYLOAD = 256 * 1024; // 256 KB guard for signaling JSON

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.webmanifest']);

/** @type {Map<string, Set<object>>} */
const rooms = new Map();

function sanitizeRoomId(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/[^a-z0-9\u0600-\u06ff_-]/g, '').slice(0, 32);
}

function sendJson(client, payload) {
  if (client.closed) return;
  sendWsText(client.socket, JSON.stringify(payload));
}

function buildWsFrame(opcode, payloadBuffer) {
  const len = payloadBuffer.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuffer]);
}

function sendWsText(socket, text) {
  if (socket.destroyed || !socket.writable) return;
  socket.write(buildWsFrame(0x1, Buffer.from(text, 'utf8')));
}

function sendWsControl(socket, opcode, data = Buffer.alloc(0)) {
  if (socket.destroyed || !socket.writable) return;
  socket.write(buildWsFrame(opcode, data));
}

function parseWsFrames(buffer, onMessage, onControl, onError) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let headerLen = 2;

    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(offset + 2);
      if (bigLen > BigInt(MAX_WS_PAYLOAD)) {
        onError(new Error('Payload too large'));
        return Buffer.alloc(0);
      }
      payloadLen = Number(bigLen);
      headerLen = 10;
    }

    if (payloadLen > MAX_WS_PAYLOAD) {
      onError(new Error('Payload too large'));
      return Buffer.alloc(0);
    }

    const maskLen = masked ? 4 : 0;
    const totalLen = headerLen + maskLen + payloadLen;
    if (offset + totalLen > buffer.length) break;

    if (!masked) {
      onError(new Error('Unmasked client frame'));
      return Buffer.alloc(0);
    }

    const maskOffset = offset + headerLen;
    const dataOffset = maskOffset + 4;
    const payload = Buffer.allocUnsafe(payloadLen);
    for (let i = 0; i < payloadLen; i++) {
      payload[i] = buffer[dataOffset + i] ^ buffer[maskOffset + (i & 3)];
    }

    offset += totalLen;

    if (opcode >= 0x8) {
      onControl(opcode, payload);
    } else {
      onMessage(opcode, fin, payload);
    }
  }
  return buffer.subarray(offset);
}

function getOtherPeer(roomId, excludeClient) {
  const room = rooms.get(roomId);
  if (!room) return null;
  for (const peer of room) {
    if (peer !== excludeClient && !peer.closed) return peer;
  }
  return null;
}

function removeClientFromRoom(client) {
  if (!client.roomId) return;
  const room = rooms.get(client.roomId);
  if (!room) {
    client.roomId = null;
    return;
  }
  room.delete(client);
  const other = getOtherPeer(client.roomId, client);
  if (other) {
    sendJson(other, { type: 'peer-left', peerId: client.id });
  }
  if (room.size === 0) {
    rooms.delete(client.roomId);
  }
  client.roomId = null;
}

function handleSignalMessage(client, rawText) {
  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch {
    return sendJson(client, { type: 'error', message: 'رسالة غير صالحة' });
  }

  if (!msg || typeof msg.type !== 'string') return;

  switch (msg.type) {
    case 'join': {
      const roomId = sanitizeRoomId(msg.roomId);
      if (!roomId) {
        return sendJson(client, { type: 'error', message: 'رمز الغرفة غير صالح' });
      }

      if (client.roomId && client.roomId !== roomId) {
        removeClientFromRoom(client);
      }

      let room = rooms.get(roomId);
      if (!room) {
        room = new Set();
        rooms.set(roomId, room);
      }

      if (room.size >= MAX_PEERS_PER_ROOM && !room.has(client)) {
        return sendJson(client, {
          type: 'room-full',
          roomId,
          message: 'هذه الغرفة ممتلئة (الحد الأقصى شخصان للمكالمة المباشرة).',
        });
      }

      const existingPeer = getOtherPeer(roomId, client);
      room.add(client);
      client.roomId = roomId;
      client.displayName = typeof msg.name === 'string' ? msg.name.trim().slice(0, 32) : '';

      sendJson(client, {
        type: 'joined',
        roomId,
        peerId: client.id,
        hasPeer: Boolean(existingPeer),
        peerName: existingPeer ? existingPeer.displayName : '',
        initiator: Boolean(existingPeer),
      });

      if (existingPeer) {
        sendJson(existingPeer, {
          type: 'peer-joined',
          peerId: client.id,
          peerName: client.displayName,
        });
      }
      break;
    }

    case 'offer':
    case 'answer':
    case 'ice-candidate':
    case 'mode-sync': {
      if (!client.roomId) return;
      const peer = getOtherPeer(client.roomId, client);
      if (!peer) return;
      sendJson(peer, {
        ...msg,
        from: client.id,
      });
      break;
    }

    case 'leave': {
      removeClientFromRoom(client);
      break;
    }

    case 'ping': {
      sendJson(client, { type: 'pong', ts: msg.ts });
      break;
    }

    default:
      break;
  }
}

function serveStatic(req, res) {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (reqUrl.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        rooms: rooms.size,
        uptimeSec: Math.floor(process.uptime()),
      })
    );
    return;
  }

  if (reqUrl.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  let relPath = decodeURIComponent(reqUrl.pathname);
  if (relPath === '/') relPath = '/index.html';

  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      // SPA fallback for /room/... style links
      if (!path.extname(safePath)) {
        const indexPath = path.join(PUBLIC_DIR, 'index.html');
        fs.readFile(indexPath, (err, content) => {
          if (err) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          sendFileResponse(req, res, '.html', content);
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    fs.readFile(fullPath, (readErr, content) => {
      if (readErr) {
        res.writeHead(500);
        res.end('Internal server error');
        return;
      }
      sendFileResponse(req, res, path.extname(fullPath).toLowerCase(), content);
    });
  });
}

function sendFileResponse(req, res, ext, content) {
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const acceptEncoding = req.headers['accept-encoding'] || '';
  const headers = {
    'Content-Type': mime,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  };

  if (COMPRESSIBLE.has(ext) && content.length > 512 && acceptEncoding.includes('gzip')) {
    zlib.gzip(content, { level: 9 }, (err, compressed) => {
      if (err) {
        res.writeHead(200, headers);
        res.end(content);
        return;
      }
      res.writeHead(200, {
        ...headers,
        'Content-Encoding': 'gzip',
        Vary: 'Accept-Encoding',
      });
      res.end(compressed);
    });
    return;
  }

  res.writeHead(200, headers);
  res.end(content);
}

const server = http.createServer(serveStatic);
const clients = new Set();

server.on('upgrade', (req, socket) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (reqUrl.pathname !== '/ws') {
    socket.destroy();
    return;
  }

  const key = req.headers['sec-websocket-key'];
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.destroy();
    return;
  }

  const acceptKey = crypto
    .createHash('sha1')
    .update(key + WS_MAGIC_GUID)
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '',
      '',
    ].join('\r\n')
  );

  socket.setNoDelay(true);

  const client = {
    id: crypto.randomBytes(6).toString('hex'),
    socket,
    roomId: null,
    displayName: '',
    alive: true,
    closed: false,
    recvBuffer: Buffer.alloc(0),
    fragments: [],
    fragmentOpcode: null,
  };

  clients.add(client);

  const cleanup = () => {
    if (client.closed) return;
    client.closed = true;
    clients.delete(client);
    removeClientFromRoom(client);
    if (!socket.destroyed) socket.destroy();
  };

  socket.on('data', (chunk) => {
    client.alive = true;
    client.recvBuffer = Buffer.concat([client.recvBuffer, chunk]);
    client.recvBuffer = parseWsFrames(
      client.recvBuffer,
      (opcode, fin, payload) => {
        if (opcode === 0x0) {
          client.fragments.push(payload);
          if (fin && client.fragmentOpcode === 0x1) {
            const full = Buffer.concat(client.fragments);
            client.fragments = [];
            client.fragmentOpcode = null;
            handleSignalMessage(client, full.toString('utf8'));
          }
          return;
        }
        if (!fin) {
          client.fragmentOpcode = opcode;
          client.fragments = [payload];
          return;
        }
        if (opcode === 0x1) {
          handleSignalMessage(client, payload.toString('utf8'));
        }
      },
      (ctrlOpcode, payload) => {
        if (ctrlOpcode === 0x8) {
          sendWsControl(socket, 0x8);
          cleanup();
        } else if (ctrlOpcode === 0x9) {
          sendWsControl(socket, 0xA, payload);
        } else if (ctrlOpcode === 0xA) {
          client.alive = true;
        }
      },
      () => cleanup()
    );
  });

  socket.on('close', cleanup);
  socket.on('end', cleanup);
  socket.on('error', cleanup);
});

// Keepalive heartbeat to prune dead mobile connections
const heartbeat = setInterval(() => {
  for (const client of clients) {
    if (!client.alive) {
      if (!client.socket.destroyed) client.socket.destroy();
      continue;
    }
    client.alive = false;
    sendWsControl(client.socket, 0x9);
  }
}, 25000);
heartbeat.unref();

server.listen(PORT, HOST, () => {
  console.log(`Khafeef Call server running at http://localhost:${PORT}`);
});
