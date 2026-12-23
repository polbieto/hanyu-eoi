import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'
import { parseAnkiTxtContent } from '../repaso/cards.data'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const leccionesDir = path.resolve(__dirname, '../lecciones')
const ANKI_FILE = path.resolve(__dirname, '../../anki_chino_por_temas.txt')
const SW_TEMPLATE = path.resolve(__dirname, 'pwa/sw-template.js')
const BASE = '/hanyu-eoi/'

function listFilesRecursive(dir: string, root = dir): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, root))
    else out.push(path.relative(root, full).split(path.sep).join('/'))
  }
  return out
}

/**
 * Genera `dist/sw.js` a partir de la plantilla con:
 *  - la lista de todos los archivos del build (precache),
 *  - un hash de su contenido (versión → cada despliegue con cambios actualiza la caché),
 *  - los caracteres de las tarjetas cuyos trazos de Hanzi Writer se guardan offline.
 */
function generateServiceWorker(outDir: string) {
  const files = listFilesRecursive(outDir)
    .filter((f) => f !== 'sw.js' && !f.endsWith('.map'))
    .sort()

  const hash = crypto.createHash('sha256')
  for (const file of files) {
    hash.update(file)
    hash.update(fs.readFileSync(path.join(outDir, file)))
  }

  const strokeChars = fs.existsSync(ANKI_FILE)
    ? parseAnkiTxtContent(fs.readFileSync(ANKI_FILE, 'utf-8')).uniqueAllChars
    : []
  const template = fs.readFileSync(SW_TEMPLATE, 'utf-8')
  hash.update(strokeChars.join(''))
  hash.update(template)
  const version = hash.digest('hex').slice(0, 12)

  const precache = files.map((f) => BASE + encodeURI(f))
  const sw = template
    .replace('self.__BUILD_VERSION__', () => JSON.stringify(version))
    .replace('self.__BASE__', () => JSON.stringify(BASE))
    .replace('self.__PRECACHE_MANIFEST__', () => JSON.stringify(precache))
    .replace('self.__STROKE_CHARS__', () => JSON.stringify(strokeChars))

  fs.writeFileSync(path.join(outDir, 'sw.js'), sw)
  console.log(
    `\n✓ sw.js generado (versión ${version}): ${precache.length} archivos precacheados, ${strokeChars.length} caracteres con trazos offline`
  )
}

function extractTitle(raw: string, fallback: string) {
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (fm) {
    const t = fm[1].match(/^title:\s*["']?(.+?)["']?\s*$/m)
    if (t) return t[1]
  }
  const h1 = raw.replace(/^---[\s\S]*?\r?\n---/, '').match(/^#\s+(.+?)\s*$/m)
  return h1 ? h1[1] : fallback
}

const TEMA_TITLES: Record<string, string> = {
  '0': 'Tema 0 — Introducción y Pinyin',
  '1': 'Tema 1 — Saludos, Nacionalidades e Idiomas',
  '2': 'Tema 2 — Familia, Fechas, Festividades y Mascotas'
}

function getLessonSidebarGroups() {
  if (!fs.existsSync(leccionesDir)) return []
  const files = fs
    .readdirSync(leccionesDir)
    .filter(
      (file) =>
        file.endsWith('.md') &&
        file !== 'index.md' &&
        !file.startsWith('.') &&
        !file.startsWith('~') &&
        !file.startsWith('_')
    )
    .sort((a, b) => a.localeCompare(b, 'es', { numeric: true }))

  const groups = new Map<string, { text: string; link: string }[]>()
  for (const file of files) {
    const slug = file.replace(/\.md$/, '')
    const raw = fs.readFileSync(path.join(leccionesDir, file), 'utf-8')
    const temaKey = /^\d/.test(file) ? file[0] : 'otros'
    const groupTitle =
      TEMA_TITLES[temaKey] ??
      (temaKey === 'otros' ? 'Otras Lecciones' : `Tema ${temaKey}`)
    if (!groups.has(groupTitle)) groups.set(groupTitle, [])
    groups.get(groupTitle)!.push({
      text: extractTitle(raw, slug),
      link: encodeURI(`/lecciones/${slug}`)
    })
  }

  return Array.from(groups.entries()).map(([text, items]) => ({
    text,
    collapsed: false,
    items
  }))
}

export default defineConfig({
  base: BASE,
  title: 'Mis Apuntes de Chino',
  description: 'Temario y lecciones de chino mandarín sintetizados',
  lang: 'es-ES',
  cleanUrls: true,
  // Las rutas de `head` no reciben el base automáticamente: se prefijan con BASE
  head: [
    ['link', { rel: 'manifest', href: `${BASE}manifest.webmanifest` }],
    ['link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: `${BASE}favicon-32x32.png` }],
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: `${BASE}apple-touch-icon.png` }],
    ['meta', { name: 'theme-color', content: '#3451b2' }],
    ['meta', { name: 'mobile-web-app-capable', content: 'yes' }],
    ['meta', { name: 'apple-mobile-web-app-capable', content: 'yes' }],
    ['meta', { name: 'apple-mobile-web-app-title', content: 'Hanyu EOI' }],
    ['meta', { name: 'apple-mobile-web-app-status-bar-style', content: 'default' }]
  ],
  buildEnd(siteConfig) {
    generateServiceWorker(siteConfig.outDir)
  },
  themeConfig: {
    search: {
      provider: 'local'
    },
    nav: [
      { text: 'Inicio', link: '/' },
      { text: 'Lecciones', link: '/lecciones/' },
      { text: 'Repaso SRS', link: '/repaso/', activeMatch: '^/repaso/' }
    ],
    sidebar: {
      '/lecciones/': getLessonSidebarGroups()
    }
  }
})
