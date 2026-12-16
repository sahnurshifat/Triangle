(function () {
'use strict';
const { html, $, $$, money } = A;

const TYPES = {
  money_received: { label: 'Money Received', from: 'boss', to: 'member', fromLabel: 'Sent by', toLabel: 'Into the account of' },
  business_expense: { label: 'Business Expense', from: 'any', to: null, fromLabel: 'Paid by' },
  worker_salary: { label: 'Worker Salary', from: 'any', to: null, fromLabel: 'Paid by', worker: true },
  personal_salary: { label: 'Personal Salary / Withdrawal', from: 'any', to: null, fromLabel: 'Taken by' },
  transfer: { label: 'Money Transfer', from: 'member', to: 'member', fromLabel: 'From', toLabel: 'To' },
  cash_to_boss: { label: 'Cash Given to Boss', from: 'member', to: 'boss', fromLabel: 'Given by', toLabel: 'Given to' },
  cash_from_boss: { label: 'Cash Received from Boss', from: 'boss', to: 'member', fromLabel: 'Given by', toLabel: 'Received by' },
  refund: { label: 'Refund / Money Returned', from: 'open', to: 'open', fromLabel: 'From', toLabel: 'To' },
  adjustment: { label: 'Adjustment Entry', from: 'open', to: 'open', fromLabel: 'From', toLabel: 'To' }
};
A.TYPES = TYPES;

const dirClass = t => t.eff_from === A.me.id ? 'out' : t.eff_to === A.me.id ? 'in' : '';
const txnRow = t => html`<button class="row" data-txn="${t.id}">
  <div class="row-main">
    <div class="row-title">${TYPES[t.txn_type].label}${t.reverses_id ? html`<span class="tag">Reversal</span>` : t.is_reversed ? html`<span class="tag warn">Reversed</span>` : ''}</div>
    <div class="row-sub">${A.nameOf(t.eff_from)} to ${A.nameOf(t.eff_to)}, ${A.fdt(t.occurred_at)}</div>
    ${t.description ? html`<div class="row-sub clip">${t.description}</div>` : ''}
  </div>
  <div class="amt ${dirClass(t)}">${money(t.signed_amount)}</div></button>`;
A.txnRow = txnRow;
const bindTxnRows = root => root.addEventListener('click', e => { const b = e.target.closest('[data-txn]'); if (b) location.hash = '#/ledger/' + b.dataset.txn; });

/* ---------- entry detail + reversal ---------- */
async function openTxn(id) {
  const { data: t } = await A.sb.from('ledger_signed').select('*').eq('id', id).maybeSingle();
  if (!t) { A.toast('Entry not found', 'err'); return; }
  const url = await A.signedUrl(t.receipt_path);
  const m = A.modal(TYPES[t.txn_type].label, html`
    <div class="big num ${dirClass(t)}">${money(t.signed_amount)}</div>
    <dl class="facts">
      <div><dt>From</dt><dd>${A.nameOf(t.eff_from)}</dd></div>
      <div><dt>To</dt><dd>${A.nameOf(t.eff_to)}</dd></div>
      <div><dt>When</dt><dd>${A.fdt(t.occurred_at)}</dd></div>
      <div><dt>Added by</dt><dd>${A.nameOf(t.created_by)}</dd></div>
      ${t.worker_id ? html`<div><dt>Worker</dt><dd id="wname">…</dd></div>` : ''}
      ${t.description ? html`<div><dt>Note</dt><dd>${t.description}</dd></div>` : ''}
      ${t.reverses_id ? html`<div><dt>Status</dt><dd>Reversal of an earlier entry</dd></div>` : t.is_reversed ? html`<div><dt>Status</dt><dd>Reversed</dd></div>` : ''}
    </dl>
    ${url ? (A.isImage(t.receipt_path) ? html`<a href="${url}" target="_blank" rel="noopener"><img class="receipt" src="${url}" alt="Receipt"></a>` : html`<p><a href="${url}" target="_blank" rel="noopener">Open receipt</a></p>`) : ''}
    ${(!t.is_reversed && !t.reverses_id) ? html`<div class="actions"><button class="btn danger" data-rev>Reverse this entry</button></div>` : ''}`,
    { onClose: () => { if (location.hash.startsWith('#/ledger/')) history.replaceState(null, '', '#/ledger'); } });
  if (t.worker_id) A.sb.from('workers').select('full_name').eq('id', t.worker_id).maybeSingle().then(({ data }) => { const el = $('#wname', m.body); if (el && data) el.textContent = data.full_name; });
  const rev = $('[data-rev]', m.body);
  if (rev) rev.addEventListener('click', () => {
    m.close();
    const r = A.modal('Reverse entry', html`<p class="muted">This adds an opposite entry. The original stays in the history.</p>
      <form class="form"><label>Reason<input name="reason" required maxlength="200" placeholder="For example: entered twice"></label>
      <div class="actions"><button class="btn danger" type="submit">Reverse entry</button></div></form>`);
    const f = $('form', r.body);
    f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
      const reason = f.reason.value.trim(); if (!reason) return;
      const { error } = await A.sb.from('transactions').insert({ reverses_id: t.id, txn_type: t.txn_type, amount: t.amount, description: 'Reversal: ' + reason, occurred_at: new Date().toISOString(), client_id: crypto.randomUUID() });
      if (error) throw error;
      r.close(); A.toast('Entry reversed', 'ok'); if (A.onRefresh) A.onRefresh();
    }));
  });
}

