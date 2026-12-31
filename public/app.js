import {
  QUALITY_PRESETS,
  PRESET_ORDER,
  DEFAULT_PRESET_ID,
  formatBytes,
  formatDuration,
} from './presets.js';
import {
  buildIceServers,
  preferLowBandwidthCodecs,
  tuneSdpForLowBandwidth,
  applySenderLimits,
  collectCallStats,
  createDemoMediaStream,
} from './webrtc-engine.js';

const STORAGE_KEY = 'khafeef_prefs_v1';

const el = (id) => document.getElementById(id);

const ui = {
  toast: el('toast'),
  lobbyView: el('lobbyView'),
  callView: el('callView'),
  displayNameInput: el('displayNameInput'),
  roomIdInput: el('roomIdInput'),
  createBtn: el('createBtn'),
  joinBtn: el('joinBtn'),
  demoBtn: el('demoBtn'),
  lobbyPresets: el('lobbyPresets'),
  presetEstimateLabel: el('presetEstimateLabel'),
  dataCapSelect: el('dataCapSelect'),
  autoDegradeToggle: el('autoDegradeToggle'),
  bgPauseToggle: el('bgPauseToggle'),
  signalUrlInput: el('signalUrlInput'),
  turnUrlInput: el('turnUrlInput'),
  turnUserInput: el('turnUserInput'),
  turnPassInput: el('turnPassInput'),

  remoteVideo: el('remoteVideo'),
  remoteFallback: el('remoteFallback'),
  remoteAvatar: el('remoteAvatar'),
  remoteStatusTitle: el('remoteStatusTitle'),
  remoteStatusSub: el('remoteStatusSub'),

  copyRoomBtn: el('copyRoomBtn'),
  roomCodeText: el('roomCodeText'),
  connDot: el('connDot'),
  connLabel: el('connLabel'),
  callTimer: el('callTimer'),
  dataMeterBtn: el('dataMeterBtn'),
  liveDataMb: el('liveDataMb'),
  liveKbps: el('liveKbps'),
  capBanner: el('capBanner'),
  capBannerText: el('capBannerText'),

  localVideo: el('localVideo'),
  localVideoOff: el('localVideoOff'),
  pipPresetBadge: el('pipPresetBadge'),
  pipMuteIcon: el('pipMuteIcon'),

  presetPopover: el('presetPopover'),
  livePresetList: el('livePresetList'),
  muteBtn: el('muteBtn'),
  camBtn: el('camBtn'),
  qualityBtn: el('qualityBtn'),
  dockQualityLabel: el('dockQualityLabel'),
  drawerToggleBtn: el('drawerToggleBtn'),
  unreadBadge: el('unreadBadge'),
  hangupBtn: el('hangupBtn'),

  sideDrawer: el('sideDrawer'),
  tabStats: el('tabStats'),
  tabChat: el('tabChat'),
  closeDrawerBtn: el('closeDrawerBtn'),
  statsPane: el('statsPane'),
  chatPane: el('chatPane'),

  statTotalMb: el('statTotalMb'),
  capProgressWrap: el('capProgressWrap'),
  capProgressBar: el('capProgressBar'),
  capProgressText: el('capProgressText'),
  statSent: el('statSent'),
  statRecv: el('statRecv'),
  statSendKbps: el('statSendKbps'),
  statRecvKbps: el('statRecvKbps'),
  statVCodec: el('statVCodec'),
  statACodec: el('statACodec'),
  statRes: el('statRes'),
  statRtt: el('statRtt'),
  statLoss: el('statLoss'),
  statPath: el('statPath'),

  chatMessages: el('chatMessages'),
  chatForm: el('chatForm'),
  chatInput: el('chatInput'),
};

const state = {
  presetId: DEFAULT_PRESET_ID,
  inCall: false,
  isDemo: false,
  roomId: '',
  peerName: '',
  ws: null,
  pc: null,
  loopbackPeerPc: null,
  dataChannel: null,
  loopbackPeerDc: null,
  localStream: null,
  remoteStream: null,
  micMuted: false,
  camOff: false,
  pausedByBg: false,
  capTriggered: false,
  callStartedAt: 0,
  timerInterval: null,
  statsInterval: null,
  prevStats: null,
  poorNetworkTicks: 0,
  unreadCount: 0,
  drawerOpen: false,
  activeTab: 'stats',
  pendingCandidates: [],
  makingOffer: false,
  toastTimer: null,
};

/* ========== تهيئة وتخزين التفضيلات ========== */
function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.name) ui.displayNameInput.value = saved.name;
    if (saved.presetId && QUALITY_PRESETS[saved.presetId]) {
      state.presetId = saved.presetId;
    }
    if (saved.dataCap !== undefined) ui.dataCapSelect.value = String(saved.dataCap);
    if (typeof saved.autoDegrade === 'boolean') ui.autoDegradeToggle.checked = saved.autoDegrade;
    if (typeof saved.bgPause === 'boolean') ui.bgPauseToggle.checked = saved.bgPause;
    if (saved.signalUrl && ui.signalUrlInput) ui.signalUrlInput.value = saved.signalUrl;
  } catch {
    // تجاهل أي خطأ في التخزين المحلي
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        name: ui.displayNameInput.value.trim(),
        presetId: state.presetId,
        dataCap: Number(ui.dataCapSelect.value) || 0,
        autoDegrade: ui.autoDegradeToggle.checked,
        bgPause: ui.bgPauseToggle.checked,
        signalUrl: ui.signalUrlInput ? ui.signalUrlInput.value.trim() : '',
      })
    );
  } catch {
    // تجاهل
  }
}

