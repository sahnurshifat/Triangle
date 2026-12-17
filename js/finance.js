(function () {
'use strict';
const { html, $, $$, money } = A;

const LABEL = { money_received: 'Money Received', business_expense: 'Expense', transfer: 'Internal Transfer', cash_to_boss: 'Cash Given',
  cash_from_boss: 'Cash Returned', worker_salary: 'Salary', personal_salary: 'Salary', refund: 'Refund', adjustment: 'Adjustment' };
A.TYPES = Object.fromEntries(Object.entries(LABEL).map(([k, v]) => [k, { label: v }]));
A.CATEGORIES = ['Restaurant', 'Uber / Transport', 'Salon', 'Entertainment', 'Foodpanda', 'Hospital', 'Resort', 'Rent', 'Service Charge', 'Salary', 'Tips', 'Donate / Donation', 'Others'];
const catOptions = sel => html`${A.CATEGORIES.map(c => html`<option value="${c}" ${c === sel ? 'selected' : ''}>${c}</option>`)}`;
const kebab = (attr, id) => A.raw(`<button type="button" class="icon-btn kebab" data-${attr}="${A.esc(id)}" aria-label="Edit or delete">${A.ic('more')}</button>`);
const titleOf = t => t.txn_type === 'business_expense' ? `Expense: ${t.category || 'Others'}` : (LABEL[t.txn_type] || t.txn_type);
const isExpenseType = t => ['business_expense', 'worker_salary', 'personal_salary'].includes(t);
const whoLine = t => isExpenseType(t.txn_type) ? `Paid by ${A.nameOf(t.from_user)}` : `${A.nameOf(t.from_user)} to ${A.nameOf(t.to_user)}`;
const dirClass = t => t.from_user === A.me.id ? 'out' : t.to_user === A.me.id ? 'in' : '';
const sessionName = s => s.description || `Cash to ${A.nameOf(s.given_to)}`;
const refreshPage = () => { if (A.onRefresh) A.onRefresh(); };

const txnRow = (t, menu) => {
  const body = html`<button class="row" data-txn="${t.id}"><div class="row-main">
    <div class="row-title">${titleOf(t)}</div><div class="row-sub">${whoLine(t)}, ${A.fdt(t.occurred_at)}</div>
    ${t.description ? html`<div class="row-sub clip">${t.description}</div>` : ''}</div>
    <div class="amt ${dirClass(t)}">${money(t.amount)}</div></button>`;
  return menu && A.canFinance() ? html`<div class="row-wrap">${body}${kebab('menu', t.id)}</div>` : body;
};
A.txnRow = txnRow;

const getTxn = async id => (await A.sb.from('ledger_signed').select('*').eq('id', id).maybeSingle()).data;

/* ---------- edit / delete ---------- */
async function openTxnMenu(id, onDone) {
  const t = await getTxn(id);
  if (!t) { A.toast('Entry not found. It may have been deleted.', 'err'); return; }
  const m = A.modal(titleOf(t), html`<p class="muted">${money(t.amount)}, ${A.fdt(t.occurred_at)}</p>
    <div class="actions"><button class="btn" data-edit>Edit</button><button class="btn danger" data-del>Delete</button></div>`);
  $('[data-edit]', m.body).onclick = () => { m.close(); openTxnForm(t.txn_type, t, { onDone }); };
  $('[data-del]', m.body).onclick = () => { m.close(); deleteTxn(t, onDone); };
}
async function deleteTxn(t, onDone) {
  const extra = t.txn_type === 'cash_to_boss' ? ' Everything recorded under this cash (returns and spending) will be deleted too.' : '';
  if (!(await A.confirm('Are you sure you want to delete this entry?' + extra, 'Delete'))) return;
  try {
    const { error } = await A.sb.rpc('void_transaction', { p_id: t.id });
    if (error) throw error;
    A.toast('Entry deleted', 'ok');
    (onDone || refreshPage)();
  } catch (e) { A.toast(A.errText(e), 'err'); }
}

async function openTxn(id) {
  const t = await getTxn(id);
  if (!t) { A.toast('Entry not found. It may have been deleted.', 'err'); return; }
  const url = await A.signedUrl(t.receipt_path), can = A.canFinance();
  const sess = t.txn_type === 'cash_to_boss' ? t.id : t.session_id;
  const m = A.modal(titleOf(t), html`
    <div class="big num ${dirClass(t)}">${money(t.amount)}</div>
    <dl class="facts">
      ${isExpenseType(t.txn_type) ? html`<div><dt>Paid by</dt><dd>${A.nameOf(t.from_user)}</dd></div>` : html`<div><dt>From</dt><dd>${A.nameOf(t.from_user)}</dd></div><div><dt>To</dt><dd>${A.nameOf(t.to_user)}</dd></div>`}
      <div><dt>When</dt><dd>${A.fdt(t.occurred_at)}</dd></div>
      <div><dt>Added by</dt><dd>${A.nameOf(t.created_by)}</dd></div>
      ${t.updated_by ? html`<div><dt>Last edited by</dt><dd>${A.nameOf(t.updated_by)}, ${A.fdt(t.updated_at)}</dd></div>` : ''}
      ${t.description ? html`<div><dt>Note</dt><dd>${t.description}</dd></div>` : ''}
    </dl>
    ${url ? (A.isImage(t.receipt_path) ? html`<a href="${url}" target="_blank" rel="noopener"><img class="receipt" src="${url}" alt="Receipt"></a>` : html`<p><a href="${url}" target="_blank" rel="noopener">Open receipt</a></p>`) : ''}
    <div class="actions">${sess ? html`<button class="btn" data-sess>Open cash session</button>` : ''}${can ? html`<button class="btn" data-edit>Edit</button><button class="btn danger" data-del>Delete</button>` : ''}</div>`,
    { onClose: () => { if (location.hash.startsWith('#/ledger/')) history.replaceState(null, '', '#/ledger'); } });
  const on = (sel, fn) => { const el = $(sel, m.body); if (el) el.onclick = fn; };
  on('[data-sess]', () => { m.close(); openSession(sess); });
  on('[data-edit]', () => { m.close(); openTxnForm(t.txn_type, t); });
  on('[data-del]', () => { m.close(); deleteTxn(t); });
}

/* ---------- the five entry forms ---------- */
A.openAddMenu = () => {
  if (!A.canFinance()) return;
  const items = [['money_received', 'Money Received', 'Money Liam sent to you'], ['business_expense', 'Add Expense', 'Something you paid for the business'],
    ['transfer', 'Internal Transfer', 'Money between Shifat and Sajjad'], ['cash_to_boss', 'Cash Given', 'Cash you handed to Liam'], ['cash_from_boss', 'Cash Returned', 'Cash Liam gave back']];
  const m = A.modal('Add', html`<div class="rows">${items.map(([k, t, s]) => html`<button class="row" data-k="${k}"><div class="row-main"><div class="row-title">${t}</div><div class="row-sub">${s}</div></div></button>`)}</div>`);
  m.body.addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (b) { m.close(); openTxnForm(b.dataset.k, null); } });
};

