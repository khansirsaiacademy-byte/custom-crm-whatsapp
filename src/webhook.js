// Incoming webhook processing — the one responder + one gate.
// Gate order (each is a hard stop): dedup -> validity -> STOP/START -> working
// hours -> handover -> Groq AI. On any AI failure: send NOTHING (fail open).
// HMAC signature is verified when OPENWA_WEBHOOK_SECRET is set.
const crypto = require('crypto');
const config = require('./config');
const dbmod = require('./db');
const gates = require('./gates');
const openwa = require('./openwa');
const { aiReply } = require('./ai');
const sheets = require('./sheets');

function verifySignature(rawBody, signature) {
  if (!config.openwaWebhookSecret) return true; // no secret configured: skip
  if (!signature || !signature.startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', config.openwaWebhookSecret)
    .update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function afterHoursText(name) {
  return `Hello${name ? ' ' + name : ''}, thanks for messaging Khan Sir's AI Academy. Our team is available 9 AM to 10 PM IST — we will reply in the morning.`;
}
function handoverText(name) {
  return `Hello${name ? ' ' + name : ''}, noted — our team will contact you personally. Please share your name and city meanwhile.`;
}
function stopConfirmText() {
  return 'You have been unsubscribed. You will not receive further WhatsApp messages from Khan Sir\'s AI Academy. Reply START to subscribe again.';
}
function startConfirmText() {
  return 'Welcome back! You are subscribed again to Khan Sir\'s AI Academy WhatsApp updates.';
}

async function sendViaOpenwa(db, { phone, text, directionNote }) {
  // STOP gate applies to every send, including manual ones (checked by caller too).
  const chatId = dbmod.chatIdFor(phone);
  const clean = gates.truncateText(text);
  if (config.mockMode || !openwa.configured()) {
    // Mock mode: record the send locally, send nothing anywhere.
    return { ok: true, mock: true, messageId: `mock-${Date.now()}` };
  }
  return openwa.sendText(config.openwaSessionId, chatId, clean);
}

// Core handler. `db` is the DatabaseSync instance. Returns a result object
// describing what happened (never throws for bad input).
async function handleIncoming(db, rawBody, signature) {
  if (!verifySignature(rawBody, signature)) return { action: 'rejected', reason: 'bad-signature' };
  let body;
  try { body = JSON.parse(rawBody.toString('utf8')); } catch { return { action: 'ignored', reason: 'bad-json' }; }
  const msg = gates.parseWebhookPayload(body);
  const phone = dbmod.normalizePhone(msg.chatId);

  // 1. Dedup
  if (msg.idempotencyKey && dbmod.alreadyProcessed(db, msg.idempotencyKey)) {
    return { action: 'ignored', reason: 'duplicate' };
  }
  if (msg.idempotencyKey) dbmod.markProcessed(db, msg.idempotencyKey);

  // 2. Validity (1:1 text only)
  if (!gates.isValidIncoming(body)) return { action: 'ignored', reason: 'not-a-1to1-text-message' };
  if (!phone) return { action: 'ignored', reason: 'no-phone' };

  const text = String(msg.body || '').trim();
  const name = msg.pushName || '';

  // 3. STOP / START (before anything else — even before the lead is created)
  if (gates.isStopMessage(text)) {
    const row = dbmod.optOut(db, phone, name, 'STOP keyword');
    sheets.logOptout({ phone, name, optedOutAt: dbmod.istNow(), source: 'STOP keyword', status: 'active' }).catch(() => {});
    const sent = await sendViaOpenwa(db, { phone, text: stopConfirmText() });
    return { action: 'opted-out', phone, sent: sent.ok };
  }
  if (gates.isStartMessage(text)) {
    dbmod.optIn(db, phone);
    const sent = await sendViaOpenwa(db, { phone, text: startConfirmText() });
    return { action: 'opted-in', phone, sent: sent.ok };
  }
  if (dbmod.isOptedOut(db, phone)) {
    logMessage(db, { msg, phone, name, replySent: 'skipped-optout' });
    return { action: 'ignored', reason: 'opted-out' };
  }

  // Lead + chat record (created from the incoming chat)
  const lead = dbmod.upsertLead(db, { phone, name, lastMessage: text });
  db.prepare(`INSERT INTO chats (chat_id, phone, name, last_message, last_message_at, unread)
    VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(chat_id) DO UPDATE SET name=COALESCE(NULLIF(excluded.name,''), name),
    last_message=excluded.last_message, last_message_at=excluded.last_message_at,
    unread=unread+1, updated_at=datetime('now')`)
    .run(msg.chatId, phone, name, text, dbmod.istNow());

  // 4. Working hours
  const hour = gates.hourInIST(new Date());
  if (!gates.isWorkingHours(hour, config.workStartHour, config.workEndHour)) {
    const reply = afterHoursText(name);
    const sent = await sendViaOpenwa(db, { phone, text: reply });
    logMessage(db, { msg, phone, name, aiReply: reply, replySent: sent.ok ? 'yes-after-hours' : 'failed', replyMessageId: sent.data && sent.data.messageId });
    return { action: 'after-hours', phone, sent: sent.ok };
  }

  // 5. Handover
  if (gates.isHandoverRequest(text)) {
    db.prepare('UPDATE leads SET handover = 1 WHERE phone = ?').run(phone);
    const reply = handoverText(name);
    const sent = await sendViaOpenwa(db, { phone, text: reply });
    logMessage(db, { msg, phone, name, aiReply: reply, replySent: sent.ok ? 'yes-handover' : 'failed', replyMessageId: sent.data && sent.data.messageId });
    return { action: 'handover', phone, sent: sent.ok };
  }

  // 6. AI reply (only if enabled and a Groq key exists)
  if (!config.aiEnabled) {
    logMessage(db, { msg, phone, name, replySent: 'skipped-ai-disabled' });
    return { action: 'logged-only', reason: 'ai-disabled', phone };
  }
  const lang = gates.detectLanguage(text);
  const ai = await aiReply({ apiKey: config.groqApiKey, model: config.groqModel, userText: text, name, language: lang });
  if (!ai.ok) {
    // Fail open: a failed AI must never send a wrong or empty message.
    logMessage(db, { msg, phone, name, replySent: 'failed', replyMessageId: '', aiReply: '' });
    return { action: 'failed', reason: ai.error, phone };
  }
  const sent = await sendViaOpenwa(db, { phone, text: ai.reply });
  if (sent.ok) {
    db.prepare('UPDATE leads SET ai_replies = ai_replies + 1 WHERE phone = ?').run(phone);
    db.prepare("UPDATE leads SET stage = 'contacted' WHERE phone = ? AND stage = 'new'").run(phone);
  }
  logMessage(db, { msg, phone, name, aiReply: ai.reply, replySent: sent.ok ? 'yes' : 'failed', replyMessageId: sent.data && sent.data.messageId });
  return { action: sent.ok ? 'ai-replied' : 'send-failed', phone, sent: sent.ok, reply: ai.reply };
}

function logMessage(db, { msg, phone, name, aiReply, replySent, replyMessageId }) {
  db.prepare(`INSERT INTO messages (message_key, chat_id, phone, direction, type, body, ai_reply, reply_sent, reply_message_id)
    VALUES (?, ?, ?, 'incoming', 'text', ?, ?, ?, ?)`)
    .run(msg.idempotencyKey || null, msg.chatId, phone, msg.body || '', aiReply || '', replySent || '', replyMessageId || '');
  sheets.logMessage({
    messageKey: msg.idempotencyKey, receivedIst: dbmod.istNow(), phone, name,
    body: msg.body, aiReply, replySent, replyMessageId,
  }).catch(() => {});
}

// Manual send from the UI — STOP-checked, cap-checked. Returns { ok, error? }.
async function manualSend(db, { phone, text }) {
  const p = dbmod.normalizePhone(phone);
  if (!p) return { ok: false, error: 'Invalid phone number' };
  if (dbmod.isOptedOut(db, p)) return { ok: false, error: 'Number has opted out (STOP). Send blocked.' };
  if (dbmod.sendsToday(db) >= config.dailySendCap) return { ok: false, error: `Daily send cap reached (${config.dailySendCap}/day).` };
  const sent = await sendViaOpenwa(db, { phone: p, text });
  if (!sent.ok) return { ok: false, error: `OpenWA send failed (${sent.status})` };
  db.prepare(`INSERT INTO messages (chat_id, phone, direction, type, body, reply_sent, reply_message_id)
    VALUES (?, ?, 'outgoing', 'text', ?, 'yes', ?)`)
    .run(dbmod.chatIdFor(p), p, gates.truncateText(text), sent.data && sent.data.messageId || sent.messageId || '');
  return { ok: true, mock: sent.mock || false, messageId: (sent.data && sent.data.messageId) || sent.messageId };
}

module.exports = {
  verifySignature, handleIncoming, manualSend,
  afterHoursText, handoverText, stopConfirmText, startConfirmText, sendViaOpenwa,
};
