// Minimal offline-shell service worker for Satyanarayan Jewellers Price Desk.
// Caches the static app shell with cache-poisoning guards; live market APIs and
// catalog/products.json always hit the network so visitors see fresh rates and items.
const CACHE = 'sj-price-desk-v45';
const SHELL = [
  './index.html',
  './shop-config.js',
  './legal.html',
  './offline.html',
  './manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/splash-ios-1242x2688.jpg'
];

function isCacheable(res) {
  return Boolean(res && res.ok && res.type === 'basic');
}

// Only a canonical, non-redirected HTML shell may replace the offline entry point.
// Other same-origin pages (including uploaded media) must never become app HTML.
function isShellNavigation(url, res) {
  const shell = new URL('./index.html', self.location.href);
  const root = new URL('./', self.location.href);
  return (url.pathname === shell.pathname || url.pathname === root.pathname)
    && !url.search
    && isCacheable(res)
    && !res.redirected
    && /^text\/html(?:;|$)/i.test(res.headers.get('content-type') || '');
}

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('sj-price-desk-') && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
      .then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
      .then(clients => Promise.all(clients
        .filter(client => {
          const url = new URL(client.url);
          // Do not reload the separately-scoped Admin PWA when the customer shell updates.
          return url.origin === self.location.origin && !url.pathname.includes('/admin/') && !url.pathname.endsWith('/admin');
        })
        .map(client => client.navigate(client.url).catch(() => null))))
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept the dedicated Admin PWA scope; admin/sw.js manages /admin/ independently.
  if (url.pathname.includes('/admin/') || url.pathname.endsWith('/admin')) return;

  // Always fetch live catalogue manifest from network so newly published jewellery appears immediately;
  // cache under pathname (stripping ?t= cache-buster) so offline visitors still see the last good catalog.
  if (url.pathname.endsWith('/catalog/products.json') || url.pathname === '/catalog/products.json') {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (!isCacheable(res)) return caches.match(url.pathname).then(cached => cached || res);
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(url.pathname, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(url.pathname).then(cached => cached || new Response('[]', { headers: { 'content-type': 'application/json' } })))
    );
    return;
  }

  // Statutory duty/GST is policy data: a stale cached copy would misprice every rupee figure, so
  // it always goes to the network and only a previously good cached copy may stand in offline.
  // Cache under url.pathname (stripping ?t= cache-buster) to avoid polluting cache storage and to
  // guarantee offline fallback hits.
  if (url.pathname.endsWith('/catalog/statutory-rates.json') || url.pathname === '/catalog/statutory-rates.json') {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (!isCacheable(res)) return caches.match(url.pathname).then(cached => cached || res);
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(url.pathname, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(url.pathname).then(cached => cached || Response.error()))
    );
    return;
  }

  // Keep shop-config.js network-first so updated contact details, timings and holiday closures
  // reach visitors immediately while preserving precached offline fallback.
  if (url.pathname.endsWith('/shop-config.js') || url.pathname === '/shop-config.js') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then(res => {
          if (!isCacheable(res)) {
            return caches.match('./shop-config.js').then(cached => cached || res);
          }
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put('./shop-config.js', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('./shop-config.js').then(cached => cached || new Response('Offline', { status: 503 })))
    );
    return;
  }

  // Keep manifest.webmanifest network-first so updated PWA id/scope/icons reach phones immediately.
  if (url.pathname.endsWith('/manifest.webmanifest') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (!isCacheable(res)) {
            return caches.match('./manifest.webmanifest').then(cached => cached || res);
          }
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put('./manifest.webmanifest', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('./manifest.webmanifest').then(cached => cached || new Response('Offline', { status: 503 })))
    );
    return;
  }

  // Always try the network first for navigations so users get fresh HTML when online.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (isShellNavigation(url, res)) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put('./index.html', copy)).catch(() => {});
            return res;
          }
          if (res.ok) return res;
          return caches.match('./index.html').then(cached => cached || res);
        })
        .catch(() => caches.match('./index.html')
          .then(cached => cached || caches.match('./offline.html'))
          .then(cached => cached || new Response('Offline', { status: 503 })))
    );
    return;
  }

  // Static same-origin assets: stale-while-revalidate with strict cacheability checks.
  event.respondWith(
    caches.match(req).then(cached => {
      const networkFetch = fetch(req)
        .then(res => {
          if (isCacheable(res)) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached || new Response('Offline', { status: 503 }));
      return cached || networkFetch;
    })
  );
});
