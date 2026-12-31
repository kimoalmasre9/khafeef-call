/**
 * محرك WebRTC محسّن لأقل استهلاك ممكن للبيانات:
 * - Opus مع DTX (إيقاف الإرسال أثناء الصمت) + FEC + Mono + 16kHz wideband
 * - تفضيل ترميزات الفيديو الأعلى ضغطاً: AV1 → VP9 → VP8 → H.264
 * - فرض سقف معدل البت والإطارات والدقة مباشرة عبر RTCRtpSender.setParameters
 * - قراءة إحصاءات الاستهلاك الحقيقية كل ثانية عبر getStats()
 */

const VIDEO_CODEC_RANK = ['video/av1', 'video/vp9', 'video/vp8', 'video/h264'];

export function buildIceServers(customTurn = null) {
  const servers = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ];
  if (customTurn && customTurn.url) {
    const entry = { urls: customTurn.url.trim() };
    if (customTurn.username) entry.username = customTurn.username.trim();
    if (customTurn.credential) entry.credential = customTurn.credential.trim();
    servers.push(entry);
  }
  return servers;
}

/**
 * ترتيب ترميزات الفيديو لتفضيل AV1 ثم VP9 ثم VP8 ثم H.264
 */
export function preferLowBandwidthCodecs(pc) {
  if (typeof RTCRtpSender === 'undefined' || !RTCRtpSender.getCapabilities) return;
  const videoCaps = RTCRtpSender.getCapabilities('video');
  if (!videoCaps || !Array.isArray(videoCaps.codecs)) return;

  const ranked = [...videoCaps.codecs].sort((a, b) => {
    const mimeA = (a.mimeType || '').toLowerCase();
    const mimeB = (b.mimeType || '').toLowerCase();
    const idxA = VIDEO_CODEC_RANK.indexOf(mimeA);
    const idxB = VIDEO_CODEC_RANK.indexOf(mimeB);
    const scoreA = idxA === -1 ? 99 : idxA;
    const scoreB = idxB === -1 ? 99 : idxB;
    return scoreA - scoreB;
  });

  // استبعاد rtx/red/ulpfec من الإزالة مع إبقائها في النهاية أو ترتيبها الصحيح
  for (const transceiver of pc.getTransceivers()) {
    const kind = transceiver.sender?.track?.kind || transceiver.receiver?.track?.kind;
    if (kind === 'video' && typeof transceiver.setCodecPreferences === 'function') {
      try {
        transceiver.setCodecPreferences(ranked);
      } catch {
        // بعض المتصفحات ترفض الترتيب إذا لم تتوفر كل الصيغ
      }
    }
  }
}

/**
 * تعديل SDP لتفعيل Opus DTX ومعدل البت المنخفض وتقليل استهلاك الفيديو
 */
export function tuneSdpForLowBandwidth(sdp, preset) {
  if (!sdp || !preset) return sdp;

  const lines = sdp.split('\r\n');
  let opusPayload = null;
  let currentSection = '';
  const output = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('m=audio')) {
      currentSection = 'audio';
    } else if (line.startsWith('m=video')) {
      currentSection = 'video';
    } else if (line.startsWith('m=')) {
      currentSection = 'other';
    }

    const opusMatch = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
    if (opusMatch) {
      opusPayload = opusMatch[1];
    }

    // إزالة حدود قديمة إن وجدت
    if (
      (currentSection === 'audio' || currentSection === 'video') &&
      (line.startsWith('b=AS:') || line.startsWith('b=TIAS:'))
    ) {
      continue;
    }

    output.push(line);

    // حقن سقف البت بعد سطر c=IN
    if (line.startsWith('c=IN ')) {
      if (currentSection === 'audio' && preset.audioBitrate > 0) {
        const kbps = Math.max(12, Math.round(preset.audioBitrate / 1000));
        output.push(`b=AS:${kbps}`);
        output.push(`b=TIAS:${kbps * 1000}`);
      } else if (currentSection === 'video' && preset.videoBitrate > 0) {
        const kbps = Math.max(50, Math.round(preset.videoBitrate / 1000));
        output.push(`b=AS:${kbps}`);
        output.push(`b=TIAS:${kbps * 1000}`);
      }
    }
  }

  // ضبط معاملات Opus (DTX + FEC + Mono + 16kHz wideband voice)
  if (opusPayload) {
    const fmtpPrefix = `a=fmtp:${opusPayload} `;
    const audioBps = preset.audioBitrate || 16000;
    const desiredParams = {
      usedtx: '1',
      useinbandfec: '1',
      stereo: '0',
      'sprop-stereo': '0',
      cbr: '0',
      maxaveragebitrate: String(audioBps),
      maxplaybackrate: '16000',
    };

    let foundFmtp = false;
    for (let i = 0; i < output.length; i++) {
      if (output[i].startsWith(fmtpPrefix)) {
        foundFmtp = true;
        const rawParams = output[i].slice(fmtpPrefix.length).split(';');
        const paramMap = new Map();
        for (const p of rawParams) {
          const [k, v] = p.trim().split('=');
          if (k) paramMap.set(k.toLowerCase(), v ?? '');
        }
        for (const [k, v] of Object.entries(desiredParams)) {
          paramMap.set(k, v);
        }
        const merged = Array.from(paramMap.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join(';');
        output[i] = `${fmtpPrefix}${merged}`;
        break;
      }
    }

    if (!foundFmtp) {
      const rtpmapIdx = output.findIndex((l) => l.startsWith(`a=rtpmap:${opusPayload} `));
      if (rtpmapIdx !== -1) {
        const paramStr = Object.entries(desiredParams)
          .map(([k, v]) => `${k}=${v}`)
          .join(';');
        output.splice(rtpmapIdx + 1, 0, `${fmtpPrefix}${paramStr}`);
      }
    }
  }

  return output.join('\r\n');
}