/* ---------- add entry ---------- */
A.openAddTxn = (preset = {}) => {
  const m = A.modal('Add entry', html`<form class="form" id="txnForm">
    <label>Type<select name="txn_type">${Object.entries(TYPES).map(([k, v]) => html`<option value="${k}" ${preset.type === k ? 'selected' : ''}>${v.label}</option>`)}</select></label>
    <div class="grid2">
      <label>Amount<input name="amount" type="number" inputmode="decimal" step="0.01" min="0.01" required></label>
      <label>When<input name="occurred_at" type="datetime-local" value="${A.toLocalInput()}" required></label>
    </div>
    <label id="fromW"><span></span><select name="from_user"></select></label>
    <label id="toW"><span></span><select name="to_user"></select></label>
    <label id="workerW" hidden>Worker (optional)<select name="worker_id"><option value="">None</option></select></label>
    <label>Note<textarea name="description" rows="2" maxlength="300"></textarea></label>
    <label>Receipt or screenshot (optional)<input name="receipt" type="file" accept="image/*,application/pdf"></label>
    <p class="hint">Internal transfers and cash handovers never count as expenses.</p>
    <button class="btn primary" type="submit" style="width:100%">Save entry</button></form>`);
  const f = $('#txnForm', m.body);
  const pool = k => k === 'boss' ? A.bosses() : k === 'member' ? A.members() : A.team;
  const fill = (sel, kind, def) => {
    const list = pool(kind === 'open' ? 'any' : kind);
    sel.innerHTML = html`${kind === 'open' ? html`<option value="">Outside the business</option>` : ''}${list.map(p => html`<option value="${p.id}">${p.full_name}</option>`)}`;
    sel.value = def !== undefined ? def : (list.some(p => p.id === A.me.id) ? A.me.id : (list[0] ? list[0].id : ''));
  };
  const sync = () => {
    const sp = TYPES[f.txn_type.value];
    const showFrom = !!sp.from, showTo = !!sp.to;
    $('#fromW', f).hidden = !showFrom; $('#toW', f).hidden = !showTo;
    $('#fromW span', f).textContent = sp.fromLabel || 'From'; $('#toW span', f).textContent = sp.toLabel || 'To';
    if (showFrom) fill(f.from_user, sp.from, sp.from === 'open' ? '' : undefined);
    if (showTo) {
      fill(f.to_user, sp.to, sp.to === 'open' ? A.me.id : undefined);
      if (f.txn_type.value === 'transfer') { const other = A.members().find(p => p.id !== A.me.id); if (other) f.to_user.value = other.id; }
    }
    $('#workerW', f).hidden = !sp.worker;
  };
  f.txn_type.addEventListener('change', sync); sync();
  A.cached('workers', () => A.sb.from('workers').select('id,full_name').order('full_name')).then(ws => {
    f.worker_id.innerHTML = html`<option value="">None</option>${ws.map(w => html`<option value="${w.id}">${w.full_name}</option>`)}`;
  }).catch(() => {});

  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    const sp = TYPES[f.txn_type.value];
    const row = {
      client_id: crypto.randomUUID(), txn_type: f.txn_type.value, amount: Number(f.amount.value),
      occurred_at: new Date(f.occurred_at.value).toISOString(),
      from_user: sp.from ? (f.from_user.value || null) : null, to_user: sp.to ? (f.to_user.value || null) : null,
      description: f.description.value.trim() || null, worker_id: sp.worker && f.worker_id.value ? f.worker_id.value : null
    };
    if (!(row.amount > 0)) throw new Error('Enter an amount above zero.');
    if (!row.from_user && !row.to_user) throw new Error('Choose who this entry is from or to.');
    if (row.from_user && row.from_user === row.to_user) throw new Error('From and To must be different people.');
    const file = f.receipt.files[0];

    if (!navigator.onLine) {
      if (file) A.toast('Receipt can’t be attached offline. Entry saved without it.');
      A.queueTxn(row); m.close(); A.toast('Saved offline. It will sync automatically.', 'ok'); return;
    }
    try {
      const { data: dups } = await A.sb.rpc('find_possible_duplicates', { p_type: row.txn_type, p_amount: row.amount, p_from: row.from_user, p_to: row.to_user, p_at: row.occurred_at });
      if (dups && dups.length && !(await A.confirm(`A matching ${money(row.amount)} entry was already saved within 24 hours (${A.fdt(dups[0].occurred_at)}). Save this one too?`, 'Save anyway'))) return;
    } catch (_) {}
    if (file) row.receipt_path = await A.upload(file);
    const { error } = await A.sb.from('transactions').insert(row);
    if (error) {
      if (/fetch|network|load failed/i.test(error.message)) { delete row.receipt_path; A.queueTxn(row); m.close(); A.toast('No connection. Saved offline and will sync.', 'ok'); return; }
      throw error;
    }
    m.close(); A.toast('Entry saved', 'ok'); if (A.onRefresh) A.onRefresh();
  }));
};

