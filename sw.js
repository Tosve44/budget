// Offline support: keep a copy of the app files so it opens without internet.
// Bump VERSION whenever app files change so phones pick up the new version.
const VERSION = 'budget-v14';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'store.js', 'photos.js', 'receipt.js', 'sync.js', 'cloud.js', 'config.js', 'sales-ui.js', 'sales/match.js', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Network first, fall back to the saved copy when offline. 'no-cache' makes the phone check
// with the server every time instead of reusing its own short-term copy (GitHub Pages lets
// phones keep files for 10 minutes), so a new version shows up on the next open.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html')))
  );
});

// Sale alerts (sent by the daily job, sales/run.mjs): show the notification, open the Sales tab on tap.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Budget', {
    body: d.body || '', tag: d.tag || 'sales', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url: d.url || './#sales' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './#sales', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (new URL(c.url).origin === location.origin) { c.postMessage({ open: 'sales' }); return c.focus(); }
    }
    return self.clients.openWindow(url);
  }));
});
