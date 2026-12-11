// Service worker: keeps the app's own files on the phone so it opens without
// signal. Google sign-in, Drive and PDF making still need the internet; the
// app itself keeps unsent plants in an outbox until then.
const VERSION = 'nqr-shell-v1';
const SHELL = ['/index.html', '/app.js', '/style.css', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
const QR_CACHE = 'nqr-qr-v1';
const NETWORK_TIMEOUT = 3500;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([VERSION, QR_CACHE, 'nqr-thumbs']);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

// Try the network first (so updates arrive), but fall back to the saved copy
// when there is no signal or the signal is too weak to answer in time.
async function networkFirst(request, cacheKey) {
  const cache = await caches.open(VERSION);
  try {
    const response = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), NETWORK_TIMEOUT)),
    ]);
    if (response.ok && !response.redirected) cache.put(cacheKey || request, response.clone());
    return response;
  } catch (e) {
    const saved = await cache.match(cacheKey || request, { ignoreSearch: true });
    if (saved) return saved;
    throw e;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // Google, fonts: left to the browser

  if (request.mode === 'navigate') {
    // Pages: the app is a single page, so any address can be answered with it.
    event.respondWith((async () => {
      try {
        return await Promise.race([
          fetch(request),
          new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), NETWORK_TIMEOUT)),
        ]);
      } catch (e) {
        const saved = await caches.match('/index.html');
        if (saved) return saved;
        throw e;
      }
    })());
    return;
  }
  if (url.pathname === '/api/config') {
    event.respondWith(networkFirst(request, '/api/config'));
    return;
  }
  if (url.pathname === '/api/qr.svg') {
    // A QR picture for a given link never changes.
    event.respondWith((async () => {
      const cache = await caches.open(QR_CACHE);
      const saved = await cache.match(request);
      if (saved) return saved;
      const response = await fetch(request);
      if (response.ok) cache.put(request, response.clone());
      return response;
    })());
    return;
  }
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(networkFirst(request));
});