/* ---------- cash count (reconciliation) ---------- */
A.openCount = async (uid) => {
  const { data: bal } = await A.sb.from('wallet_balances').select('user_id,balance');
  const expected = id => ((bal || []).find(b => b.user_id === id) || {}).balance || 0;
  const mem = A.members();
  const first = mem.some(p => p.id === uid) ? uid : (mem.some(p => p.id === A.me.id) ? A.me.id : (mem[0] || {}).id);
  const m = A.modal('Count cash', html`<form class="form"><label>Whose cash<select name="user_id">${mem.map(p => html`<option value="${p.id}" ${p.id === first ? 'selected' : ''}>${p.full_name}</option>`)}</select></label>
    <p class="hint" id="exp"></p>
    <label>Cash and bank balance counted<input name="actual" type="number" inputmode="decimal" step="0.01" required></label>
    <label>Note (optional)<input name="note" maxlength="200"></label>
    <button class="btn primary" type="submit" style="width:100%">Save count</button></form>`);
  const f = $('form', m.body);
  const showExp = () => { $('#exp', f).textContent = `The ledger says ${A.nameOf(f.user_id.value)} should have ${money(expected(f.user_id.value))}.`; };
  f.user_id.addEventListener('change', showExp); showExp();
  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    const { error } = await A.sb.from('reconciliations').insert({ user_id: f.user_id.value, actual_amount: Number(f.actual.value), note: f.note.value.trim() || null });
    if (error) throw error;
    const diff = Number(f.actual.value) - expected(f.user_id.value);
    m.close(); A.toast(Math.abs(diff) < 0.005 ? 'Count matches the ledger' : `Difference of ${money(diff, true)}. Look for a missing entry.`, Math.abs(diff) < 0.005 ? 'ok' : 'err');
    if (A.onRefresh) A.onRefresh();
  }));
};

