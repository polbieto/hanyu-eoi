import { ref } from 'vue'

export const STROKE_CACHE_NAME = 'hanyu-eoi-strokes-v1'
export const HANZI_DATA_CDN_BASE =
  'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1'

const isOnline = ref(true)
const swActive = ref(false)
const swUpdateAvailable = ref(false)
const cachedStrokeCount = ref(0)
const totalStrokeTarget = ref(0)
const isCachingStrokes = ref(false)

let listenersInitialized = false
let swRegistrationStarted = false
let updateRequested = false
let activeRegistration: ServiceWorkerRegistration | null = null
let activeWarmupPromise: Promise<void> | null = null

export function getCanonicalCharDataUrl(char: string): string {
  return new URL(`${HANZI_DATA_CDN_BASE}/${char}.json`).href
}

export function setSwRegistration(reg: ServiceWorkerRegistration) {
  activeRegistration = reg
  if (reg.active) {
    swActive.value = true
  }
}

export function flagSwUpdateAvailable() {
  swUpdateAvailable.value = true
}

export async function inspectCachedStrokes(targetChars: string[]): Promise<number> {
  if (typeof window === 'undefined' || !('caches' in window)) return 0
  totalStrokeTarget.value = targetChars.length
  if (targetChars.length === 0) {
    cachedStrokeCount.value = 0
    return 0
  }

  try {
    const cache = await window.caches.open(STROKE_CACHE_NAME)
    const keys = await cache.keys()
    const cachedUrls = new Set(keys.map((req) => req.url))

    let count = 0
    for (const ch of targetChars) {
      if (cachedUrls.has(getCanonicalCharDataUrl(ch))) {
        count++
      }
    }
    cachedStrokeCount.value = count
    return count
  } catch {
    return 0
  }
}

export async function warmUpStrokeCache(
  targetChars: string[],
  concurrency = 6
): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return
  if (targetChars.length === 0) return

  totalStrokeTarget.value = targetChars.length

  if (activeWarmupPromise) {
    return activeWarmupPromise
  }

  activeWarmupPromise = (async () => {
    try {
      const cache = await window.caches.open(STROKE_CACHE_NAME)
      const keys = await cache.keys()
      const cachedUrls = new Set(keys.map((req) => req.url))

      const missingChars: string[] = []
      let alreadyCached = 0

      for (const ch of targetChars) {
        const url = getCanonicalCharDataUrl(ch)
        if (cachedUrls.has(url)) {
          alreadyCached++
        } else {
          missingChars.push(ch)
        }
      }

      cachedStrokeCount.value = alreadyCached
      if (missingChars.length === 0 || !navigator.onLine) {
        return
      }

      isCachingStrokes.value = true
      let cursor = 0

      const worker = async () => {
        while (cursor < missingChars.length && navigator.onLine) {
          const index = cursor++
          const ch = missingChars[index]
          const url = getCanonicalCharDataUrl(ch)
          try {
            const response = await fetch(url, { mode: 'cors', credentials: 'omit' })
            if (response.ok) {
              await cache.put(url, response.clone())
              cachedStrokeCount.value++
            }
          } catch {
            // Ignorar fallos puntuales de red; se reintentará cuando vuelva la conexión
          }
        }
      }

      const poolSize = Math.min(concurrency, missingChars.length)
      await Promise.all(Array.from({ length: poolSize }, () => worker()))
    } finally {
      isCachingStrokes.value = false
      activeWarmupPromise = null
    }
  })()

  return activeWarmupPromise
}

export function applySwUpdate() {
  if (typeof window === 'undefined') return
  swUpdateAvailable.value = false
  const waiting = activeRegistration?.waiting
  if (waiting) {
    // La recarga se hace en `controllerchange`, cuando el nuevo SW ya controla la página
    updateRequested = true
    waiting.postMessage({ type: 'SKIP_WAITING' })
    return
  }
  window.location.reload()
}

/**
 * Registra el Service Worker generado en build (`<base>sw.js`).
 * Solo se llama en producción y en el navegador.
 */
export function registerServiceWorker(swUrl: string, scope: string) {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
  if (swRegistrationStarted) return
  swRegistrationStarted = true

  let reloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    swActive.value = true
    // Solo recargamos si el usuario pidió aplicar la actualización (no en la primera instalación)
    if (!updateRequested || reloading) return
    reloading = true
    window.location.reload()
  })

  const register = async () => {
    try {
      const reg = await navigator.serviceWorker.register(swUrl, {
        scope,
        updateViaCache: 'none'
      })
      setSwRegistration(reg)

      if (reg.waiting && navigator.serviceWorker.controller) {
        flagSwUpdateAvailable()
      }

      reg.addEventListener('updatefound', () => {
        const incoming = reg.installing
        if (!incoming) return
        incoming.addEventListener('statechange', () => {
          if (incoming.state === 'installed' && navigator.serviceWorker.controller) {
            flagSwUpdateAvailable()
          }
          if (incoming.state === 'activated') {
            swActive.value = true
          }
        })
      })

      // Buscar despliegues nuevos al volver a la app (iOS mantiene la PWA viva mucho tiempo)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && navigator.onLine) {
          reg.update().catch(() => {})
        }
      })
      window.setInterval(() => {
        if (navigator.onLine) reg.update().catch(() => {})
      }, 30 * 60_000)
    } catch {
      // Registro fallido (p. ej. navegación privada): el sitio sigue funcionando online
    }
  }

  if (document.readyState === 'complete') {
    register()
  } else {
    window.addEventListener('load', register, { once: true })
  }
}

export function usePwaStatus() {
  if (typeof window !== 'undefined' && !listenersInitialized) {
    listenersInitialized = true
    isOnline.value = navigator.onLine
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      swActive.value = true
    }

    window.addEventListener('online', () => {
      isOnline.value = true
    })
    window.addEventListener('offline', () => {
      isOnline.value = false
    })
  }

  return {
    isOnline,
    swActive,
    swUpdateAvailable,
    cachedStrokeCount,
    totalStrokeTarget,
    isCachingStrokes,
    inspectCachedStrokes,
    warmUpStrokeCache,
    applySwUpdate
  }
}
