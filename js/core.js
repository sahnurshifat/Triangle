(function () {
'use strict';
const cfg = window.APP_CONFIG;
const A = (window.A = { cfg, me: null, team: [], routes: {}, current: {}, channel: null, offline: false, onRefresh: null });
A.sb = supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
});

/* ---------- safe templating: every value is escaped unless it came from html`` ---------- */
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const part = v => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : (v === false || v == null) ? '' : esc(v);
const html = (s, ...v) => new Raw(s.reduce((o, str, i) => o + str + (i < v.length ? part(v[i]) : ''), ''));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
Object.assign(A, { html, raw: s => new Raw(s), esc, $, $$ });

const ICONS = {
  home: '<path d="M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
  ledger: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  bookings: '<path d="M7 3v4M17 3v4M4 9h16"/><rect x="4" y="5" width="16" height="16" rx="2"/>',
  reminders: '<path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 0 0 4 0"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  logo: '<path d="M12 3l10 17H2z"/>'
};
ICONS.bell = ICONS.reminders;
A.ic = n => A.raw(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ''}</svg>`);

/* ---------- formatting ---------- */
A.money = (n, signed) => {
  const v = Number(n || 0);
  const s = Math.abs(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? '−' : signed && v > 0 ? '+' : '') + cfg.CURRENCY + s;
};
A.fdate = d => !d ? '' : new Date(/^\d{4}-\d{2}-\d{2}$/.test(d) ? d + 'T00:00:00' : d)
  .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
A.fdt = d => !d ? '' : new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
A.toLocalInput = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
A.today = () => A.toLocalInput().slice(0, 10);
A.nameOf = id => id ? (A.team.find(p => p.id === id) || {}).full_name || 'Someone' : 'Outside business';
A.bosses = () => A.team.filter(p => p.role === 'boss');
// Finance entries can be added, edited and deleted only by Shifat and Sajjad (role member). Liam can only view.
A.canFinance = () => !!A.me && A.me.role === 'member';
A.errText = e => {
  const m = (e && e.message) || String(e);
  if (/row-level security|permission denied|Only Shifat/i.test(m)) return 'You don’t have permission to do that.';
  if (/failed to fetch|network|load failed/i.test(m)) return 'No connection. Check your internet and try again.';
  return m;
};
A.members = () => A.team.filter(p => p.role !== 'boss');
A.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/* ---------- UI primitives ---------- */
A.toast = (msg, kind = '') => {
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.textContent = msg;
  $('#toasts').append(t); setTimeout(() => t.remove(), 4200);
};
const stack = [];
A.modal = (title, content, opts = {}) => {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = html`<div class="sheet" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="sheet-head"><h2>${title}</h2><button type="button" class="icon-btn" data-close aria-label="Close">${A.ic('close')}</button></div>
    <div class="sheet-body">${content}</div></div>`;
  document.body.append(wrap); document.body.classList.add('lock');
  const api = {
    el: wrap, body: $('.sheet-body', wrap),
    close() {
      if (!wrap.isConnected) return;
      wrap.remove(); stack.splice(stack.indexOf(api), 1);
      if (!stack.length) document.body.classList.remove('lock');
      if (opts.onClose) opts.onClose();
    }
  };
  stack.push(api);
  wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('[data-close]')) api.close(); });
  return api;
};
document.addEventListener('keydown', e => { if (e.key === 'Escape' && stack.length) stack[stack.length - 1].close(); });
A.confirm = (msg, yes = 'Confirm') => new Promise(res => {
  const m = A.modal('Please confirm', html`<p>${msg}</p><div class="actions"><button class="btn" data-close>Cancel</button><button class="btn primary" data-yes>${yes}</button></div>`, { onClose: () => res(false) });
  $('[data-yes]', m.body).addEventListener('click', () => { res(true); m.close(); });
});
// Wrap an async handler: disables the button while running and shows errors as a toast.
A.guard = (btn, fn) => async e => {
  if (e && e.preventDefault) e.preventDefault();
  if (btn.disabled) return;
  btn.disabled = true;
  try { await fn(e); } catch (err) { A.toast(A.errText(err), 'err'); } finally { btn.disabled = false; }
};

/* ---------- cached reads (works offline with the last saved copy) ---------- */
A.cached = async (key, fn) => {
  const k = `tri:${A.me ? A.me.id : ''}:${key}`;
  try {
    const r = await fn();
    if (r.error) throw r.error;
    try { localStorage.setItem(k, JSON.stringify(r.data)); } catch (_) {}
    if (A.offline) { A.offline = false; A.updateBanner(); }
    return r.data;
  } catch (e) {
    const c = localStorage.getItem(k);
    if (c) { if (!A.offline) { A.offline = true; A.updateBanner(); } return JSON.parse(c); }
    throw e;
  }
};

/* ---------- attachments ---------- */
async function shrink(file) {
  if (!file.type.startsWith('image/') || file.size < 1.2e6) return file;
  try {
    const bmp = await createImageBitmap(file);
    const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
    return blob ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch (_) { return file; }
}
A.upload = async file => {
  const f = await shrink(file);
  const ext = (f.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '');
  const path = `${A.me.id}/${crypto.randomUUID()}.${ext}`;
  const { error } = await A.sb.storage.from('attachments').upload(path, f, { contentType: f.type, upsert: false });
  if (error) throw error;
  return path;
};
A.signedUrl = async path => {
  if (!path) return '';
  const { data } = await A.sb.storage.from('attachments').createSignedUrl(path, 3600);
  return data ? data.signedUrl : '';
};
A.isImage = p => /\.(jpe?g|png|webp|heic|heif)$/i.test(p || '');

// Save a generated file. iPhone/iPad PWAs share it through the share sheet; others download it.
A.saveFile = async (blob, name) => {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const file = new File([blob], name, { type: blob.type });
  if (ios && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
};

/* ---------- offline queue for ledger entries ---------- */
const QK = 'tri:txq';
A.queue = {
  get: () => { try { return JSON.parse(localStorage.getItem(QK) || '[]'); } catch (_) { return []; } },
  set: v => localStorage.setItem(QK, JSON.stringify(v))
};
A.queueTxn = row => { const q = A.queue.get(); q.push(row); A.queue.set(q); A.updateBanner(); };
A.syncQueue = async () => {
  if (A.syncing || !navigator.onLine || !A.me) return;
  A.syncing = true;
  try {
    const q = A.queue.get();
    if (!q.length) return;
    const left = []; let done = 0;
    for (const row of q) {
      if (row._err) { left.push(row); continue; }
      const { error } = await A.sb.from('transactions').insert(row);
      if (!error || error.code === '23505') { done++; continue; }
      if (/fetch|network|load failed/i.test(error.message)) left.push(row);
      else { row._err = error.message; left.push(row); A.toast('An offline entry was rejected: ' + error.message, 'err'); }
    }
    A.queue.set(left);
    if (done) { A.toast(`${done} offline ${done > 1 ? 'entries' : 'entry'} synced`, 'ok'); if (A.onRefresh) A.onRefresh(); }
  } finally { A.syncing = false; A.updateBanner(); }
};
A.updateBanner = () => {
  const b = $('#offline'); if (!b) return;
  const n = A.queue.get().length, off = !navigator.onLine || A.offline;
  b.hidden = !(off || n);
  b.textContent = [off ? 'You’re offline. Showing saved data.' : '', n ? `${n} ${n > 1 ? 'entries are' : 'entry is'} waiting to sync.` : ''].filter(Boolean).join(' ');
};

/* ---------- push notifications ---------- */
const urlB64 = s => { const p = '='.repeat((4 - s.length % 4) % 4); const b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...b].map(c => c.charCodeAt(0))); };
A.pushStatus = async () => {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await navigator.serviceWorker.ready;
  return (await reg.pushManager.getSubscription()) ? 'on' : 'off';
};
A.enablePush = async () => {
  if (!('serviceWorker' in navigator) || !('PushManager' in window))
    throw new Error('On iPhone, first tap Share, then Add to Home Screen, and open Triangle from the Home Screen.');
  if (!cfg.VAPID_PUBLIC_KEY) throw new Error('Push is not set up yet. Add the VAPID public key in js/config.js.');
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked. Allow them for Triangle in iPhone Settings.');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(cfg.VAPID_PUBLIC_KEY) });
  const j = sub.toJSON();
  const { error } = await A.sb.from('push_subscriptions').upsert(
    { user_id: A.me.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, user_agent: navigator.userAgent.slice(0, 200) },
    { onConflict: 'endpoint' });
  if (error) throw error;
};

/* ---------- shell, router, realtime ---------- */
const NAV = [['home', 'Home'], ['ledger', 'Ledger'], ['bookings', 'Bookings'], ['reminders', 'Reminders'], ['more', 'More']];
const MORE_PAGES = ['notices', 'reports', 'notifications', 'activity', 'settings'];

A.renderShell = () => {
  $('#app').innerHTML = html`<div class="shell">
    <header class="top">
      <a class="brand" href="#/home">${A.ic('logo')} Triangle</a>
      <a class="icon-btn" href="#/notifications" aria-label="Notifications">${A.ic('bell')}<span id="badge" class="badge" hidden></span></a>
    </header>
    <div id="offline" class="banner" role="status" hidden></div>
    <main id="view" tabindex="-1"></main>
    <nav class="tabs" aria-label="Main">${NAV.map(([k, l]) => html`<a href="#/${k}" data-nav="${k}">${A.ic(k)}<span>${l}</span></a>`)}</nav>
  </div>`;
  A.updateBanner();
};

A.updateBadge = async () => {
  try {
    const { count } = await A.sb.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
    const b = $('#badge');
    if (b) { b.hidden = !count; b.textContent = count > 9 ? '9+' : count; }
    if (navigator.setAppBadge) (count ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => {});
  } catch (_) {}
};

async function route(nav = true) {
  if (!A.me) return;
  const [name = 'home', arg] = location.hash.replace(/^#\/?/, '').split('/');
  const page = A.routes[name] ? name : 'home';
  A.current = { name: page, arg };
  const active = MORE_PAGES.includes(page) ? 'more' : page;
  $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === active));
  const view = $('#view');
  A.onRefresh = null;
  try { await A.routes[page](view, arg, nav); }
  catch (e) {
    console.error(e);
    view.innerHTML = html`<div class="empty"><p>This page couldn’t load.</p><p class="muted">${e.message || e}</p><button class="btn" id="retry">Try again</button></div>`;
    $('#retry').onclick = () => route();
  }
  if (nav) window.scrollTo(0, 0);
}
A.route = route;

A.subscribe = () => {
  if (A.channel) A.sb.removeChannel(A.channel);
  const refresh = A.debounce(() => { A.updateBadge(); if (A.onRefresh) A.onRefresh(); }, 400);
  const ch = A.sb.channel('triangle-live');
  ['transactions', 'session_expenses', 'bookings', 'reminders', 'notices', 'reconciliations'].forEach(t =>
    ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, refresh));
  ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + A.me.id }, p => {
    A.toast(p.new.title + (p.new.body ? ': ' + p.new.body : ''));
    refresh();
  });
  ch.subscribe();
  A.channel = ch;
};

/* ---------- auth ---------- */
A.showLogin = (msg = '') => {
  $('#app').innerHTML = html`<main class="auth">
    <svg class="logo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3l10 17H2z"/></svg>
    <h1>Triangle</h1><p class="muted">Sign in with the email your team set up for you.</p>
    <form class="form" id="login">
      <label>Email<input name="email" type="email" autocomplete="username" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      ${msg ? html`<p class="err-text">${msg}</p>` : ''}
      <button class="btn primary" type="submit">Sign in</button>
    </form></main>`;
  const f = $('#login');
  f.addEventListener('submit', A.guard($('button', f), async () => {
    const { error } = await A.sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value });
    if (error) return A.showLogin(/invalid/i.test(error.message) ? 'Email or password is incorrect.' : error.message);
    A.boot();
  }));
};
A.signOut = async () => {
  const id = A.me && A.me.id;
  if (A.channel) A.sb.removeChannel(A.channel);
  await A.sb.auth.signOut();
  Object.keys(localStorage).filter(k => k.startsWith(`tri:${id}:`)).forEach(k => localStorage.removeItem(k));
  A.me = null; A.showLogin();
};

A.boot = async () => {
  const { data: { session } } = await A.sb.auth.getSession();
  if (!session) return A.showLogin();
  A.me = { id: session.user.id };
  try { A.team = await A.cached('team', () => A.sb.from('profiles').select('id,email,full_name,role').order('created_at')); }
  catch (e) { return A.showLogin('Couldn’t reach the server. Check your connection.'); }
  const me = A.team.find(p => p.id === session.user.id);
  if (!me) {
    $('#app').innerHTML = html`<main class="auth"><h1>No access</h1><p class="muted">${session.user.email} isn’t on the team list.</p><p><button class="btn" id="out">Sign out</button></p></main>`;
    $('#out').onclick = A.signOut; return;
  }
  A.me = me;
  A.renderShell();
  A.subscribe();
  await route();
  A.updateBadge(); A.syncQueue();
};

window.addEventListener('hashchange', () => route(true));
window.addEventListener('online', () => { A.offline = false; A.updateBanner(); A.syncQueue(); if (A.onRefresh) A.onRefresh(); });
window.addEventListener('offline', A.updateBanner);
document.addEventListener('visibilitychange', () => { if (!document.hidden && A.me) { A.updateBadge(); A.syncQueue(); if (A.onRefresh) A.onRefresh(); } });
})();