async function openTxnForm(kind, ex, opts = {}) {
  if (isExpenseType(kind)) kind = 'business_expense';
  if (!['money_received', 'business_expense', 'transfer', 'cash_to_boss', 'cash_from_boss'].includes(kind)) { A.toast('This old entry type can only be deleted, not edited.', 'err'); return; }
  if (!A.canFinance()) { A.toast('Only Shifat and Sajjad can change finance entries.', 'err'); return; }
  const edit = !!ex, mem = A.members(), boss = A.bosses()[0], me = A.me.id;
  if (!boss || !mem.length) { A.toast('Team accounts are not set up correctly.', 'err'); return; }
  const done = opts.onDone || refreshPage;
  const sel = (list, v) => list.map(p => html`<option value="${p.id}" ${p.id === v ? 'selected' : ''}>${p.full_name}</option>`);
  const other = mem.find(p => p.id !== me);
  let sessions = [], cur = null;
  if (kind === 'cash_from_boss') {
    if (edit) cur = (await A.sb.from('cash_sessions').select('*').eq('id', ex.session_id).maybeSingle()).data;
    else {
      const r = await A.sb.from('cash_sessions').select('*').gt('outstanding', 0).order('given_at', { ascending: false });
      sessions = r.data || [];
      if (!sessions.length) { A.modal('Cash Returned', html`<p>There is no open cash to return against. Add Cash Given first.</p>`); return; }
    }
  }
  const fields = {
    money_received: html`<p class="hint" style="margin-top:0">Sent by ${boss.full_name}.</p><label>Received into the account of<select name="to">${sel(mem, edit ? ex.to_user : me)}</select></label>`,
    business_expense: html`<label>Category<select name="category">${catOptions(edit ? ex.category : '')}</select></label><label>Paid by<select name="from">${sel(mem, edit ? ex.from_user : me)}</select></label>`,
    transfer: html`<label>Sent by<select name="from">${sel(mem, edit ? ex.from_user : me)}</select></label><label>Received by<select name="to">${sel(mem, edit ? ex.to_user : (other ? other.id : me))}</select></label>`,
    cash_to_boss: html`<label>Given by<select name="from">${sel(mem, edit ? ex.from_user : me)}</select></label><label>Given to<select name="to">${sel(A.bosses(), edit ? ex.to_user : boss.id)}</select></label>`,
    cash_from_boss: html`${edit ? html`<p class="hint" style="margin-top:0">Cash: ${cur ? sessionName(cur) : 'cash session'}</p>`
      : html`<label>Which cash<select name="session">${sessions.map(s => html`<option value="${s.id}" ${s.id === opts.session ? 'selected' : ''}>${sessionName(s)}, ${A.fdate(s.given_at)}, ${money(s.outstanding)} left</option>`)}</select></label>`}
      <label>Returned by<select name="from">${sel(A.bosses(), boss.id)}</select></label><label>Received by<select name="to">${sel(mem, edit ? ex.to_user : me)}</select></label>`
  };
  const names = { money_received: 'Money Received', business_expense: 'Expense', transfer: 'Internal Transfer', cash_to_boss: 'Cash Given', cash_from_boss: 'Cash Returned' };
  const ph = { cash_to_boss: 'For example: Weekend Cash', business_expense: 'For example: Ordered for Liam', cash_from_boss: 'Optional' }[kind] || 'Optional';
  const m = A.modal((edit ? 'Edit ' : kind === 'business_expense' ? 'Add ' : '') + names[kind], html`<form class="form" id="txnForm">
    ${fields[kind]}
    <div class="grid2"><label>${kind === 'cash_from_boss' && !edit ? 'Amount returned (0 if none)' : 'Amount'}<input name="amount" type="number" inputmode="decimal" step="0.01" min="${kind === 'cash_from_boss' && !edit ? 0 : 0.01}" required value="${edit ? ex.amount : ''}"></label>
      <label>Date and time<input name="when" type="datetime-local" required value="${A.toLocalInput(edit ? new Date(ex.occurred_at) : new Date())}"></label></div>
    <label>Description<textarea name="description" rows="2" maxlength="300" placeholder="${ph}">${edit ? ex.description || '' : ''}</textarea></label>
    <label>Receipt or photo (optional)<input name="receipt" type="file" accept="image/*,application/pdf"></label>
    ${edit && ex.receipt_path ? html`<p class="hint">A receipt is already attached. Pick a file only to replace it.</p>` : ''}
    <button class="btn primary" type="submit" style="width:100%">${edit ? 'Save changes' : 'Save'}</button></form>`);
  const f = $('#txnForm', m.body);
  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    const amount = Number(f.amount.value);
    const returnsZero = kind === 'cash_from_boss' && !edit && amount === 0;
    if (!(amount > 0) && !returnsZero) throw new Error('Enter an amount above zero.');
    const row = { txn_type: kind, amount, occurred_at: new Date(f.when.value).toISOString(), description: f.description.value.trim() || null,
      from_user: null, to_user: null, category: null };
    if (kind === 'money_received') { row.from_user = boss.id; row.to_user = f.to.value; }
    else if (kind === 'business_expense') { row.from_user = f.from.value; row.category = f.category.value; }
    else { row.from_user = f.from.value; row.to_user = f.to.value; }
    if (row.from_user && row.from_user === row.to_user) throw new Error('From and To must be different people.');
    const file = f.receipt.files[0];

    if (edit) {
      if (!navigator.onLine) throw new Error('Editing needs an internet connection.');
      const patch = { amount, occurred_at: row.occurred_at, description: row.description, from_user: row.from_user, to_user: row.to_user, category: row.category };
      if (file) patch.receipt_path = await A.upload(file);
      const { error } = await A.sb.from('transactions').update(patch).eq('id', ex.id);
      if (error) throw error;
      m.close(); A.toast('Entry updated', 'ok'); done(); return;
    }

    if (kind === 'cash_from_boss') {
      if (!navigator.onLine) throw new Error('Cash Returned needs an internet connection.');
      row.session_id = f.session.value;
    } else if (!navigator.onLine) {
      if (file) A.toast('A receipt can’t be attached offline. The entry was saved without it.');
      row.client_id = crypto.randomUUID(); A.queueTxn(row); m.close(); A.toast('Saved offline. It will sync automatically.', 'ok'); return;
    }
    if (!returnsZero) {
      try {
        const { data: dups } = await A.sb.rpc('find_possible_duplicates', { p_type: row.txn_type, p_amount: amount, p_from: row.from_user, p_to: row.to_user, p_at: row.occurred_at });
        if (dups && dups.length && !(await A.confirm(`A matching ${money(amount)} entry was already saved within 24 hours (${A.fdt(dups[0].occurred_at)}). Save this one too?`, 'Save anyway'))) return;
      } catch (_) {}
      if (file) row.receipt_path = await A.upload(file);
      row.client_id = crypto.randomUUID();
      const { error } = await A.sb.from('transactions').insert(row);
      if (error) {
        if (kind !== 'cash_from_boss' && /fetch|network|load failed/i.test(error.message)) { delete row.receipt_path; A.queueTxn(row); m.close(); A.toast('No connection. Saved offline and will sync.', 'ok'); return; }
        throw error;
      }
    }
    m.close();
    if (kind === 'cash_from_boss') {
      const { data: s } = await A.sb.from('cash_sessions').select('outstanding').eq('id', row.session_id).maybeSingle();
      if (s && Number(s.outstanding) > 0) { A.toast(returnsZero ? 'Now add where the cash was spent' : 'Return saved', 'ok'); openBreakdown(row.session_id, { onDone: opts.onDone }); return; }
      A.toast('Return saved. This cash is fully accounted for.', 'ok');
    } else A.toast('Saved', 'ok');
    done();
  }));
}

