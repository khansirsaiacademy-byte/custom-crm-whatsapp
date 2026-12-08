// WhatsApp session (QR pairing) management — the "WhatsApp Connect" feature.
// Verified against the branded OpenWA source (dashboard/src/services/api.ts +
// src/modules/session/*):
//   POST   /api/sessions            { name } -> 201 session (name: 3-50 chars,
//                                      [A-Za-z0-9-]+ only, 409 if name exists)
//   GET    /api/sessions            list sessions
//   GET    /api/sessions/:id        status: created | initializing |
//                                      authenticating | qr_ready | ready |
//                                      disconnected | action_required | failed
//   POST   /api/sessions/:id/start  required before a QR is available
//   GET    /api/sessions/:id/qr     -> { qrCode, status }; qrCode is used
//                                      directly as <img src> by the OpenWA
//                                      dashboard, i.e. a data URL. 400 when the
//                                      QR is not ready yet or the session is
//                                      already authenticated.
//   POST   /api/sessions/:id/stop   disconnect (engine stopped)
//   POST   /api/sessions/:id/logout log out of WhatsApp
//   DELETE /api/sessions/:id        delete the session
// QR SHAPE NOT FULLY VERIFIED: the server returns engine.getQRCode() and the
// dashboard renders it as an <img src>, so it is a data URL in practice — but
// the exact prefix (png vs svg, with/without data: prefix) was not verified
// from source. normalizeQrPayload() therefore accepts data URLs, bare base64,
// SVG markup and raw QR text defensively and never crashes on an unknown shape.
const config = require('./config');

// The env value, kept so clearing the DB active session restores the env fallback.
const ENV_SESSION_ID = config.openwaSessionId || '';

const NAME_RE = /^[A-Za-z0-9-]+$/;

// --- pure helpers (unit-tested) ---------------------------------------------
function validateSessionName(raw) {
  const name = String(raw || '').trim();
  if (!name) return { ok: false, error: 'Session name is required' };
  if (name.length < 3) return { ok: false, error: 'Session name must be at least 3 characters' };
  if (name.length > 50) return { ok: false, error: 'Session name must be at most 50 characters' };
  if (!NAME_RE.test(name)) return { ok: false, error: 'Session name can only contain letters, numbers and hyphens' };
  return { ok: true, name };
}

// Map an OpenWA status to the small set the UI shows.
function mapStatus(s) {
  switch (String(s || '')) {
    case 'qr_ready': return 'qr_ready';
    case 'ready': return 'ready';
    case 'created':
    case 'initializing':
    case 'authenticating': return 'connecting';
    case 'disconnected': return 'disconnected';
    case 'action_required':
    case 'failed': return 'failed';
    default: return 'unknown';
  }
}

function displayStatus(mapped) {
  return {
    qr_ready: 'QR ready — scan karo',
    ready: 'Connected ✅',
    connecting: 'Connecting…',
    disconnected: 'Disconnected',
    failed: 'Failed — try again',
    unknown: 'Unknown',
  }[mapped] || 'Unknown';
}

function isReadyStatus(mapped) { return mapped === 'ready'; }

