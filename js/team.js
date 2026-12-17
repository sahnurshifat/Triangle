(function () {
'use strict';
const { html, $, $$, money } = A;
const STATUSES = ['pending', 'confirmed', 'started', 'completed', 'cancelled', 'no_show'];
const sLabel = s => s.replace('_', ' ').replace(/^./, c => c.toUpperCase());
const empty = t => html`<div class="empty">${t}</div>`;
const kebab = (attr, id) => A.raw(`<button type="button" class="icon-btn kebab" data-${attr}="${A.esc(id)}" aria-label="Edit or delete">${A.ic('more')}</button>`);
const backTo = base => () => { if (location.hash.startsWith(base + '/')) history.replaceState(null, '', base); };
const statusSelect = cur => html`${STATUSES.map(s => html`<option value="${s}" ${cur === s ? 'selected' : ''}>${sLabel(s)}</option>`)}`;

/* ================= BOOKINGS & WORKERS ================= */
let bTab = 'upcoming';
A.routes.bookings = async (view, arg, nav) => {
  view.innerHTML = html`<div class="page-head"><h1>Bookings</h1><button class="btn primary" id="add">${A.ic('plus')} Book worker</button></div>
    <div class="seg">${[['today', 'Today'], ['upcoming', 'Upcoming'], ['past', 'Past'], ['workers', 'Workers']].map(([k, l]) => html`<button data-tab="${k}" class="${bTab === k ? 'on' : ''}">${l}</button>`)}</div>
    <div class="rows" id="list"></div>`;
  $('#add').onclick = openAddBooking;
  const list = $('#list');
  const load = async () => {
    const today = A.today();
    if (bTab === 'workers') {
      const ws = await A.cached('workers_full', () => A.sb.from('workers').select('*, bookings(id,rating,status)').order('full_name'));
      list.innerHTML = ws.length ? html`${ws.map(w => {
        const rated = w.bookings.filter(b => b.rating);
        const avg = rated.length ? (rated.reduce((a, b) => a + b.rating, 0) / rated.length).toFixed(1) : null;
        return html`<button class="row" data-worker="${w.id}"><div class="row-main"><div class="row-title">${w.full_name}</div>
          <div class="row-sub">${w.bookings.length} ${w.bookings.length === 1 ? 'booking' : 'bookings'}, ${w.bookings.filter(b => b.status === 'completed').length} completed${avg ? ', rated ' + avg + ' of 5' : ''}</div></div></button>`;
      })}` : empty('No workers yet. They are added when you book them.');
      return;
    }
    let q = A.sb.from('bookings').select('*, workers(full_name, phone)');
    if (bTab === 'today') q = q.eq('booking_date', today).order('created_at');
    else if (bTab === 'upcoming') q = q.gte('booking_date', today).order('booking_date').limit(100);
    else q = q.lt('booking_date', today).order('booking_date', { ascending: false }).limit(100);
    const rows = await A.cached(`bookings:${bTab}:${today}`, () => q);
    list.innerHTML = rows.length ? html`${rows.map(b => html`<div class="row-wrap">${A.bookingLine(b)}${kebab('bmenu', b.id)}</div>`)}` : empty(bTab === 'today' ? 'No workers booked for today.' : 'Nothing here yet.');
  };
  $$('[data-tab]', view).forEach(b => b.onclick = () => { bTab = b.dataset.tab; $$('[data-tab]', view).forEach(x => x.classList.toggle('on', x === b)); load(); });
  list.addEventListener('click', e => {
    const w = e.target.closest('[data-worker]'), k = e.target.closest('[data-bmenu]');
    if (k) openBookingMenu(k.dataset.bmenu); else if (w) openWorker(w.dataset.worker);
  });
  A.onRefresh = load;
  await load();
  if (nav && arg) openBooking(arg);
};

async function openAddBooking() {
  const ws = await A.cached('workers', () => A.sb.from('workers').select('id,full_name,phone').order('full_name')).catch(() => []);
  const m = A.modal('Book a worker', html`<form class="form">
    <label>Worker name<input name="worker" list="wlist" required autocomplete="off" placeholder="Pick a saved worker or type a new name"></label>
    <datalist id="wlist">${ws.map(w => html`<option value="${w.full_name}"></option>`)}</datalist>
    <label id="phoneW">Phone (only for a new worker)<input name="phone" type="tel"></label>
    <label>Site<input name="site" required></label>
    <div class="grid2"><label>Date<input name="date" type="date" value="${A.today()}" required></label>
      <label>Hourly rate (${A.cfg.CURRENCY})<input name="rate" type="number" inputmode="decimal" step="0.01" min="0"></label></div>
    <label>Status<select name="status">${statusSelect('pending')}</select></label>
    <label>Notes<textarea name="notes" rows="2"></textarea></label>
    <button class="btn primary" type="submit" style="width:100%">Save booking</button></form>`);
  const f = $('form', m.body);
  const known = () => ws.find(x => x.full_name.toLowerCase() === f.worker.value.trim().toLowerCase());
  f.worker.addEventListener('input', () => { $('#phoneW', f).hidden = !!known(); });
  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    if (!navigator.onLine) throw new Error('Booking needs an internet connection.');
    let w = known();
    if (!w) {
      const { data, error } = await A.sb.from('workers').insert({ full_name: f.worker.value.trim(), phone: f.phone.value.trim() || null }).select().single();
      if (error) throw error; w = data;
    }
    const { error } = await A.sb.from('bookings').insert({
      worker_id: w.id, site_name: f.site.value.trim(), booking_date: f.date.value,
      hourly_rate: f.rate.value === '' ? null : Number(f.rate.value), status: f.status.value, notes: f.notes.value.trim() || null
    });
    if (error) throw error;
    m.close(); A.toast('Booking saved. The others have been notified.', 'ok'); if (A.onRefresh) A.onRefresh();
  }));
}

