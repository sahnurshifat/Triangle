if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(console.warn));
  // Tapping a push notification asks the open app to jump to the right page.
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data && e.data.type === 'nav') { try { const u = new URL(e.data.url); if (u.hash) location.hash = u.hash; } catch (_) {} }
  });
}
A.boot();