function showToast(message) {
  ui.toast.textContent = message;
  ui.toast.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    ui.toast.classList.remove('show');
  }, 2800);
}

function generateRoomCode() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const part = (n) => {
    let out = '';
    const buf = new Uint8Array(n);
    crypto.getRandomValues(buf);
    for (let i = 0; i < n; i++) out += chars[buf[i] % chars.length];
    return out;
  };
  return `${part(3)}-${part(3)}`;
}

function sanitizeRoomInput(val) {
  return (val || '').trim().toLowerCase().replace(/[^a-z0-9\u0600-\u06ff_-]/g, '').slice(0, 32);
}

/* ========== رسم أزرار أوضاع توفير البيانات ========== */
function renderPresetSelectors() {
  const activePreset = QUALITY_PRESETS[state.presetId];
  ui.presetEstimateLabel.textContent = `≈ ${activePreset.mbPerMin.toFixed(2)} MB/دقيقة`;
  ui.dockQualityLabel.textContent = activePreset.shortLabel;
  ui.pipPresetBadge.textContent = activePreset.shortLabel;

  // Lobby cards
  ui.lobbyPresets.innerHTML = '';
  for (const id of PRESET_ORDER) {
    const p = QUALITY_PRESETS[id];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `preset-option ${id === state.presetId ? 'active' : ''}`;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(id === state.presetId));
    btn.innerHTML = `<span class="p-name">${p.label}</span><span class="p-sub">${p.videoEnabled ? `${p.shortLabel} · ` : ''}${p.mbPerMin} MB</span>`;
    btn.addEventListener('click', () => {
      state.presetId = id;
      savePrefs();
      renderPresetSelectors();
    });
    ui.lobbyPresets.appendChild(btn);
  }

  // Call popover list
  ui.livePresetList.innerHTML = '';
  for (const id of PRESET_ORDER) {
    const p = QUALITY_PRESETS[id];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `popover-item ${id === state.presetId ? 'active' : ''}`;
    btn.innerHTML = `
      <div>
        <strong>${p.label}</strong>
        <span>${p.description}</span>
      </div>
      <div class="mono-val">~${p.mbPerMin} MB/m</div>
    `;
    btn.addEventListener('click', () => {
      switchPresetLive(id);
      ui.presetPopover.classList.add('hidden');
      ui.qualityBtn.setAttribute('aria-expanded', 'false');
    });
    ui.livePresetList.appendChild(btn);
  }
}

/* ========== إدارة الوسائط المحلية ========== */
async function acquireLocalMedia(preset, preferDemo = false) {
  if (preferDemo) {
    return { stream: createDemoMediaStream(preset), isSynthetic: true };
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast('المتصفح لا يدعم الوصول المباشر للكاميرا — تم التحويل للبث التجريبي');
    return { stream: createDemoMediaStream(preset), isSynthetic: true };
  }

  const audioConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
    sampleRate: 16000,
  };

  const videoConstraints = preset.videoEnabled
    ? {
        width: { ideal: preset.width, max: preset.width },
        height: { ideal: preset.height, max: preset.height },
        frameRate: { ideal: preset.fps, max: preset.fps },
        facingMode: 'user',
      }
    : false;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
      video: videoConstraints,
    });
    return { stream, isSynthetic: false };
  } catch (err) {
    // محاولة صوت فقط إن لم تتوفر الكاميرا
    if (videoConstraints) {
      try {
        const audioOnlyStream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: false,
        });
        showToast('تعذّر تشغيل الكاميرا — بدء المكالمة صوت فقط');
        return { stream: audioOnlyStream, isSynthetic: false };
      } catch {
        // السقوط الآمن للبث التجريبي
      }
    }
    console.warn('getUserMedia fallback:', err);
    showToast('لا توجد كاميرا أو إذن — تم تشغيل بث تجريبي خفيف');
    return { stream: createDemoMediaStream(preset), isSynthetic: true };
  }
}

function updateLocalMediaUI() {
  const preset = QUALITY_PRESETS[state.presetId];
  const hasLiveVideoTrack =
    state.localStream?.getVideoTracks().some((t) => t.enabled) &&
    preset.videoEnabled &&
    !state.camOff &&
    !state.pausedByBg;

  ui.localVideoOff.classList.toggle('hidden', Boolean(hasLiveVideoTrack));
  ui.pipMuteIcon.classList.toggle('hidden', !state.micMuted);

  ui.muteBtn.classList.toggle('off', state.micMuted);
  ui.muteBtn.querySelector('.icon-on').classList.toggle('hidden', state.micMuted);
  ui.muteBtn.querySelector('.icon-off').classList.toggle('hidden', !state.micMuted);

  const camVisualOff = state.camOff || !preset.videoEnabled || state.pausedByBg;
  ui.camBtn.classList.toggle('off', camVisualOff);
  ui.camBtn.querySelector('.icon-on').classList.toggle('hidden', camVisualOff);
  ui.camBtn.querySelector('.icon-off').classList.toggle('hidden', !camVisualOff);
}

function syncOutboundTrackStates() {
  const preset = QUALITY_PRESETS[state.presetId];
  if (state.localStream) {
    for (const t of state.localStream.getAudioTracks()) {
      t.enabled = !state.micMuted;
    }
    const videoActive = preset.videoEnabled && !state.camOff && !state.pausedByBg;
    for (const t of state.localStream.getVideoTracks()) {
      t.enabled = videoActive;
    }
  }
  updateLocalMediaUI();
}

