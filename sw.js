/* Offline režim: appka sa načíta aj bez internetu. Dáta idú do Google tabuľky mimo tohto cache. */
const CACHE = 'rozpocet-v24';
const SHELL = [
  './', 'index.html', 'app.css', 'calc.js', 'app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/apple-touch-icon.png',
  'fonts/bricolage-grotesque-latin-500-normal.woff2', 'fonts/bricolage-grotesque-latin-700-normal.woff2', 'fonts/bricolage-grotesque-latin-800-normal.woff2',
  'fonts/bricolage-grotesque-latin-ext-500-normal.woff2', 'fonts/bricolage-grotesque-latin-ext-700-normal.woff2', 'fonts/bricolage-grotesque-latin-ext-800-normal.woff2'
];
const WAIT_MS = 2500; // dlhšie na sieť nečakáme – pri slabom signáli sa ukáže uložená verzia

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (new URL(req.url).origin !== location.origin) return; // Google skript ide vždy cez sieť

  // Najprv sieť (aby sa aktualizácie prejavili hneď), ale najviac WAIT_MS – potom uložená verzia.
  // Sieť dobehne na pozadí a uloží novú verziu na budúce spustenie.
  // no-cache: vždy sa opýta servera na novú verziu (inak prehliadač drží starú až 10 minút).
  const network = fetch(req.url, { cache: 'no-cache' }).then(res => {
    if (res && res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy));
    }
    return res;
  });
  e.waitUntil(network.catch(() => {}));
  e.respondWith(new Promise(resolve => {
    let done = false;
    const fallback = () => caches.match(req, { ignoreSearch: true })
      .then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : null));
    const timer = setTimeout(() => {
      fallback().then(r => { if (r && !done) { done = true; resolve(r); } });
    }, WAIT_MS);
    network.then(res => { if (!done) { done = true; clearTimeout(timer); resolve(res); } })
      .catch(() => fallback().then(r => {
        if (done) return;
        done = true; clearTimeout(timer);
        resolve(r || new Response('Offline', { status: 503, statusText: 'Offline' }));
      }));
  }));
});
