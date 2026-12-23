import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineLoader } from 'vitepress'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ANKI_FILE = path.resolve(__dirname, '../../anki_chino_por_temas.txt')

const HANZI_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/

const KNOWN_TEMA_TITLES: Record<string, string> = {
  T0: 'T0 — Introducción y Pinyin',
  T1: 'T1 — Saludos, Nacionalidades e Idiomas',
  T2: 'T2 — Familia, Fechas, Festividades y Mascotas'
}

export interface AnkiCard {
  /** Identificador estable para guardar progreso SRS (Hanzi normalizado) */
  id: string
  /** Palabra o expresión en Hanzi */
  hanzi: string
  /** Pinyin con marcas diacríticas */
  pinyin: string
  /** Significado en español */
  meaning: string
  /** Frase de ejemplo en chino (vacío si no hay) */
  example: string
  /** Ruta completa del mazo en Anki, p. ej. Chino::T0::Aula y aprendizaje */
  deck: string
  /** Prefijo del tema, p. ej. Chino::T0 */
  temaPrefix: string
  /** Código corto del tema, p. ej. T0 */
  temaCode: string
  /** Título legible del tema */
  temaTitle: string
  /** Nombre del submazo, p. ej. Aula y aprendizaje */
  subtema: string
  /** Caracteres Hanzi individuales de la palabra para Hanzi Writer */
  hanziChars: string[]
}

export interface AnkiSubdeckInfo {
  /** Ruta completa, p. ej. Chino::T0::Aula y aprendizaje */
  deck: string
  /** Nombre corto del submazo */
  subtema: string
  /** Número total de tarjetas en el submazo */
  count: number
}

export interface AnkiTemaInfo {
  /** Prefijo para filtrado por tema completo, p. ej. Chino::T0 */
  prefix: string
  /** Código corto, p. ej. T0 */
  code: string
  /** Título completo del tema */
  title: string
  /** Número total de tarjetas en el tema */
  count: number
  /** Submazos pertenecientes a este tema */
  subdecks: AnkiSubdeckInfo[]
}

export interface AnkiCardsPayload {
  cards: AnkiCard[]
  temas: AnkiTemaInfo[]
  uniqueWordChars: string[]
  uniqueAllChars: string[]
  totalCards: number
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
}

function stripTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, '')).trim()
}

function parseBackHtml(rawBack: string): {
  pinyin: string
  meaning: string
  example: string
} {
  let working = rawBack.trim()

  let pinyin = ''
  const boldMatch = working.match(/<b>([\s\S]*?)<\/b>/i)
  if (boldMatch) {
    pinyin = stripTags(boldMatch[1])
    working = working.replace(boldMatch[0], '')
  }

  let example = ''
  const italicMatch = working.match(/<i>([\s\S]*?)<\/i>/i)
  if (italicMatch) {
    example = stripTags(italicMatch[1])
    working = working.replace(italicMatch[0], '')
  }

  const lines = working
    .split(/<br\s*\/?>/i)
    .map((segment) => stripTags(segment))
    .filter(Boolean)

  if (!pinyin && lines.length > 0) {
    pinyin = lines.shift()!
  }

  const meaning = lines.join(' · ')
  return { pinyin, meaning, example }
}

function resolveTemaLabel(code: string): string {
  if (KNOWN_TEMA_TITLES[code]) return KNOWN_TEMA_TITLES[code]
  const numMatch = code.match(/^T(\d+)$/i)
  if (numMatch) return `T${numMatch[1]} — Tema ${numMatch[1]}`
  return code
}

function parseDeckHierarchy(rawDeck: string): {
  deck: string
  temaPrefix: string
  temaCode: string
  temaTitle: string
  subtema: string
} {
  const parts = rawDeck
    .split('::')
    .map((part) => part.trim())
    .filter(Boolean)

  if (parts.length === 0) {
    return {
      deck: 'General',
      temaPrefix: 'General',
      temaCode: 'General',
      temaTitle: 'General',
      subtema: 'General'
    }
  }

  if (parts[0].toLowerCase() === 'chino' && parts.length >= 2) {
    const temaCode = parts[1]
    const temaPrefix = `${parts[0]}::${temaCode}`
    const subtema = parts.slice(2).join(' · ') || 'General'
    return {
      deck: parts.join('::'),
      temaPrefix,
      temaCode,
      temaTitle: resolveTemaLabel(temaCode),
      subtema
    }
  }

  if (parts.length >= 2) {
    const temaCode = parts[0]
    return {
      deck: parts.join('::'),
      temaPrefix: temaCode,
      temaCode,
      temaTitle: resolveTemaLabel(temaCode),
      subtema: parts.slice(1).join(' · ')
    }
  }

  return {
    deck: parts[0],
    temaPrefix: parts[0],
    temaCode: parts[0],
    temaTitle: resolveTemaLabel(parts[0]),
    subtema: 'General'
  }
}