async function applyConstraintsToVideoTrack(preset) {
  if (!state.localStream) return;
  const [vTrack] = state.localStream.getVideoTracks();
  if (!vTrack || typeof vTrack.applyConstraints !== 'function' || !preset.videoEnabled) return;
  try {
    await vTrack.applyConstraints({
      width: { ideal: preset.width, max: preset.width },
      height: { ideal: preset.height, max: preset.height },
      frameRate: { ideal: preset.fps, max: preset.fps },
    });
  } catch {
    // بعض المسارات التجريبية أو الكاميرات ترفض إعادة التقييد الحي
  }
}

async function switchPresetLive(newPresetId, { reason = '' } = {}) {
  if (!QUALITY_PRESETS[newPresetId]) return;
  const preset = QUALITY_PRESETS[newPresetId];
  state.presetId = newPresetId;
  savePrefs();
  renderPresetSelectors();

  if (preset.videoEnabled) {
    state.camOff = false;
  }

  // إذا كان المستخدم بدأ بصوت فقط ثم قرر تشغيل فيديو، نحاول تفعيل الكاميرا إن لم يوجد مسار فيديو
  if (
    state.inCall &&
    preset.videoEnabled &&
    state.localStream &&
    state.localStream.getVideoTracks().length === 0
  ) {
    try {
      const camStream = state.isDemo
        ? createDemoMediaStream(preset)
        : await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: preset.width, max: preset.width },
              height: { ideal: preset.height, max: preset.height },
              frameRate: { ideal: preset.fps, max: preset.fps },
            },
          });
      const [newVTrack] = camStream.getVideoTracks();
      if (newVTrack && state.pc) {
        state.localStream.addTrack(newVTrack);
        const videoSender = state.pc.getSenders().find((s) => !s.track || s.track.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(newVTrack);
        } else {
          state.pc.addTrack(newVTrack, state.localStream);
        }
      }
    } catch {
      showToast('تعذّر تفعيل الكاميرا في هذه اللحظة');
    }
  }

  syncOutboundTrackStates();
  await applyConstraintsToVideoTrack(preset);
  await applySenderLimits(state.pc, preset, {
    forceVideoOff: state.camOff || state.pausedByBg || !preset.videoEnabled,
  });

  if (state.isDemo) {
    updateRemoteFallbackUI(!preset.videoEnabled || state.camOff);
  }

  sendModeSync();
  const msg = reason ? `${reason} (${preset.label})` : `تم التحويل إلى وضع: ${preset.label}`;
  showToast(msg);
}

function sendModeSync() {
  const payload = {
    type: 'mode-sync',
    presetId: state.presetId,
    videoOff: state.camOff || state.pausedByBg || !QUALITY_PRESETS[state.presetId].videoEnabled,
    micMuted: state.micMuted,
  };
  if (state.dataChannel && state.dataChannel.readyState === 'open') {
    state.dataChannel.send(JSON.stringify(payload));
  } else if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

/* ========== تحديث واجهة الحالة ========== */
function setConnectionStatus(label, mode = 'connecting') {
  ui.connLabel.textContent = label;
  ui.connDot.classList.remove('connected', 'error');
  if (mode === 'connected') ui.connDot.classList.add('connected');
  if (mode === 'error') ui.connDot.classList.add('error');
}

function updateRemoteFallbackUI(showFallback, titleText = null, subText = null) {
  ui.remoteFallback.classList.toggle('hidden', !showFallback);
  if (titleText) ui.remoteStatusTitle.textContent = titleText;
  if (subText) ui.remoteStatusSub.textContent = subText;
  const initial = state.peerName ? state.peerName.trim().charAt(0).toUpperCase() : 'خ';
  ui.remoteAvatar.textContent = initial;
}

function enterCallView(roomId, isDemo) {
  state.inCall = true;
  state.isDemo = isDemo;
  state.roomId = roomId;
  state.micMuted = false;
  state.camOff = !QUALITY_PRESETS[state.presetId].videoEnabled;
  state.pausedByBg = false;
  state.capTriggered = false;
  state.prevStats = null;
  state.poorNetworkTicks = 0;
  state.unreadCount = 0;
  state.callStartedAt = Date.now();

  ui.lobbyView.classList.add('hidden');
  ui.callView.classList.remove('hidden');
  ui.remoteVideo.classList.toggle('demo-contain', isDemo);
  ui.capBanner.classList.add('hidden');
  ui.unreadBadge.classList.add('hidden');
  ui.roomCodeText.textContent = isDemo ? 'تجربة محلية' : roomId;
  ui.callTimer.textContent = '00:00';
  ui.liveDataMb.textContent = '0.00 MB';
  ui.liveKbps.textContent = '0 kbps';
  ui.dataMeterBtn.classList.remove('warn', 'danger');
  ui.chatMessages.innerHTML =
    '<div class="chat-empty">رسائل نصية خفيفة عبر DataChannel مباشرة بين الطرفين.</div>';

  renderPresetSelectors();
  updateLocalMediaUI();
  updateRemoteFallbackUI(
    true,
    isDemo ? 'جارٍ تهيئة الاتصال التجريبي…' : 'بانتظار انضمام الطرف الآخر…',
    isDemo
      ? 'يتم اختبار WebRTC محلياً داخل المتصفح بقياس استهلاك فعلي'
      : `شارك رمز الغرفة (${roomId}) أو انسخ الرابط ليبدأ الاتصال`
  );

  clearInterval(state.timerInterval);
  state.timerInterval = setInterval(() => {
    const elapsedSec = (Date.now() - state.callStartedAt) / 1000;
    ui.callTimer.textContent = formatDuration(elapsedSec);
  }, 1000);
}

/* ========== إنشاء PeerConnection ========== */
function getCustomTurnConfig() {
  const url = ui.turnUrlInput.value.trim();
  if (!url) return null;
  return {
    url,
    username: ui.turnUserInput.value.trim(),
    credential: ui.turnPassInput.value.trim(),
  };
}

function createPeerConnection() {
  const pc = new RTCPeerConnection({
    iceServers: buildIceServers(getCustomTurnConfig()),
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
    iceCandidatePoolSize: 2,
  });

  state.remoteStream = new MediaStream();
  ui.remoteVideo.srcObject = state.remoteStream;

  pc.ontrack = (event) => {
    const track = event.track;
    if (!state.remoteStream.getTrackById(track.id)) {
      state.remoteStream.addTrack(track);
    }
    ui.remoteVideo.play().catch(() => {});
    if (track.kind === 'video') {
      updateRemoteFallbackUI(false);
    }
  };

  pc.onicecandidate = (event) => {
    if (!event.candidate) return;
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(
        JSON.stringify({
          type: 'ice-candidate',
          candidate: event.candidate,
        })
      );
    }
  };

  pc.onconnectionstatechange = () => {
    const st = pc.connectionState;
    if (st === 'connected') {
      setConnectionStatus(state.isDemo ? 'تجربة محلية متصلة' : 'متصل · مباشر', 'connected');
      applySenderLimits(pc, QUALITY_PRESETS[state.presetId], {
        forceVideoOff: state.camOff || state.pausedByBg || !QUALITY_PRESETS[state.presetId].videoEnabled,
      });
      startStatsLoop();
    } else if (st === 'connecting') {
      setConnectionStatus('جارٍ الربط…', 'connecting');
    } else if (st === 'disconnected') {
      setConnectionStatus('انقطاع مؤقت', 'connecting');
    } else if (st === 'failed') {
      setConnectionStatus('فشل الاتصال', 'error');
      showToast('تعذّر الاتصال المباشر — جرّب إضافة خادم TURN في الإعدادات');
    }
  };

  pc.ondatachannel = (event) => {
    attachDataChannel(event.channel);
  };

  // إضافة مسارات الصوت والفيديو
  if (state.localStream) {
    for (const track of state.localStream.getTracks()) {
      pc.addTrack(track, state.localStream);
    }
  }

  preferLowBandwidthCodecs(pc);
  return pc;
}

