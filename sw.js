// Uygulama dosyalarını saklar: internet yokken de açılsın. Önce ağdan alır, güncellemeler gelsin.
const ONBELLEK = "sesli-kitap-v3";
const DOSYALAR = ["./", "index.html", "app.js", "config.js", "manifest.webmanifest", "ikon-192.png", "ikon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(ONBELLEK).then(c => c.addAll(DOSYALAR)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;  // bulut istekleri aynen geçer
  e.respondWith(
    fetch(e.request)
      .then(r => {
        if (r.ok) { const kopya = r.clone(); caches.open(ONBELLEK).then(c => c.put(e.request, kopya)); }
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
