// Scheduled-message loop. Runs every 30 seconds, sends rows whose
// send_at_ist (IST) has passed. Every send is STOP-checked and counted
// against the daily cap. A row is only ever sent once (status flips first).
const config = require('./config');
const dbmod = require('./db');
const { manualSend } = require('./webhook');

function dueRows(db) {
  const nowIst = dbmod.istNow();
  return db.prepare(`SELECT * FROM scheduled WHERE status = 'pending' AND send_at_ist <= ? ORDER BY send_at_ist ASC LIMIT 10`)
    .all(nowIst);
}

async function runOnce(db) {
  const rows = dueRows(db);
  const results = [];
  for (const row of rows) {
    // Flip first so a crash/retry cannot double-send.
    db.prepare("UPDATE scheduled SET status = 'sending' WHERE id = ? AND status = 'pending'").run(row.id);
    const sent = await manualSend(db, { phone: row.phone, text: row.message });
    if (sent.ok) {
      db.prepare("UPDATE scheduled SET status='sent', sent_at=?, openwa_message_id=? WHERE id = ?")
        .run(dbmod.istNow(), sent.messageId || '', row.id);
      results.push({ id: row.id, status: 'sent' });
    } else if (sent.error && sent.error.includes('opted out')) {
      db.prepare("UPDATE scheduled SET status='skipped-optout', error=? WHERE id = ?").run(sent.error, row.id);
      results.push({ id: row.id, status: 'skipped-optout' });
    } else if (sent.error && sent.error.includes('cap')) {
      db.prepare("UPDATE scheduled SET status='skipped-cap', error=? WHERE id = ?").run(sent.error, row.id);
      results.push({ id: row.id, status: 'skipped-cap' });
    } else {
      db.prepare("UPDATE scheduled SET status='failed', error=? WHERE id = ?").run(sent.error || 'send failed', row.id);
      results.push({ id: row.id, status: 'failed', error: sent.error });
    }
  }
  return results;
}

function startScheduler(db) {
  const timer = setInterval(() => {
    runOnce(db).catch((e) => console.error('[scheduler]', e.message));
  }, 30_000);
  timer.unref();
  return timer;
}

module.exports = { dueRows, runOnce, startScheduler };
