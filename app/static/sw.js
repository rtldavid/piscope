/* PiScope service worker: caches the app shell for instant load and offline use.
 * Live data (/api, /proxy) is never intercepted; bump CACHE when shell assets change. */
const CACHE = 'piscope-shell-v38';
const SHELL = [
  '/',
  '/admin',
  '/static/base.css',
  '/static/viewer.css',
  '/static/admin.css',
  '/static/auth.css',
  '/static/mobile.css',
  '/static/dom.js',
  '/static/camera-types.js',
  '/static/stats-catalog.js',
  '/static/player.js',
  '/static/auth-overlay.js',
  '/static/viewer-state.js',
  '/static/view-overrides.js',
  '/static/feed-indicators.js',
  '/static/stats-overlay.js',
  '/static/grid-view.js',
  '/static/auto-advance.js',
  '/static/console-bar.js',
  '/static/viewer.js',
  '/static/app.js',
  '/static/sw-register.js',
  '/static/admin-tabs.js',
  '/static/feed-form-stats.js',
  '/static/feed-form.js',
  '/static/camera-list.js',
  '/static/display-tab.js',
  '/static/remote-tab.js',
  '/static/security-tab.js',
  '/static/admin.js',
  '/manifest.webmanifest',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
  '/static/icons/apple-touch-icon.png',
  '/static/icons/favicon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/proxy/')) return;

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