function attachDataChannel(channel) {
  state.dataChannel = channel;
  channel.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'chat' && typeof msg.text === 'string') {
        appendChatBubble(msg.text, 'peer', msg.name || state.peerName || 'الطرف الآخر');
      } else if (msg.type === 'mode-sync') {
        handleRemoteModeSync(msg);
      }
    } catch {
      // تجاهل
    }
  };
}

function handleRemoteModeSync(msg) {
  if (msg.videoOff) {
    updateRemoteFallbackUI(true, state.peerName || 'الطرف الآخر', 'وضع صوت فقط · لتوفير البيانات');
  } else {
    updateRemoteFallbackUI(false);
  }
}

const DEFAULT_SIGNALING_ORIGIN = 'https://khafeef-call.onrender.com';
const DEFAULT_SIGNALING_WS_URL = 'wss://khafeef-call.onrender.com/ws';

function resolveSignalingWsUrl() {
  const custom = ui.signalUrlInput ? ui.signalUrlInput.value.trim() : '';
  if (custom) {
    if (custom.startsWith('ws://') || custom.startsWith('wss://')) {
      return custom.endsWith('/ws') ? custom : `${custom.replace(/\/+$/, '')}/ws`;
    }
    if (custom.startsWith('http://') || custom.startsWith('https://')) {
      const wsBase = custom.replace(/^http/i, 'ws').replace(/\/+$/, '');
      return wsBase.endsWith('/ws') ? wsBase : `${wsBase}/ws`;
    }
    return `wss://${custom.replace(/\/+$/, '')}/ws`;
  }
  if (window.KHAFEEF_ANDROID || Boolean(window.KhafeefNative)) {
    return DEFAULT_SIGNALING_WS_URL;
  }
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/ws`;
}

function getShareBaseOrigin() {
  const custom = ui.signalUrlInput ? ui.signalUrlInput.value.trim() : '';
  if (custom) {
    try {
      const normalized = custom
        .replace(/^wss:\/\//i, 'https://')
        .replace(/^ws:\/\//i, 'http://')
        .replace(/\/ws\/?$/i, '');
      const u = new URL(normalized.startsWith('http') ? normalized : `https://${normalized}`);
      return u.origin;
    } catch {
      return DEFAULT_SIGNALING_ORIGIN;
    }
  }
  return window.KHAFEEF_ANDROID || Boolean(window.KhafeefNative)
    ? DEFAULT_SIGNALING_ORIGIN
    : window.location.origin;
}

