/**
 * أوضاع استهلاك البيانات الفعلية لإعدادات WebRTC
 * جميع الحسابات تقريبية بالدقيقة (MB/min = kbps * 0.0075)
 */
export const QUALITY_PRESETS = {
  audio: {
    id: 'audio',
    label: 'صوت فقط',
    shortLabel: 'صوت',
    badge: 'أقصى توفير',
    description: 'Opus DTX مع إيقاف الكاميرا كلياً',
    width: 0,
    height: 0,
    fps: 0,
    videoBitrate: 0,
    audioBitrate: 16000,
    scaleDown: 1,
    mbPerMin: 0.12,
    videoEnabled: false,
  },
  ultra: {
    id: 'ultra',
    label: 'اقتصادي جداً',
    shortLabel: '240p',
    badge: 'للشبكات الضعيفة',
    description: '240p · 10 إطارات · ضغط عالٍ',
    width: 320,
    height: 240,
    fps: 10,
    videoBitrate: 80000,
    audioBitrate: 16000,
    scaleDown: 2,
    mbPerMin: 0.72,
    videoEnabled: true,
  },
  saver: {
    id: 'saver',
    label: 'موفر للبيانات',
    shortLabel: '360p',
    badge: 'موصى به',
    description: '360p · 15 إطاراً · توازن ممتاز',
    width: 480,
    height: 360,
    fps: 15,
    videoBitrate: 180000,
    audioBitrate: 20000,
    scaleDown: 1.5,
    mbPerMin: 1.5,
    videoEnabled: true,
  },
  standard: {
    id: 'standard',
    label: 'عادي خفيف',
    shortLabel: '480p',
    badge: 'صورة أوضح',
    description: '480p · 24 إطاراً · استهلاك معتدل',
    width: 640,
    height: 480,
    fps: 24,
    videoBitrate: 400000,
    audioBitrate: 24000,
    scaleDown: 1,
    mbPerMin: 3.18,
    videoEnabled: true,
  },
};

export const PRESET_ORDER = ['audio', 'ultra', 'saver', 'standard'];

export const DEFAULT_PRESET_ID = 'saver';

export const DATA_CAP_OPTIONS = [
  { value: 0, label: 'بدون حد' },
  { value: 5, label: '5 MB' },
  { value: 10, label: '10 MB' },
  { value: 25, label: '25 MB' },
  { value: 50, label: '50 MB' },
  { value: 100, label: '100 MB' },
];

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00 MB';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(rem).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${mm}:${ss}`;
  return `${mm}:${ss}`;
}
