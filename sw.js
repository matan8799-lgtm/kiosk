/* Offline shell + instant scanner: the big scanner files (about 30 MB) are kept on the phone after the first use.
   The page itself is always fetched fresh when there is a connection. Data calls to Google are never cached. */
const C = 'kiosk-v1';
const BIG = /\/(opencv\.js|ort\.wasm\.min\.js|ort-wasm-simd-threaded\.(wasm|mjs)|docaligner\.onnx|icon-\d+\.png)$/;
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(['./', 'index.html', 'manifest.webmanifest']).catch(() => {}))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (BIG.test(u.pathname)) {
    e.respondWith(caches.open(C).then(c => c.match(r, { ignoreSearch: true }).then(hit => hit || fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; }))));
    return;
  }
  if (r.mode === 'navigate' || /\/(index\.html)?$/.test(u.pathname) || u.pathname.endsWith('manifest.webmanifest')) {
    e.respondWith(fetch(r).then(res => { if (res.ok) { const cp = res.clone(); caches.open(C).then(c => c.put(r.mode === 'navigate' ? './' : r, cp)); } return res; })
      .catch(() => caches.match(r.mode === 'navigate' ? './' : r, { ignoreSearch: true }).then(h => h || caches.match('index.html'))));
  }
});