/* ========== التدفق الحقيقي مع خادم الإشارة ========== */
async function startRoomCall(roomId) {
  const cleanId = sanitizeRoomInput(roomId);
  if (!cleanId) {
    showToast('اكتب رمز غرفة صالح أولاً');
    return;
  }

  const wsUrl = resolveSignalingWsUrl();
  const baseOrigin = getShareBaseOrigin();

  savePrefs();
  const preset = QUALITY_PRESETS[state.presetId];
  const { stream, isSynthetic } = await acquireLocalMedia(preset, false);
  state.localStream = stream;
  ui.localVideo.srcObject = stream;
  ui.localVideo.classList.toggle('mirrored', !isSynthetic);
  syncOutboundTrackStates();

  enterCallView(cleanId, false);
  setConnectionStatus('جارٍ الاتصال بالخادم…', 'connecting');

  // تحديث الرابط ليسهل النسخ والمشاركة
  if (!window.KHAFEEF_ANDROID && !window.KhafeefNative) {
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set('room', cleanId);
    window.history.replaceState({}, '', nextUrl.toString());
  }

  // تنبيه لطيف وإيقاظ الخادم المجاني إذا كان في وضع السكون
  let wokeHintTimer = setTimeout(() => {
    if (state.inCall && (!state.ws || state.ws.readyState !== WebSocket.OPEN)) {
      setConnectionStatus('جارٍ إيقاظ الخادم…', 'connecting');
      showToast('يستيقظ الخادم المجاني الآن (قد يستغرق نحو 50 ثانية أول مرة)');
    }
  }, 3000);

  if (baseOrigin) {
    fetch(`${baseOrigin}/health`, { mode: 'no-cors' }).catch(() => {});
  }

  let attempts = 0;
  const maxAttempts = 5;

  const connectSignal = () => {
    if (!state.inCall) {
      clearTimeout(wokeHintTimer);
      return;
    }

    attempts += 1;
    const ws = new WebSocket(wsUrl);
    state.ws = ws;
    let opened = false;

    ws.onopen = () => {
      opened = true;
      clearTimeout(wokeHintTimer);
      ws.send(
        JSON.stringify({
          type: 'join',
          roomId: cleanId,
          name: ui.displayNameInput.value.trim(),
        })
      );
    };

    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (msg.type) {
        case 'room-full':
          showToast(msg.message || 'الغرفة ممتلئة');
          leaveCall();
          break;

        case 'joined':
          state.peerName = msg.peerName || '';
          if (msg.hasPeer) {
            setConnectionStatus('جارٍ بدء الاتصال…', 'connecting');
            await createAndSendOffer();
          } else {
            setConnectionStatus('بانتظار الطرف الآخر', 'connecting');
          }
          break;

        case 'peer-joined':
          state.peerName = msg.peerName || '';
          showToast(`انضم ${state.peerName || 'الطرف الآخر'} إلى المكالمة`);
          updateRemoteFallbackUI(true, state.peerName || 'الطرف الآخر', 'جارٍ ربط المكالمة المباشرة…');
          break;

        case 'offer':
          await handleRemoteOffer(msg.sdp);
          break;

        case 'answer':
          await handleRemoteAnswer(msg.sdp);
          break;

        case 'ice-candidate':
          await handleRemoteCandidate(msg.candidate);
          break;

        case 'mode-sync':
          handleRemoteModeSync(msg);
          break;

        case 'peer-left':
          showToast('غادر الطرف الآخر المكالمة');
          setConnectionStatus('غادر الطرف الآخر', 'error');
          resetPeerConnectionOnly();
          updateRemoteFallbackUI(true, 'غادر الطرف الآخر', 'بانتظار إعادة انضمامه…');
          break;

        case 'error':
          showToast(msg.message || 'حدث خطأ في الاتصال');
          break;

        default:
          break;
      }
    };

    ws.onerror = () => {
      if (!opened && attempts < maxAttempts && state.inCall) {
        return;
      }
      if (!opened) {
        clearTimeout(wokeHintTimer);
        setConnectionStatus('خطأ بالخادم', 'error');
        showToast('تعذّر الاتصال بخادم الإشارة — حاول بعد لحظات');
      }
    };

    ws.onclose = () => {
      if (!opened && state.inCall && attempts < maxAttempts) {
        setConnectionStatus(`جارٍ إعادة المحاولة (${attempts}/${maxAttempts})…`, 'connecting');
        setTimeout(connectSignal, 4000);
      }
    };
  };

  connectSignal();
}

async function createAndSendOffer() {
  resetPeerConnectionOnly();
  const pc = createPeerConnection();
  state.pc = pc;

  const dc = pc.createDataChannel('khafeef-chat', { ordered: true });
  attachDataChannel(dc);

  try {
    state.makingOffer = true;
    const offer = await pc.createOffer();
    const tunedSdp = tuneSdpForLowBandwidth(offer.sdp, QUALITY_PRESETS[state.presetId]);
    await pc.setLocalDescription({ type: 'offer', sdp: tunedSdp });

    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: 'offer', sdp: pc.localDescription.sdp }));
    }
  } finally {
    state.makingOffer = false;
  }
}

async function handleRemoteOffer(sdp) {
  resetPeerConnectionOnly();
  const pc = createPeerConnection();
  state.pc = pc;

  await pc.setRemoteDescription({ type: 'offer', sdp });
  await flushPendingCandidates(pc);

  const answer = await pc.createAnswer();
  const tunedSdp = tuneSdpForLowBandwidth(answer.sdp, QUALITY_PRESETS[state.presetId]);
  await pc.setLocalDescription({ type: 'answer', sdp: tunedSdp });

  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: 'answer', sdp: pc.localDescription.sdp }));
  }
}

async function handleRemoteAnswer(sdp) {
  if (!state.pc) return;
  await state.pc.setRemoteDescription({ type: 'answer', sdp });
  await flushPendingCandidates(state.pc);
  await applySenderLimits(state.pc, QUALITY_PRESETS[state.presetId], {
    forceVideoOff: state.camOff || state.pausedByBg || !QUALITY_PRESETS[state.presetId].videoEnabled,
  });
}