/**
 * تطبيق سقف معدل البت والإطارات والدقة مباشرة أثناء المكالمة بدون قطعها
 */
export async function applySenderLimits(pc, preset, opts = {}) {
  const { forceVideoOff = false } = opts;
  if (!pc) return;

  const senders = pc.getSenders();
  for (const sender of senders) {
    const kind = sender.track?.kind;
    if (!kind) continue;

    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }

      if (kind === 'audio') {
        params.encodings[0].maxBitrate = preset.audioBitrate;
        params.encodings[0].active = true;
      } else if (kind === 'video') {
        const enableVideo = preset.videoEnabled && !forceVideoOff;
        params.degradationPreference = 'maintain-framerate';
        params.encodings[0].active = enableVideo;
        if (enableVideo) {
          params.encodings[0].maxBitrate = preset.videoBitrate;
          params.encodings[0].maxFramerate = preset.fps;
          params.encodings[0].scaleResolutionDownBy = Math.max(1, preset.scaleDown || 1);
        }
      }

      await sender.setParameters(params);
    } catch {
      // بعض المتصفحات لا تدعم تعديل كل معامل في كل لحظة
    }
  }
}

/**
 * جمع إحصاءات WebRTC الحقيقية (البيانات، السرعة، الترميز، الفقد، الزمن)
 */
