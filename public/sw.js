importScripts('/sw-assets.js')

const { version, assets } = self.SELLORA_SHELL
const cachePrefix = 'sellora-shell-'
const cacheName = cachePrefix + version
const shell = '/'
const assetPaths = new Set(assets)

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    await cache.addAll([shell, ...assets].map((path) => new Request(path, {
      cache: 'reload',
      credentials: 'omit',
    })))
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const previous = (await caches.keys()).filter((name) => name.startsWith(cachePrefix) && name !== cacheName)
    for (const name of previous.slice(0, -1)) {
      await caches.delete(name)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  if (event.data === 'activate-update') event.waitUntil(self.skipWaiting())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (/^\/(?:api|files|cdn-cgi|\.well-known)(?:\/|$)/.test(url.pathname)) return

  if (assetPaths.has(url.pathname) && !url.search) {
    const cache = caches.open(cacheName)
    const cached = cache.then((opened) => opened.match(request))
    if (/\.woff2?$/.test(url.pathname)) {
      const refreshed = fetch(request).then(async (response) => {
        if (response.ok) await (await cache).put(request, response.clone())
        return response
      })
      event.waitUntil(refreshed.catch(() => undefined))
      event.respondWith(cached.then((response) => response ?? refreshed))
    } else {
      event.respondWith(cached.then((response) => response ?? fetch(request)))
    }
  } else if (!url.search && /^\/assets\/[^/]+\.(?:js|css|woff2?)$/.test(url.pathname)) {
    // Open tabs may still request a hashed chunk from the preceding build.
    event.respondWith((async () => {
      const previous = (await caches.keys()).find((name) => name.startsWith(cachePrefix) && name !== cacheName)
      const cached = previous ? await caches.match(request, { cacheName: previous }) : undefined
      return cached ?? fetch(request)
    })())
  } else if (request.mode === 'navigate' && !/\.[^/]+$/.test(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(async (cache) => (await cache.match(shell)) ?? fetch(request)))
  }
})
