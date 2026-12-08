# Khan Sir's AI Academy — WhatsApp CRM (standalone)

**Status: WORKSPACE-ONLY. Not live, not deployed, not tested against the real
OpenWA. Test locally first; publish only after the user explicitly approves.**

A coding-based CRM layer on top of the user's branded OpenWA gateway
(https://whatsappsrm.khansirai.cloud, v0.23.1). Same features as the RS WhatsApp
video the user asked for (one inbox, leads pipeline, AI auto-reply, Google
Sheets logger, scheduled messages, opt-out, dashboard/reports) — rebuilt as
our own code. HyperLevel, Evolution, live OpenWA, live n8n and the parked
Phase 1 n8n scaffold (`../phase-1/`) are **not touched** by this app.

## Stack

- **Node.js ≥ 22.5 + Express** — one server serves the API + the UI.
- **SQLite** via Node's built-in `node:sqlite` (no native module, no external DB).
  Data file: `./data/crm.db` (created on first run).
- **Plain HTML/CSS/JS frontend** — no build step, no framework.
- **Groq free tier** (`llama-3.3-70b-versatile`) for AI replies — check at setup
  that the model is still on Groq's free tier; if it moved, set `GROQ_MODEL`
  to a current free Groq model. No paid model anywhere.
- **Google Sheets (optional)** via the Sheets API v4 with a service account
  (JWT signed with `node:crypto` — no `googleapis` dependency).
- **Docker** — `Dockerfile` + `docker-compose.yml` for Coolify later.

## Features (Phase 1)

1. **One inbox** — chats + message history from OpenWA (`GET /sessions/:id/chats`,
   `GET /sessions/:id/messages`), reply from the UI.
2. **Leads pipeline** — leads auto-created from incoming chats; drag-and-drop
   stages New → Contacted → Interested → Admitted / Not interested; tags per lead.
3. **AI auto-reply** — webhook `POST /webhooks/openwa` → gates in this order:
   dedup (`idempotencyKey`) → validity (1:1 text only) → STOP/START → working
   hours (09:00–22:00 IST) → handover keywords → Groq free model → reply via
   OpenWA `send-text`. On any Groq error: **no reply is sent** (fail open).
   Replies are short, in the customer's language (Hinglish/English), and use
   only the approved course facts (see below). HMAC signature is verified when
   `OPENWA_WEBHOOK_SECRET` is set.
4. **Google Sheets logger (optional)** — Messages / Leads / STOP List tabs,
   same schema as `../phase-1/PHASE1_PLAN.md` §6. Off by default; app runs
   fine without it.
5. **Scheduled messages** — create a send for an IST time; a loop every 30 s
   sends due rows, with STOP check + 50/day cap. A row is only ever sent once.
6. **Opt-out** — STOP/START handling; STOP list in SQLite, checked before
   **every** auto, scheduled and manual send. UI shows opt-outs.
7. **Dashboard + Reports** — messages today, leads by stage, AI replies,
   pending scheduled, opted-out; daily report table.
8. **Settings page** — shows env config (keys masked/absent), OpenWA
   connection test, chat sync, sample-data seeding.
9. **WhatsApp Connect (in-app QR pairing)** — create a session, show its QR
   in the CRM itself, poll status until `ready`; the ready session becomes
   the active session (stored in SQLite — `OPENWA_SESSION_ID` env is now
   only a fallback). No need to open the OpenWA dashboard to pair. Mock mode
   has a labelled SAMPLE QR + a "Simulate scan" button; nothing is sent.

### Approved course facts (the AI may use only these)

AI Digital Marketing programme, 6 months (3 months course + 3 months
internship; never say whether the internship is paid/unpaid), digital
marketing free, actual fees ₹80,000, free 2-day workshop, 70% scholarship to
₹24,000 **only** for students who join the free workshop and take admission
after the exam (always state the condition with the ₹24,000 figure). Website
https://khansirai.cloud/. Never state batch/workshop dates, certificate, job
guarantee or admission confirmation — say the team will confirm. Never ask
for OTP/password/bank details. Never say salaam.

## Run locally

```bash
cd rs-crm-app
cp .env.example .env        # fill in your keys — never commit .env
npm install
npm test                    # 11 unit tests (gates, dedup, STOP, stages, caps)
npm start                   # http://localhost:3000
```

Mock mode (no OpenWA, no number needed):

```bash
MOCK_MODE=true PORT=3000 npm start
# Then in the UI: Settings → "Seed sample data (mock)", and use the Inbox.
# In mock mode nothing is sent to WhatsApp; the UI shows "MOCK MODE — SAMPLE DATA".
```

Live mode: fill `.env` (`OPENWA_BASE_URL`, `OPENWA_API_KEY`,
`GROQ_API_KEY`, `OPENWA_WEBHOOK_SECRET`), restart — `OPENWA_SESSION_ID` is
optional now: pair inside the CRM (WhatsApp Connect) and the ready session is
stored in SQLite and used automatically; the env value is only a fallback.
Then in the OpenWA dashboard (Sessions → Webhooks on your session) register:

- URL: `https://<your-crm-host>/webhooks/openwa`
- Events: `["message.received"]`, secret ≥ 16 chars (same as
  `OPENWA_WEBHOOK_SECRET`), retryCount 3.

## Test results (recorded 2026-12-09)

- `npm test`: **18/18 pass** — the original 11 unit tests (STOP gate, START,
  working-hours incl. overnight ranges, handover keywords, validity gate,
  4096-char cap, language detection, dedup, opt-out on/off, stage transitions,
  phone normalisation) + 7 session tests (name validation, status mapping, QR
  payload shapes, mock QR, DB-beats-env active session, mock
  create→QR→ready→disconnect→delete lifecycle, session rows).
- QR smoke test (mock mode, port 3102, 2026-12-09 ~03:28 IST): health OK;
  create session `khan-sir-main` → `qr_ready`; bad name (`ab`) rejected;
  QR returned as a labelled SAMPLE data URL; simulate-ready → `ready` and
  `/api/config` showed it as the active session; frontend `/` returned 200
  with the "WhatsApp Connect" nav; disconnect cleared the active session;
  delete removed it; sessions list empty afterwards; server stopped, port free.
- Smoke test (mock mode, port 3101, 2026-12-09 ~03:17 IST): server started,
  `/api/health` OK, seeded 3 sample leads, simulated inbound "fees kya hai?"
  → correctly answered with the **after-hours** message (03:17 IST is outside
  09:00–22:00), simulated "STOP" → opted out, manual send to the opted-out
  number correctly **blocked**, scheduled send created, stage change to
  "admitted" worked, frontend + logo returned HTTP 200. Server stopped after.
- **Not tested yet:** live OpenWA (no session paired), Groq call (no key in
  this workspace — by design), Google Sheets (optional, not configured).
  Live QR pairing is also untested — see `TEST_PLAN.md` §E.
  See `TEST_PLAN.md`.

## Publish later (only after the user tests + approves)

1. User tests locally (see `TEST_PLAN.md`) and says "publish".
2. Get a free Groq key, set it in Coolify env (never in chat/code).
3. Pair a **spare** WhatsApp number in the CRM itself (WhatsApp Connect →
   create session `khan-sir-main` → scan QR; never the main number) — the
   ready session becomes the active one automatically. No need to open the
   OpenWA dashboard to pair.
4. In Coolify: new service from this repo/folder (or `docker-compose.yml`),
   set the env vars from `.env.example`, persistent volume for `/app/data`
   (the SQLite file), domain e.g. `crm-app.khansirai.cloud`, HTTPS on.
5. Register the webhook in OpenWA pointing at the live host
   (`/webhooks/openwa`), then run `TEST_PLAN.md` live tests 1–5.
6. Rollback: stop the Coolify service; OpenWA, HyperLevel and Evolution are
   untouched, so nothing else is affected.

## Ban-risk warning

OpenWA is unofficial WhatsApp Web automation. Spare number only, message only
people who expect your messages, honour STOP, no bulk/cold sends, 50/day cap,
warm up a new number with normal 1:1 chats first. No ban-free delivery is
promised. This app never sends bulk campaigns — scheduled sends are
one-to-one, STOP-checked, capped.

## Files

```
server.js            entry point (API + static UI)
src/config.js        env config (+ tiny .env loader)
src/db.js            SQLite schema + leads/optouts/dedup/stats
src/gates.js         pure gates: STOP/START, hours, validity, handover, language, 4096 cap
src/openwa.js        OpenWA REST client (verified endpoints only)
src/ai.js            Groq free-tier call + approved system prompt
src/sheets.js        optional Google Sheets logger (service account, no extra dep)
src/webhook.js       incoming-webhook pipeline (one responder, one gate)
src/sessions.js      in-app QR pairing: create/list/QR/status/disconnect/delete,
                     active session in SQLite (DB beats env OPENWA_SESSION_ID)
src/scheduler.js     scheduled-send loop (30 s, STOP + cap)
public/              index.html, style.css, app.js, logo.jpg
tests/gates.test.js  11 unit tests
tests/sessions.test.js  7 session/QR tests
Dockerfile, docker-compose.yml, .env.example, README.md, TEST_PLAN.md
```
