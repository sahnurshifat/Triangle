(function () {
'use strict';
const { html, $, $$, money } = A;
const T = A.TYPES;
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

const tot = (rows, types, side, id) => rows
  .filter(r => types.includes(r.txn_type) && (!side || r[side] === id))
  .reduce((a, r) => a + Number(r.signed_amount), 0);

function build(rows, wallets, status, counts) {
  const s = {
    received: tot(rows, ['money_received']), business: tot(rows, ['business_expense']), workers: tot(rows, ['worker_salary']),
    personal: tot(rows, ['personal_salary']), transfers: tot(rows, ['transfer']),
    toBoss: tot(rows, ['cash_to_boss']), fromBoss: tot(rows, ['cash_from_boss'])
  };
  s.remaining = wallets.filter(w => (A.team.find(p => p.id === w.user_id) || {}).role !== 'boss').reduce((a, w) => a + Number(w.balance), 0);
  s.unreconciled = status.reduce((a, r) => a + Math.abs(Number(r.current_difference)), 0);
  const members = A.team.map(p => ({
    Member: p.full_name + (p.role === 'boss' ? ' (Boss)' : ''),
    'Received from Boss': tot(rows, ['money_received'], 'eff_to', p.id),
    'Business expenses': tot(rows, ['business_expense'], 'eff_from', p.id),
    'Worker salaries': tot(rows, ['worker_salary'], 'eff_from', p.id),
    'Personal salary taken': tot(rows, ['personal_salary'], 'eff_from', p.id),
    'Transferred out': tot(rows, ['transfer'], 'eff_from', p.id),
    'Transferred in': tot(rows, ['transfer'], 'eff_to', p.id),
    'Cash given to Boss': tot(rows, ['cash_to_boss'], 'eff_from', p.id),
    'Cash received from Boss': tot(rows, ['cash_from_boss'], 'eff_to', p.id),
    'Ledger balance now': p.role === 'boss' ? null : Number((wallets.find(w => w.user_id === p.id) || {}).balance || 0)
  }));
  const summary = [
    ['Total money received', s.received], ['Total business expenses', s.business], ['Total worker salaries', s.workers],
    ['Total personal salaries / withdrawals', s.personal], ['Total internal transfers', s.transfers],
    ['Cash given to Boss', s.toBoss], ['Cash received from Boss', s.fromBoss], ['Net money returned to Boss', s.toBoss - s.fromBoss],
    ['Remaining balance held by team (now)', s.remaining], ['Unreconciled amount (now)', s.unreconciled]
  ];
  return { rows, wallets, status, counts, s, members, summary };
}

const line = r => ({
  Date: new Date(r.occurred_at).toLocaleDateString('en-GB'), Time: new Date(r.occurred_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
  Type: T[r.txn_type].label, From: A.nameOf(r.eff_from), To: A.nameOf(r.eff_to), Amount: Number(r.signed_amount),
  Description: r.description || '', 'Added by': A.nameOf(r.created_by), Status: r.reverses_id ? 'Reversal' : r.is_reversed ? 'Reversed' : ''
});
const withTotal = rows => rows.length ? rows.concat([{ Date: '', Time: '', Type: '', From: '', To: '', Amount: rows.reduce((a, r) => a + r.Amount, 0), Description: 'Total', 'Added by': '', Status: '' }]) : rows;
const pick = (d, types) => d.rows.filter(r => types.includes(r.txn_type)).map(line);
const monthLabel = () => new Date(month + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

function workbook(d) {
  const wb = XLSX.utils.book_new();
  const add = (name, rows, moneyCols) => {
    const list = rows.length ? rows : [{ Note: 'No entries this month' }];
    const ws = XLSX.utils.json_to_sheet(list);
    const keys = Object.keys(list[0]);
    ws['!cols'] = keys.map(k => ({ wch: Math.min(42, list.reduce((m, r) => Math.max(m, String(r[k] ?? '').length), k.length) + 2) }));
    const range = XLSX.utils.decode_range(ws['!ref']);
    keys.forEach((k, ci) => { if (moneyCols.includes(k)) for (let r = 1; r <= range.e.r; r++) { const c = ws[XLSX.utils.encode_cell({ r, c: ci })]; if (c && typeof c.v === 'number') c.z = '"£"#,##0.00;[Red]-"£"#,##0.00'; } });
    XLSX.utils.book_append_sheet(wb, ws, name);
    return ws;
  };
  const memberMoney = Object.keys(d.members[0] || {}).filter(k => k !== 'Member');
  add('Summary', [{ Item: 'Month', Amount: monthLabel() }].concat(d.summary.map(([Item, Amount]) => ({ Item, Amount }))), ['Amount']);
  add('All Transactions', d.rows.map(line), ['Amount']);
  add('Income', withTotal(pick(d, ['money_received', 'refund'])), ['Amount']);
  add('Expenses', withTotal(pick(d, ['business_expense', 'worker_salary'])), ['Amount']);
  add('Transfers', pick(d, ['transfer', 'cash_to_boss', 'cash_from_boss']), ['Amount']);
  add('Personal Withdrawals', withTotal(pick(d, ['personal_salary'])), ['Amount']);
  add('Member-wise Summary', d.members, memberMoney);
  const rec = d.counts.map(c => ({ Kind: 'Cash count', Member: A.nameOf(c.user_id), 'Counted on': new Date(c.counted_at).toLocaleString('en-GB'), 'Cash counted': Number(c.actual_amount), 'Ledger expected': Number(c.expected_amount), Difference: Number(c.difference), Note: c.note || '' }))
    .concat(d.status.map(c => ({ Kind: 'Latest status (now)', Member: c.full_name, 'Counted on': new Date(c.counted_at).toLocaleString('en-GB'), 'Cash counted': Number(c.actual_amount), 'Ledger expected': Number(c.current_expected), Difference: Number(c.current_difference), Note: '' })));
  add('Monthly Reconciliation', rec, ['Cash counted', 'Ledger expected', 'Difference']);
  return wb;
}

function makePdf(d) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const p = n => (n < 0 ? '-' : '') + '£' + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const head = { fillColor: [38, 70, 217] };
  doc.setFontSize(18); doc.text('Triangle monthly report', 40, 48);
  doc.setFontSize(11); doc.text(monthLabel(), 40, 66);
  doc.autoTable({ startY: 82, head: [['Item', 'Amount']], body: d.summary.map(([i, a]) => [i, p(a)]), theme: 'grid', headStyles: head, columnStyles: { 1: { halign: 'right' } } });
  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 22, theme: 'grid', styles: { fontSize: 7.5 }, headStyles: head,
    head: [['Member', 'Received', 'Business', 'Workers', 'Personal', 'Out', 'In', 'To Boss', 'From Boss', 'Balance']],
    body: d.members.map(m => Object.values(m).map((v, i) => i === 0 ? v : v === null ? '-' : p(v)))
  });
  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 22, theme: 'striped', styles: { fontSize: 8 }, headStyles: head, columnStyles: { 4: { halign: 'right' } },
    head: [['Date', 'Type', 'From', 'To', 'Amount', 'Note']],
    body: d.rows.map(r => { const l = line(r); return [l.Date, l.Type + (l.Status ? ` (${l.Status})` : ''), l.From, l.To, p(l.Amount), l.Description]; })
  });
  return doc.output('blob');
}

