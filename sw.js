// Minimal offline-shell service worker for Satyanarayan Jewellers Price Desk.
// Caches the static app shell with cache-poisoning guards; live market APIs and
// catalog/products.json always hit the network so visitors see fresh rates and items.
const CACHE = 'sj-price-desk-v177';
const SHELL = [
  './index.html',
  './styles.css',
  './app.js',
  './customer-theme.js',
  './legal.html',
  './legal.js',
  './offline.html',
  './offline.js',
  './manifest.webmanifest',
  './icons/favicon-32.png',
  './data/chart-history-2000.json',
  'fonts/cormorant-garamond-latin-600-normal.woff2',
  'fonts/cormorant-garamond-latin-ext-600-normal.woff2',
  'fonts/cormorant-garamond-latin-500-italic.woff2',
  './data/chart-history-hourly.json',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/badge-96.png'
];

function isCacheable(res) {
  return Boolean(res && res.ok && res.type === 'basic');
}

// The app's own classic scripts and stylesheet — exact names, nothing else.
const SHELL_ASSET_NAMES = new Set(['shop-config.js', 'app.js', 'customer-theme.js', 'styles.css', 'legal.js', 'offline.js']);

// Which precache entry a same-origin request is for, or null. The path is compared with the
// worker's own scope, so a look-alike such as /shop/evil/app.js is never treated as the shell.
function shellAssetKey(pathname) {
  const base = self.location.href || self.location.origin;
  const scopePath = new URL('./', base).pathname;
  const path = new URL(pathname, base).pathname;
  if (!path.startsWith(scopePath)) return null;
  const name = path.slice(scopePath.length);
  return SHELL_ASSET_NAMES.has(name) ? `./${name}` : null;
}

// Only a canonical, non-redirected HTML shell may replace the offline entry point.
// Other same-origin pages (including uploaded media) must never become app HTML.
function isShellNavigation(url, res) {
  const base = self.location.href || self.location.origin;
  const shell = new URL('./index.html', base);
  const root = new URL('./', base);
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

// Tapping a price alert returns to the open customer app, or opens it.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const home = new URL('./', self.location.href);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      const app = clients.find(client => {
        const { origin, pathname } = new URL(client.url);
        return origin === home.origin && (pathname === home.pathname || pathname === `${home.pathname}index.html`);
      });
      return app ? app.focus() : self.clients.openWindow(home.href);
    })
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try {
    url = new URL(req.url, self.location.href);
  } catch {
    return;
  }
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

  // Daily rate archive: appended once a day by the Daily Rate Archive workflow, so it must
  // stay network-first (a precached copy would go stale between releases). Cache under
  // pathname so the last good copy still renders the History tab offline; when nothing is
  // cached yet, answer with an empty archive the UI shows as "no entries yet".
  if (url.pathname.endsWith('/data/rate-archive.json') || url.pathname === '/data/rate-archive.json') {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (!isCacheable(res)) return caches.match(url.pathname).then(cached => cached || res);
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(url.pathname, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(url.pathname).then(cached => cached || new Response('{"updated":null,"entries":[]}', { headers: { 'content-type': 'application/json' } })))
    );
    return;
  }

  // The app's own code, styles and shop profile: network-first with cache: 'no-cache', so app.js,
  // styles.css and shop-config.js always stay in sync with the network-first HTML shell above,
  // falling back to the precached copy offline. Matched by exact path, and each response is stored
  // under the same SHELL entry it was precached with, so nothing but a real app file can replace it.
  const shellAsset = shellAssetKey(url.pathname);
  if (shellAsset) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then(res => {
          if (!isCacheable(res)) {
            return caches.match(shellAsset).then(cached => cached || res);
          }
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(shellAsset, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(shellAsset).then(cached => cached || new Response('Offline', { status: 503 })))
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

  // Navigations: for the app shell, paint the cached copy immediately and refresh it in the
  // background. Android's launch screen (drawn before any HTML arrives) stays up until first
  // paint, so a navigation that waits on the network keeps it on screen for the whole round trip
  // — slow on mobile data. Serving the precached shell makes that first paint local, and the
  // network copy replaces it in the cache so the next launch opens the newest markup.
  //
  // Any other same-origin page navigation (legal.html, offline.html) is untouched: it goes to
  // the network, falling back to the offline page when there is nothing to show.
  if (req.mode === 'navigate') {
    const base = self.location.href || self.location.origin;
    const shell = new URL('./index.html', base);
    const root = new URL('./', base);
    const isShellRequest = !url.search && (url.pathname === shell.pathname || url.pathname === root.pathname);

    event.respondWith((async () => {
      const cachedShell = isShellRequest ? await caches.match('./index.html').catch(() => null) : null;

      if (!cachedShell) {
        try {
          const res = await fetch(req);
          if (isShellNavigation(url, res)) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put('./index.html', copy)).catch(() => {});
            return res;
          }
          if (res.ok) return res;
          const cached = await caches.match('./index.html').catch(() => null);
          return cached || res;
        } catch {
          const cached = await caches.match('./index.html').catch(() => null);
          const offline = cached || await caches.match('./offline.html').catch(() => null);
          return offline || new Response('Offline', { status: 503 });
        }
      }

      // The shell is already on disk: answer from it now, then store whatever the network returns.
      fetch(req)
        .then(res => {
          if (!isShellNavigation(url, res)) return;
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put('./index.html', copy)).catch(() => {});
        })
        .catch(() => {});

      return cachedShell;
    })());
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