/* ---------- cash sessions ---------- */
async function openBreakdown(sessionId, opts = {}) {
  const { data: s } = await A.sb.from('cash_sessions').select('*').eq('id', sessionId).maybeSingle();
  if (!s) { A.toast('Cash session not found', 'err'); return; }
  const left0 = Number(s.outstanding);
  const rowHtml = () => html`<div class="bk-row" data-row><select name="cat" aria-label="Category">${catOptions('')}</select>
    <input name="amt" type="number" inputmode="decimal" step="0.01" min="0" placeholder="Amount" aria-label="Amount"><input name="desc" placeholder="Note (optional)" maxlength="120" aria-label="Note"></div>`;
  const m = A.modal('Where was the remaining amount spent?', html`
    <p>${sessionName(s)}: <b class="num">${money(left0)}</b> still to account for.</p>
    <form class="form" id="bkForm"><label>Spent on<input name="date" type="date" value="${A.today()}" required></label>
      <div id="bkRows">${rowHtml()}</div>
      <button type="button" class="btn small" id="bkAdd">${A.ic('plus')} Add another</button>
      <p class="hint" id="bkLeft" style="margin:12px 0"></p>
      <div class="actions"><button class="btn" type="button" data-close>Not now</button><button class="btn primary" type="submit">Save</button></div></form>`,
    { onClose: opts.onDone || refreshPage });
  const f = $('#bkForm', m.body);
  const rowsOf = () => $$('[data-row]', f).map(r => ({ category: $('[name=cat]', r).value, amount: Number($('[name=amt]', r).value) || 0, description: $('[name=desc]', r).value.trim() || null })).filter(r => r.amount > 0);
  const upd = () => {
    const left = left0 - rowsOf().reduce((a, r) => a + r.amount, 0), el = $('#bkLeft', f);
    el.textContent = left === 0 ? 'Everything is accounted for. This cash will be completed.' : left > 0 ? `${money(left)} will still be outstanding.` : `That is ${money(-left)} more than is left.`;
    el.className = 'hint ' + (left < 0 ? 'out' : '');
  };
  f.addEventListener('input', upd); upd();
  $('#bkAdd', f).onclick = () => { $('#bkRows', f).insertAdjacentHTML('beforeend', rowHtml().toString()); };
  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    const rows = rowsOf();
    if (!rows.length) throw new Error('Add at least one expense, or tap Not now.');
    if (rows.reduce((a, r) => a + r.amount, 0) > left0 + 0.001) throw new Error('That is more than the cash still unaccounted for.');
    const { error } = await A.sb.from('session_expenses').insert(rows.map(r => ({ ...r, session_id: sessionId, spent_on: f.date.value })));
    if (error) throw error;
    const left = left0 - rows.reduce((a, r) => a + r.amount, 0);
    A.toast(left === 0 ? 'Cash session completed' : `${money(left)} is still outstanding`, 'ok');
    m.close();
  }));
}

