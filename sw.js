// 版ごとに全部のファイルを保存し、版が混ざらないようにする
const NAME = 'tab-6f4b4354d546', FILES = ['./', 'app.js', 'core.js', 'garden.js', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'index.html', 'manifest.json', 'parse.js', 'pdfjs/pdf.min.js', 'pdfjs/pdf.worker.min.js', 'songs.js', 'sound.js', 'style.css', 'voice.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('message', e => { if (e.data === 'go') self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('tab-') && n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(NAME).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
