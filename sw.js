const CACHE_PREFIX = 'conquian-app-';
const CACHE_NAME = CACHE_PREFIX + '1';
const scope = self.registration.scope;
const home = new URL('./', scope).href;
const assets = [
  'game.js', 'register-worker.js', 'tailwind.js', 'styles.css',
  'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'
].map(path => new URL(path, scope).href);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll([home, ...assets].map(url => new Request(url, {
      cache: 'reload',
      redirect: 'error'
    })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const navigation = request.mode === 'navigate' && url.origin === new URL(home).origin
    && (url.pathname === new URL(home).pathname || url.pathname === new URL('index.html', scope).pathname);
  if (!navigation && !assets.includes(url.href)) return;

  event.respondWith((async () => {
    try {
      return await fetch(request);
    } catch (error) {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(navigation ? home : url.href);
      if (cached) return cached;
      throw error;
    }
  })());
});