function openExpenseForm(x, onDone) {
  const m = A.modal('Edit spending', html`<form class="form"><label>Category<select name="category">${catOptions(x.category)}</select></label>
    <div class="grid2"><label>Amount<input name="amount" type="number" inputmode="decimal" step="0.01" min="0.01" required value="${x.amount}"></label>
      <label>Spent on<input name="date" type="date" required value="${x.spent_on}"></label></div>
    <label>Description<input name="desc" maxlength="120" value="${x.description || ''}"></label>
    <button class="btn primary" type="submit" style="width:100%">Save changes</button></form>`);
  const f = $('form', m.body);
  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    const { error } = await A.sb.from('session_expenses').update({ category: f.category.value, amount: Number(f.amount.value), spent_on: f.date.value, description: f.desc.value.trim() || null }).eq('id', x.id);
    if (error) throw error;
    m.close(); A.toast('Spending updated', 'ok'); onDone();
  }));
}
function openExpenseMenu(x, onDone) {
  const m = A.modal(x.category, html`<p class="muted">${money(x.amount)}${x.description ? ', ' + x.description : ''}</p>
    <div class="actions"><button class="btn" data-edit>Edit</button><button class="btn danger" data-del>Delete</button></div>`);
  $('[data-edit]', m.body).onclick = () => { m.close(); openExpenseForm(x, onDone); };
  $('[data-del]', m.body).onclick = async () => {
    m.close();
    if (!(await A.confirm('Are you sure you want to delete this entry?', 'Delete'))) return;
    const { error } = await A.sb.from('session_expenses').update({ voided_at: new Date().toISOString() }).eq('id', x.id);
    if (error) A.toast(A.errText(error), 'err'); else { A.toast('Entry deleted', 'ok'); onDone(); }
  };
}

