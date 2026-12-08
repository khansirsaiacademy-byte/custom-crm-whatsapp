// Config: everything env-driven. No secrets are ever hard-coded.
// A tiny .env loader (no dependency): reads .env if present, does not override
// real environment variables.
const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

function env(name, def) {
  const v = process.env[name];
  return v === undefined || v === '' ? def : v;
}
function envInt(name, def) {
  const n = parseInt(env(name, String(def)), 10);
  return Number.isFinite(n) ? n : def;
}
function envBool(name, def) {
  const v = env(name, String(def)).toLowerCase();
  return v === 'true' || v === '1' || v === 'yes';
}

const config = {
  port: envInt('PORT', 3000),
  dbPath: env('DB_PATH', './data/crm.db'),
  openwaBaseUrl: env('OPENWA_BASE_URL', 'https://whatsappsrm.khansirai.cloud').replace(/\/$/, ''),
  openwaApiKey: env('OPENWA_API_KEY', ''),
  openwaSessionId: env('OPENWA_SESSION_ID', ''),
  openwaWebhookSecret: env('OPENWA_WEBHOOK_SECRET', ''),
  groqApiKey: env('GROQ_API_KEY', ''),
  groqModel: env('GROQ_MODEL', 'llama-3.3-70b-versatile'),
  aiEnabled: envBool('AI_ENABLED', true),
  workStartHour: envInt('WORK_START_HOUR', 9),
  workEndHour: envInt('WORK_END_HOUR', 22),
  mockMode: envBool('MOCK_MODE', false),
  dailySendCap: envInt('DAILY_SEND_CAP', 50),
  sheetsEnabled: envBool('SHEETS_ENABLED', false),
  sheetsSpreadsheetId: env('SHEETS_SPREADSHEET_ID', ''),
  googleServiceAccountJson: env('GOOGLE_SERVICE_ACCOUNT_JSON', ''),
  googleServiceAccountFile: env('GOOGLE_SERVICE_ACCOUNT_FILE', ''),
};

module.exports = config;