export async function collectCallStats(pc, prevSnapshot = null) {
  if (!pc) return null;
  const report = await pc.getStats();

  let sentBytes = 0;
  let receivedBytes = 0;
  let packetsLost = 0;
  let packetsReceived = 0;
  let rttMs = 0;
  let videoCodec = '';
  let audioCodec = '';
  let width = 0;
  let height = 0;
  let fps = 0;
  let connectionType = 'unknown';

  const codecs = new Map();
  const candidates = new Map();

  report.forEach((stat) => {
    if (stat.type === 'codec') {
      codecs.set(stat.id, stat.mimeType || '');
    } else if (stat.type === 'local-candidate' || stat.type === 'remote-candidate') {
      candidates.set(stat.id, stat);
    }
  });

  report.forEach((stat) => {
    if (stat.type === 'outbound-rtp') {
      sentBytes += stat.bytesSent || 0;
      if (stat.kind === 'video') {
        const codecMime = codecs.get(stat.codecId);
        if (codecMime) videoCodec = codecMime.replace(/^video\//i, '').toUpperCase();
        if (stat.frameWidth) width = stat.frameWidth;
        if (stat.frameHeight) height = stat.frameHeight;
        if (Number.isFinite(stat.framesPerSecond)) fps = Math.round(stat.framesPerSecond);
      } else if (stat.kind === 'audio') {
        const codecMime = codecs.get(stat.codecId);
        if (codecMime) audioCodec = codecMime.replace(/^audio\//i, '').toUpperCase();
      }
    } else if (stat.type === 'inbound-rtp') {
      receivedBytes += stat.bytesReceived || 0;
      packetsLost += stat.packetsLost || 0;
      packetsReceived += stat.packetsReceived || 0;
      if (stat.kind === 'video') {
        if (!videoCodec) {
          const codecMime = codecs.get(stat.codecId);
          if (codecMime) videoCodec = codecMime.replace(/^video\//i, '').toUpperCase();
        }
        if (!width && stat.frameWidth) width = stat.frameWidth;
        if (!height && stat.frameHeight) height = stat.frameHeight;
        if (!fps && Number.isFinite(stat.framesPerSecond)) fps = Math.round(stat.framesPerSecond);
      } else if (stat.kind === 'audio' && !audioCodec) {
        const codecMime = codecs.get(stat.codecId);
        if (codecMime) audioCodec = codecMime.replace(/^audio\//i, '').toUpperCase();
      }
    } else if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && stat.nominated) {
      if (Number.isFinite(stat.currentRoundTripTime)) {
        rttMs = Math.round(stat.currentRoundTripTime * 1000);
      }
      const localCand = candidates.get(stat.localCandidateId);
      const remoteCand = candidates.get(stat.remoteCandidateId);
      if (localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay') {
        connectionType = 'relay';
      } else {
        connectionType = 'direct';
      }
    }
  });

  const now = performance.now();
  let sendKbps = 0;
  let recvKbps = 0;
  let packetLossPct = 0;

  if (prevSnapshot && now > prevSnapshot.timestamp) {
    const dtSec = (now - prevSnapshot.timestamp) / 1000;
    const dSent = Math.max(0, sentBytes - prevSnapshot.sentBytes);
    const dRecv = Math.max(0, receivedBytes - prevSnapshot.receivedBytes);
    sendKbps = Math.round((dSent * 8) / (dtSec * 1000));
    recvKbps = Math.round((dRecv * 8) / (dtSec * 1000));

    const dLost = Math.max(0, packetsLost - prevSnapshot.packetsLost);
    const dPkts = Math.max(0, packetsReceived - prevSnapshot.packetsReceived);
    const totalDelta = dLost + dPkts;
    if (totalDelta > 0) {
      packetLossPct = Math.round((dLost / totalDelta) * 1000) / 10;
    }
  }

  return {
    timestamp: now,
    sentBytes,
    receivedBytes,
    totalBytes: sentBytes + receivedBytes,
    sendKbps,
    recvKbps,
    totalKbps: sendKbps + recvKbps,
    packetsLost,
    packetsReceived,
    packetLossPct,
    rttMs,
    videoCodec: videoCodec || '—',
    audioCodec: audioCodec || 'OPUS',
    width,
    height,
    fps,
    connectionType,
  };
}

/**
 * إنشاء بث محلي تجريبي خفيف عند اختبار التطبيق بدون كاميرا أو ميكروفون
 */
export function createDemoMediaStream(preset) {
  const width = Math.max(320, preset.width || 480);
  const height = Math.max(240, preset.height || 360);
  const fps = Math.max(10, preset.fps || 15);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  let frame = 0;
  let active = true;

  const draw = () => {
    if (!active) return;
    frame += 1;
    const t = frame / fps;

    // خلفية هادئة بتدرج خفيف
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#102124');
    grad.addColorStop(1, '#1a3539');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // موجة ناعمة في الخلفية لتمييز حركة الفيديو والضغط
    const cx = width / 2;
    const cy = height / 2;
    const pulse = 1 + Math.sin(t * 2.1) * 0.08;

    ctx.beginPath();
    ctx.arc(cx, cy - 12, Math.min(width, height) * 0.22 * pulse, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(43, 168, 138, 0.16)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy - 12, Math.min(width, height) * 0.15, 0, Math.PI * 2);
    ctx.fillStyle = '#2ba88a';
    ctx.fill();

    // رمز بسيط يشبه شخصاً
    ctx.fillStyle = '#0d191b';
    ctx.beginPath();
    ctx.arc(cx, cy - 22, Math.min(width, height) * 0.048, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy + 4, Math.min(width, height) * 0.08, Math.PI, 0);
    ctx.fill();

    // مؤشر خفيف أسفل الإطار
    ctx.fillStyle = 'rgba(238, 243, 242, 0.9)';
    ctx.font = `600 ${Math.round(height * 0.055)}px "IBM Plex Sans Arabic", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('بث تجريبي · خفيف', cx, height - 34);

    ctx.fillStyle = 'rgba(146, 166, 162, 0.9)';
    ctx.font = `${Math.round(height * 0.04)}px monospace`;
    ctx.fillText(`${width}x${height} · ${fps}fps · t=${t.toFixed(1)}s`, cx, height - 14);
  };

  draw();
  const intervalId = setInterval(draw, Math.round(1000 / fps));
  const stream = canvas.captureStream(fps);

  // إضافة مسار صوتي صامت خفيف باستخدام Web Audio إن أمكن
  let audioCtx = null;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      audioCtx = new AudioCtx();
      const dest = audioCtx.createMediaStreamDestination();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      gain.gain.value = 0.0001; // شبه صامت لتفعيل DTX ومراقبة الصوت
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      const [audioTrack] = dest.stream.getAudioTracks();
      if (audioTrack) stream.addTrack(audioTrack);
    }
  } catch {
    // تجاهل في حال منع المتصفح إنشاء الصوت تلقائياً
  }

  stream._cleanupDemo = () => {
    active = false;
    clearInterval(intervalId);
    if (audioCtx && audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
  };

  return stream;
}