async function openSession(id, quiet) {
  const [{ data: s }, { data: rets }, { data: exps }] = await Promise.all([
    A.sb.from('cash_sessions').select('*').eq('id', id).maybeSingle(),
    A.sb.from('ledger_signed').select('*').eq('session_id', id).order('occurred_at'),
    A.sb.from('session_expenses').select('*').eq('session_id', id).is('voided_at', null).order('spent_on')
  ]);
  if (!s) { if (!quiet) A.toast('Cash session not found', 'err'); return; }
  const can = A.canFinance(), open = Number(s.outstanding) > 0;
  const refresh = () => { m.close(); openSession(id, true); refreshPage(); };
  const line = (label, amt, k) => html`<div class="kv"><span>${label}</span><span><b>${money(amt)}</b>${k || ''}</span></div>`;
  const m = A.modal(sessionName(s), html`
    <div class="rows">
      ${line(`Cash Given: ${A.nameOf(s.given_by)} to ${A.nameOf(s.given_to)}, ${A.fdate(s.given_at)}`, s.given, can ? kebab('given', s.id) : '')}
      ${(rets || []).map(r => line(`Cash Returned, ${A.fdate(r.occurred_at)}`, r.amount, can ? kebab('ret', r.id) : ''))}
      ${(exps || []).map(x => line(`${x.category}${x.description ? ': ' + x.description : ''}`, x.amount, can ? kebab('exp', x.id) : ''))}
      ${line('Total accounted', Number(s.returned) + Number(s.spent))}
      <div class="kv"><span>Outstanding</span><span><b class="${open ? 'out' : 'in'}">${money(s.outstanding)}</b> <span class="tag ${open ? 'urgent' : 'ok'}">${open ? 'Open' : 'Completed'}</span></span></div>
    </div>
    ${can && open ? html`<div class="actions"><button class="btn" data-addret>Add return</button><button class="btn" data-addexp>Add spending</button></div>` : ''}`);
  m.body.addEventListener('click', e => {
    const g = e.target.closest('[data-given]'), r = e.target.closest('[data-ret]'), x = e.target.closest('[data-exp]');
    if (g) openTxnMenu(s.id, refresh);
    else if (r) openTxnMenu(r.dataset.ret, refresh);
    else if (x) openExpenseMenu(exps.find(y => y.id === x.dataset.exp), refresh);
    else if (e.target.closest('[data-addret]')) openTxnForm('cash_from_boss', null, { session: id, onDone: refresh });
    else if (e.target.closest('[data-addexp]')) openBreakdown(id, { onDone: refresh });
  });
}

