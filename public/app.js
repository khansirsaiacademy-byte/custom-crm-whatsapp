// Khan Sir's AI Academy CRM — vanilla JS frontend.
const $ = (s) => document.querySelector(s);
const api = {
  get: (p) => fetch(p).then((r) => r.json()),
  post: (p, body) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json()),
};
const STAGES = ['new', 'contacted', 'interested', 'admitted', 'not-interested'];
let currentChat = null;

document.querySelectorAll('nav button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach((x) => x.classList.remove('active'));
    document.querySelectorAll('.page').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    $('#page-' + b.dataset.page).classList.add('active');
    loadPage(b.dataset.page);
  });
});

async function loadPage(page) {
  if (page === 'dashboard') loadDashboard();
  if (page === 'inbox') loadChats();
  if (page === 'pipeline') loadPipeline();
  if (page === 'scheduled') loadScheduled();
  if (page === 'optouts') loadOptouts();
  if (page === 'reports') loadReports();
  if (page === 'settings') loadSettings();
}

async function loadConfig() {
  const c = await api.get('/api/config');
  const badge = $('#modeBadge');
  badge.textContent = c.mockMode ? 'MOCK MODE — SAMPLE DATA' : 'LIVE MODE';
  badge.classList.toggle('mock', c.mockMode);
  return c;
}

async function loadDashboard() {
  const s = await api.get('/api/stats');
  $('#stats').innerHTML = `
    <div class="card"><b>${s.messagesToday}</b><span>Messages today</span></div>
    <div class="card"><b>${s.totalLeads}</b><span>Total leads</span></div>
    <div class="card"><b>${s.aiReplies}</b><span>AI replies</span></div>
    <div class="card"><b>${s.pendingScheduled}</b><span>Scheduled pending</span></div>
    <div class="card"><b>${s.optedOut}</b><span>Opted out</span></div>
    <div class="card"><b>${s.leadsByStage.new || 0}</b><span>New leads</span></div>`;
}

async function loadChats() {
  const chats = await api.get('/api/chats');
  $('#chatList').innerHTML = chats.length ? chats.map((c) => `
    <div class="chat-item" data-chat="${c.chat_id}" data-phone="${c.phone}">
      <b>${c.name || c.phone}</b> ${c.unread ? `<span>(${c.unread})</span>` : ''}
      <small>${c.last_message || ''}</small>
    </div>`).join('') : '<p class="hint">No chats yet. Seed sample data in Settings, or sync from OpenWA.</p>';
  document.querySelectorAll('.chat-item').forEach((el) => el.addEventListener('click', () => openChat(el.dataset.chat, el.dataset.phone)));
}

async function openChat(chatId, phone) {
  currentChat = { chatId, phone };
  document.querySelectorAll('.chat-item').forEach((x) => x.classList.toggle('active', x.dataset.chat === chatId));
  $('#chatHeader').textContent = phone;
  const msgs = await api.get('/api/chats/' + encodeURIComponent(chatId) + '/messages');
  $('#chatMessages').innerHTML = msgs.map((m) => `
    <div class="msg ${m.direction}">${escapeHtml(m.body)}${m.ai_reply ? `<small>AI reply: ${escapeHtml(m.ai_reply)}</small>` : ''}<small>${m.created_at} · ${m.reply_sent || ''}</small></div>`).join('');
  await api.post('/api/chats/' + encodeURIComponent(chatId) + '/read');
}

$('#sendReply').addEventListener('click', async () => {
  const text = $('#replyText').value.trim();
  if (!text || !currentChat) return;
  const r = await api.post('/api/chats/' + currentChat.phone + '/send', { text });
  if (!r.ok) { alert('Send failed: ' + (r.error || 'unknown')); return; }
  $('#replyText').value = '';
  openChat(currentChat.chatId, currentChat.phone);
});

