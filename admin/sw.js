// Offline-ready Service Worker for the Satyanarayan Jewellers Admin PWA (/admin/).
// Scoped independently to ./ so the Admin PWA installs side-by-side with the customer
// Price Desk PWA without interfering with customer caching or live GitHub API calls.
<<<<<<< HEAD
const CACHE = 'sj-admin-desk-v133';
=======
const CACHE = 'sj-admin-desk-v132';
>>>>>>> origin/arena/3704de53-shop
const SHELL = [
  './index.html',
  './styles.css',
  './app.js',
  './boot.js',
  '../shop-config.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

function isCacheable(res) {
  return Boolean(res && res.ok && res.type === 'basic');
}

// Which precache entry an admin code/style request is for, or null. The path is compared with
// the worker's own scope, so a look-alike such as /shop/admin/evil/app.js is never treated as
// the shell.
function coreShellAssetKey(pathname) {
  const scopePath = new URL('./', self.location.href).pathname;
  const path = new URL(pathname, self.location.href).pathname;
  if (!path.startsWith(scopePath)) return null;
  const name = path.slice(scopePath.length);
  return name === 'styles.css' || name === 'app.js' ? `./${name}` : null;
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

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(
        SHELL.map((asset) => fetch(new Request(asset, { cache: 'reload' })).then((res) => {
          if (!res.ok) throw new Error(`Shell asset failed: ${asset}`);
          return cache.put(asset, res);
        }))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('sj-admin-desk-') && key !== CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
      .then(() => (self.clients.matchAll
        ? self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        : Promise.resolve([])))
      .then((clients) => Promise.all(
        clients
          .filter((client) => {
            const url = new URL(client.url);
            return url.origin === self.location.origin
              && (url.pathname.includes('/admin/') || url.pathname.endsWith('/admin'));
          })
          .map((client) => (typeof client.navigate === 'function' ? client.navigate(client.url).catch(() => null) : null))
      ))
  );
});

self.addEventListener('message', (event) => {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Live catalogue manifest: always hit network first so newly published items appear immediately;
  // fall back to last good cached manifest when offline so the admin can still inspect inventory.
  if (url.pathname.endsWith('/catalog/products.json') || url.pathname === '/catalog/products.json') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (!isCacheable(res)) return caches.match(url.pathname).then((cached) => cached || res);
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(url.pathname, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(url.pathname).then((cached) => cached || new Response('[]', { headers: { 'content-type': 'application/json' } })))
    );
    return;
  }

  // Statutory duty & GST policy: network-first with cached fallback offline so a duty update is
  // never masked by stale-while-revalidate.
  if (url.pathname.endsWith('/catalog/statutory-rates.json') || url.pathname === '/catalog/statutory-rates.json') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (!isCacheable(res)) return caches.match(url.pathname).then((cached) => cached || res);
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(url.pathname, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(url.pathname).then((cached) => cached || Response.error()))
    );
    return;
  }

  // Keep shared shop-config.js network-first so updated showroom contact fields and holiday
  // closures reflect in Admin profile health immediately while preserving offline precache fallback.
  if (url.pathname.endsWith('/shop-config.js') || url.pathname === '/shop-config.js') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (!isCacheable(res)) {
            return caches.match('../shop-config.js').then((cached) => cached || caches.match(req)).then((cached) => cached || res);
          }
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put('../shop-config.js', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('../shop-config.js').then((cached) => cached || caches.match(req)).then((cached) => cached || new Response('Offline', { status: 503 })))
    );
    return;
  }

  // Keep Admin manifest.webmanifest network-first so updated PWA id/scope/icons reach phones immediately.
  if (url.pathname.endsWith('/manifest.webmanifest') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (!isCacheable(res)) {
            return caches.match('./manifest.webmanifest').then((cached) => cached || res);
          }
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put('./manifest.webmanifest', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('./manifest.webmanifest').then((cached) => cached || new Response('Offline', { status: 503 })))
    );
    return;
  }

  // Navigations inside the Admin PWA: network-first so updates arrive right away, offline fallback
  // to cached admin shell.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (isShellNavigation(url, res)) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put('./index.html', copy)).catch(() => {});
            return res;
          }
          if (res.ok) return res;
          return caches.match('./index.html').then((cached) => cached || res);
        })
        .catch(() => caches.match('./index.html').then((cached) => cached || new Response('Offline', { status: 503 })))
    );
    return;
  }

  // Core JS & CSS shell files: network-first with cache: 'no-cache' so admin app.js and styles.css
  // always stay in sync with network-first index.html navigations, falling back to cache offline.
  const coreAsset = coreShellAssetKey(url.pathname);
  if (coreAsset) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (isCacheable(res)) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(coreAsset, copy)).catch(() => {});
            return res;
          }
          return caches.match(coreAsset).then((cached) => cached || caches.match(req)).then((cached) => cached || res);
        })
        .catch(() => caches.match(coreAsset).then((cached) => cached || caches.match(req)).then((cached) => cached || new Response('Offline', { status: 503 })))
    );
    return;
  }

  // Static same-origin assets (icons + published catalogue media): stale-while-revalidate.
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (isCacheable(res)) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached || new Response('Offline', { status: 503 }));
      return cached || networkFetch;
    })
  );
});