async function openBooking(id) {
  const { data: b } = await A.sb.from('bookings').select('*, workers(id,full_name,phone)').eq('id', id).maybeSingle();
  if (!b) { A.toast('Booking not found', 'err'); return; }
  const { data: hist } = await A.sb.from('bookings').select('id,site_name,booking_date,status,feedback,rating').eq('worker_id', b.worker_id).neq('id', b.id).order('booking_date', { ascending: false }).limit(20);
  const m = A.modal(b.workers.full_name, html`
    <dl class="facts"><div><dt>Booked by</dt><dd>${A.nameOf(b.booked_by)}</dd></div>${b.workers.phone ? html`<div><dt>Phone</dt><dd><a href="tel:${b.workers.phone}">${b.workers.phone}</a></dd></div>` : ''}</dl>
    <form class="form">
      <label>Site<input name="site" value="${b.site_name}" required></label>
      <div class="grid2"><label>Date<input name="date" type="date" value="${b.booking_date}" required></label>
        <label>Hourly rate<input name="rate" type="number" inputmode="decimal" step="0.01" min="0" value="${b.hourly_rate ?? ''}"></label></div>
      <label>Status<select name="status">${statusSelect(b.status)}</select></label>
      <label>Notes<textarea name="notes" rows="2">${b.notes || ''}</textarea></label>
      <label>Feedback on this job<textarea name="feedback" rows="2">${b.feedback || ''}</textarea></label>
      <label>Rating<select name="rating"><option value="">No rating</option>${[5, 4, 3, 2, 1].map(n => html`<option value="${n}" ${b.rating === n ? 'selected' : ''}>${n} of 5</option>`)}</select></label>
      <button class="btn primary" type="submit" style="width:100%">Save changes</button></form>
    <div class="actions"><button type="button" class="btn danger" data-del>Delete this booking</button></div>
    <div class="section"><h3>Previous work with ${b.workers.full_name}</h3></div>
    <div class="rows">${hist && hist.length ? hist.map(h => html`<div class="kv" style="display:block"><b style="font-size:15px;font-family:inherit">${h.site_name}</b>
      <div class="row-sub">${A.fdate(h.booking_date)}, ${sLabel(h.status)}${h.rating ? ', rated ' + h.rating + ' of 5' : ''}</div>${h.feedback ? html`<div class="row-sub">${h.feedback}</div>` : ''}</div>`) : empty('No earlier bookings for this worker.')}</div>`,
    { onClose: backTo('#/bookings') });
  const f = $('form', m.body);
  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    const { error } = await A.sb.from('bookings').update({
      site_name: f.site.value.trim(), booking_date: f.date.value, hourly_rate: f.rate.value === '' ? null : Number(f.rate.value),
      status: f.status.value, notes: f.notes.value.trim() || null, feedback: f.feedback.value.trim() || null, rating: f.rating.value ? Number(f.rating.value) : null
    }).eq('id', b.id);
    if (error) throw error;
    m.close(); A.toast('Booking updated', 'ok'); if (A.onRefresh) A.onRefresh();
  }));
  $('[data-del]', m.body).onclick = () => { m.close(); deleteBooking(b.id); };
}