async function handleRemoteCandidate(candidate) {
  if (!candidate) return;
  if (!state.pc || !state.pc.remoteDescription) {
    state.pendingCandidates.push(candidate);
    return;
  }
  try {
    await state.pc.addIceCandidate(candidate);
  } catch {
    // تجاهل المرشح القديم
  }
}

async function flushPendingCandidates(pc) {
  const list = state.pendingCandidates.splice(0, state.pendingCandidates.length);
  for (const cand of list) {
    try {
      await pc.addIceCandidate(cand);
    } catch {
      // تجاهل
    }
  }
}

/* ========== وضع التجربة المحلية (Loopback WebRTC حقيقي داخل المتصفح) ========== */
async function startLocalDemoCall() {
  savePrefs();
  const preset = QUALITY_PRESETS[state.presetId];
  const { stream } = await acquireLocalMedia(preset, true);
  state.localStream = stream;
  ui.localVideo.srcObject = stream;
  ui.localVideo.classList.remove('mirrored');
  syncOutboundTrackStates();

  state.peerName = 'طرف تجريبي';
  enterCallView('demo-loopback', true);
  setConnectionStatus('جارٍ ربط التجربة…', 'connecting');

  const pc1 = createPeerConnection();
  const pc2 = new RTCPeerConnection({ iceServers: [] });
  state.pc = pc1;
  state.loopbackPeerPc = pc2;

  pc1.onicecandidate = (e) => {
    if (e.candidate) pc2.addIceCandidate(e.candidate).catch(() => {});
  };
  pc2.onicecandidate = (e) => {
    if (e.candidate) pc1.addIceCandidate(e.candidate).catch(() => {});
  };

  // إعادة إرسال الصوت والفيديو من pc2 كطرف مستقبل ليظهر الاستهلاك الحقيقي
  pc2.ontrack = (e) => {
    if (!state.remoteStream.getTrackById(e.track.id)) {
      state.remoteStream.addTrack(e.track);
    }
    ui.remoteVideo.play().catch(() => {});
    if (e.track.kind === 'video') {
      updateRemoteFallbackUI(!QUALITY_PRESETS[state.presetId].videoEnabled);
    }
  };

  // DataChannel للرد التلقائي الخفيف في التجربة
  const dc1 = pc1.createDataChannel('khafeef-chat', { ordered: true });
  attachDataChannel(dc1);
  pc2.ondatachannel = (ev) => {
    state.loopbackPeerDc = ev.channel;
    ev.channel.onmessage = (m) => {
      try {
        const parsed = JSON.parse(m.data);
        if (parsed.type === 'chat' && ev.channel.readyState === 'open') {
          setTimeout(() => {
            if (ev.channel.readyState === 'open') {
              ev.channel.send(
                JSON.stringify({
                  type: 'chat',
                  name: 'طرف تجريبي',
                  text: `وصلت رسالتك (${parsed.text.length} حرفاً) عبر قناة البيانات المباشرة`,
                })
              );
            }
          }, 350);
        }
      } catch {
        // تجاهل
      }
    };
  };

  const offer = await pc1.createOffer();
  const tunedOffer = tuneSdpForLowBandwidth(offer.sdp, preset);
  await pc1.setLocalDescription({ type: 'offer', sdp: tunedOffer });
  await pc2.setRemoteDescription(pc1.localDescription);

  const answer = await pc2.createAnswer();
  const tunedAnswer = tuneSdpForLowBandwidth(answer.sdp, preset);
  await pc2.setLocalDescription({ type: 'answer', sdp: tunedAnswer });
  await pc1.setRemoteDescription(pc2.localDescription);

  await applySenderLimits(pc1, preset, {
    forceVideoOff: !preset.videoEnabled,
  });
}

/* ========== مراقبة الاستهلاك الحقيقي والتكيّف التلقائي ========== */
function startStatsLoop() {
  clearInterval(state.statsInterval);
  state.statsInterval = setInterval(async () => {
    if (!state.pc) return;
    const stats = await collectCallStats(state.pc, state.prevStats);
    if (!stats) return;
    state.prevStats = stats;

    // الشريط العلوي
    ui.liveDataMb.textContent = formatBytes(stats.totalBytes);
    ui.liveKbps.textContent = `${stats.totalKbps} kbps`;

    // اللوحة الجانبية
    ui.statTotalMb.textContent = formatBytes(stats.totalBytes);
    ui.statSent.textContent = formatBytes(stats.sentBytes);
    ui.statRecv.textContent = formatBytes(stats.receivedBytes);
    ui.statSendKbps.textContent = `${stats.sendKbps} kbps`;
    ui.statRecvKbps.textContent = `${stats.recvKbps} kbps`;
    ui.statVCodec.textContent = QUALITY_PRESETS[state.presetId].videoEnabled ? stats.videoCodec : 'موقوف';
    ui.statACodec.textContent = stats.audioCodec;
    ui.statRes.textContent =
      stats.width && stats.height ? `${stats.width}×${stats.height} · ${stats.fps}fps` : '—';
    ui.statRtt.textContent = stats.rttMs ? `${stats.rttMs} ms` : '—';
    ui.statLoss.textContent = `${stats.packetLossPct}%`;
    ui.statPath.textContent = state.isDemo
      ? 'محلي'
      : stats.connectionType === 'relay'
      ? 'TURN'
      : stats.connectionType === 'direct'
      ? 'مباشر P2P'
      : '—';

    // حارس حد البيانات
    const capMb = Number(ui.dataCapSelect.value) || 0;
    if (capMb > 0) {
      const usedMb = stats.totalBytes / (1024 * 1024);
      const pct = Math.min(100, Math.round((usedMb / capMb) * 100));
      ui.capProgressWrap.classList.remove('hidden');
      ui.capProgressBar.style.width = `${pct}%`;
      ui.capProgressText.textContent = `${pct}% / ${capMb} MB`;

      ui.dataMeterBtn.classList.toggle('warn', pct >= 80 && pct < 100);
      ui.dataMeterBtn.classList.toggle('danger', pct >= 100);
      ui.capProgressBar.style.background =
        pct >= 100 ? 'var(--danger)' : pct >= 80 ? 'var(--warning)' : 'var(--accent)';

      if (pct >= 100 && !state.capTriggered) {
        state.capTriggered = true;
        ui.capBannerText.textContent = `تم بلوغ الحد (${capMb} MB) — تم التحويل لوضع صوت فقط تلقائياً.`;
        ui.capBanner.classList.remove('hidden');
        if (state.presetId !== 'audio') {
          switchPresetLive('audio', { reason: 'بلوغ حد البيانات' });
        }
      }
    } else {
      ui.capProgressWrap.classList.add('hidden');
      ui.dataMeterBtn.classList.remove('warn', 'danger');
    }

    // تخفيض الجودة تلقائياً عند ضعف الشبكة
    if (ui.autoDegradeToggle.checked && state.presetId !== 'audio' && !state.isDemo) {
      const isPoor = stats.packetLossPct >= 8 || stats.rttMs >= 450;
      if (isPoor) {
        state.poorNetworkTicks += 1;
        if (state.poorNetworkTicks >= 4) {
          state.poorNetworkTicks = 0;
          const idx = PRESET_ORDER.indexOf(state.presetId);
          if (idx > 0) {
            const lowerId = PRESET_ORDER[idx - 1];
            switchPresetLive(lowerId, { reason: 'شبكة ضعيفة — تخفيض تلقائي' });
          }
        }
      } else {
        state.poorNetworkTicks = Math.max(0, state.poorNetworkTicks - 1);
      }
    }
  }, 1000);
}

