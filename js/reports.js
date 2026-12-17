(function () {
'use strict';
const { html, $, $$, money } = A;
const L = t => (A.TYPES[t] || { label: t }).label;
let month = A.today().slice(0, 7);
let data = null;

// Page through a query 1000 rows at a time (the API returns at most 1000 per request).
A.fetchAll = async mk => {
  let out = [], from = 0;
  for (;;) {
    const { data: d, error } = await mk().range(from, from + 999);
    if (error) throw error;
    out = out.concat(d);
    if (d.length < 1000) return out;
    from += 1000;
  }
};

const LON = { timeZone: 'Europe/London' };
const fd = d => new Date(d).toLocaleDateString('en-GB', LON);
const ft = d => new Date(d).toLocaleTimeString('en-GB', { ...LON, hour: '2-digit', minute: '2-digit' });
const total = (list, f) => list.filter(f).reduce((a, r) => a + Number(r.amount), 0);
const monthLabel = () => new Date(month + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const isExp = t => ['business_expense', 'worker_salary', 'personal_salary'].includes(t);

// Expenses = money paid directly + spending recorded under cash sessions. Transfers, cash given and cash returned are never expenses.
function build(rows, exp, sessions, wallets, status, counts) {
  const s = {
    received: total(rows, r => r.txn_type === 'money_received'),
    expenses: total(exp, () => true),
    direct: total(exp, e => e.source === 'direct'),
    cashSpent: total(exp, e => e.source === 'cash_session'),
    transfers: total(rows, r => r.txn_type === 'transfer'),
    cashGiven: total(rows, r => r.txn_type === 'cash_to_boss'),
    cashReturned: total(rows, r => r.txn_type === 'cash_from_boss'),
    outstanding: sessions.reduce((a, x) => a + Number(x.outstanding), 0)
  };
  s.remaining = wallets.filter(w => (A.team.find(p => p.id === w.user_id) || {}).role !== 'boss').reduce((a, w) => a + Number(w.balance), 0);
  s.unreconciled = status.reduce((a, r) => a + Math.abs(Number(r.current_difference)), 0);
  const cats = {};
  exp.forEach(e => { cats[e.category] = (cats[e.category] || 0) + Number(e.amount); });
  const categories = Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([Category, Amount]) => ({ Category, Amount, Share: s.expenses ? Amount / s.expenses : 0 }));
  const members = A.team.map(p => ({
    Member: p.full_name + (p.role === 'boss' ? ' (Boss)' : ''),
    'Money received': total(rows, r => r.txn_type === 'money_received' && r.to_user === p.id),
    'Expenses paid': total(exp, e => e.source === 'direct' && e.paid_by === p.id),
    'Spent from cash': total(exp, e => e.source === 'cash_session' && e.paid_by === p.id),
    'Transfers sent': total(rows, r => r.txn_type === 'transfer' && r.from_user === p.id),
    'Transfers received': total(rows, r => r.txn_type === 'transfer' && r.to_user === p.id),
    'Cash given': total(rows, r => r.txn_type === 'cash_to_boss' && r.from_user === p.id),
    'Cash received': total(rows, r => r.txn_type === 'cash_to_boss' && r.to_user === p.id),
    'Cash returned': total(rows, r => r.txn_type === 'cash_from_boss' && r.from_user === p.id),
    'Cash got back': total(rows, r => r.txn_type === 'cash_from_boss' && r.to_user === p.id),
    'Ledger balance now': p.role === 'boss' ? null : Number((wallets.find(w => w.user_id === p.id) || {}).balance || 0)
  }));
  const summary = [
    ['Total money received', s.received], ['Total expenses', s.expenses], ['Expenses paid directly', s.direct],
    ['Cash expense breakdown (spent from cash sessions)', s.cashSpent], ['Internal transfers (not an expense)', s.transfers],
    ['Cash given', s.cashGiven], ['Cash returned', s.cashReturned], ['Outstanding cash (all sessions, now)', s.outstanding],
    ['Remaining balance held by team (now)', s.remaining], ['Unreconciled amount (now)', s.unreconciled]
  ];
  return { rows, exp, sessions, monthSessions: sessions.filter(x => x.month === month), wallets, status, counts, s, categories, members, summary };
}

const sessName = (d, id) => { const x = d.sessions.find(y => y.id === id); return x ? (x.description || 'Cash to ' + A.nameOf(x.given_to)) : ''; };
const line = r => ({
  Date: fd(r.occurred_at), Time: ft(r.occurred_at), Type: L(r.txn_type), Category: r.category || '',
  From: A.nameOf(r.from_user), To: r.to_user ? A.nameOf(r.to_user) : '', Amount: Number(r.amount), Description: r.description || '', 'Added by': A.nameOf(r.created_by)
});
const expLine = (d, e) => ({
  Date: fd(e.spent_at), Category: e.category, Amount: Number(e.amount), 'Paid or spent by': A.nameOf(e.paid_by),
  Source: e.source === 'cash_session' ? 'Cash session' : 'Paid directly', 'Cash session': e.session_id ? sessName(d, e.session_id) : '', Description: e.description || ''
});
const withTotal = (list, key, blank) => list.length ? list.concat([{ ...blank, [key]: list.reduce((a, r) => a + r[key], 0), Description: 'Total' }]) : list;
const ofTypes = (d, types) => d.rows.filter(r => types.includes(r.txn_type)).map(line);
const BLANK_T = { Date: '', Time: '', Type: '', Category: '', From: '', To: '', 'Added by': '' };
const BLANK_E = { Date: '', Category: '', 'Paid or spent by': '', Source: '', 'Cash session': '' };

function workbook(d) {
  const wb = XLSX.utils.book_new();
  const add = (name, rows, moneyCols, pctCols = []) => {
    const list = rows.length ? rows : [{ Note: 'No entries this month' }];
    const ws = XLSX.utils.json_to_sheet(list);
    const keys = Object.keys(list[0]);
    ws['!cols'] = keys.map(k => ({ wch: Math.min(42, list.reduce((m, r) => Math.max(m, String(r[k] ?? '').length), k.length) + 2) }));
    const range = XLSX.utils.decode_range(ws['!ref']);
    keys.forEach((k, ci) => {
      const fmt = moneyCols.includes(k) ? '"£"#,##0.00;[Red]-"£"#,##0.00' : pctCols.includes(k) ? '0.0%' : null;
      if (fmt) for (let r = 1; r <= range.e.r; r++) { const c = ws[XLSX.utils.encode_cell({ r, c: ci })]; if (c && typeof c.v === 'number') c.z = fmt; }
    });
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  const memberMoney = Object.keys(d.members[0] || {}).filter(k => k !== 'Member');
  add('Summary', [{ Item: 'Month', Amount: monthLabel() }].concat(d.summary.map(([Item, Amount]) => ({ Item, Amount }))), ['Amount']);
  add('All Transactions', d.rows.map(line), ['Amount']);
  add('Income', withTotal(ofTypes(d, ['money_received']), 'Amount', BLANK_T), ['Amount']);
  add('Expenses', withTotal(d.exp.map(e => expLine(d, e)), 'Amount', BLANK_E), ['Amount']);
  add('Category Summary', d.categories, ['Amount'], ['Share']);
  add('Transfers', ofTypes(d, ['transfer']), ['Amount']);
  add('Cash Sessions', d.monthSessions.map(x => ({ Cash: x.description || 'Cash to ' + A.nameOf(x.given_to), 'Given on': fd(x.given_at), 'Given by': A.nameOf(x.given_by), 'Given to': A.nameOf(x.given_to),
    Given: Number(x.given), Returned: Number(x.returned), Spent: Number(x.spent), Outstanding: Number(x.outstanding), Status: x.status === 'completed' ? 'Completed' : 'Open' })), ['Given', 'Returned', 'Spent', 'Outstanding']);
  add('Member-wise Summary', d.members, memberMoney);
  const rec = d.counts.map(c => ({ Kind: 'Cash count', Member: A.nameOf(c.user_id), 'Counted on': new Date(c.counted_at).toLocaleString('en-GB', LON), 'Cash counted': Number(c.actual_amount), 'Ledger expected': Number(c.expected_amount), Difference: Number(c.difference), Note: c.note || '' }))
    .concat(d.status.map(c => ({ Kind: 'Latest status (now)', Member: c.full_name, 'Counted on': new Date(c.counted_at).toLocaleString('en-GB', LON), 'Cash counted': Number(c.actual_amount), 'Ledger expected': Number(c.current_expected), Difference: Number(c.current_difference), Note: '' })));
  add('Monthly Reconciliation', rec, ['Cash counted', 'Ledger expected', 'Difference']);
  return wb;
}

function makePdf(d) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const p = n => (n < 0 ? '-' : '') + '£' + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const head = { fillColor: [38, 70, 217] };
  const next = () => doc.lastAutoTable.finalY + 22;
  doc.setFontSize(18); doc.text('Triangle monthly report', 40, 48);
  doc.setFontSize(11); doc.text(monthLabel(), 40, 66);
  doc.autoTable({ startY: 82, head: [['Item', 'Amount']], body: d.summary.map(([i, a]) => [i, p(a)]), theme: 'grid', headStyles: head, columnStyles: { 1: { halign: 'right' } } });
  if (d.categories.length) doc.autoTable({ startY: next(), head: [['Expense category', 'Amount', 'Share']], body: d.categories.map(c => [c.Category, p(c.Amount), Math.round(c.Share * 100) + '%']), theme: 'grid', headStyles: head, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } } });
  if (d.monthSessions.length) doc.autoTable({ startY: next(), theme: 'grid', styles: { fontSize: 8 }, headStyles: head,
    head: [['Cash session', 'Given', 'Returned', 'Spent', 'Outstanding', 'Status']],
    body: d.monthSessions.map(x => [(x.description || 'Cash to ' + A.nameOf(x.given_to)) + ', ' + fd(x.given_at), p(Number(x.given)), p(Number(x.returned)), p(Number(x.spent)), p(Number(x.outstanding)), x.status === 'completed' ? 'Completed' : 'Open']) });
  doc.autoTable({ startY: next(), theme: 'grid', styles: { fontSize: 7 }, headStyles: head,
    head: [['Member', 'Received', 'Paid', 'From cash', 'Sent', 'Got', 'Cash given', 'Cash rec.', 'Returned', 'Got back']],
    body: d.members.map(m => [m.Member, ...['Money received', 'Expenses paid', 'Spent from cash', 'Transfers sent', 'Transfers received', 'Cash given', 'Cash received', 'Cash returned', 'Cash got back'].map(k => p(m[k]))]) });
  doc.autoTable({ startY: next(), theme: 'striped', styles: { fontSize: 8 }, headStyles: head, columnStyles: { 4: { halign: 'right' } },
    head: [['Date', 'Type', 'From', 'To', 'Amount', 'Note']],
    body: d.rows.map(r => { const l = line(r); return [l.Date, l.Type + (l.Category ? ': ' + l.Category : ''), l.From, l.To, p(l.Amount), l.Description]; }) });
  return doc.output('blob');
}