A.routes.reports = async view => {
  view.innerHTML = html`<div class="page-head"><h1>Monthly report</h1></div>
    <label class="form"><span style="font-size:14px;font-weight:600">Month</span><input type="month" id="rm" value="${month}"></label>
    <div id="rep" style="margin-top:12px"><p class="muted">Loading…</p></div>
    <div class="actions"><button class="btn primary" data-x="xlsx" disabled>Excel</button><button class="btn" data-x="csv" disabled>CSV</button><button class="btn" data-x="pdf" disabled>PDF</button></div>
    <p class="hint" style="margin-top:12px">Reversals are counted in the month they were made. Balances and the unreconciled amount show the position right now.</p>`;
  const load = async () => {
    data = null; $$('[data-x]', view).forEach(b => b.disabled = true);
    const [y, mo] = month.split('-').map(Number);
    const [rows, wallets, status, counts] = await Promise.all([
      A.fetchAll(() => A.sb.from('ledger_signed').select('*').eq('month', month).order('occurred_at').order('id')),
      A.sb.from('wallet_balances').select('user_id,balance').then(r => r.data || []),
      A.sb.from('reconciliation_status').select('*').then(r => r.data || []),
      A.sb.from('reconciliations').select('*').gte('counted_at', new Date(y, mo - 1, 1).toISOString()).lt('counted_at', new Date(y, mo, 1).toISOString()).order('counted_at').then(r => r.data || [])
    ]);
    data = build(rows, wallets, status, counts);
    $('#rep').innerHTML = html`<div class="rows">${data.summary.map(([i, a]) => html`<div class="kv"><span>${i}</span><b>${money(a)}</b></div>`)}</div>
      <div class="section"><h2>By member</h2></div>
      <div class="rows">${data.members.map(m => html`<div class="kv" style="display:block"><b style="font-size:16px;font-family:inherit">${m.Member}</b>
        <div class="row-sub">Received ${money(m['Received from Boss'])}, business ${money(m['Business expenses'])}, workers ${money(m['Worker salaries'])}, personal ${money(m['Personal salary taken'])}</div>
        <div class="row-sub">Transfers out ${money(m['Transferred out'])}, in ${money(m['Transferred in'])}, cash to Boss ${money(m['Cash given to Boss'])}</div></div>`)}</div>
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