function resolveSeparator(directive: string): string {
  const normalized = directive.trim().toLowerCase()
  if (normalized === 'semicolon' || normalized === ';') return ';'
  if (normalized === 'tab' || normalized === '\\t') return '\t'
  if (normalized === 'comma' || normalized === ',') return ','
  if (normalized === 'pipe' || normalized === '|') return '|'
  return directive.trim() || ';'
}

export function parseAnkiTxtContent(rawText: string): AnkiCardsPayload {
  const lines = rawText.split(/\r?\n/)
  let separator = ';'
  let deckColumnIndex = 2 // 0-indexed (3rd column by default)

  const cards: AnkiCard[] = []
  const seenIds = new Set<string>()
  const uniqueWordCharsSet = new Set<string>()
  const uniqueAllCharsSet = new Set<string>()
  const temaMap = new Map<
    string,
    {
      prefix: string
      code: string
      title: string
      count: number
      subdeckMap: Map<string, AnkiSubdeckInfo>
    }
  >()

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    if (trimmed.startsWith('#')) {
      const sepMatch = trimmed.match(/^#separator\s*:\s*(.+)$/i)
      if (sepMatch) {
        separator = resolveSeparator(sepMatch[1])
      }
      const deckColMatch = trimmed.match(/^#deck(?:\s+column)?\s*:\s*(\d+)$/i)
      if (deckColMatch) {
        const col = Number.parseInt(deckColMatch[1], 10)
        if (col >= 1) deckColumnIndex = col - 1
      }
      continue
    }

    const cols = rawLine.split(separator)
    if (cols.length < 2) continue

    const hanzi = stripTags(cols[0] ?? '')
    if (!hanzi) continue

    const rawBack = cols[1] ?? ''
    const rawDeck = cols[deckColumnIndex] ?? cols[2] ?? 'Chino::General'

    const { pinyin, meaning, example } = parseBackHtml(rawBack)
    const { deck, temaPrefix, temaCode, temaTitle, subtema } =
      parseDeckHierarchy(rawDeck)

    let id = hanzi
    if (seenIds.has(id)) {
      id = `${hanzi}::${deck}`
      let suffix = 2
      while (seenIds.has(id)) {
        id = `${hanzi}::${deck}#${suffix++}`
      }
    }
    seenIds.add(id)

    const hanziChars = Array.from(hanzi).filter((ch) => HANZI_CHAR_RE.test(ch))
    for (const ch of hanziChars) {
      uniqueWordCharsSet.add(ch)
      uniqueAllCharsSet.add(ch)
    }
    for (const ch of Array.from(example)) {
      if (HANZI_CHAR_RE.test(ch)) {
        uniqueAllCharsSet.add(ch)
      }
    }

    cards.push({
      id,
      hanzi,
      pinyin,
      meaning,
      example,
      deck,
      temaPrefix,
      temaCode,
      temaTitle,
      subtema,
      hanziChars
    })

    let temaEntry = temaMap.get(temaPrefix)
    if (!temaEntry) {
      temaEntry = {
        prefix: temaPrefix,
        code: temaCode,
        title: temaTitle,
        count: 0,
        subdeckMap: new Map()
      }
      temaMap.set(temaPrefix, temaEntry)
    }
    temaEntry.count++

    const subdeckEntry = temaEntry.subdeckMap.get(deck)
    if (subdeckEntry) {
      subdeckEntry.count++
    } else {
      temaEntry.subdeckMap.set(deck, {
        deck,
        subtema,
        count: 1
      })
    }
  }

  const temas: AnkiTemaInfo[] = Array.from(temaMap.values()).map((entry) => ({
    prefix: entry.prefix,
    code: entry.code,
    title: entry.title,
    count: entry.count,
    subdecks: Array.from(entry.subdeckMap.values())
  }))

  return {
    cards,
    temas,
    uniqueWordChars: Array.from(uniqueWordCharsSet),
    uniqueAllChars: Array.from(uniqueAllCharsSet),
    totalCards: cards.length
  }
}

declare const data: AnkiCardsPayload
export { data }

export default defineLoader({
  watch: ['../../anki_chino_por_temas.txt'],
  load(watchedFiles): AnkiCardsPayload {
    const targetFile = watchedFiles[0] ?? DEFAULT_ANKI_FILE
    const raw = fs.readFileSync(targetFile, 'utf-8')
    return parseAnkiTxtContent(raw)
  }
})