/* ---------- ledger page ---------- */
A.ledgerFilter = { month: '', user: '', type: '', q: '' };
A.routes.ledger = async (view, arg, nav) => {
  const st = A.ledgerFilter;
  view.innerHTML = html`
    <div class="page-head"><h1>Ledger</h1><button class="btn primary" id="add">${A.ic('plus')} Add entry</button></div>
    <div class="rows" id="wallets"></div>
    <div class="section"><h2>All entries</h2></div>
    <div class="filters">
      <input type="month" id="fMonth" value="${st.month}" aria-label="Month">
      <select id="fUser" aria-label="Person"><option value="">Everyone</option>${A.team.map(p => html`<option value="${p.id}" ${st.user === p.id ? 'selected' : ''}>${p.full_name}</option>`)}</select>
      <select id="fType" aria-label="Type" style="grid-column:1/-1"><option value="">All types</option>${Object.entries(TYPES).map(([k, v]) => html`<option value="${k}" ${st.type === k ? 'selected' : ''}>${v.label}</option>`)}</select>
      <input type="search" id="fQ" placeholder="Search notes" value="${st.q}" aria-label="Search notes">
    </div>
    <div class="rows" id="results"></div>`;
  $('#add').onclick = () => A.openAddTxn();
  bindTxnRows(view);
  const load = async () => {
    let q = A.sb.from('ledger_signed').select('*').order('occurred_at', { ascending: false }).limit(300);
    if (st.month) q = q.eq('month', st.month);
    if (st.type) q = q.eq('txn_type', st.type);
    if (st.user) q = q.or(`from_user.eq.${st.user},to_user.eq.${st.user}`);
    if (st.q) q = q.ilike('description', '%' + st.q.replace(/[%,()]/g, ' ') + '%');
    const [rows, sums] = await Promise.all([A.cached('ledger:' + JSON.stringify(st), () => q), A.cached('member_summary', () => A.sb.from('member_summary').select('*'))]);
    $('#wallets').innerHTML = html`${sums.map(s => walletRow(s))}`;
    $('#results').innerHTML = rows.length ? html`${rows.map(txnRow)}` : html`<div class="empty">No entries match these filters.</div>`;
  };
  $('#fMonth').onchange = e => { st.month = e.target.value; load(); };
  $('#fUser').onchange = e => { st.user = e.target.value; load(); };
  $('#fType').onchange = e => { st.type = e.target.value; load(); };
  $('#fQ').oninput = A.debounce(e => { st.q = e.target.value.trim(); load(); }, 300);
  A.onRefresh = load;
  await load();
  if (nav && arg) openTxn(arg);
};
const walletRow = s => s.role === 'boss'
  ? html`<div class="kv"><span>${s.full_name} (Boss) has put in</span><b class="${-s.balance > 0 ? '' : ''}">${money(-s.balance)}</b></div>`
  : html`<div class="kv"><span>${s.full_name}${s.user_id === A.me.id ? ' (you)' : ''} should hold</span><b>${money(s.balance)}</b></div>`;

/* ---------- dashboard ---------- */
const triangle = (sums, funds) => {
  const boss = sums.find(s => s.role === 'boss');
  const mine = sums.find(s => s.user_id === A.me.id && s.role !== 'boss');
  const others = sums.filter(s => s.role !== 'boss' && (!mine || s.user_id !== mine.user_id));
  const bl = mine || others.shift(), br = others.shift();
  const node = (s, x, y) => !s ? '' : s.role === 'boss'
    ? html`<div class="node ${s.user_id === A.me.id ? 'me' : ''}" style="left:${x}%;top:${y}%"><b>${s.full_name}</b><span class="num">${money(-s.balance)}</span><small>put into the business</small></div>`
    : html`<div class="node ${s.user_id === A.me.id ? 'me' : ''}" style="left:${x}%;top:${y}%"><b>${s.full_name}${s.user_id === A.me.id ? ' (you)' : ''}</b><span class="num">${money(s.balance)}</span><small>should hold</small></div>`;
  return html`<div class="tri" role="group" aria-label="Wallet balances">
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><line x1="50" y1="24" x2="22" y2="72"/><line x1="50" y1="24" x2="78" y2="72"/><line x1="30" y1="80" x2="70" y2="80"/></svg>
    <div class="tri-center"><div class="num">${money(funds.available_balance)}</div><small>team cash available</small></div>
    ${node(boss, 50, 12)}${node(bl, 20, 84)}${node(br, 80, 84)}</div>`;
};

