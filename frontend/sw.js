// Service worker: only keeps the app shell, so the Photobox starts like an app.
// API calls and photos always go straight to the backend and are never cached.
const CACHE = 'photobox-v20';
const SHELL = ['/', '/css/app.css', '/config.js', '/js/app.js', '/js/legacy.js', '/js/ui.js', '/js/api.js', '/js/photo.js', '/js/layout.js', '/js/theme.js', '/js/i18n.js', '/i18n/de.json', '/i18n/en.json',
  '/js/views/start.js', '/js/views/gast.js', '/js/views/box.js', '/js/views/anmelden.js', '/js/views/foto.js', '/js/views/admin.js', '/js/views/recht.js',
  '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // Network first (so updates arrive right away), otherwise the stored shell
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('/'))));
});