/* ========== المحادثة النصية الخفيفة ========== */
function appendChatBubble(text, who, senderLabel) {
  const empty = ui.chatMessages.querySelector('.chat-empty');
  if (empty) empty.remove();

  const bubble = document.createElement('div');
  bubble.className = `chat-bubble ${who}`;
  const body = document.createElement('div');
  body.dir = 'auto';
  body.textContent = text;
  const meta = document.createElement('div');
  meta.className = 'chat-meta';
  const time = new Date().toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' });
  meta.textContent = `${senderLabel} · ${time}`;
  bubble.append(body, meta);
  ui.chatMessages.appendChild(bubble);
  ui.chatMessages.scrollTop = ui.chatMessages.scrollHeight;

  if (who === 'peer' && (!state.drawerOpen || state.activeTab !== 'chat')) {
    state.unreadCount += 1;
    ui.unreadBadge.classList.remove('hidden');
  }
}

function sendChatMessage(text) {
  const trimmed = text.trim();
  if (!trimmed) return;
  const myName = ui.displayNameInput.value.trim() || 'أنا';
  appendChatBubble(trimmed, 'self', myName);

  const payload = JSON.stringify({ type: 'chat', text: trimmed, name: myName });
  if (state.dataChannel && state.dataChannel.readyState === 'open') {
    state.dataChannel.send(payload);
  } else {
    showToast('قناة الرسائل غير متصلة بعد');
  }
}

/* ========== التحكم باللوحة الجانبية ========== */
function openDrawer(tab = 'stats') {
  state.drawerOpen = true;
  state.activeTab = tab;
  ui.sideDrawer.classList.remove('hidden');
  ui.tabStats.classList.toggle('active', tab === 'stats');
  ui.tabStats.setAttribute('aria-selected', String(tab === 'stats'));
  ui.tabChat.classList.toggle('active', tab === 'chat');
  ui.tabChat.setAttribute('aria-selected', String(tab === 'chat'));
  ui.statsPane.classList.toggle('hidden', tab !== 'stats');
  ui.chatPane.classList.toggle('hidden', tab !== 'chat');
  if (tab === 'chat') {
    state.unreadCount = 0;
    ui.unreadBadge.classList.add('hidden');
    ui.chatInput.focus();
  }
}

function closeDrawer() {
  state.drawerOpen = false;
  ui.sideDrawer.classList.add('hidden');
}

/* ========== تنظيف وإنهاء المكالمة ========== */
function resetPeerConnectionOnly() {
  clearInterval(state.statsInterval);
  state.statsInterval = null;
  state.prevStats = null;
  state.pendingCandidates = [];

  if (state.dataChannel) {
    state.dataChannel.close();
    state.dataChannel = null;
  }
  if (state.loopbackPeerDc) {
    state.loopbackPeerDc.close();
    state.loopbackPeerDc = null;
  }
  if (state.pc) {
    state.pc.close();
    state.pc = null;
  }
  if (state.loopbackPeerPc) {
    state.loopbackPeerPc.close();
    state.loopbackPeerPc = null;
  }
  state.remoteStream = null;
  ui.remoteVideo.srcObject = null;
}

function leaveCall() {
  clearInterval(state.timerInterval);
  state.timerInterval = null;
  resetPeerConnectionOnly();

  if (state.ws) {
    if (state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: 'leave' }));
    }
    state.ws.close();
    state.ws = null;
  }

  if (state.localStream) {
    if (typeof state.localStream._cleanupDemo === 'function') {
      state.localStream._cleanupDemo();
    }
    for (const track of state.localStream.getTracks()) {
      track.stop();
    }
    state.localStream = null;
  }
  ui.localVideo.srcObject = null;

  state.inCall = false;
  state.isDemo = false;
  state.roomId = '';
  closeDrawer();
  ui.presetPopover.classList.add('hidden');
  ui.qualityBtn.setAttribute('aria-expanded', 'false');
  ui.callView.classList.add('hidden');
  ui.lobbyView.classList.remove('hidden');

  const cleanUrl = new URL(window.location.href);
  cleanUrl.searchParams.delete('room');
  window.history.replaceState({}, '', cleanUrl.toString());
}

