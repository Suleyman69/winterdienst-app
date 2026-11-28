/* Offline-App-Shell. Bei jeder Änderung die Versionsnummer erhöhen (auch in js/app.js). */
const CACHE = 'wdpro-1.3.1';
const ASSETS = [
  './', 'index.html', 'app.css', 'manifest.webmanifest',
  'vendor/fflate.min.js', 'vendor/jspdf.umd.min.js',
  'js/core.js', 'js/geo.js', 'js/db.js', 'js/zip.js', 'js/xlsx.js', 'js/pdf.js', 'js/fotodoc.js', 'js/fotoexport.js', 'js/app.js',
  'fonts/LiberationSans-Regular.ttf', 'fonts/LiberationSans-Bold.ttf',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache =>
    cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n.startsWith('wdpro-') && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

/* Kein automatischer Wechsel mitten im Einsatz: nur auf Wunsch aktualisieren. */
self.addEventListener('message', event => { if (event.data === 'update') self.skipWaiting(); });

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  const key = request.mode === 'navigate' ? 'index.html' : request;
  event.respondWith(caches.open(CACHE)
    .then(cache => cache.match(key, { ignoreSearch: true }))
    .then(hit => hit || fetch(request)));
});