function openBookingMenu(id) {
  const m = A.modal('Booking', html`<div class="actions"><button class="btn" data-edit>Edit</button><button class="btn danger" data-del>Delete</button></div>`);
  $('[data-edit]', m.body).onclick = () => { m.close(); location.hash = '#/bookings/' + id; };
  $('[data-del]', m.body).onclick = () => { m.close(); deleteBooking(id); };
}
async function deleteBooking(id) {
  if (!(await A.confirm('Are you sure you want to delete this booking?', 'Delete'))) return;
  const { error } = await A.sb.from('bookings').delete().eq('id', id);
  if (error) { A.toast(A.errText(error), 'err'); return; }
  A.toast('Booking deleted', 'ok'); if (A.onRefresh) A.onRefresh();
}

async function openWorker(id) {
  const [{ data: w }, { data: hist }] = await Promise.all([
    A.sb.from('workers').select('*').eq('id', id).maybeSingle(),
    A.sb.from('bookings').select('id,site_name,booking_date,status,feedback,rating,hourly_rate').eq('worker_id', id).order('booking_date', { ascending: false }).limit(50)
  ]);
  if (!w) return;
  const m = A.modal(w.full_name, html`<form class="form">
    <label>Name<input name="name" value="${w.full_name}" required></label>
    <label>Phone<input name="phone" type="tel" value="${w.phone || ''}"></label>
    <label>Notes<textarea name="notes" rows="2">${w.notes || ''}</textarea></label>
    <button class="btn primary" type="submit" style="width:100%">Save worker</button></form>
    <div class="section"><h3>Booking history</h3></div>
    <div class="rows">${hist.length ? hist.map(h => html`<a class="row" href="#/bookings/${h.id}"><div class="row-main"><div class="row-title">${h.site_name}</div>
      <div class="row-sub">${A.fdate(h.booking_date)}, ${sLabel(h.status)}${h.rating ? ', rated ' + h.rating + ' of 5' : ''}</div>${h.feedback ? html`<div class="row-sub">${h.feedback}</div>` : ''}</div></a>`) : empty('No bookings yet.')}</div>`);
  m.body.addEventListener('click', e => { if (e.target.closest('a.row')) m.close(); });
  const f = $('form', m.body);
  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    const { error } = await A.sb.from('workers').update({ full_name: f.elements.name.value.trim(), phone: f.phone.value.trim() || null, notes: f.notes.value.trim() || null }).eq('id', id);
    if (error) throw error;
    m.close(); A.toast('Worker saved', 'ok'); if (A.onRefresh) A.onRefresh();
  }));
}

/* ================= REMINDERS (personal + shared) ================= */
let rTab = 'open';
const REM_TYPES = ['General', 'Contact workers', 'Site check', 'Follow up', 'Cash', 'Client', 'Payments', 'Business update'];
const prioTag = p => p === 'normal' ? '' : html`<span class="tag ${p === 'urgent' ? 'urgent' : 'warn'}">${sLabel(p)}</span>`;
const seenIds = (views, id) => new Set(views.filter(v => v.reminder_id === id).map(v => v.user_id));

