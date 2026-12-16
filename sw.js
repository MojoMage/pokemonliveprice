// Offline helper. The big, rarely-changing files (card list, picture fingerprints, text
// reader) are kept on the device so the app opens fast. Prices are never cached here:
// they are always fetched live.
const VERSION = 'pricedex-v1';
const HEAVY = /\/vendor\/tesseract\//;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; // price APIs and card pictures go straight to the network
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    if (HEAVY.test(url.pathname)) {
      // Engine + fingerprint files: use the saved copy, refresh it quietly for next time.
      const hit = await cache.match(req);
      const refresh = fetch(req).then((res) => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      }).catch(() => null);
      if (hit) {
        event.waitUntil(refresh);
        return hit;
      }
      return (await refresh) ?? Response.error();
    }
    // App pages, scripts, the card list: newest first, saved copy when offline.
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      return (await cache.match(req, { ignoreSearch: true })) ?? Response.error();
    }
  })());
});
