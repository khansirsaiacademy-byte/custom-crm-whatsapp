// Unit tests for QR pairing / session management. Run: npm test (node --test).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sessions = require('../src/sessions');
const dbmod = require('../src/db');

function tmpDb() {
  const f = path.join(os.tmpdir(), `crm-sess-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  return { db: dbmod.openDb(f), file: f };
}
function closeDb(t) { t.db.close(); fs.unlinkSync(t.file); }

test('session name validation: OpenWA rules (3-50 chars, letters/numbers/hyphens)', () => {
  assert.equal(sessions.validateSessionName('').ok, false);
  assert.equal(sessions.validateSessionName('ab').ok, false);
  assert.equal(sessions.validateSessionName('a'.repeat(51)).ok, false);
  assert.equal(sessions.validateSessionName('khan sir').ok, false); // space
  assert.equal(sessions.validateSessionName('khan_sir').ok, false); // underscore
  assert.equal(sessions.validateSessionName('khan-sir-main').ok, true);
  assert.equal(sessions.validateSessionName('  khan-sir-main  ').name, 'khan-sir-main'); // trimmed
});

test('status mapping: OpenWA statuses collapse to UI statuses', () => {
  assert.equal(sessions.mapStatus('qr_ready'), 'qr_ready');
  assert.equal(sessions.mapStatus('ready'), 'ready');
  assert.equal(sessions.mapStatus('created'), 'connecting');
  assert.equal(sessions.mapStatus('initializing'), 'connecting');
  assert.equal(sessions.mapStatus('authenticating'), 'connecting');
  assert.equal(sessions.mapStatus('disconnected'), 'disconnected');
  assert.equal(sessions.mapStatus('failed'), 'failed');
  assert.equal(sessions.mapStatus('action_required'), 'failed');
  assert.equal(sessions.mapStatus('weird'), 'unknown');
  assert.equal(sessions.isReadyStatus('ready'), true);
  assert.equal(sessions.isReadyStatus('qr_ready'), false);
  assert.match(sessions.displayStatus('qr_ready'), /scan karo/);
  assert.match(sessions.displayStatus('ready'), /Connected/);
});

test('QR payload handling: data URL, bare base64, SVG and raw text', () => {
  const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
  let n = sessions.normalizeQrPayload({ qrCode: dataUrl, status: 'qr_ready' });
  assert.equal(n.qrCode, dataUrl);
  assert.equal(n.shape, 'data-url');
  assert.equal(n.status, 'qr_ready');

  const bare = 'iVBORw0KGgo='.repeat(30); // >200 base64 chars
  n = sessions.normalizeQrPayload({ qrCode: bare, status: 'qr_ready' });
  assert.ok(n.qrCode.startsWith('data:image/png;base64,'));
  assert.equal(n.shape, 'base64');

  n = sessions.normalizeQrPayload({ qrCode: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', status: 'qr_ready' });
  assert.ok(n.qrCode.startsWith('data:image/svg+xml;base64,'));
  assert.equal(n.shape, 'svg');

  n = sessions.normalizeQrPayload({ qrCode: '2@abc123,short-qr-payload', status: 'qr_ready' });
  assert.equal(n.qrCode, null);
  assert.equal(n.qrText, '2@abc123,short-qr-payload');
  assert.equal(n.shape, 'text');

  n = sessions.normalizeQrPayload({ qrCode: '', status: 'created' });
  assert.equal(n.shape, 'none');
  assert.equal(n.qrCode, null);

  n = sessions.normalizeQrPayload(null);
  assert.equal(n.shape, 'none');
});

test('mock QR: labelled SAMPLE data URL, never a real QR', () => {
  const url = sessions.mockQrDataUrl('mock-abc');
  assert.ok(url.startsWith('data:image/svg+xml;base64,'));
  const svg = Buffer.from(url.split(',')[1], 'base64').toString('utf8');
  assert.match(svg, /SAMPLE QR/);
  assert.equal(sessions.mockQrDataUrl('mock-abc'), url); // deterministic per id
});

test('active session: DB beats env, env is the fallback', async () => {
  const t = tmpDb();
  assert.equal(sessions.resolveSessionId(t.db, 'env-session-id'), 'env-session-id');
  const row = sessions.saveSession(t.db, { id: 'db-session-1', name: 'khan-sir-main', status: 'ready', isMock: false });
  assert.equal(row.name, 'khan-sir-main');
  assert.equal(sessions.resolveSessionId(t.db, 'env-session-id'), 'env-session-id'); // saved but not active yet
  sessions.setActiveSession(t.db, 'db-session-1');
  assert.equal(sessions.resolveSessionId(t.db, 'env-session-id'), 'db-session-1');
  assert.equal(sessions.getActiveSessionId(t.db), 'db-session-1');
  sessions.clearActiveSession(t.db);
  assert.equal(sessions.resolveSessionId(t.db, 'env-session-id'), 'env-session-id');
  closeDb(t);
});

test('mock session lifecycle: create -> QR -> simulate ready -> disconnect clears active', async () => {
  const t = tmpDb();
  const bad = await sessions.createSession(t.db, null, { name: '', mock: true });
  assert.equal(bad.ok, false);
  const created = await sessions.createSession(t.db, null, { name: 'khan-sir-main', mock: true });
  assert.equal(created.ok, true);
  assert.equal(created.mock, true);
  assert.equal(created.session.status, 'qr_ready');
  assert.equal(created.session.is_mock, 1);

  const qr = await sessions.fetchQr(t.db, null, created.session.id, true);
  assert.equal(qr.ok, true);
  assert.ok(qr.qrCode.startsWith('data:image/svg+xml;base64,'));
  assert.equal(qr.shape, 'mock-sample');

  const notMock = sessions.mockSimulateReady(t.db, 'no-such-id');
  assert.equal(notMock.ok, false);

  const ready = sessions.mockSimulateReady(t.db, created.session.id);
  assert.equal(ready.ok, true);
  assert.equal(ready.session.status, 'ready');
  assert.equal(sessions.getActiveSessionId(t.db), created.session.id);
  assert.equal(sessions.resolveSessionId(t.db, ''), created.session.id);

  const disc = await sessions.disconnectSession(t.db, null, created.session.id, true);
  assert.equal(disc.ok, true);
  assert.equal(disc.session.status, 'disconnected');
  assert.equal(sessions.getActiveSessionId(t.db), ''); // active cleared on disconnect

  const del = await sessions.deleteSession(t.db, null, created.session.id, true);
  assert.equal(del.ok, true);
  assert.equal(sessions.getSessionRow(t.db, created.session.id), null);
  closeDb(t);
});

test('session rows: list + status update round-trips', () => {
  const t = tmpDb();
  sessions.saveSession(t.db, { id: 's1', name: 'a-one', status: 'created', isMock: false });
  sessions.saveSession(t.db, { id: 's2', name: 'b-two', status: 'ready', phone: '+919876543210', isMock: false });
  assert.equal(sessions.listSessionRows(t.db).length, 2);
  const upd = sessions.updateSessionRow(t.db, 's1', { status: 'qr_ready' });
  assert.equal(upd.status, 'qr_ready');
  assert.equal(sessions.updateSessionRow(t.db, 'missing', { status: 'ready' }), null);
  closeDb(t);
});