/* ---------- cash count (reconciliation) ---------- */
A.openCount = async uid => {
  if (!A.canFinance()) return;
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
    refreshPage();
  }));
};

/* ---------- shared click handling ---------- */
const bind = root => { root.onclick = e => {
  const t = e.target.closest('[data-txn]'), k = e.target.closest('[data-menu]'), s = e.target.closest('[data-sess]');
  if (k) openTxnMenu(k.dataset.menu);
  else if (s) openSession(s.dataset.sess);
  else if (t) location.hash = '#/ledger/' + t.dataset.txn;
}; };

/* ---------- ledger page ---------- */
A.ledgerFilter = { month: '', user: '', type: '', q: '' };
const walletRow = s => html`<div class="kv" style="display:block"><div class="split"><span>${s.full_name}${s.user_id === A.me.id ? ' (you)' : ''} should hold</span><b>${money(s.balance)}</b></div>
  <div class="row-sub">${A.bosses()[0] ? A.bosses()[0].full_name : 'Boss'} sent ${money(s.received)}</div></div>`;
const sessionRow = s => {
  const body = html`<button class="row" data-sess="${s.id}"><div class="row-main"><div class="row-title">${sessionName(s)}${s.status === 'completed' ? html`<span class="tag ok">Completed</span>` : html`<span class="tag urgent">Open</span>`}</div>
    <div class="row-sub">${A.fdate(s.given_at)}: given ${money(s.given)}, returned ${money(s.returned)}, spent ${money(s.spent)}</div></div>
    <div class="amt ${s.outstanding > 0 ? 'out' : ''}">${s.outstanding > 0 ? money(s.outstanding) + ' left' : ''}</div></button>`;
  return A.canFinance() ? html`<div class="row-wrap">${body}${kebab('menu', s.id)}</div>` : body;
};

