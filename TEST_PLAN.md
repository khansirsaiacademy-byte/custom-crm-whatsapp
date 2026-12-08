# TEST_PLAN — Khan Sir's AI Academy WhatsApp CRM (rs-crm-app)

**Status: workspace-only. Nothing here is live or deployed.**

## A. Tests already run (2026-12-09, recorded)

| # | Test | Result |
|---|------|--------|
| A1 | `npm install` (Node v24.22.1, npm 10.9.4) | ✅ 18 packages, no errors |
| A2 | `npm test` — 11 unit tests (STOP, START, working hours, handover, validity, 4096 cap, language, dedup, opt-out, stage transitions, phone normalisation) | ✅ **11/11 pass** (one fix: language heuristic narrowed — see README) |
| A3 | Smoke test, mock mode, port 3101 | ✅ `/api/health` OK; seed 3 sample leads; simulated inbound "fees kya hai?" at 03:17 IST → after-hours reply (correct — outside 09:00–22:00); simulated "STOP" → opted out; manual send to opted-out number **blocked**; scheduled send created; stage → "admitted"; frontend + logo HTTP 200; server stopped afterwards |

## B. How the user tests locally (no paired number needed)

```bash
cd rs-crm-app
npm install
npm test          # expect 11/11 pass
MOCK_MODE=true npm start
# Open http://localhost:3000 — banner must say "MOCK MODE — SAMPLE DATA"
```

1. **Dashboard** — stats show 0s at first.
2. **Settings → "Seed sample data (mock)"** — 3 sample leads appear (Aarav,
   Priya, Rohit). Dashboard counts update.
3. **Inbox** — click a chat, send a manual reply. It is recorded locally;
   nothing leaves the machine (mock mode).
4. **Pipeline** — drag Priya's card from Interested to Admitted. Refresh —
   the stage must stick.
5. **Simulated AI reply (working hours only)** — between 09:00–22:00 IST,
   run: `curl -X POST localhost:3000/api/simulate/webhook -H 'Content-Type: application/json' -d '{"text":"fees kya hai?","name":"Test"}'`
   With no Groq key set the result is `action: "failed"` and **no reply is
   sent** (fail open — correct). With a free Groq key in `.env` (`GROQ_API_KEY`)
   and `MOCK_MODE=true`, the reply is generated but still only recorded, not
   sent to WhatsApp.
6. **STOP** — simulate a STOP message, then try a manual send to that number:
   it must be blocked with "Number has opted out (STOP)".
7. **Scheduled** — schedule a message 2 minutes ahead for a sample number;
   within ~30 s after the time it must flip to `sent` (mock) — or
   `skipped-optout` if the number opted out.
8. **Opt-outs page** — the STOP number is listed; "Remove (START)" clears it.

Expected: every step above works with zero external services. If any step
fails, note the exact error and send it back — do not deploy.

## C. Live test (only after a spare number is paired + user approves publish)

Prerequisites: free Groq key in env, OpenWA session `ready` (spare number,
QR scan in the CRM's WhatsApp Connect page), webhook registered in OpenWA pointing at
the live CRM host (`/webhooks/openwa`), `MOCK_MODE=false`.

1. **Raw payload** — send "hi" from a test phone; check the CRM inbox shows
   the message and a lead was created (stage `new`).
2. **AI reply** — send "fees kya hai?" in working hours; expect one short
   Hinglish reply with the ₹24,000 scholarship **condition** stated. Exactly
   one reply — never two.
3. **After hours** — send a message at night; expect the single after-hours
   message, no AI call.
4. **STOP** — reply "STOP"; expect the unsubscribe confirmation, then send a
   scheduled message to that number — it must be skipped, never delivered.
5. **Scheduled** — schedule a message 5 minutes ahead to an opted-in test
   number; it must arrive once, on time.
6. **Pipeline** — drag the test lead to "Admitted" in the UI; refresh — it
   must stay "Admitted".

## E. QR pairing tests (in-app WhatsApp Connect)

### E1. Already run (2026-12-09, recorded)

| # | Test | Result |
|---|------|--------|
| E1 | `npm test` — 18/18 pass (11 gates + 7 session tests) | ✅ |
| E2 | Mock smoke test, port 3102 | ✅ create `khan-sir-main` → `qr_ready`; bad name rejected; SAMPLE QR data URL; simulate-ready → `ready` + active session in `/api/config`; frontend 200 with "WhatsApp Connect"; disconnect cleared active; delete removed it; server stopped, port free |

### E2. Mock test (user, no number needed)

```bash
MOCK_MODE=true npm start
# Open http://localhost:3000 → WhatsApp Connect
```

1. Create session `khan-sir-main` — a SAMPLE QR appears (labelled mock, not scannable).
2. Click "Simulate scan (mock only)" — status must flip to "Connected ✅" and the "next steps" box appears.
3. Disconnect — status "Disconnected", active session cleared. Delete — row gone.

### E3. Live test (only after redeploy + user scans with a SPARE number)

1. WhatsApp Connect → create session `khan-sir-main` → QR appears (real data URL from OpenWA).
2. Spare number: WhatsApp → Settings → Linked Devices → Link a Device → scan the QR.
3. Status must flip to "Connected ✅" within ~1 minute; the session row shows the paired phone number and "✅ Active".
4. `/api/config` must show that session id as `sessionId`/`activeSessionId`.
5. Send "hi" from a test phone — the message must appear in the Inbox (webhook registered) and a lead created.
6. If the QR never appears: check the QR box message — "QR abhi ready nahi hai" means OpenWA is still starting the session; wait 30 s and press "Refresh QR". If it says the session is already authenticated, the number is already paired — check the session list instead.

## F. Known gaps / not tested

- Live OpenWA endpoints are from the verified Phase 1 plan (source-checked),
  but no live call has been made from this app yet — test C1 catches any
  mismatch (chat list shape, message history shape).
- Groq model `llama-3.3-70b-versatile` must be re-checked at deploy time;
  Groq retires models — swap `GROQ_MODEL` for a current free model if needed.
- Google Sheets logger is untested (no service account configured); test it
  only after the core live tests pass.
- No auth on the app itself — run behind Coolify basic-auth or a private
  network; do not expose port 3000 publicly without it.
- Voice notes are not handled (text only, same as Phase 1 scope).