/* ========== ربط الأحداث ========== */
function bindEvents() {
  ui.createBtn.addEventListener('click', () => {
    const code = generateRoomCode();
    ui.roomIdInput.value = code;
    startRoomCall(code);
  });

  ui.joinBtn.addEventListener('click', () => {
    startRoomCall(ui.roomIdInput.value);
  });

  ui.roomIdInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') startRoomCall(ui.roomIdInput.value);
  });

  ui.demoBtn.addEventListener('click', () => {
    startLocalDemoCall();
  });

  ui.dataCapSelect.addEventListener('change', savePrefs);
  ui.autoDegradeToggle.addEventListener('change', savePrefs);
  ui.bgPauseToggle.addEventListener('change', savePrefs);
  ui.displayNameInput.addEventListener('change', savePrefs);
  if (ui.signalUrlInput) ui.signalUrlInput.addEventListener('change', savePrefs);

  ui.copyRoomBtn.addEventListener('click', async () => {
    if (state.isDemo) {
      showToast('أنت حالياً في وضع التجربة المحلية');
      return;
    }
    const baseOrigin = getShareBaseOrigin();
    const shareText = baseOrigin
      ? `${baseOrigin}/?room=${encodeURIComponent(state.roomId)}`
      : `رمز غرفة خفيف: ${state.roomId}`;

    if (window.KhafeefNative && typeof window.KhafeefNative.share === 'function') {
      window.KhafeefNative.share(shareText);
      return;
    }
    try {
      await navigator.clipboard.writeText(shareText);
      showToast('تم نسخ رابط الغرفة');
    } catch {
      showToast(`رمز الغرفة: ${state.roomId}`);
    }
  });

  ui.muteBtn.addEventListener('click', () => {
    state.micMuted = !state.micMuted;
    syncOutboundTrackStates();
    sendModeSync();
  });

  ui.camBtn.addEventListener('click', async () => {
    const preset = QUALITY_PRESETS[state.presetId];
    if (!preset.videoEnabled) {
      // الترقية تلقائياً لوضع اقتصادي جداً لتشغيل الكاميرا
      await switchPresetLive('ultra', { reason: 'تشغيل الكاميرا بوضع' });
      return;
    }
    state.camOff = !state.camOff;
    syncOutboundTrackStates();
    await applySenderLimits(state.pc, preset, { forceVideoOff: state.camOff || state.pausedByBg });
    if (state.isDemo) updateRemoteFallbackUI(state.camOff);
    sendModeSync();
  });

  ui.qualityBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = ui.presetPopover.classList.toggle('hidden') === false;
    ui.qualityBtn.setAttribute('aria-expanded', String(open));
  });

  document.addEventListener('click', (e) => {
    if (!ui.presetPopover.classList.contains('hidden') && !ui.presetPopover.contains(e.target)) {
      ui.presetPopover.classList.add('hidden');
      ui.qualityBtn.setAttribute('aria-expanded', 'false');
    }
  });

  ui.dataMeterBtn.addEventListener('click', () => openDrawer('stats'));
  ui.drawerToggleBtn.addEventListener('click', () => {
    if (state.drawerOpen) closeDrawer();
    else openDrawer('chat');
  });
  ui.closeDrawerBtn.addEventListener('click', closeDrawer);
  ui.tabStats.addEventListener('click', () => openDrawer('stats'));
  ui.tabChat.addEventListener('click', () => openDrawer('chat'));

  ui.hangupBtn.addEventListener('click', leaveCall);

  ui.chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendChatMessage(ui.chatInput.value);
    ui.chatInput.value = '';
  });

  // إيقاف الفيديو تلقائياً في الخلفية لتوفير البيانات
  document.addEventListener('visibilitychange', async () => {
    if (!state.inCall || !ui.bgPauseToggle.checked) return;
    const preset = QUALITY_PRESETS[state.presetId];
    if (!preset.videoEnabled) return;

    if (document.hidden) {
      state.pausedByBg = true;
      syncOutboundTrackStates();
      await applySenderLimits(state.pc, preset, { forceVideoOff: true });
      sendModeSync();
    } else if (state.pausedByBg) {
      state.pausedByBg = false;
      syncOutboundTrackStates();
      await applySenderLimits(state.pc, preset, { forceVideoOff: state.camOff });
      sendModeSync();
    }
  });

  // اختصارات لوحة المفاتيح
  document.addEventListener('keydown', (e) => {
    if (!state.inCall) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    const key = e.key.toLowerCase();
    if (key === 'm') ui.muteBtn.click();
    else if (key === 'v') ui.camBtn.click();
    else if (key === 'escape') {
      ui.presetPopover.classList.add('hidden');
      closeDrawer();
    }
  });
}

/* ========== التشغيل الأولي ========== */
loadPrefs();
renderPresetSelectors();
bindEvents();

const initialRoom = new URLSearchParams(window.location.search).get('room');
if (initialRoom) {
  ui.roomIdInput.value = sanitizeRoomInput(initialRoom);
  showToast(`جاهز للانضمام إلى الغرفة: ${ui.roomIdInput.value}`);
}
