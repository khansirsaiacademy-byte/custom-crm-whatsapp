// Minimal OpenWA REST client. Endpoints verified from the branded OpenWA source
// (see PHASE1_PLAN.md §1). Base URL: <OPENWA_BASE_URL>/api, auth X-API-Key.
// All methods return { ok, status, data } and never throw on HTTP errors.
const config = require('./config');

function apiBase() { return `${config.openwaBaseUrl}/api`; }
function headers() { return { 'Content-Type': 'application/json', 'X-API-Key': config.openwaApiKey }; }

async function request(method, path, body) {
  const url = apiBase() + path;
  const res = await fetch(url, {
    method,
    headers: headers(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: res.ok, status: res.status, data };
}

const openwa = {
  configured() { return Boolean(config.openwaApiKey && config.openwaSessionId); },
  health: () => fetch(`${config.openwaBaseUrl}/api/health`).then(async (r) => ({ ok: r.ok, status: r.status, data: await r.json().catch(() => null) })).catch((e) => ({ ok: false, status: 0, data: String(e) })),
  listSessions: () => request('GET', '/sessions'),
  createSession: (name) => request('POST', '/sessions', { name }),
  getSession: (id) => request('GET', `/sessions/${id}`),
  deleteSession: (id) => request('DELETE', `/sessions/${id}`),
  getQr: (id) => request('GET', `/sessions/${id}/qr`),
  startSession: (id) => request('POST', `/sessions/${id}/start`),
  stopSession: (id) => request('POST', `/sessions/${id}/stop`),
  logoutSession: (id) => request('POST', `/sessions/${id}/logout`),
  listChats: (id) => request('GET', `/sessions/${id}/chats`),
  getMessages: (id, chatId, limit = 50) =>
    request('GET', `/sessions/${id}/messages?chatId=${encodeURIComponent(chatId)}&limit=${limit}`),
  checkNumber: (id, number) => request('GET', `/sessions/${id}/contacts/check/${encodeURIComponent(number)}`),
  sendText: (id, chatId, text) =>
    request('POST', `/sessions/${id}/messages/send-text`, { chatId, text }),
  createWebhook: (id, url, secret, events = ['message.received']) =>
    request('POST', `/sessions/${id}/webhooks`, { url, events, secret, retryCount: 3 }),
  listWebhooks: (id) => request('GET', `/sessions/${id}/webhooks`),
};

module.exports = openwa;