A.routes.reminders = async (view, arg, nav) => {
  view.innerHTML = html`<div class="page-head"><h1>Reminders</h1><button class="btn primary" id="add">${A.ic('plus')} Add</button></div>
    <div class="seg">${[['open', 'Open'], ['done', 'Done'], ['all', 'All']].map(([k, l]) => html`<button data-tab="${k}" class="${rTab === k ? 'on' : ''}">${l}</button>`)}</div>
    <div class="rows" id="list"></div>`;
  $('#add').onclick = () => openReminderForm(null);
  const list = $('#list');
  const load = async () => {
    const [rows, views] = await Promise.all([
      A.cached('rem:' + rTab, () => {
        let q = A.sb.from('reminders_with_status').select('*').order('due_at', { ascending: rTab === 'open' }).limit(200);
        if (rTab === 'open') q = q.in('display_status', ['pending', 'overdue']); else if (rTab === 'done') q = q.eq('status', 'completed');
        return q;
      }),
      A.cached('rem_views', () => A.sb.from('reminder_views').select('reminder_id,user_id'))
    ]);
    list.innerHTML = rows.length ? html`${rows.map(r => {
      const others = A.team.filter(p => p.id !== r.owner_id), seen = seenIds(views, r.id);
      const body = html`<button class="row" data-rem="${r.id}"><div class="row-main">
        <div class="row-title">${r.title}${prioTag(r.priority)}${r.display_status === 'overdue' ? html`<span class="tag urgent">Overdue</span>` : ''}${r.status === 'completed' ? html`<span class="tag ok">Done</span>` : ''}</div>
        <div class="row-sub">${A.fdt(r.due_at)}, ${r.visibility === 'shared' ? `shared, seen by ${others.filter(p => seen.has(p.id)).length} of ${others.length}` : 'only you'}</div></div></button>`;
      return html`<div class="row-wrap">${body}${kebab('rmenu', r.id)}</div>`;
    })}` : empty(rTab === 'done' ? 'Nothing completed yet.' : 'No open reminders.');
  };
  $$('[data-tab]', view).forEach(b => b.onclick = () => { rTab = b.dataset.tab; $$('[data-tab]', view).forEach(x => x.classList.toggle('on', x === b)); load(); });
  list.addEventListener('click', e => {
    const r = e.target.closest('[data-rem]'), k = e.target.closest('[data-rmenu]');
    if (k) openReminderMenu(k.dataset.rmenu); else if (r) openReminder(r.dataset.rem);
  });
  A.onRefresh = load;
  await load();
  if (nav && arg) openReminder(arg);
};

async function openReminderMenu(id) {
  const { data: r } = await A.sb.from('reminders_with_status').select('*').eq('id', id).maybeSingle();
  if (!r) { A.toast('Reminder not found', 'err'); return; }
  const mine = r.owner_id === A.me.id;
  const m = A.modal(r.title, html`<div class="actions"><button class="btn" data-edit>Edit</button>${mine ? html`<button class="btn danger" data-del>Delete</button>` : ''}</div>`);
  $('[data-edit]', m.body).onclick = () => { m.close(); openReminderForm(r); };
  const d = $('[data-del]', m.body);
  if (d) d.onclick = async () => {
    m.close();
    if (!(await A.confirm('Are you sure you want to delete this reminder?', 'Delete'))) return;
    const { error } = await A.sb.from('reminders').delete().eq('id', id);
    if (error) A.toast(A.errText(error), 'err'); else { A.toast('Reminder deleted', 'ok'); if (A.onRefresh) A.onRefresh(); }
  };
}

