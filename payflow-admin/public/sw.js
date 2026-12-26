/*
 * PayFlow Admin — Service Worker
 *
 * Conservative caching for a PCI-compliant financial admin panel:
 *   - Static build assets (JS/CSS/fonts/images/icons): cache-first, fast repeat loads.
 *   - App-shell navigations: network-first, fall back to the cached shell when offline.
 *   - API / dynamic / authenticated requests: NEVER cached (network-only).
 *
 * Bump CACHE_VERSION on each release to invalidate stale shells.
 */
const CACHE_VERSION = 'payflow-3';
const SHELL_CACHE = `payflow-shell-${CACHE_VERSION}`;
const ASSET_CACHE = `payflow-assets-${CACHE_VERSION}`;

// Minimal shell precached at install. Hashed JS/CSS are picked up at runtime.
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/icons/apple-touch-icon.png',
];

// Same-origin static asset extensions safe to cache.
const ASSET_RE = /\.(?:js|css|woff2?|ttf|otf|eot|png|jpe?g|gif|svg|webp|ico)$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== SHELL_CACHE && k !== ASSET_CACHE)
            .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only handle GET; everything else (POST/PUT/etc.) goes straight to network.
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never touch cross-origin requests (CDNs handle their own caching; APIs stay network-only).
  if (url.origin !== self.location.origin) return;

  // Never cache API / auth / sensitive endpoints, even if same-origin.
  if (/\/(api|base|auth|user_management)\//i.test(url.pathname)) return;

  // App-shell navigations: network-first with offline fallback to the cached shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match(request).then((r) => r || caches.match('/index.html')))
    );
    return;
  }

  // Static assets: cache-first, then populate cache from network.
  if (ASSET_RE.test(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(ASSET_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        });
      })
    );
  }
});
