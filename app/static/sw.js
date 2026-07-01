/* PiScope service worker — caches the app shell for instant load + offline,
 * while never touching live data (the MJPEG stream and JSON APIs).
 * Bump CACHE when shell assets change to force a refresh. */
const CACHE = 'piscope-shell-v29';
const SHELL = [
  '/',
  '/admin',
  '/static/style.css',
  '/static/app.js',
  '/static/player.js',
  '/static/admin.js',
  '/static/stats-catalog.js',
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

  // Never intercept live data: APIs and the proxied camera streams/snapshots.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/proxy/')) return;

  // Network-first for the app shell: always fresh when online (so updates show
  // on a normal reload), falling back to the cache only when offline.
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