// Normalise whatever the QR endpoint returned into something the frontend can
// render. Returns { qrCode, qrText, status, shape } where qrCode is an <img>
// src (or null) and qrText is raw QR text when no image was supplied.
function normalizeQrPayload(data) {
  let raw = null;
  let status = '';
  if (typeof data === 'string') raw = data;
  else if (data && typeof data === 'object') {
    raw = data.qrCode ?? data.qr ?? data.image ?? data.qr_code ?? data.data ?? null;
    status = data.status || '';
  }
  if (raw === null || raw === undefined || raw === '') return { qrCode: null, qrText: null, status, shape: 'none' };
  const s = String(raw).trim();
  if (s.startsWith('data:image/')) return { qrCode: s, qrText: null, status, shape: 'data-url' };
  if (s.startsWith('<svg')) {
    return { qrCode: 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64'), qrText: null, status, shape: 'svg' };
  }
  if (/^[A-Za-z0-9+/=]{200,}$/.test(s)) {
    return { qrCode: 'data:image/png;base64,' + s, qrText: null, status, shape: 'base64' };
  }
  return { qrCode: null, qrText: s, status, shape: 'text' };
}

// Mock QR: a clearly-labelled SAMPLE image (SVG data URL). It is NOT a real
// scannable QR code — mock mode never talks to WhatsApp. Deterministic per id.
function mockQrDataUrl(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const cells = [];
  const n = 12;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const on = ((h >> ((x + y * n) % 24)) & 1) === 1;
      if (on) cells.push(`<rect x="${x * 10}" y="${y * 10}" width="10" height="10" fill="#111"/>`);
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">` +
    `<rect width="240" height="240" fill="#fff"/>` +
    `<g transform="translate(60,20)">${cells.join('')}</g>` +
    `<text x="120" y="200" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#b00">SAMPLE QR — mock only</text>` +
    `<text x="120" y="220" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#555">Scan nahi hoga — test ke liye hai</text></svg>`;
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

// --- DB: sessions table + active session -------------------------------------
function ensureSessionsTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'created',
    phone TEXT DEFAULT '',
    push_name TEXT DEFAULT '',
    is_mock INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`);
}

function saveSession(db, { id, name, status, phone, pushName, isMock }) {
  ensureSessionsTable(db);
  db.prepare(`INSERT INTO sessions (id, name, status, phone, push_name, is_mock)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, status=excluded.status,
    phone=excluded.phone, push_name=excluded.push_name, updated_at=datetime('now')`)
    .run(id, name, mapStatus(status), phone || '', pushName || '', isMock ? 1 : 0);
  return getSessionRow(db, id);
}
function getSessionRow(db, id) {
  ensureSessionsTable(db);
  return db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) || null;
}
function listSessionRows(db) {
  ensureSessionsTable(db);
  return db.prepare('SELECT * FROM sessions ORDER BY created_at DESC').all();
}
function updateSessionRow(db, id, { status, phone, pushName }) {
  ensureSessionsTable(db);
  const row = getSessionRow(db, id);
  if (!row) return null;
  db.prepare(`UPDATE sessions SET status = ?, phone = ?, push_name = ?,
    updated_at = datetime('now') WHERE id = ?`)
    .run(mapStatus(status || row.status), phone !== undefined ? phone : row.phone,
      pushName !== undefined ? pushName : row.push_name, id);
  return getSessionRow(db, id);
}
function deleteSessionRow(db, id) {
  ensureSessionsTable(db);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
}

function getActiveSessionId(db) {
  ensureSessionsTable(db);
  const row = db.prepare("SELECT value FROM settings WHERE key = 'active_session_id'").get();
  return (row && row.value) || '';
}
// DB active session wins; env OPENWA_SESSION_ID is the fallback.
function resolveSessionId(db, envSessionId) {
  return getActiveSessionId(db) || envSessionId || '';
}
function setActiveSession(db, id) {
  ensureSessionsTable(db);
  const row = getSessionRow(db, id);
  if (!row) return null;
  db.prepare(`INSERT INTO settings (key, value) VALUES ('active_session_id', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(id);
  config.openwaSessionId = id; // keep webhook/scheduler/sync using the same session
  return row;
}
function clearActiveSession(db) {
  ensureSessionsTable(db);
  db.prepare("DELETE FROM settings WHERE key = 'active_session_id'").run();
  config.openwaSessionId = ENV_SESSION_ID; // restore the env fallback
}
// On boot: a DB-stored active session overrides the env session id.
function initActiveSession(db) {
  const active = getActiveSessionId(db);
  if (active) config.openwaSessionId = active;
  return active || ENV_SESSION_ID;
}

// --- OpenWA orchestration (ow = openwa client, injectable for tests) --------
async function createSession(db, ow, { name, mock }) {
  const v = validateSessionName(name);
  if (!v.ok) return { ok: false, error: v.error };
  if (mock) {
    const id = `mock-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const session = saveSession(db, { id, name: v.name, status: 'qr_ready', isMock: true });
    return { ok: true, mock: true, session };
  }
  const r = await ow.createSession(v.name);
  if (!r.ok) {
    const msg = (r.data && (r.data.message || r.data.error)) || `OpenWA ${r.status}`;
    return { ok: false, error: String(msg), status: r.status };
  }
  const s = r.data || {};
  const session = saveSession(db, {
    id: s.id, name: s.name || v.name, status: s.status || 'created',
    phone: s.phone || '', pushName: s.pushName || '', isMock: false,
  });
  // A QR is only available after start — the service throws "not started" otherwise.
  const started = await ow.startSession(s.id);
  if (!started.ok) {
    return { ok: true, session, warning: `Session created but start failed (${started.status}). Open the session in the OpenWA dashboard and start it.` };
  }
  return { ok: true, session };
}

async function fetchQr(db, ow, id, mock) {
  const row = getSessionRow(db, id);
  if (mock || (row && row.is_mock)) {
    return { ok: true, mock: true, qrCode: mockQrDataUrl(id), qrText: null, status: row ? row.status : 'qr_ready', shape: 'mock-sample' };
  }
  if (!row && !ow) return { ok: false, error: 'Session not found' };
  const r = await ow.getQr(id);
  if (!r.ok) {
    const msg = (r.data && (r.data.message || r.data.error)) || `OpenWA ${r.status}`;
    return { ok: false, error: String(msg), status: r.status, qrCode: null, qrText: null, shape: 'none' };
  }
  const n = normalizeQrPayload(r.data);
  return { ok: true, ...n };
}

async function fetchStatus(db, ow, id, mock) {
  const row = getSessionRow(db, id);
  if (mock || (row && row.is_mock)) {
    return { ok: true, mock: true, session: row || null };
  }
  const r = await ow.getSession(id);
  if (!r.ok) {
    const msg = (r.data && (r.data.message || r.data.error)) || `OpenWA ${r.status}`;
    return { ok: false, error: String(msg), status: r.status };
  }
  const s = r.data || {};
  const updated = updateSessionRow(db, id, { status: s.status, phone: s.phone || '', pushName: s.pushName || '' })
    || saveSession(db, { id, name: s.name || '', status: s.status || 'unknown', phone: s.phone || '', pushName: s.pushName || '', isMock: false });
  if (isReadyStatus(mapStatus(s.status))) setActiveSession(db, id);
  return { ok: true, session: updated };
}

async function disconnectSession(db, ow, id, mock) {
  const row = getSessionRow(db, id);
  if (mock || (row && row.is_mock)) {
    if (row) updateSessionRow(db, id, { status: 'disconnected' });
    if (getActiveSessionId(db) === id) clearActiveSession(db);
    return { ok: true, mock: true, session: getSessionRow(db, id) };
  }
  const r = await ow.stopSession(id);
  if (!r.ok) {
    const msg = (r.data && (r.data.message || r.data.error)) || `OpenWA ${r.status}`;
    return { ok: false, error: String(msg), status: r.status };
  }
  updateSessionRow(db, id, { status: 'disconnected' });
  if (getActiveSessionId(db) === id) clearActiveSession(db);
  return { ok: true, session: getSessionRow(db, id) };
}

async function deleteSession(db, ow, id, mock) {
  const row = getSessionRow(db, id);
  if (!mock && !(row && row.is_mock)) {
    const r = await ow.deleteSession(id);
    if (!r.ok) {
      const msg = (r.data && (r.data.message || r.data.error)) || `OpenWA ${r.status}`;
      return { ok: false, error: String(msg), status: r.status };
    }
  }
  if (getActiveSessionId(db) === id) clearActiveSession(db);
  deleteSessionRow(db, id);
  return { ok: true, mock: Boolean(mock || (row && row.is_mock)) };
}

// Mock-only: flip a mock session to ready (used by the smoke test + the UI's
// mock "Simulate scan" button). Never touches OpenWA.
function mockSimulateReady(db, id) {
  const row = getSessionRow(db, id);
  if (!row || !row.is_mock) return { ok: false, error: 'Not a mock session' };
  const updated = updateSessionRow(db, id, { status: 'ready', phone: '+919876543210', pushName: 'Mock Number' });
  setActiveSession(db, id);
  return { ok: true, mock: true, session: updated };
}

module.exports = {
  validateSessionName, mapStatus, displayStatus, isReadyStatus, normalizeQrPayload,
  mockQrDataUrl, ensureSessionsTable, saveSession, getSessionRow, listSessionRows,
  updateSessionRow, deleteSessionRow, getActiveSessionId, resolveSessionId,
  setActiveSession, clearActiveSession, initActiveSession,
  createSession, fetchQr, fetchStatus, disconnectSession, deleteSession, mockSimulateReady,
};
