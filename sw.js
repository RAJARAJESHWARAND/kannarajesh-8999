const C = 'stem-v2';
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(C).then((c) => c.addAll(['./', 'index.html', 'addon.js', 'manifest.webmanifest', 'icon-192.png'])));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n.startsWith('stem-v') && n !== C).map((n) => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || r.url.includes('.onnx') || !r.url.startsWith('http')) return;
  const net = () => fetch(r).then((res) => {
    if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(C).then((c) => c.put(r, copy)); }
    return res;
  });
  e.respondWith(r.mode === 'navigate'
    ? net().catch(() => caches.match('index.html'))
    : caches.match(r).then((hit) => hit || net()));
});