A.routes.reports = async view => {
  view.innerHTML = html`<div class="page-head"><h1>Monthly report</h1></div>
    <label class="form"><span style="font-size:14px;font-weight:600">Month</span><input type="month" id="rm" value="${month}"></label>
    <div id="rep" style="margin-top:12px"><p class="muted">Loading…</p></div>
    <div class="actions"><button class="btn primary" data-x="xlsx" disabled>Excel</button><button class="btn" data-x="csv" disabled>CSV</button><button class="btn" data-x="pdf" disabled>PDF</button></div>
    <p class="hint" style="margin-top:12px">Internal transfers, cash given and cash returned are not expenses. Spending recorded under a cash session counts as an expense on the date it was spent. Balances and outstanding cash show the position right now.</p>`;
  const load = async () => {
    data = null; $$('[data-x]', view).forEach(b => b.disabled = true);
    const [y, mo] = month.split('-').map(Number);
    const [rows, exp, sessions, wallets, status, counts] = await Promise.all([
      A.fetchAll(() => A.sb.from('ledger_signed').select('*').eq('month', month).order('occurred_at').order('id')),
      A.fetchAll(() => A.sb.from('expense_lines').select('*').eq('month', month).order('spent_at').order('id')),
      A.fetchAll(() => A.sb.from('cash_sessions').select('*').order('given_at').order('id')),
      A.sb.from('wallet_balances').select('user_id,balance').then(r => r.data || []),
      A.sb.from('reconciliation_status').select('*').then(r => r.data || []),
      A.sb.from('reconciliations').select('*').gte('counted_at', new Date(y, mo - 1, 1).toISOString()).lt('counted_at', new Date(y, mo, 1).toISOString()).order('counted_at').then(r => r.data || [])
    ]);
    data = build(rows, exp, sessions, wallets, status, counts);
    $('#rep').innerHTML = html`<div class="rows">${data.summary.map(([i, a]) => html`<div class="kv"><span>${i}</span><b>${money(a)}</b></div>`)}</div>
      <div class="section"><h2>Expenses by category</h2></div>
      <div class="rows">${data.categories.length ? data.categories.map(c => html`<div class="kv"><span>${c.Category}</span><span><b>${money(c.Amount)}</b> <span class="muted">${Math.round(c.Share * 100)}%</span></span></div>`) : html`<div class="empty">No expenses this month.</div>`}</div>
      <div class="section"><h2>Cash sessions given this month</h2></div>
      <div class="rows">${data.monthSessions.length ? data.monthSessions.map(x => html`<div class="kv" style="display:block"><div class="split"><b style="font-size:16px;font-family:inherit">${x.description || 'Cash to ' + A.nameOf(x.given_to)}</b><span class="tag ${x.status === 'completed' ? 'ok' : 'urgent'}">${x.status === 'completed' ? 'Completed' : 'Open'}</span></div>
        <div class="row-sub">Given ${money(x.given)}, returned ${money(x.returned)}, spent ${money(x.spent)}, outstanding ${money(x.outstanding)}</div></div>`) : html`<div class="empty">No cash was given this month.</div>`}</div>
      <div class="section"><h2>By member</h2></div>
      <div class="rows">${data.members.map(m => html`<div class="kv" style="display:block"><b style="font-size:16px;font-family:inherit">${m.Member}</b>
        <div class="row-sub">Received ${money(m['Money received'])}, paid expenses ${money(m['Expenses paid'])}, spent from cash ${money(m['Spent from cash'])}</div>
        <div class="row-sub">Transfers sent ${money(m['Transfers sent'])}, received ${money(m['Transfers received'])}</div>
        <div class="row-sub">Cash given ${money(m['Cash given'])}, received ${money(m['Cash received'])}, returned ${money(m['Cash returned'])}, got back ${money(m['Cash got back'])}</div></div>`)}</div>
      <p class="muted" style="margin-top:8px">${rows.length} ${rows.length === 1 ? 'entry' : 'entries'} in ${monthLabel()}.</p>`;
    $$('[data-x]', view).forEach(b => b.disabled = false);
  };
  $('#rm').onchange = e => { if (e.target.value) { month = e.target.value; load(); } };
  $$('[data-x]', view).forEach(b => b.addEventListener('click', A.guard(b, async () => {
    if (!data) return;
    const base = `triangle-${month}`;
    if (b.dataset.x === 'xlsx') {
      const out = XLSX.write(workbook(data), { bookType: 'xlsx', type: 'array' });
      await A.saveFile(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), base + '.xlsx');
    } else if (b.dataset.x === 'csv') {
      const csv = XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(data.rows.map(line)));
      await A.saveFile(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), base + '.csv');
    } else await A.saveFile(makePdf(data), base + '.pdf');
  })));
  A.onRefresh = load;
  await load();
};
})();
