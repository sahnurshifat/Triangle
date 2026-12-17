(function () {
'use strict';
const { html, $, $$, money } = A;

/* ---------- More menu ---------- */
A.routes.more = async view => {
  A.onRefresh = null;
  const items = [['notices', 'Notice board', 'Updates for all three of us'], ['reports', 'Monthly report', 'Excel, CSV and PDF'],
    ['notifications', 'Notifications', 'Everything that happened'], ['activity', 'Activity log', 'Who added or changed what'], ['settings', 'Settings', 'Alerts, backup and your profile']];
  view.innerHTML = html`<div class="page-head"><h1>More</h1></div>
    <div class="rows">${items.map(([k, t, s]) => html`<a class="row" href="#/${k}"><div class="row-main"><div class="row-title">${t}</div><div class="row-sub">${s}</div></div></a>`)}</div>
    <div class="actions"><button class="btn" id="out">Sign out</button></div>
    <p class="muted" style="margin-top:14px">Signed in as ${A.me.full_name}${A.me.role === 'boss' ? ' (Boss)' : ''}.</p>`;
  $('#out').onclick = A.signOut;
};

/* ---------- Notifications ---------- */
A.routes.notifications = async view => {
  view.innerHTML = html`<div class="page-head"><h1>Notifications</h1><button class="btn small" id="all">Mark all read</button></div><div class="rows" id="list"></div>`;
  const list = $('#list');
  const load = async () => {
    const rows = await A.cached('notifs', () => A.sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(100));
    list.innerHTML = rows.length ? html`${rows.map(n => html`<button class="row" data-n="${n.id}" data-link="${n.link || ''}"><div class="row-main">
      <div class="row-title">${n.read_at ? '' : html`<span class="dot"></span>`}${n.title}</div>
      ${n.body ? html`<div class="row-sub">${n.body}</div>` : ''}<div class="row-sub">${A.fdt(n.created_at)}</div></div></button>`)}` : html`<div class="empty">Nothing yet. Updates from the team will show up here.</div>`;
  };
  list.addEventListener('click', async e => {
    const b = e.target.closest('[data-n]'); if (!b) return;
    await A.sb.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', b.dataset.n);
    A.updateBadge();
    const link = b.dataset.link;
    if (link && link.startsWith('#/')) location.hash = link; else load();
  });
  $('#all').addEventListener('click', A.guard($('#all'), async () => {
    const { error } = await A.sb.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
    if (error) throw error;
    A.updateBadge(); load();
  }));
  A.onRefresh = load;
  await load();
};

/* ---------- Activity log ---------- */
const describe = a => {
  const d = a.details || {}, who = A.nameOf(a.user_id), n = d.new || d;
  if (a.entity_type === 'transactions') {
    const lbl = (A.TYPES[n.txn_type] || {}).label || 'entry';
    if (a.action === 'void') return `${who} deleted ${lbl} of ${money(n.amount)}`;
    if (a.action === 'update') return d.old && Number(d.old.amount) !== Number(n.amount) ? `${who} edited ${lbl}: ${money(d.old.amount)} to ${money(n.amount)}` : `${who} edited ${lbl} of ${money(n.amount)}`;
    return a.action === 'reverse' ? `${who} reversed a ${lbl} of ${money(n.amount)}` : `${who} added ${lbl} of ${money(n.amount)}`;
  }
  if (a.entity_type === 'session_expenses') {
    const what = `${n.category} ${money(n.amount)}`;
    return a.action === 'void' ? `${who} deleted ${what} from a cash session` : a.action === 'update' ? `${who} edited ${what} in a cash session` : `${who} added ${what} to a cash session`;
  }
  if (a.entity_type === 'reconciliations') return `${who} counted ${A.nameOf(d.user_id)}’s cash at ${money(d.actual_amount)} (difference ${money(d.difference, true)})`;
  if (a.entity_type === 'bookings') {
    if (a.action === 'delete') return `${who} deleted a booking at ${n.site_name}`;
    if (a.action === 'update') return d.old && d.old.status !== n.status ? `${who} changed a booking at ${n.site_name} to ${n.status.replace('_', ' ')}` : `${who} edited a booking at ${n.site_name}`;
    return `${who} booked a worker at ${n.site_name}`;
  }
  if (a.entity_type === 'workers') return a.action === 'insert' ? `${who} added worker ${n.full_name}` : `${who} updated worker ${n.full_name}`;
  return `${who} ${a.action} ${a.entity_type}`;
};
A.routes.activity = async view => {
  view.innerHTML = html`<div class="page-head"><h1>Activity log</h1></div><div class="rows" id="list"></div>`;
  const load = async () => {
    const rows = await A.cached('activity', () => A.sb.from('activity_log').select('*').order('id', { ascending: false }).limit(100));
    $('#list').innerHTML = rows.length ? html`${rows.map(a => html`<div class="row"><div class="row-main"><div class="row-title" style="font-weight:500">${describe(a)}</div><div class="row-sub">${A.fdt(a.created_at)}</div></div></div>`)}` : html`<div class="empty">No activity yet.</div>`;
  };
  A.onRefresh = load;
  await load();
};

/* ---------- Settings ---------- */
A.routes.settings = async view => {
  A.onRefresh = null;
  const [push, setting] = await Promise.all([
    A.pushStatus().catch(() => 'unsupported'),
    A.sb.from('app_settings').select('value').eq('key', 'large_expense_threshold').maybeSingle().then(r => r.data)
  ]);
  const pushText = { on: 'Alerts are on for this device.', off: 'Alerts are off on this device.', blocked: 'Alerts are blocked. Allow them for Triangle in iPhone Settings.', unsupported: 'On iPhone, tap Share, then Add to Home Screen, and open Triangle from there to get alerts.' }[push];
  const q = A.queue.get();
  view.innerHTML = html`<div class="page-head"><h1>Settings</h1></div>
    <div class="section"><h2>Your name</h2></div>
    <form class="form" id="nameF"><label style="display:flex;gap:8px;align-items:end"><span style="flex:1">Shown to the others<input name="name" value="${A.me.full_name}" required maxlength="40"></span><button class="btn" type="submit">Save</button></label></form>
    <div class="section"><h2>Alerts on this phone</h2></div>
    <div class="rows"><div class="kv" style="display:block"><p>${pushText}</p>${push === 'off' || push === 'unsupported' ? html`<div class="actions"><button class="btn primary" id="push">Turn on alerts</button></div>` : ''}</div></div>
    <div class="section"><h2>Large expense alert</h2></div>
    <form class="form" id="thrF"><label>Tell everyone when a business expense or worker salary is at least<input name="thr" type="number" inputmode="decimal" min="0" step="1" value="${setting ? setting.value : '100'}"></label><button class="btn" type="submit">Save amount</button></form>
    ${q.length ? html`<div class="section"><h2>Waiting to sync</h2></div><div class="rows">${q.map((r, i) => html`<div class="kv" style="display:block"><b style="font-size:15px;font-family:inherit">${A.TYPES[r.txn_type].label} ${money(r.amount)}</b><div class="row-sub">${r._err ? 'Rejected: ' + r._err : 'Will sync when you are online.'}</div>
      <div class="actions"><button class="btn small" data-retry="${i}">Retry</button><button class="btn small danger" data-drop="${i}">Discard</button></div></div>`)}</div>` : ''}
    <div class="section"><h2>Backup</h2></div>
    <div class="rows"><div class="kv" style="display:block"><p>Download every ledger entry, booking, worker, notice and reminder you can see as one file. Keep a copy somewhere safe each month.</p><div class="actions"><button class="btn" id="backup">Download backup</button></div></div></div>
    <p class="muted" style="margin-top:18px">Triangle 1.0</p>`;

  $('#nameF').addEventListener('submit', A.guard($('#nameF button'), async () => {
    const name = $('#nameF').elements.name.value.trim();
    const { error } = await A.sb.from('profiles').update({ full_name: name }).eq('id', A.me.id);
    if (error) throw error;
    A.me.full_name = name; const p = A.team.find(x => x.id === A.me.id); if (p) p.full_name = name; A.toast('Name saved', 'ok');
  }));
  $('#thrF').addEventListener('submit', A.guard($('#thrF button'), async () => {
    const { error } = await A.sb.from('app_settings').update({ value: String(Number($('#thrF').thr.value) || 0) }).eq('key', 'large_expense_threshold');
    if (error) throw error;
    A.toast('Saved', 'ok');
  }));
  const pb = $('#push');
  if (pb) pb.addEventListener('click', A.guard(pb, async () => { await A.enablePush(); A.toast('Alerts are on', 'ok'); A.route(false); }));
  $$('[data-retry]', view).forEach(b => b.onclick = () => { const l = A.queue.get(); delete l[b.dataset.retry]._err; A.queue.set(l); A.syncQueue().then(() => A.route(false)); });
  $$('[data-drop]', view).forEach(b => b.onclick = async () => { if (await A.confirm('Discard this offline entry? It has not been saved anywhere else.', 'Discard')) { const l = A.queue.get(); l.splice(Number(b.dataset.drop), 1); A.queue.set(l); A.updateBanner(); A.route(false); } });
  const bk = $('#backup');
  bk.addEventListener('click', A.guard(bk, async () => {
    const tables = ['profiles', 'transactions', 'reconciliations', 'workers', 'bookings', 'reminders', 'notices', 'activity_log'];
    const out = { exported_at: new Date().toISOString(), exported_by: A.me.email, tables: {} };
    for (const t of tables) out.tables[t] = await A.fetchAll(() => A.sb.from(t).select('*').order('id'));
    await A.saveFile(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }), `triangle-backup-${A.today()}.json`);
  }));
};
})();
