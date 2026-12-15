// Garde l'application elle-même sur l'appareil : elle s'ouvre même avec un réseau faible.
// Les fonds de carte déjà vus sont aussi gardés (500 tuiles max). Les données d'analyse restent toujours fraîches.
const APP = 'pp-app-v2', TILES = 'pp-tiles-v1', MAX_TILES = 500;
self.addEventListener('install', (e) => { e.waitUntil(caches.open(APP).then((c) => c.addAll(['./', './index.html']))); self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('pp-app-') && k !== APP).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin === location.origin) {
    // réseau d'abord pour la page (mises à jour), cache sinon ; cache d'abord pour les fichiers versionnés
    const isAsset = u.pathname.includes('/assets/');
    e.respondWith((isAsset ? caches.match(e.request) : Promise.resolve(null)).then((hit) => hit || fetch(isAsset ? e.request : new Request(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })).then((r) => {
      if (r.ok) { const cp = r.clone(); caches.open(APP).then((c) => c.put(e.request, cp)); }
      return r;
    }).catch(() => caches.match(e.request).then((m) => m || caches.match('./index.html')))));
    return;
  }
  const isTile = u.hostname.endsWith('opentopomap.org') || (u.hostname === 'data.geopf.fr' && u.pathname.startsWith('/wmts'));
  if (isTile) {
    e.respondWith(caches.open(TILES).then((c) => c.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
      if (r.ok || r.type === 'opaque') { c.put(e.request, r.clone()); c.keys().then((k) => { if (k.length > MAX_TILES) k.slice(0, k.length - MAX_TILES).forEach((x) => c.delete(x)); }); }
      return r;
    }))));
  }
});
