// Pure gate functions — no DB, no network. Unit-tested in tests/gates.test.js.
// Every automated send must pass: dedup -> validity -> STOP -> working hours -> handover -> AI.

const MAX_TEXT = 4096; // OpenWA send-text limit (verified from source)
const STOP_WORDS = ['stop', 'unsubscribe', 'opt out', 'optout', 'band karo', 'band kro', 'stop karo'];
const START_WORDS = ['start', 'subscribe', 'opt in', 'optin', 'shuru karo'];
const HANDOVER_WORDS = [
  'human', 'insaan', 'agent', 'call me', 'call karo', 'baat karni hai', 'baat karni',
  'manager', 'complaint', 'shikayat', 'refund', 'paise wapas', 'gussa', 'angry',
  'team se baat', 'kisi se baat',
];

function isStopMessage(text) {
  const t = (text || '').trim().toLowerCase();
  return STOP_WORDS.some((w) => t === w || t.startsWith(w + ' ') || t.startsWith(w + '.'));
}
function isStartMessage(text) {
  const t = (text || '').trim().toLowerCase();
  return START_WORDS.some((w) => t === w || t.startsWith(w + ' '));
}
function isHandoverRequest(text) {
  const t = (text || '').trim().toLowerCase();
  return HANDOVER_WORDS.some((w) => t.includes(w));
}

// hourNowIST: hour (0-23) in Asia/Kolkata. Pass an explicit hour in tests.
function hourInIST(date = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false,
  }).format(date));
}
function isWorkingHours(hour, startHour, endHour) {
  // start inclusive, end exclusive; overnight ranges (e.g. 22-6) supported.
  if (startHour <= endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

// Validity gate for an incoming webhook message (1:1 text only).
function isValidIncoming(event) {
  if (!event || event.event !== 'message.received') return false;
  const d = event.data || {};
  if (!d.chatId || !d.body || !String(d.body).trim()) return false;
  if (d.type && d.type !== 'text' && d.type !== 'chat') return false;
  if (d.chatId.endsWith('@g.us') || d.chatId === 'status@broadcast') return false;
  if (d.fromMe) return false;
  return true;
}

function truncateText(text) {
  const s = String(text || '');
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s;
}

// Heuristic language detection: Devanagari or common Hinglish words -> 'hinglish'.
const HINGLISH_WORDS = /\b(kya|hai|hain|mujhe|kaise|kitne|kitna|kab|kahan|batao|bataiye|chahiye|nahi|nahin|theek|haan|aap|tum|mera|meri|karo|karna)\b/i;
function detectLanguage(text) {
  const t = String(text || '');
  if (/[\u0900-\u097F]/.test(t)) return 'hinglish';
  if (HINGLISH_WORDS.test(t)) return 'hinglish';
  return 'english';
}

function parseWebhookPayload(body) {
  // Accepts the OpenWA message.received shape; tolerant of missing fields.
  const data = body && body.data ? body.data : {};
  return {
    event: body && body.event,
    idempotencyKey: (body && body.idempotencyKey) || data.id || null,
    chatId: data.chatId || '',
    from: data.from || data.chatId || '',
    body: data.body || '',
    type: data.type || 'text',
    pushName: data.pushName || '',
    timestamp: data.timestamp || null,
  };
}

module.exports = {
  MAX_TEXT, STOP_WORDS, START_WORDS, HANDOVER_WORDS,
  isStopMessage, isStartMessage, isHandoverRequest,
  hourInIST, isWorkingHours, isValidIncoming, truncateText,
  detectLanguage, parseWebhookPayload,
};