A.routes.ledger = async (view, arg, nav) => {
  const st = A.ledgerFilter, can = A.canFinance();
  const types = [['money_received', 'Money Received'], ['business_expense', 'Expenses'], ['transfer', 'Internal Transfer'], ['cash_to_boss', 'Cash Given'], ['cash_from_boss', 'Cash Returned']];
  view.innerHTML = html`
    <div class="page-head"><h1>Ledger</h1>${can ? html`<button class="btn primary" id="add">${A.ic('plus')} Add</button>` : html`<span class="muted">View only</span>`}</div>
    <div class="rows" id="wallets"></div>
    <div class="section"><h2>Cash sessions</h2></div><div class="rows" id="sessions"></div>
    <div class="section"><h2>All entries</h2></div>
    <div class="filters">
      <input type="month" id="fMonth" value="${st.month}" aria-label="Month">
      <select id="fUser" aria-label="Person"><option value="">Everyone</option>${A.team.map(p => html`<option value="${p.id}" ${st.user === p.id ? 'selected' : ''}>${p.full_name}</option>`)}</select>
      <select id="fType" aria-label="Type" style="grid-column:1/-1"><option value="">All types</option>${types.map(([k, l]) => html`<option value="${k}" ${st.type === k ? 'selected' : ''}>${l}</option>`)}</select>
      <input type="search" id="fQ" placeholder="Search notes" value="${st.q}" aria-label="Search notes">
    </div>
    <div class="rows" id="results"></div>`;
  if (can) $('#add').onclick = A.openAddMenu;
  bind(view);
  const load = async () => {
    let q = A.sb.from('ledger_signed').select('*').order('occurred_at', { ascending: false }).limit(300);
    if (st.month) q = q.eq('month', st.month);
    if (st.type) q = q.eq('txn_type', st.type);
    if (st.user) q = q.or(`from_user.eq.${st.user},to_user.eq.${st.user}`);
    if (st.q) q = q.ilike('description', '%' + st.q.replace(/[%,()]/g, ' ') + '%');
    const [rows, sums, sess] = await Promise.all([
      A.cached('ledger:' + JSON.stringify(st), () => q),
      A.cached('member_summary', () => A.sb.from('member_summary').select('*')),
      A.cached('sessions', () => A.sb.from('cash_sessions').select('*').order('given_at', { ascending: false }).limit(30))
    ]);
    $('#wallets').innerHTML = html`${sums.filter(s => s.role !== 'boss').map(s => walletRow(s))}`;
    const ordered = sess.slice().sort((a, b) => a.status === b.status ? 0 : a.status === 'open' ? -1 : 1);
    $('#sessions').innerHTML = ordered.length ? html`${ordered.map(s => sessionRow(s))}` : html`<div class="empty">No cash has been given out yet.</div>`;
    $('#results').innerHTML = rows.length ? html`${rows.map(t => txnRow(t, true))}` : html`<div class="empty">No entries match these filters.</div>`;
  };
  $('#fMonth').onchange = e => { st.month = e.target.value; load(); };
  $('#fUser').onchange = e => { st.user = e.target.value; load(); };
  $('#fType').onchange = e => { st.type = e.target.value; load(); };
  $('#fQ').oninput = A.debounce(e => { st.q = e.target.value.trim(); load(); }, 300);
  A.onRefresh = load;
  await load();
  if (nav && arg) openTxn(arg);
};

/* ---------- dashboard ---------- */
const triangle = (sums, funds) => {
  const boss = sums.find(s => s.role === 'boss');
  const mine = sums.find(s => s.user_id === A.me.id && s.role !== 'boss');
  const others = sums.filter(s => s.role !== 'boss' && (!mine || s.user_id !== mine.user_id));
  const bl = mine || others.shift(), br = others.shift();
  const node = (s, x, y) => !s ? '' : s.role === 'boss'
    ? html`<div class="node ${s.user_id === A.me.id ? 'me' : ''}" style="left:${x}%;top:${y}%"><b>${s.full_name}</b><span class="num">${money(funds.total_received)}</span><small>sent to the team</small></div>`
    : html`<div class="node ${s.user_id === A.me.id ? 'me' : ''}" style="left:${x}%;top:${y}%"><b>${s.full_name}${s.user_id === A.me.id ? ' (you)' : ''}</b><span class="num">${money(s.balance)}</span><small>should hold</small></div>`;
  return html`<div class="tri" role="group" aria-label="Wallet balances">
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><line x1="50" y1="24" x2="22" y2="72"/><line x1="50" y1="24" x2="78" y2="72"/><line x1="30" y1="80" x2="70" y2="80"/></svg>
    <div class="tri-center"><div class="num">${money(funds.available_balance)}</div><small>team cash available</small></div>
    ${node(boss, 50, 12)}${node(bl, 20, 84)}${node(br, 80, 84)}</div>`;
};
const bookingLine = b => html`<a class="row" href="#/bookings/${b.id}"><div class="row-main"><div class="row-title">${(b.workers || {}).full_name || 'Worker'}<span class="tag">${b.status.replace('_', ' ')}</span></div><div class="row-sub">${b.site_name}, ${A.fdate(b.booking_date)}${b.hourly_rate != null ? ', ' + money(b.hourly_rate) + '/hr' : ''}, booked by ${A.nameOf(b.booked_by)}</div></div></a>`;
A.bookingLine = bookingLine;