async function loadPipeline() {
  const leads = await api.get('/api/leads');
  $('#pipeline').innerHTML = STAGES.map((stage) => `
    <div class="column" data-stage="${stage}" ondragover="event.preventDefault()">
      <h3>${stage.toUpperCase()} (${leads.filter((l) => l.stage === stage).length})</h3>
      ${leads.filter((l) => l.stage === stage).map((l) => `
        <div class="lead-card" draggable="true" data-phone="${l.phone}">
          <b>${escapeHtml(l.name || l.phone)}</b>
          <small>${escapeHtml(l.phone)}</small>
          <small>${escapeHtml(l.last_message || '')}</small>
          <small>Tags: ${escapeHtml(l.tags || '')} · AI replies: ${l.ai_replies}</small>
        </div>`).join('')}
    </div>`).join('');
  document.querySelectorAll('.lead-card').forEach((card) => {
    card.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/phone', card.dataset.phone));
    card.addEventListener('click', async () => {
      const tags = prompt('Tags (comma separated):', card.querySelector('small:nth-child(3)')?.textContent.replace('Tags: ', '').split(' · ')[0] || '');
      if (tags !== null) { await api.post('/api/leads/' + card.dataset.phone + '/tags', { tags }); loadPipeline(); }
    });
  });
  document.querySelectorAll('.column').forEach((col) => {
    col.addEventListener('drop', async (e) => {
      e.preventDefault();
      const phone = e.dataTransfer.getData('text/phone');
      await api.post('/api/leads/' + phone + '/stage', { stage: col.dataset.stage });
      loadPipeline();
    });
  });
}

async function loadScheduled() {
  const rows = await api.get('/api/scheduled');
  document.querySelector('#schedTable tbody').innerHTML = rows.map((r) => `
    <tr><td>${r.phone}</td><td>${escapeHtml(r.message)}</td><td>${r.send_at_ist}</td><td>${r.status}${r.error ? ' — ' + escapeHtml(r.error) : ''}</td>
    <td>${r.status === 'pending' ? `<button data-cancel="${r.id}">Cancel</button>` : ''}</td></tr>`).join('');
  document.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', async () => {
    await api.post('/api/scheduled/' + b.dataset.cancel + '/cancel'); loadScheduled();
  }));
}
$('#schedForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const r = await api.post('/api/scheduled', { phone: f.get('phone'), name: f.get('name'), message: f.get('message'), sendAtIst: f.get('sendAtIst') });
  if (r.error) alert(r.error); else { e.target.reset(); loadScheduled(); }
});

async function loadOptouts() {
  const rows = await api.get('/api/optouts');
  document.querySelector('#optoutTable tbody').innerHTML = rows.map((r) => `
    <tr><td>${r.phone}</td><td>${escapeHtml(r.name || '')}</td><td>${r.status}</td><td>${escapeHtml(r.source || '')}</td><td>${r.opted_out_at}</td>
    <td>${r.status === 'active' ? `<button data-unsub="${r.phone}">Remove (START)</button>` : ''}</td></tr>`).join('');
  document.querySelectorAll('[data-unsub]').forEach((b) => b.addEventListener('click', async () => {
    await api.post('/api/optouts/' + b.dataset.unsub + '/remove'); loadOptouts();
  }));
}
$('#optoutForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  await api.post('/api/optouts', { phone: f.get('phone'), name: f.get('name') });
  e.target.reset(); loadOptouts();
});

async function loadReports() {
  const rows = await api.get('/api/reports/daily');
  document.querySelector('#reportTable tbody').innerHTML = rows.map((r) =>
    `<tr><td>${r.day}</td><td>${r.messages}</td><td>${r.ai_replies}</td></tr>`).join('') || '<tr><td colspan="3">No data yet.</td></tr>';
}

async function loadSettings() {
  const c = await api.get('/api/config');
  $('#settingsBox').innerHTML = `
    <div class="card"><b>${c.openwaConfigured ? 'Yes' : 'No'}</b><span>OpenWA configured</span></div>
    <div class="card"><b>${c.aiEnabled ? 'On' : 'Off'}</b><span>AI auto-reply (${escapeHtml(c.groqModel)})</span></div>
    <div class="card"><b>${c.workStartHour}:00–${c.workEndHour}:00</b><span>Working hours (IST)</span></div>
    <div class="card"><b>${c.dailySendCap}</b><span>Daily send cap</span></div>
    <div class="card"><b>${c.sheetsEnabled ? 'On' : 'Off'}</b><span>Google Sheets logger</span></div>
    <div class="card"><b>${escapeHtml(c.openwaBaseUrl)}</b><span>OpenWA base URL</span></div>`;
}
$('#testOpenwa').addEventListener('click', async () => {
  $('#settingsOut').textContent = JSON.stringify(await api.get('/api/openwa/test'), null, 2);
});
$('#syncChats').addEventListener('click', async () => {
  $('#settingsOut').textContent = JSON.stringify(await api.post('/api/sync/chats'), null, 2);
  loadChats();
});
$('#seedSample').addEventListener('click', async () => {
  $('#settingsOut').textContent = JSON.stringify(await api.post('/api/simulate/seed'), null, 2);
  loadDashboard();
});

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

loadConfig().then(() => loadDashboard());