function openReminderForm(ex) {
  const edit = !!ex, mine = !edit || ex.owner_id === A.me.id;
  const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0);
  const m = A.modal(edit ? 'Edit reminder' : 'New reminder', html`<form class="form">
    <label>Title<input name="title" required maxlength="140" value="${edit ? ex.title : ''}" placeholder="For example: Contact all new workers"></label>
    <label>Details<textarea name="description" rows="2">${edit ? ex.description || '' : ''}</textarea></label>
    <label>Remind me at<input name="due" type="datetime-local" value="${A.toLocalInput(edit ? new Date(ex.due_at) : d)}" required></label>
    <div class="grid2"><label>Priority<select name="priority">${['normal', 'important', 'urgent'].map(p => html`<option value="${p}" ${edit && ex.priority === p ? 'selected' : ''}>${sLabel(p)}</option>`)}</select></label>
      <label>Type<select name="rtype">${REM_TYPES.map(t => html`<option ${edit && ex.reminder_type === t ? 'selected' : ''}>${t}</option>`)}</select></label></div>
    ${mine ? html`<label>Who sees it<select name="visibility"><option value="personal" ${edit && ex.visibility === 'personal' ? 'selected' : ''}>Only me</option><option value="shared" ${edit && ex.visibility === 'shared' ? 'selected' : ''}>All three of us</option></select></label>` : ''}
    <button class="btn primary" type="submit" style="width:100%">${edit ? 'Save changes' : 'Save reminder'}</button></form>`);
  const f = $('form', m.body);
  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    const patch = { title: f.elements.title.value.trim(), description: f.description.value.trim() || null, due_at: new Date(f.due.value).toISOString(), priority: f.priority.value, reminder_type: f.rtype.value };
    if (mine) patch.visibility = f.visibility.value;
    const { error } = edit ? await A.sb.from('reminders').update(patch).eq('id', ex.id) : await A.sb.from('reminders').insert(patch);
    if (error) throw error;
    m.close(); A.toast(edit ? 'Reminder updated' : (patch.visibility === 'shared' ? 'Shared reminder saved. The others have been notified.' : 'Reminder saved'), 'ok'); if (A.onRefresh) A.onRefresh();
  }));
}

async function openReminder(id) {
  const [{ data: r }, { data: views }] = await Promise.all([
    A.sb.from('reminders_with_status').select('*').eq('id', id).maybeSingle(),
    A.sb.from('reminder_views').select('user_id,seen_at').eq('reminder_id', id)
  ]);
  if (!r) { A.toast('Reminder not found', 'err'); return; }
  const mine = r.owner_id === A.me.id;
  if (r.visibility === 'shared' && !mine) A.sb.from('reminder_views').upsert({ reminder_id: id, user_id: A.me.id }, { onConflict: 'reminder_id,user_id', ignoreDuplicates: true }).then(() => {});
  const seen = new Set((views || []).map(v => v.user_id)); if (!mine) seen.add(A.me.id);
  const m = A.modal(r.title, html`
    <dl class="facts"><div><dt>Due</dt><dd>${A.fdt(r.due_at)}</dd></div><div><dt>Status</dt><dd>${sLabel(r.display_status)}</dd></div>
      <div><dt>Priority</dt><dd>${sLabel(r.priority)}</dd></div><div><dt>Type</dt><dd>${r.reminder_type}</dd></div>
      <div><dt>Created by</dt><dd>${A.nameOf(r.owner_id)}</dd></div>
      ${r.status === 'completed' ? html`<div><dt>Completed by</dt><dd>${A.nameOf(r.completed_by)}, ${A.fdt(r.completed_at)}</dd></div>` : ''}
      ${r.visibility === 'shared' ? A.team.filter(p => p.id !== r.owner_id).map(p => html`<div><dt>${p.full_name}</dt><dd>${seen.has(p.id) ? 'Seen' : 'Not seen yet'}</dd></div>`) : html`<div><dt>Visible to</dt><dd>Only you</dd></div>`}</dl>
    ${r.description ? html`<p>${r.description}</p>` : ''}
    <div class="actions"><button class="btn primary" data-toggle>${r.status === 'completed' ? 'Reopen' : 'Mark complete'}</button><button class="btn" data-edit>Edit</button>${mine ? html`<button class="btn danger" data-del>Delete</button>` : ''}</div>`,
    { onClose: backTo('#/reminders') });
  $('[data-edit]', m.body).onclick = () => { m.close(); openReminderForm(r); };
  const tg = $('[data-toggle]', m.body);
  tg.addEventListener('click', A.guard(tg, async () => {
    const patch = r.status === 'completed' ? { status: 'pending', completed_by: null, completed_at: null } : { status: 'completed', completed_by: A.me.id, completed_at: new Date().toISOString() };
    const { error } = await A.sb.from('reminders').update(patch).eq('id', id);
    if (error) throw error;
    m.close(); if (A.onRefresh) A.onRefresh();
  }));
  const del = $('[data-del]', m.body);
  if (del) del.addEventListener('click', A.guard(del, async () => {
    if (!(await A.confirm('Delete this reminder for good?', 'Delete'))) return;
    const { error } = await A.sb.from('reminders').delete().eq('id', id);
    if (error) throw error;
    m.close(); if (A.onRefresh) A.onRefresh();
  }));
}

