// SQLite store (Node built-in node:sqlite — no native module needed).
// Tables: leads, chats, messages, optouts, scheduled, processed_events, settings.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const STAGES = ['new', 'contacted', 'interested', 'admitted', 'not-interested'];

function openDb(dbPath) {
  const abs = path.resolve(dbPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const db = new DatabaseSync(abs);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone TEXT NOT NULL UNIQUE,
      name TEXT DEFAULT '',
      stage TEXT NOT NULL DEFAULT 'new',
      tags TEXT DEFAULT 'whatsapp,openwa',
      last_message TEXT DEFAULT '',
      last_message_at TEXT DEFAULT '',
      ai_replies INTEGER NOT NULL DEFAULT 0,
      handover INTEGER NOT NULL DEFAULT 0,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS chats (
      chat_id TEXT PRIMARY KEY,
      phone TEXT NOT NULL,
      name TEXT DEFAULT '',
      last_message TEXT DEFAULT '',
      last_message_at TEXT DEFAULT '',
      unread INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_key TEXT UNIQUE,
      chat_id TEXT NOT NULL,
      phone TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'incoming',
      type TEXT NOT NULL DEFAULT 'text',
      body TEXT NOT NULL DEFAULT '',
      ai_reply TEXT DEFAULT '',
      reply_sent TEXT DEFAULT '',
      reply_message_id TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS optouts (
      phone TEXT PRIMARY KEY,
      name TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      source TEXT DEFAULT '',
      opted_out_at TEXT NOT NULL DEFAULT (datetime('now')),
      removed_at TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS scheduled (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone TEXT NOT NULL,
      name TEXT DEFAULT '',
      message TEXT NOT NULL,
      send_at_ist TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      sent_at TEXT DEFAULT '',
      openwa_message_id TEXT DEFAULT '',
      error TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS processed_events (
      idempotency_key TEXT PRIMARY KEY,
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_messages_phone ON messages(phone);
    CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at);
    CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads(stage);
    CREATE INDEX IF NOT EXISTS idx_scheduled_status ON scheduled(status, send_at_ist);
  `);
  return db;
}

// --- helpers ---------------------------------------------------------------
function istNow() {
  // Current time as "YYYY-MM-DD HH:mm" in Asia/Kolkata.
  return new Date().toLocaleString('en-CA', {
    timeZone: 'Asia/Kolkata', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).replace(',', '');
}
function istToday() { return istNow().slice(0, 10); }
function nowIso() { return new Date().toISOString(); }

function normalizePhone(raw) {
  // Accepts "+919876543210", "919876543210", "9876543210", "919876543210@c.us".
  if (!raw) return '';
  let d = String(raw).replace(/@.*$/, '').replace(/\D/g, '');
  if (d.length === 10) d = '91' + d;
  return d ? '+' + d : '';
}
function chatIdFor(phone) {
  const d = normalizePhone(phone).replace('+', '');
  return d ? `${d}@c.us` : '';
}

// --- lead operations --------------------------------------------------------
function upsertLead(db, { phone, name, lastMessage }) {
  const p = normalizePhone(phone);
  if (!p) return null;
  const existing = db.prepare('SELECT * FROM leads WHERE phone = ?').get(p);
  const at = istNow();
  if (existing) {
    db.prepare(`UPDATE leads SET name = COALESCE(NULLIF(?, ''), name),
      last_message = ?, last_message_at = ?, updated_at = datetime('now') WHERE phone = ?`)
      .run(name || '', lastMessage || '', at, p);
  } else {
    db.prepare(`INSERT INTO leads (phone, name, stage, last_message, last_message_at)
      VALUES (?, ?, 'new', ?, ?)`).run(p, name || '', lastMessage || '', at);
  }
  return db.prepare('SELECT * FROM leads WHERE phone = ?').get(p);
}
function setLeadStage(db, phone, stage) {
  if (!STAGES.includes(stage)) throw new Error(`Invalid stage: ${stage}`);
  const p = normalizePhone(phone);
  const r = db.prepare("UPDATE leads SET stage = ?, updated_at = datetime('now') WHERE phone = ?").run(stage, p);
  if (r.changes === 0) throw new Error(`Lead not found: ${p}`);
  return db.prepare('SELECT * FROM leads WHERE phone = ?').get(p);
}
function setLeadTags(db, phone, tags) {
  const p = normalizePhone(phone);
  db.prepare("UPDATE leads SET tags = ?, updated_at = datetime('now') WHERE phone = ?")
    .run(String(tags || ''), p);
  return db.prepare('SELECT * FROM leads WHERE phone = ?').get(p);
}
function listLeads(db) {
  return db.prepare('SELECT * FROM leads ORDER BY updated_at DESC').all();
}

// --- opt-outs ---------------------------------------------------------------
function isOptedOut(db, phone) {
  const p = normalizePhone(phone);
  if (!p) return false;
  const row = db.prepare("SELECT * FROM optouts WHERE phone = ? AND status = 'active'").get(p);
  return !!row;
}
function optOut(db, phone, name, source) {
  const p = normalizePhone(phone);
  if (!p) return null;
  db.prepare(`INSERT INTO optouts (phone, name, status, source, opted_out_at)
    VALUES (?, ?, 'active', ?, datetime('now'))
    ON CONFLICT(phone) DO UPDATE SET status='active', name=COALESCE(NULLIF(excluded.name,''), name),
    source=excluded.source, opted_out_at=datetime('now'), removed_at=''`).run(p, name || '', source || '');
  return db.prepare('SELECT * FROM optouts WHERE phone = ?').get(p);
}
function optIn(db, phone) {
  const p = normalizePhone(phone);
  db.prepare("UPDATE optouts SET status='removed', removed_at=datetime('now') WHERE phone = ?").run(p);
  return db.prepare('SELECT * FROM optouts WHERE phone = ?').get(p);
}
function listOptouts(db) {
  return db.prepare("SELECT * FROM optouts ORDER BY opted_out_at DESC").all();
}

// --- dedup ------------------------------------------------------------------
function alreadyProcessed(db, key) {
  if (!key) return false;
  return !!db.prepare('SELECT 1 FROM processed_events WHERE idempotency_key = ?').get(key);
}
function markProcessed(db, key) {
  if (!key) return;
  db.prepare('INSERT OR IGNORE INTO processed_events (idempotency_key) VALUES (?)').run(key);
}

// --- counters / stats -------------------------------------------------------
function sendsToday(db) {
  const day = new Date().toISOString().slice(0, 10); // UTC day is a safe cap bucket
  return db.prepare("SELECT COUNT(*) AS c FROM messages WHERE direction='outgoing' AND substr(created_at,1,10) = ?")
    .get(day).c;
}
function stats(db) {
  const today = istToday();
  const msgsToday = db.prepare("SELECT COUNT(*) AS c FROM messages WHERE substr(created_at,1,10) = date('now')").get().c;
  const aiReplies = db.prepare("SELECT COUNT(*) AS c FROM messages WHERE ai_reply <> '' AND ai_reply IS NOT NULL").get().c;
  const byStage = {};
  for (const s of STAGES) byStage[s] = 0;
  for (const r of db.prepare('SELECT stage, COUNT(*) AS c FROM leads GROUP BY stage').all()) byStage[r.stage] = r.c;
  const pendingScheduled = db.prepare("SELECT COUNT(*) AS c FROM scheduled WHERE status='pending'").get().c;
  const optedOut = db.prepare("SELECT COUNT(*) AS c FROM optouts WHERE status='active'").get().c;
  return {
    messagesToday: msgsToday, aiReplies, leadsByStage: byStage,
    totalLeads: Object.values(byStage).reduce((a, b) => a + b, 0),
    pendingScheduled, optedOut, today,
  };
}

module.exports = {
  STAGES, openDb, istNow, istToday, nowIso, normalizePhone, chatIdFor,
  upsertLead, setLeadStage, setLeadTags, listLeads,
  isOptedOut, optOut, optIn, listOptouts,
  alreadyProcessed, markProcessed, sendsToday, stats,
};
