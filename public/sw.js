/* GD-Index service worker — installable PWA + offline app shell.
 *
 * Strategy:
 *   /_next/static/**, /libass/**  → cache-first (content-hashed / immutable)
 *   page navigations             → network-first, falling back to the cached
 *                                  app shell when offline
 *   /api/** and non-GET          → never touched (always live)
 * The shell is only cached after a successful root load; private API data is
 * never stored by the worker.
 */
const ASSETS = 'gd-assets-v2';
const SHELL_URL = '/';

self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            const keys = await caches.keys();
            await Promise.all(keys.filter((key) => key !== ASSETS).map((key) => caches.delete(key)));
            await self.clients.claim();
        })()
    );
});

async function cacheFirst(request) {
    const cache = await caches.open(ASSETS);
    const hit = await cache.match(request);
    if (hit) return hit;
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone());
    return response;
}

async function networkFirst(request) {
    const cache = await caches.open(ASSETS);
    try {
        const response = await fetch(request);
        if (response && response.ok && new URL(request.url).pathname === SHELL_URL) {
            cache.put(SHELL_URL, response.clone());
        }
        return response;
    } catch (error) {
        const hit = (await cache.match(request)) || (await cache.match(SHELL_URL));
        if (hit) return hit;
        return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    }
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/')) return;

    if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/libass/')) {
        event.respondWith(cacheFirst(request));
        return;
    }

    if (request.mode === 'navigate') {
        event.respondWith(networkFirst(request));
    }
});