/* ================= NOTICE BOARD ================= */
A.routes.notices = async (view, arg, nav) => {
  view.innerHTML = html`<div class="page-head"><h1>Notice board</h1><button class="btn primary" id="add">${A.ic('plus')} Post</button></div><div class="rows" id="list"></div>`;
  $('#add').onclick = () => openNoticeForm(null);
  const list = $('#list');
  const load = async () => {
    const [rows, reads] = await Promise.all([
      A.cached('notices', () => A.sb.from('notices').select('id,title,body,priority,visibility,owner_id,created_at').order('created_at', { ascending: false }).limit(100)),
      A.cached('notice_reads', () => A.sb.from('notice_reads').select('notice_id,user_id'))
    ]);
    list.innerHTML = rows.length ? html`${rows.map(n => {
      const seen = new Set(reads.filter(x => x.notice_id === n.id).map(x => x.user_id));
      const unread = n.owner_id !== A.me.id && !seen.has(A.me.id);
      const body = html`<button class="row" data-notice="${n.id}"><div class="row-main"><div class="row-title">${unread ? html`<span class="dot" title="Unread"></span>` : ''}${n.title}${prioTag(n.priority)}${n.visibility === 'personal' ? html`<span class="tag">Only you</span>` : ''}</div>
        <div class="row-sub clip">${n.body || ''}</div><div class="row-sub">${A.nameOf(n.owner_id)}, ${A.fdt(n.created_at)}</div></div></button>`;
      return n.owner_id === A.me.id ? html`<div class="row-wrap">${body}${kebab('nmenu', n.id)}</div>` : body;
    })}` : empty('No notices yet.');
  };
  list.addEventListener('click', e => {
    const n = e.target.closest('[data-notice]'), k = e.target.closest('[data-nmenu]');
    if (k) openNoticeMenu(k.dataset.nmenu); else if (n) openNotice(n.dataset.notice);
  });
  A.onRefresh = load;
  await load();
  if (nav && arg) openNotice(arg);
};

async function openNoticeMenu(id) {
  const { data: n } = await A.sb.from('notices').select('*').eq('id', id).maybeSingle();
  if (!n) { A.toast('Notice not found', 'err'); return; }
  const m = A.modal(n.title, html`<div class="actions"><button class="btn" data-edit>Edit</button><button class="btn danger" data-del>Delete</button></div>`);
  $('[data-edit]', m.body).onclick = () => { m.close(); openNoticeForm(n); };
  $('[data-del]', m.body).onclick = async () => {
    m.close();
    if (!(await A.confirm('Are you sure you want to delete this notice?', 'Delete'))) return;
    const { error } = await A.sb.from('notices').delete().eq('id', id);
    if (error) A.toast(A.errText(error), 'err'); else { A.toast('Notice deleted', 'ok'); if (A.onRefresh) A.onRefresh(); }
  };
}

