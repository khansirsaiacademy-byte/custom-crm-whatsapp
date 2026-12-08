// Unit tests for the CRM gates + DB rules. Run: npm test (node --test).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gates = require('../src/gates');
const dbmod = require('../src/db');

function tmpDb() {
  const f = path.join(os.tmpdir(), `crm-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  return { db: dbmod.openDb(f), file: f };
}

test('STOP gate: STOP / unsubscribe / band karo block the send', () => {
  assert.equal(gates.isStopMessage('STOP'), true);
  assert.equal(gates.isStopMessage('stop'), true);
  assert.equal(gates.isStopMessage('Unsubscribe'), true);
  assert.equal(gates.isStopMessage('band karo'), true);
  assert.equal(gates.isStopMessage('fees kya hai?'), false);
  assert.equal(gates.isStopMessage('please stop sending offers'), false); // must be the whole message
});

test('START re-subscribes', () => {
  assert.equal(gates.isStartMessage('START'), true);
  assert.equal(gates.isStartMessage('start'), true);
  assert.equal(gates.isStartMessage('fees kya hai?'), false);
});

test('working-hours gate: 09:00–22:00 IST, overnight ranges supported', () => {
  assert.equal(gates.isWorkingHours(9, 9, 22), true);
  assert.equal(gates.isWorkingHours(21, 9, 22), true);
  assert.equal(gates.isWorkingHours(22, 9, 22), false);
  assert.equal(gates.isWorkingHours(3, 9, 22), false);
  assert.equal(gates.isWorkingHours(23, 22, 6), true); // overnight
  assert.equal(gates.isWorkingHours(12, 22, 6), false);
});

test('handover keywords route to a human', () => {
  assert.equal(gates.isHandoverRequest('mujhe human se baat karni hai'), true);
  assert.equal(gates.isHandoverRequest('call me please'), true);
  assert.equal(gates.isHandoverRequest('refund chahiye'), true);
  assert.equal(gates.isHandoverRequest('fees kya hai?'), false);
});

test('validity gate: only 1:1 text messages pass', () => {
  const base = { event: 'message.received', data: { chatId: '919876543210@c.us', body: 'hi', type: 'text' } };
  assert.equal(gates.isValidIncoming(base), true);
  assert.equal(gates.isValidIncoming({ ...base, data: { ...base.data, chatId: '123@g.us' } }), false); // group
  assert.equal(gates.isValidIncoming({ ...base, data: { ...base.data, chatId: 'status@broadcast' } }), false);
  assert.equal(gates.isValidIncoming({ ...base, data: { ...base.data, body: '' } }), false);
  assert.equal(gates.isValidIncoming({ ...base, data: { ...base.data, type: 'image' } }), false);
  assert.equal(gates.isValidIncoming({ ...base, event: 'message.sent' }), false);
  assert.equal(gates.isValidIncoming({ ...base, data: { ...base.data, fromMe: true } }), false);
});

test('message length cap: OpenWA 4096 chars', () => {
  assert.equal(gates.truncateText('x'.repeat(5000)).length, 4096);
  assert.equal(gates.truncateText('short'), 'short');
  assert.equal(gates.MAX_TEXT, 4096);
});

test('language detection: Hinglish vs English', () => {
  assert.equal(gates.detectLanguage('fees kya hai?'), 'hinglish');
  assert.equal(gates.detectLanguage('मुझे course join karna hai'), 'hinglish');
  assert.equal(gates.detectLanguage('What is the course fee?'), 'english');
});

test('dedup: the same idempotency key is processed only once', () => {
  const { db, file } = tmpDb();
  assert.equal(dbmod.alreadyProcessed(db, 'key-1'), false);
  dbmod.markProcessed(db, 'key-1');
  assert.equal(dbmod.alreadyProcessed(db, 'key-1'), true);
  assert.equal(dbmod.alreadyProcessed(db, 'key-2'), false);
  db.close(); fs.unlinkSync(file);
});

test('opt-out gate: opted-out numbers are blocked, START re-enables', () => {
  const { db, file } = tmpDb();
  const phone = '+919876543210';
  assert.equal(dbmod.isOptedOut(db, phone), false);
  dbmod.optOut(db, phone, 'Aarav', 'STOP keyword');
  assert.equal(dbmod.isOptedOut(db, phone), true);
  dbmod.optIn(db, phone);
  assert.equal(dbmod.isOptedOut(db, phone), false);
  db.close(); fs.unlinkSync(file);
});

test('stage transitions: valid stages only, unknown lead rejected', () => {
  const { db, file } = tmpDb();
  const lead = dbmod.upsertLead(db, { phone: '919876543210', name: 'Aarav', lastMessage: 'hi' });
  assert.equal(lead.stage, 'new');
  assert.equal(dbmod.setLeadStage(db, '919876543210', 'interested').stage, 'interested');
  assert.throws(() => dbmod.setLeadStage(db, '919876543210', 'bogus'), /Invalid stage/);
  assert.throws(() => dbmod.setLeadStage(db, '910000000000', 'new'), /Lead not found/);
  db.close(); fs.unlinkSync(file);
});

test('phone normalisation: 10-digit, 91-prefixed, +91 and @c.us all match', () => {
  assert.equal(dbmod.normalizePhone('9876543210'), '+919876543210');
  assert.equal(dbmod.normalizePhone('919876543210'), '+919876543210');
  assert.equal(dbmod.normalizePhone('+919876543210'), '+919876543210');
  assert.equal(dbmod.normalizePhone('919876543210@c.us'), '+919876543210');
  assert.equal(dbmod.chatIdFor('919876543210'), '919876543210@c.us');
});
