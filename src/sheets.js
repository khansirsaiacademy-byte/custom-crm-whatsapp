// Optional Google Sheets logger via the Sheets API v4, service account.
// No googleapis dependency: a JWT is signed with node:crypto and exchanged for
// an access token. If SHEETS_ENABLED is false (default) every call is a no-op
// and the app runs fine without Sheets.
const fs = require('fs');
const crypto = require('crypto');
const config = require('./config');

function serviceAccount() {
  let raw = config.googleServiceAccountJson;
  if (!raw && config.googleServiceAccountFile) raw = fs.readFileSync(config.googleServiceAccountFile, 'utf8');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function accessToken() {
  const sa = serviceAccount();
  if (!sa || !sa.client_email || !sa.private_key) throw new Error('Google service account not configured');
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token', exp: now + 3600, iat: now,
  }));
  const signingInput = `${header}.${claim}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), sa.private_key);
  const jwt = `${signingInput}.${b64url(signature)}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  });
  if (!res.ok) throw new Error(`Google token ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).access_token;
}

async function appendRow(tab, values) {
  if (!config.sheetsEnabled) return { ok: false, skipped: true };
  if (!config.sheetsSpreadsheetId) throw new Error('SHEETS_SPREADSHEET_ID not set');
  const token = await accessToken();
  const range = `${tab}!A:Z`;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${config.sheetsSpreadsheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ range, values: [values] }),
  });
  if (!res.ok) throw new Error(`Sheets append ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return { ok: true };
}

// Tabs and columns match PHASE1_PLAN.md §6 (Leads / Messages / STOP List / Scheduled).
const sheets = {
  enabled: () => config.sheetsEnabled,
  logMessage: (row) => appendRow('Messages', [
    row.messageKey || '', row.receivedIst || '', row.phone || '', row.name || '',
    'incoming', 'text', row.body || '', row.aiReply || '', row.replySent || '',
    row.replyMessageId || '', row.error || '',
  ]),
  logLead: (lead) => appendRow('Leads', [
    '', lead.created_at || '', lead.phone, lead.name || '', 'WhatsApp OpenWA', '',
    lead.stage, lead.tags || '', lead.last_message || '', lead.last_message_at || '',
    String(lead.ai_replies || 0), lead.handover ? 'yes' : 'no', '', '',
  ]),
  logOptout: (row) => appendRow('STOP List', [
    row.phone, row.name || '', row.optedOutAt || '', row.source || '', row.status || 'active', row.removedAt || '',
  ]),
};

module.exports = sheets;