function openNoticeForm(ex) {
  const edit = !!ex;
  const m = A.modal(edit ? 'Edit notice' : 'Post a notice', html`<form class="form">
    <label>Title<input name="title" required maxlength="140" value="${edit ? ex.title : ''}"></label>
    <label>Message<textarea name="body" rows="4">${edit ? ex.body || '' : ''}</textarea></label>
    <div class="grid2"><label>Priority<select name="priority">${['normal', 'important', 'urgent'].map(p => html`<option value="${p}" ${edit && ex.priority === p ? 'selected' : ''}>${sLabel(p)}</option>`)}</select></label>
      <label>Who sees it<select name="visibility"><option value="shared" ${edit && ex.visibility === 'personal' ? '' : 'selected'}>All three of us</option><option value="personal" ${edit && ex.visibility === 'personal' ? 'selected' : ''}>Only me</option></select></label></div>
    <label>Attachment (optional)<input name="file" type="file" accept="image/*,application/pdf"></label>
    ${edit && ex.attachment_path ? html`<p class="hint">A file is already attached. Pick a new one only to replace it.</p>` : ''}
    ${edit ? '' : html`<label class="inline" id="notifyW"><input type="checkbox" name="notify" checked> Send a push notification to everyone</label>`}
    <button class="btn primary" type="submit" style="width:100%">${edit ? 'Save changes' : 'Post notice'}</button></form>`);
  const f = $('form', m.body);
  if (!edit) f.visibility.addEventListener('change', () => { $('#notifyW', f).hidden = f.visibility.value !== 'shared'; });
  f.addEventListener('submit', A.guard($('[type=submit]', f), async () => {
    if (!navigator.onLine) throw new Error('Saving a notice needs an internet connection.');
    const file = f.file.files[0];
    const patch = { title: f.elements.title.value.trim(), body: f.body.value.trim() || null, priority: f.priority.value, visibility: f.visibility.value };
    if (file) patch.attachment_path = await A.upload(file);
    let error;
    if (edit) ({ error } = await A.sb.from('notices').update(patch).eq('id', ex.id));
    else ({ error } = await A.sb.from('notices').insert({ ...patch, attachment_path: patch.attachment_path || null, notify_all: f.visibility.value === 'shared' && f.notify.checked }));
    if (error) throw error;
    m.close(); A.toast(edit ? 'Notice updated' : 'Notice posted', 'ok'); if (A.onRefresh) A.onRefresh();
  }));
}

async function openNotice(id) {
  const [{ data: n }, { data: reads }] = await Promise.all([
    A.sb.from('notices').select('*').eq('id', id).maybeSingle(),
    A.sb.from('notice_reads').select('user_id').eq('notice_id', id)
  ]);
  if (!n) { A.toast('Notice not found', 'err'); return; }
  const mine = n.owner_id === A.me.id;
  if (!mine) A.sb.from('notice_reads').upsert({ notice_id: id, user_id: A.me.id }, { onConflict: 'notice_id,user_id', ignoreDuplicates: true }).then(() => { if (A.onRefresh) A.onRefresh(); });
  const seen = new Set((reads || []).map(r => r.user_id)); if (!mine) seen.add(A.me.id);
  const url = await A.signedUrl(n.attachment_path);
  const m = A.modal(n.title, html`
    <p class="muted">${A.nameOf(n.owner_id)}, ${A.fdt(n.created_at)}${n.priority !== 'normal' ? ', ' + sLabel(n.priority) : ''}</p>
    ${n.body ? html`<p style="white-space:pre-wrap;margin:10px 0">${n.body}</p>` : ''}
    ${url ? (A.isImage(n.attachment_path) ? html`<a href="${url}" target="_blank" rel="noopener"><img class="receipt" src="${url}" alt="Attachment"></a>` : html`<p><a href="${url}" target="_blank" rel="noopener">Open attachment</a></p>`) : ''}
    ${n.visibility === 'shared' ? html`<dl class="facts">${A.team.filter(p => p.id !== n.owner_id).map(p => html`<div><dt>${p.full_name}</dt><dd>${seen.has(p.id) ? 'Seen' : 'Not seen yet'}</dd></div>`)}</dl>` : ''}
    ${mine ? html`<div class="actions"><button class="btn" data-edit>Edit</button><button class="btn danger" data-del>Delete notice</button></div>` : ''}`,
    { onClose: backTo('#/notices') });
  const ed = $('[data-edit]', m.body);
  if (ed) ed.onclick = () => { m.close(); openNoticeForm(n); };
  const del = $('[data-del]', m.body);
  if (del) del.addEventListener('click', A.guard(del, async () => {
    if (!(await A.confirm('Delete this notice for everyone?', 'Delete'))) return;
    const { error } = await A.sb.from('notices').delete().eq('id', id);
    if (error) throw error;
    m.close(); if (A.onRefresh) A.onRefresh();
  }));
}
})();