A.routes.home = async (view, arg, nav) => {
  if (nav) view.innerHTML = html`<p class="muted">Loading…</p>`;
  const can = A.canFinance();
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
        <span>${bad ? html`<b class="out">${money(r.current_difference, true)}</b>` : ''} ${can ? html`<button class="btn small" data-count="${s.user_id}">Count</button>` : ''}</span></div>`;
    });
    const unrec = recon.reduce((a, r) => a + Math.abs(r.current_difference), 0);
    view.innerHTML = html`
      <div class="page-head"><h1>Hi ${A.me.full_name}</h1>${can ? html`<button class="btn primary" id="add">${A.ic('plus')} Add</button>` : ''}</div>
      ${triangle(sums, funds)}
      <div class="rows">
        <div class="kv"><span>Total received from ${A.bosses()[0] ? A.bosses()[0].full_name : 'Boss'}</span><b>${money(funds.total_received)}</b></div>
        <div class="kv"><span>Total expenses</span><b>${money(funds.total_expenses)}</b></div>
        <div class="kv"><span>Cash given out</span><b>${money(funds.cash_given)}</b></div>
        <div class="kv"><span>Cash returned</span><b>${money(funds.cash_returned)}</b></div>
        <div class="kv"><span>Cash still outstanding</span><b class="${funds.cash_outstanding > 0 ? 'out' : ''}">${money(funds.cash_outstanding)}</b></div>
        <div class="kv"><span>Unreconciled difference</span><b class="${unrec > 0.005 ? 'out' : ''}">${money(unrec)}</b></div>
      </div>
      <div class="section"><h2>Cash check</h2></div><div class="rows">${cashRows.length ? cashRows : html`<div class="empty">No team members yet.</div>`}</div>
      <div class="section"><h2>Recent entries</h2><a href="#/ledger">See all</a></div>
      <div class="rows">${recent.length ? recent.map(t => txnRow(t)) : html`<div class="empty">No entries yet.</div>`}</div>
      <div class="section"><h2>Today’s bookings</h2><a href="#/bookings">See all</a></div>
      <div class="rows">${todayB.length ? todayB.map(bookingLine) : html`<div class="empty">No workers booked for today.</div>`}</div>
      <div class="section"><h2>Upcoming bookings</h2></div>
      <div class="rows">${nextB.length ? nextB.map(bookingLine) : html`<div class="empty">Nothing booked ahead.</div>`}</div>
      <div class="section"><h2>Open reminders</h2><a href="#/reminders">See all</a></div>
      <div class="rows">${rems.length ? rems.map(r => html`<a class="row" href="#/reminders/${r.id}"><div class="row-main"><div class="row-title">${r.title}${r.display_status === 'overdue' ? html`<span class="tag urgent">Overdue</span>` : ''}</div><div class="row-sub">${A.fdt(r.due_at)}</div></div></a>`) : html`<div class="empty">All clear.</div>`}</div>
      <div class="section"><h2>Notice board</h2><a href="#/notices">See all</a></div>
      <div class="rows">${notices.length ? notices.map(n => html`<a class="row" href="#/notices/${n.id}"><div class="row-main"><div class="row-title">${n.title}${n.priority !== 'normal' ? html`<span class="tag ${n.priority === 'urgent' ? 'urgent' : 'warn'}">${n.priority}</span>` : ''}</div><div class="row-sub">${A.fdt(n.created_at)}</div></div></a>`) : html`<div class="empty">No notices.</div>`}</div>`;
    if (can) $('#add').onclick = A.openAddMenu;
    bind(view);
    $$('[data-count]', view).forEach(b => b.onclick = () => A.openCount(b.dataset.count));
  };
  A.onRefresh = load;
  await load();
};
})();
