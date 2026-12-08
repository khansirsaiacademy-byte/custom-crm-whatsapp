// Khan Sir's AI Academy — WhatsApp CRM (standalone, OpenWA gateway).
// Serves the UI (public/) + JSON API. No auth by default: run locally or
// behind Coolify basic-auth / VPN. Do NOT expose this port publicly without auth.
const express = require('express');
const path = require('path');
const config = require('./src/config');
const dbmod = require('./src/db');
const gates = require('./src/gates');
const openwa = require('./src/openwa');
const sessions = require('./src/sessions');
const webhook = require('./src/webhook');
const scheduler = require('./src/scheduler');
const sheets = require('./src/sheets');

const db = dbmod.openDb(config.dbPath);
// A session paired earlier in this app (stored in SQLite) beats the env
// OPENWA_SESSION_ID; the env value stays the fallback.
sessions.initActiveSession(db);
const app = express();

// Raw body only for the webhook route (HMAC needs the exact bytes).
app.use('/webhooks/openwa', express.raw({ type: '*/*', limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const BRAND = "Khan Sir's AI Academy";

// --- public API ------------------------------------------------------------
app.get('/api/health', (req, res) => res.json({ status: 'ok', brand: BRAND, mockMode: config.mockMode, timeIst: dbmod.istNow() }));
app.get('/api/stats', (req, res) => res.json(dbmod.stats(db)));
app.get('/api/config', (req, res) => res.json({
  brand: BRAND, mockMode: config.mockMode,
  openwaBaseUrl: config.openwaBaseUrl,
  openwaConfigured: openwa.configured(),
  sessionId: sessions.resolveSessionId(db, config.openwaSessionId) || '',
  activeSessionId: sessions.getActiveSessionId(db) || '',
  aiEnabled: config.aiEnabled, groqModel: config.groqModel, groqKeySet: Boolean(config.groqApiKey),
  workStartHour: config.workStartHour, workEndHour: config.workEndHour,
  dailySendCap: config.dailySendCap, sheetsEnabled: sheets.enabled(),
}));

// --- WhatsApp session / QR pairing (in-app, no need to open OpenWA) --------
app.get('/api/sessions', async (req, res) => {
  const rows = sessions.listSessionRows(db);
  const activeId = sessions.getActiveSessionId(db);
  if (config.mockMode || !config.openwaApiKey) {
    return res.json(rows.map((r) => ({ ...r, active: r.id === activeId, source: r.is_mock ? 'mock' : 'db' })));
  }
  const r = await openwa.listSessions();
  if (!r.ok) return res.json(rows.map((x) => ({ ...x, active: x.id === activeId, source: 'db', liveError: `OpenWA ${r.status}` })));
  const list = Array.isArray(r.data) ? r.data : [];
  for (const s of list) {
    sessions.saveSession(db, { id: s.id, name: s.name || '', status: s.status || 'unknown', phone: s.phone || '', pushName: s.pushName || '', isMock: false });
  }
  const merged = sessions.listSessionRows(db);
  res.json(merged.map((x) => ({ ...x, active: x.id === activeId, source: 'openwa' })));
});
app.post('/api/sessions', async (req, res) => {
  const r = await sessions.createSession(db, openwa, { name: (req.body && req.body.name) || '', mock: config.mockMode });
  if (!r.ok) return res.status(400).json(r);
  res.status(201).json(r);
});
app.get('/api/sessions/:id/qr', async (req, res) => {
  const r = await sessions.fetchQr(db, openwa, req.params.id, config.mockMode);
  if (!r.ok) return res.status(502).json(r);
  res.json(r);
});
app.get('/api/sessions/:id/status', async (req, res) => {
  const r = await sessions.fetchStatus(db, openwa, req.params.id, config.mockMode);
  if (!r.ok) return res.status(502).json(r);
  res.json(r);
});
app.post('/api/sessions/:id/disconnect', async (req, res) => {
  const r = await sessions.disconnectSession(db, openwa, req.params.id, config.mockMode);
  if (!r.ok) return res.status(502).json(r);
  res.json(r);
});
app.delete('/api/sessions/:id', async (req, res) => {
  const r = await sessions.deleteSession(db, openwa, req.params.id, config.mockMode);
  if (!r.ok) return res.status(502).json(r);
  res.json(r);
});

app.get('/api/leads', (req, res) => res.json(dbmod.listLeads(db)));
app.post('/api/leads/:phone/stage', (req, res) => {
  try { res.json(dbmod.setLeadStage(db, req.params.phone, req.body.stage)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/leads/:phone/tags', (req, res) => {
  res.json(dbmod.setLeadTags(db, req.params.phone, req.body.tags || ''));
});
app.post('/api/leads/:phone/handover', (req, res) => {
  db.prepare('UPDATE leads SET handover = ? WHERE phone = ?').run(req.body.handover ? 1 : 0, dbmod.normalizePhone(req.params.phone));
  res.json({ ok: true });
});

app.get('/api/chats', (req, res) => {
  const rows = db.prepare('SELECT * FROM chats ORDER BY updated_at DESC LIMIT 100').all();
  res.json(rows);
});
app.get('/api/chats/:chatId/messages', (req, res) => {
  const rows = db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY id ASC LIMIT 200')
    .all(decodeURIComponent(req.params.chatId));
  res.json(rows);
});
app.post('/api/chats/:phone/send', async (req, res) => {
  const r = await webhook.manualSend(db, { phone: req.params.phone, text: req.body.text || '' });
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
});
app.post('/api/chats/:chatId/read', (req, res) => {
  db.prepare('UPDATE chats SET unread = 0 WHERE chat_id = ?').run(decodeURIComponent(req.params.chatId));
  res.json({ ok: true });
});

// Pull chats from OpenWA into the local inbox (live mode only).
app.post('/api/sync/chats', async (req, res) => {
  if (config.mockMode || !openwa.configured()) return res.json({ ok: false, error: 'Mock mode or OpenWA not configured — use sample data.' });
  const r = await openwa.listChats(sessions.resolveSessionId(db, config.openwaSessionId));
  if (!r.ok) return res.status(502).json({ ok: false, error: `OpenWA ${r.status}` });
  const list = Array.isArray(r.data) ? r.data : (r.data && r.data.chats) || [];
  let n = 0;
  for (const c of list) {
    const chatId = c.id || c.chatId || '';
    const phone = dbmod.normalizePhone(chatId);
    if (!phone) continue;
    db.prepare(`INSERT INTO chats (chat_id, phone, name, last_message, last_message_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET name=COALESCE(NULLIF(excluded.name,''), name),
      last_message=excluded.last_message, last_message_at=excluded.last_message_at, updated_at=datetime('now')`)
      .run(chatId, phone, c.name || c.pushName || '', c.lastMessage || c.last_message || '', dbmod.istNow());
    n++;
  }
  res.json({ ok: true, synced: n });
});

app.get('/api/optouts', (req, res) => res.json(dbmod.listOptouts(db)));
app.post('/api/optouts', (req, res) => {
  const row = dbmod.optOut(db, req.body.phone, req.body.name || '', 'manual');
  res.json(row);
});
app.post('/api/optouts/:phone/remove', (req, res) => res.json(dbmod.optIn(db, req.params.phone)));

app.get('/api/scheduled', (req, res) => {
  res.json(db.prepare("SELECT * FROM scheduled ORDER BY send_at_ist ASC LIMIT 200").all());
});
app.post('/api/scheduled', (req, res) => {
  const { phone, name, message, sendAtIst } = req.body || {};
  const p = dbmod.normalizePhone(phone);
  if (!p || !message || !sendAtIst) return res.status(400).json({ error: 'phone, message and sendAtIst (YYYY-MM-DD HH:mm IST) are required' });
  if (dbmod.isOptedOut(db, p)) return res.status(400).json({ error: 'Number has opted out (STOP).' });
  const r = db.prepare('INSERT INTO scheduled (phone, name, message, send_at_ist) VALUES (?, ?, ?, ?)')
    .run(p, name || '', gates.truncateText(message), sendAtIst);
  res.json(db.prepare('SELECT * FROM scheduled WHERE id = ?').get(r.lastInsertRowid));
});
app.post('/api/scheduled/:id/cancel', (req, res) => {
  db.prepare("UPDATE scheduled SET status='cancelled' WHERE id = ? AND status IN ('pending','sending')").run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/reports/daily', (req, res) => {
  const rows = db.prepare(`SELECT substr(created_at,1,10) AS day, COUNT(*) AS messages,
    SUM(CASE WHEN ai_reply <> '' THEN 1 ELSE 0 END) AS ai_replies
    FROM messages GROUP BY day ORDER BY day DESC LIMIT 30`).all();
  res.json(rows);
});

// OpenWA connection check (live mode).
app.get('/api/openwa/test', async (req, res) => {
  const health = await openwa.health();
  let session = null;
  if (health.ok && openwa.configured()) session = await openwa.getSession(sessions.resolveSessionId(db, config.openwaSessionId));
  res.json({ health, session });
});

// --- OpenWA webhook --------------------------------------------------------
app.post('/webhooks/openwa', async (req, res) => {
  const result = await webhook.handleIncoming(db, req.body, req.headers['x-openwa-signature']);
  res.json({ ok: true, ...result });
});

// --- Mock / simulate (labelled SAMPLE DATA in the UI) -----------------------
app.post('/api/simulate/webhook', async (req, res) => {
  // Feed a fake OpenWA message.received payload through the real pipeline.
  const payload = req.body && req.body.event ? req.body : {
    event: 'message.received',
    idempotencyKey: `sim-${Date.now()}`,
    data: { chatId: '919876543210@c.us', body: req.body.text || 'fees kya hai?', type: 'text', pushName: req.body.name || 'Test Student' },
  };
  const result = await webhook.handleIncoming(db, Buffer.from(JSON.stringify(payload)), undefined);
  res.json({ ok: true, simulated: true, ...result });
});
// Mock-only: simulate a successful QR scan for a mock session.
app.post('/api/simulate/session-ready', (req, res) => {
  if (!config.mockMode) return res.status(400).json({ ok: false, error: 'Mock mode only' });
  const r = sessions.mockSimulateReady(db, req.body && req.body.id);
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
});
app.post('/api/simulate/seed', (req, res) => {
  // Sample chats/leads for testing the UI without a paired number.
  const samples = [
    { phone: '+919876543210', name: 'Aarav Sharma', stage: 'new', msg: 'fees kya hai?' },
    { phone: '+919988776655', name: 'Priya Verma', stage: 'interested', msg: 'workshop kab hai?' },
    { phone: '+917777666555', name: 'Rohit Kumar', stage: 'contacted', msg: 'course duration?' },
  ];
  for (const s of samples) {
    dbmod.upsertLead(db, { phone: s.phone, name: s.name, lastMessage: s.msg });
    db.prepare("UPDATE leads SET stage = ? WHERE phone = ?").run(s.stage, dbmod.normalizePhone(s.phone));
    db.prepare(`INSERT OR IGNORE INTO chats (chat_id, phone, name, last_message, last_message_at)
      VALUES (?, ?, ?, ?, ?)`).run(dbmod.chatIdFor(s.phone), dbmod.normalizePhone(s.phone), s.name, s.msg, dbmod.istNow());
    db.prepare(`INSERT INTO messages (chat_id, phone, direction, type, body) VALUES (?, ?, 'incoming', 'text', ?)`)
      .run(dbmod.chatIdFor(s.phone), dbmod.normalizePhone(s.phone), s.msg);
  }
  res.json({ ok: true, seeded: samples.length });
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

scheduler.startScheduler(db);

const server = app.listen(config.port, () => {
  console.log(`[${BRAND}] CRM running on http://localhost:${config.port} (mockMode=${config.mockMode}, aiEnabled=${config.aiEnabled}, sheets=${sheets.enabled()})`);
  console.log(`OpenWA: ${config.openwaBaseUrl} — configured: ${openwa.configured()}`);
});
module.exports = { app, server, db };
