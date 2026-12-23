/* eslint-disable no-restricted-globals */
/**
 * Service Worker de Hanyu EOI.
 *
 * Plantilla procesada en `buildEnd` (docs/.vitepress/config.mts): los marcadores
 * `self.__X__` se sustituyen por la versión del build, el base path, la lista de
 * archivos de `dist/` a precachear y los caracteres cuyos trazos se descargan.
 *
 * Estrategias:
 *  - Navegación (HTML): red primero (timeout corto) → copia precacheada.
 *  - Archivos del build (JS/CSS/imágenes/manifest): caché primero (precache versionado).
 *  - Trazos de Hanzi Writer (cdn.jsdelivr.net/npm/hanzi-writer-data): caché primero,
 *    en una caché persistente que sobrevive a los despliegues.
 */

const BUILD_VERSION = self.__BUILD_VERSION__
const BASE = self.__BASE__
const PRECACHE_URLS = self.__PRECACHE_MANIFEST__
const STROKE_CHARS = self.__STROKE_CHARS__

const PRECACHE_PREFIX = 'hanyu-eoi-precache-'
const RUNTIME_PREFIX = 'hanyu-eoi-runtime-'
const PRECACHE = PRECACHE_PREFIX + BUILD_VERSION
const RUNTIME = RUNTIME_PREFIX + BUILD_VERSION
// Debe coincidir con STROKE_CACHE_NAME en theme/composables/usePwaStatus.ts
const STROKE_CACHE = 'hanyu-eoi-strokes-v1'
const HANZI_DATA_BASE = 'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1'
const HANZI_DATA_RE = /^\/npm\/hanzi-writer-data@[^/]+\/(.+)\.json$/
const NAV_TIMEOUT_MS = 3500

function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Ruta decodificada → URL absoluta usada como clave en la caché */
const precacheByPath = new Map()
for (const entry of PRECACHE_URLS) {
  const url = new URL(entry, self.location.origin)
  precacheByPath.set(safeDecode(url.pathname), url.href)
}

function canonicalStrokeUrl(char) {
  return new URL(`${HANZI_DATA_BASE}/${char}.json`).href
}

async function fetchForCache(url) {
  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(new Request(url, { cache: 'reload', credentials: 'same-origin' }))
      if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`)
      // Safari rechaza respuestas con redirecciones servidas a una navegación
      if (res.redirected) {
        const body = await res.blob()
        return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
      }
      return res
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

async function precacheAll() {
  const cache = await caches.open(PRECACHE)
  const queue = Array.from(precacheByPath.values())
  const worker = async () => {
    while (queue.length > 0) {
      const url = queue.shift()
      const res = await fetchForCache(url)
      await cache.put(url, res)
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker))
}

async function warmStrokeCache() {
  if (!Array.isArray(STROKE_CHARS) || STROKE_CHARS.length === 0) return
  try {
    const cache = await caches.open(STROKE_CACHE)
    const keys = await cache.keys()
    const have = new Set(keys.map((req) => req.url))
    const missing = STROKE_CHARS.filter((ch) => !have.has(canonicalStrokeUrl(ch)))
    const worker = async () => {
      while (missing.length > 0) {
        const url = canonicalStrokeUrl(missing.shift())
        try {
          const res = await fetch(url, { mode: 'cors', credentials: 'omit' })
          if (res.ok) await cache.put(url, res)
        } catch {
          // Sin red o carácter inexistente en hanzi-writer-data: se reintentará más tarde
        }
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker))
  } catch {
    // No bloquear la instalación por los trazos
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await precacheAll()
      await warmStrokeCache()
      // Primera instalación: activar de inmediato. Actualizaciones: esperar a que
      // el usuario pulse «Actualizar» (mensaje SKIP_WAITING) para no mezclar versiones.
      if (!self.registration.active) {
        await self.skipWaiting()
      }
    })()
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(
        names
          .filter(
            (name) =>
              (name.startsWith(PRECACHE_PREFIX) && name !== PRECACHE) ||
              (name.startsWith(RUNTIME_PREFIX) && name !== RUNTIME)
          )
          .map((name) => caches.delete(name))
      )
      await self.clients.claim()
    })()
  )
})

self.addEventListener('message', (event) => {
  const type = event.data && event.data.type
  if (type === 'SKIP_WAITING') {
    self.skipWaiting()
  } else if (type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: BUILD_VERSION })
  } else if (type === 'WARM_STROKES') {
    event.waitUntil(warmStrokeCache())
  }
})

function navigationCandidates(pathname) {
  const p = safeDecode(pathname)
  if (p.endsWith('/')) return [p + 'index.html']
  if (p.endsWith('.html')) return [p]
  return [p + '.html', p + '/index.html', p]
}

async function matchPrecached(paths) {
  const cache = await caches.open(PRECACHE)
  for (const p of paths) {
    const key = precacheByPath.get(p)
    if (!key) continue
    const hit = await cache.match(key)
    if (hit) return hit
  }
  return null
}

async function handleNavigation(request, url) {
  const network = fetch(request).then((res) => {
    if (!res || res.status >= 500) throw new Error('Respuesta no válida')
    return res
  })
  network.catch(() => {})

  try {
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAV_TIMEOUT_MS))
    const first = await Promise.race([network, timeout])
    if (first) return first
  } catch {
    // Sin conexión: usar la copia precacheada
  }

  const cached = await matchPrecached(navigationCandidates(url.pathname))
  if (cached) return cached

  try {
    return await network
  } catch {
    const notFound = await matchPrecached([BASE + '404.html', BASE + 'index.html'])
    return (
      notFound ||
      new Response('Sin conexión y sin copia guardada de esta página.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      })
    )
  }
}

async function cacheFirst(key, request) {
  const cache = await caches.open(PRECACHE)
  const hit = await cache.match(key)
  if (hit) return hit
  const res = await fetch(request)
  if (res.ok) cache.put(key, res.clone()).catch(() => {})
  return res
}

async function networkFirstRuntime(request) {
  try {
    const res = await fetch(request)
    if (res.ok) {
      const cache = await caches.open(RUNTIME)
      cache.put(request, res.clone()).catch(() => {})
    }
    return res
  } catch {
    const hit = await caches.match(request, { ignoreSearch: true })
    if (hit) return hit
    return new Response('', { status: 504, statusText: 'Sin conexión' })
  }
}

async function strokeCacheFirst(char) {
  const url = canonicalStrokeUrl(char)
  const cache = await caches.open(STROKE_CACHE)
  const hit = await cache.match(url)
  if (hit) return hit
  try {
    const res = await fetch(url, { mode: 'cors', credentials: 'omit' })
    if (res.ok) cache.put(url, res.clone()).catch(() => {})
    return res
  } catch {
    return new Response('', { status: 504, statusText: 'Trazos sin conexión' })
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return

  const url = new URL(request.url)

  if (url.hostname === 'cdn.jsdelivr.net') {
    const match = url.pathname.match(HANZI_DATA_RE)
    if (match) event.respondWith(strokeCacheFirst(safeDecode(match[1])))
    return
  }

  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return
  if (url.pathname === BASE + 'sw.js') return

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request, url))
    return
  }

  const key = precacheByPath.get(safeDecode(url.pathname))
  if (key) {
    event.respondWith(cacheFirst(key, request))
    return
  }

  event.respondWith(networkFirstRuntime(request))
})