A.routes.home = async (view, arg, nav) => {
  if (nav) view.innerHTML = html`<p class="muted">Loading…</p>`;
  const load = async () => {
    const today = A.today();
    const [funds, sums, recon, recent, todayB, nextB, rems, notices] = await Promise.all([
      A.cached('funds', () => A.sb.from('business_funds').select('*').single()),
      A.cached('member_summary', () => A.sb.from('member_summary').select('*')),
      A.cached('recon', () => A.sb.from('reconciliation_status').select('*')),
      A.cached('recent', () => A.sb.from('ledger_signed').select('*').order('occurred_at', { ascending: false }).limit(5)),
      A.cached('today_b', () => A.sb.from('bookings').select('*, workers(full_name)').eq('booking_date', today).neq('status', 'cancelled').order('created_at')),
      A.cached('next_b', () => A.sb.from('bookings').select('*, workers(full_name)').gt('booking_date', today).neq('status', 'cancelled').order('booking_date').limit(5)),
      A.cached('rem_open', () => A.sb.from('reminders_with_status').select('*').in('display_status', ['pending', 'overdue']).order('due_at').limit(5)),
      A.cached('notices3', () => A.sb.from('notices').select('id,title,priority,created_at').order('created_at', { ascending: false }).limit(3))
    ]);
    const mem = sums.filter(s => s.role !== 'boss');
    const cashRows = mem.map(s => {
      const r = recon.find(x => x.user_id === s.user_id);
      const bad = r && Math.abs(r.current_difference) > 0.005;
      return html`<div class="kv ${bad ? 'alert' : ''}"><span>${s.full_name}: ${!r ? 'no cash count yet' : bad ? `counted ${money(r.actual_amount)}, ledger says ${money(r.current_expected)}` : 'matches the ledger'}</span>
        <span>${bad ? html`<b class="out">${money(r.current_difference, true)}</b>` : ''} <button class="btn small" data-count="${s.user_id}">Count</button></span></div>`;
    });
    const unrec = recon.reduce((a, r) => a + Math.abs(r.current_difference), 0);
    view.innerHTML = html`
      <div class="page-head"><h1>Hi ${A.me.full_name}</h1><button class="btn primary" id="add">${A.ic('plus')} Add entry</button></div>
      ${triangle(sums, funds)}
      <div class="rows">
        <div class="kv"><span>Total received from Boss</span><b>${money(funds.total_received)}</b></div>
        <div class="kv"><span>Business expenses</span><b>${money(funds.business_expenses)}</b></div>
        <div class="kv"><span>Worker salaries</span><b>${money(funds.worker_salaries)}</b></div>
        <div class="kv"><span>Personal salaries taken</span><b>${money(funds.personal_withdrawals)}</b></div>
        <div class="kv"><span>Net cash returned to Boss</span><b>${money(funds.cash_given_to_boss - funds.cash_from_boss)}</b></div>
        <div class="kv"><span>Unreconciled difference</span><b class="${unrec > 0.005 ? 'out' : ''}">${money(unrec)}</b></div>
      </div>
      <div class="section"><h2>Cash check</h2></div><div class="rows">${cashRows.length ? cashRows : html`<div class="empty">No team members yet.</div>`}</div>
      <div class="section"><h2>Recent entries</h2><a href="#/ledger">See all</a></div>
      <div class="rows">${recent.length ? recent.map(txnRow) : html`<div class="empty">No entries yet. Add the first one.</div>`}</div>
      <div class="section"><h2>Today’s bookings</h2><a href="#/bookings">See all</a></div>
      <div class="rows">${todayB.length ? todayB.map(bookingLine) : html`<div class="empty">No workers booked for today.</div>`}</div>
      <div class="section"><h2>Upcoming bookings</h2></div>
      <div class="rows">${nextB.length ? nextB.map(bookingLine) : html`<div class="empty">Nothing booked ahead.</div>`}</div>
      <div class="section"><h2>Open reminders</h2><a href="#/reminders">See all</a></div>
      <div class="rows">${rems.length ? rems.map(r => html`<a class="row" href="#/reminders/${r.id}"><div class="row-main"><div class="row-title">${r.title}${r.display_status === 'overdue' ? html`<span class="tag urgent">Overdue</span>` : ''}</div><div class="row-sub">${A.fdt(r.due_at)}</div></div></a>`) : html`<div class="empty">All clear.</div>`}</div>
      <div class="section"><h2>Notice board</h2><a href="#/notices">See all</a></div>
      <div class="rows">${notices.length ? notices.map(n => html`<a class="row" href="#/notices/${n.id}"><div class="row-main"><div class="row-title">${n.title}${n.priority !== 'normal' ? html`<span class="tag ${n.priority === 'urgent' ? 'urgent' : 'warn'}">${n.priority}</span>` : ''}</div><div class="row-sub">${A.fdt(n.created_at)}</div></div></a>`) : html`<div class="empty">No notices.</div>`}</div>`;
    $('#add').onclick = () => A.openAddTxn();
    bindTxnRows(view);
    $$('[data-count]', view).forEach(b => b.onclick = () => A.openCount(b.dataset.count));
  };
  A.onRefresh = load;
  await load();
};
const bookingLine = b => html`<a class="row" href="#/bookings/${b.id}"><div class="row-main"><div class="row-title">${(b.workers || {}).full_name || 'Worker'}<span class="tag">${b.status.replace('_', ' ')}</span></div><div class="row-sub">${b.site_name}, ${A.fdate(b.booking_date)}${b.hourly_rate != null ? ', ' + money(b.hourly_rate) + '/hr' : ''}, booked by ${A.nameOf(b.booked_by)}</div></div></a>`;
A.bookingLine = bookingLine;
})();
