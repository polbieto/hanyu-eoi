import { computed, ref } from 'vue'
import type { AnkiCard, AnkiTemaInfo } from '../../../repaso/cards.data'

export type SrsRating = 'again' | 'hard' | 'good' | 'easy'
export type SrsStudyMode = 'recognition' | 'writing'
export type SrsCardStatus = 'new' | 'learning' | 'review' | 'relearning'

export interface CardSrsState {
  status: SrsCardStatus
  step: number
  repetitions: number
  intervalDays: number
  lapseBaseDays?: number
  ease: number
  dueAt: number
  lastReviewedAt: number
  lapses: number
  totalReviews: number
  consecutiveFailures?: number
  snoozedUntil?: number
  discarded?: boolean
  discardedAt?: number
}

export interface SrsSettings {
  dailyNewLimit: number
  randomNewAcrossTopics: boolean
  dailyReviewLimit: number
  autoPlayAudio: boolean
  showPinyinInWriting: boolean
  showOutlineInWriting: boolean
  deckFilter: string
  studyMode: SrsStudyMode
}

export interface DailyStudyLog {
  date: string
  newCardIds: string[]
  reviewedCardIds: string[]
  totalAnswers: number
  bonusNewAllowance: number
}

export interface PersistedSrsData {
  app: 'hanyu-eoi-srs'
  version: 1
  updatedAt: number
  settings: SrsSettings
  dailyLog: DailyStudyLog
  cards: Record<string, CardSrsState>
}

export interface DeckStatsSummary {
  totalInDeck: number
  activeTotal: number
  discardedCount: number
  dueReviewCount: number
  learningCount: number
  unseenNewCount: number
  todayNewAvailable: number
  learnedCount: number
}

export interface RatingOutcome {
  nextState: CardSrsState
  requeueOffset: number | null
  intervalLabel: string
}

interface UndoSnapshot {
  kind: 'rate' | 'discard'
  cardId: string
  cardHanzi: string
  prevCardState: CardSrsState | undefined
  prevDailyLog: DailyStudyLog
  prevQueue: string[]
}

const STORAGE_KEY = 'hanyu-eoi-srs-v1'
const DAY_MS = 86_400_000
const STUDY_DAY_ROLLOVER_HOUR = 4 // 04:00 hora local (estilo Anki)
const MAX_INTERVAL_DAYS = 3650

const DEFAULT_SETTINGS: SrsSettings = {
  dailyNewLimit: 20,
  randomNewAcrossTopics: false,
  dailyReviewLimit: 100,
  autoPlayAudio: true,
  showPinyinInWriting: true,
  showOutlineInWriting: false,
  deckFilter: 'ALL',
  studyMode: 'recognition'
}

function getStudyDayKey(timestamp = Date.now()): string {
  const shifted = new Date(timestamp - STUDY_DAY_ROLLOVER_HOUR * 3_600_000)
  const y = shifted.getFullYear()
  const m = String(shifted.getMonth() + 1).padStart(2, '0')
  const d = String(shifted.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function getStudyDayStartMs(timestamp = Date.now()): number {
  const shifted = new Date(timestamp - STUDY_DAY_ROLLOVER_HOUR * 3_600_000)
  const start = new Date(
    shifted.getFullYear(),
    shifted.getMonth(),
    shifted.getDate(),
    STUDY_DAY_ROLLOVER_HOUR,
    0,
    0,
    0
  )
  return start.getTime()
}

function nextStudyDayDue(now: number, days: number): number {
  const clamped = Math.min(MAX_INTERVAL_DAYS, Math.max(1, Math.round(days)))
  return getStudyDayStartMs(now) + clamped * DAY_MS
}

export function formatIntervalDays(days: number): string {
  if (days <= 0) return '< 10 min'
  if (days === 1) return '1 d'
  if (days < 30) return `${days} d`
  if (days < 365) {
    const months = Math.round((days / 30) * 10) / 10
    return `${months} mes`
  }
  const years = Math.round((days / 365) * 10) / 10
  return `${years} a`
}

function createFreshDailyLog(now = Date.now()): DailyStudyLog {
  return {
    date: getStudyDayKey(now),
    newCardIds: [],
    reviewedCardIds: [],
    totalAnswers: 0,
    bonusNewAllowance: 0
  }
}

function createDefaultCardState(): CardSrsState {
  return {
    status: 'new',
    step: 0,
    repetitions: 0,
    intervalDays: 0,
    ease: 2.5,
    dueAt: 0,
    lastReviewedAt: 0,
    lapses: 0,
    totalReviews: 0
  }
}

function cloneDailyLog(log: DailyStudyLog): DailyStudyLog {
  return {
    date: log.date,
    newCardIds: [...log.newCardIds],
    reviewedCardIds: [...log.reviewedCardIds],
    totalAnswers: log.totalAnswers,
    bonusNewAllowance: log.bonusNewAllowance
  }
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' ? val : Number.parseInt(String(val ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function sanitizeCardState(raw: unknown): CardSrsState | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const validStatuses: SrsCardStatus[] = ['new', 'learning', 'review', 'relearning']
  const status: SrsCardStatus = validStatuses.includes(r.status as SrsCardStatus)
    ? (r.status as SrsCardStatus)
    : 'new'

  const easeRaw = typeof r.ease === 'number' && Number.isFinite(r.ease) ? r.ease : 2.5
  const ease = Math.min(3.2, Math.max(1.3, easeRaw))

  const state: CardSrsState = {
    status,
    step: clampInt(r.step, 0, 5, 0),
    repetitions: clampInt(r.repetitions, 0, 10_000, 0),
    intervalDays: clampInt(r.intervalDays, 0, MAX_INTERVAL_DAYS, 0),
    ease,
    dueAt: typeof r.dueAt === 'number' && Number.isFinite(r.dueAt) ? r.dueAt : 0,
    lastReviewedAt:
      typeof r.lastReviewedAt === 'number' && Number.isFinite(r.lastReviewedAt)
        ? r.lastReviewedAt
        : 0,
    lapses: clampInt(r.lapses, 0, 10_000, 0),
    totalReviews: clampInt(r.totalReviews, 0, 100_000, 0)
  }

  if (typeof r.lapseBaseDays === 'number' && Number.isFinite(r.lapseBaseDays)) {
    state.lapseBaseDays = clampInt(r.lapseBaseDays, 1, MAX_INTERVAL_DAYS, 1)
  }
  state.consecutiveFailures = clampInt(r.consecutiveFailures, 0, 2, 0)
  if (typeof r.snoozedUntil === 'number' && Number.isFinite(r.snoozedUntil)) {
    state.snoozedUntil = r.snoozedUntil
  }
  if (r.discarded === true) {
    state.discarded = true
    state.discardedAt =
      typeof r.discardedAt === 'number' && Number.isFinite(r.discardedAt)
        ? r.discardedAt
        : Date.now()
  }

  return state
}

export function matchesDeckFilter(card: AnkiCard, filter: string): boolean {
  if (!filter || filter === 'ALL') return true
  return card.deck === filter || card.deck.startsWith(`${filter}::`)
}

export function computeRatingOutcome(
  current: CardSrsState | undefined,
  rating: SrsRating,
  now = Date.now()
): RatingOutcome {
  const outcome = scheduleRating(current, rating, now)
  const failures = rating === 'again' ? (current?.consecutiveFailures ?? 0) + 1 : 0
  outcome.nextState.consecutiveFailures = failures >= 3 ? 0 : failures
  delete outcome.nextState.snoozedUntil
  if (failures >= 3) {
    outcome.nextState.snoozedUntil = now + 3 * DAY_MS
    outcome.requeueOffset = null
    outcome.intervalLabel = 'pausa de 3 d'
  }
  return outcome
}

function scheduleRating(
  current: CardSrsState | undefined,
  rating: SrsRating,
  now: number
): RatingOutcome {
  const base: CardSrsState = current
    ? { ...current }
    : createDefaultCardState()

  const totalReviews = base.totalReviews + 1

  // 1. Tarjetas nuevas o en aprendizaje inicial
  if (base.status === 'new' || base.status === 'learning') {
    if (rating === 'again') {
      return {
        nextState: {
          ...base,
          status: 'learning',
          step: 0,
          intervalDays: 0,
          ease: Math.max(1.3, Number((base.ease - 0.15).toFixed(2))),
          dueAt: now + 3 * 60_000,
          lastReviewedAt: now,
          totalReviews
        },
        requeueOffset: 3,
        intervalLabel: '3 min'
      }
    }

    if (rating === 'hard') {
      if (base.step === 0) {
        return {
          nextState: {
            ...base,
            status: 'learning',
            step: 1,
            intervalDays: 0,
            ease: Math.max(1.3, Number((base.ease - 0.1).toFixed(2))),
            dueAt: now + 8 * 60_000,
            lastReviewedAt: now,
            totalReviews
          },
          requeueOffset: 6,
          intervalLabel: '8 min'
        }
      }
      return {
        nextState: {
          ...base,
          status: 'review',
          step: 0,
          repetitions: 1,
          intervalDays: 1,
          ease: Math.max(1.3, Number((base.ease - 0.1).toFixed(2))),
          dueAt: nextStudyDayDue(now, 1),
          lastReviewedAt: now,
          totalReviews
        },
        requeueOffset: null,
        intervalLabel: '1 d'
      }
    }

    if (rating === 'good') {
      const days = base.step >= 1 ? 2 : 1
      return {
        nextState: {
          ...base,
          status: 'review',
          step: 0,
          repetitions: 1,
          intervalDays: days,
          dueAt: nextStudyDayDue(now, days),
          lastReviewedAt: now,
          totalReviews
        },
        requeueOffset: null,
        intervalLabel: formatIntervalDays(days)
      }
    }

    // easy
    const easyDays = 4
    return {
      nextState: {
        ...base,
        status: 'review',
        step: 0,
        repetitions: 2,
        intervalDays: easyDays,
        ease: Math.min(3.2, Number((base.ease + 0.15).toFixed(2))),
        dueAt: nextStudyDayDue(now, easyDays),
        lastReviewedAt: now,
        totalReviews
      },
      requeueOffset: null,
      intervalLabel: formatIntervalDays(easyDays)
    }
  }

  // 2. Tarjetas en reaprendizaje tras un fallo
  if (base.status === 'relearning') {
    const recovery = Math.max(1, base.lapseBaseDays ?? 1)
    if (rating === 'again') {
      return {
        nextState: {
          ...base,
          status: 'relearning',
          step: 0,
          intervalDays: 0,
          lapseBaseDays: 1,
          ease: Math.max(1.3, Number((base.ease - 0.1).toFixed(2))),
          dueAt: now + 3 * 60_000,
          lastReviewedAt: now,
          totalReviews
        },
        requeueOffset: 3,
        intervalLabel: '3 min'
      }
    }

    if (rating === 'hard') {
      return {
        nextState: {
          ...base,
          status: 'review',
          step: 0,
          repetitions: Math.max(1, base.repetitions),
          intervalDays: 1,
          dueAt: nextStudyDayDue(now, 1),
          lastReviewedAt: now,
          totalReviews
        },
        requeueOffset: null,
        intervalLabel: '1 d'
      }
    }

    if (rating === 'good') {
      const goodDays = Math.max(2, recovery)
      return {
        nextState: {
          ...base,
          status: 'review',
          step: 0,
          repetitions: Math.max(1, base.repetitions),
          intervalDays: goodDays,
          dueAt: nextStudyDayDue(now, goodDays),
          lastReviewedAt: now,
          totalReviews
        },
        requeueOffset: null,
        intervalLabel: formatIntervalDays(goodDays)
      }
    }

    const easyDays = Math.max(4, Math.round(recovery * 1.8))
    return {
      nextState: {
        ...base,
        status: 'review',
        step: 0,
        repetitions: Math.max(2, base.repetitions + 1),
        intervalDays: easyDays,
        ease: Math.min(3.2, Number((base.ease + 0.1).toFixed(2))),
        dueAt: nextStudyDayDue(now, easyDays),
        lastReviewedAt: now,
        totalReviews
      },
      requeueOffset: null,
      intervalLabel: formatIntervalDays(easyDays)
    }
  }

  // 3. Tarjetas graduadas en repaso espaciado (SM-2 adaptado con crédito por retraso)
  const prevDays = Math.max(1, base.intervalDays)
  const elapsedDays =
    base.lastReviewedAt > 0
      ? Math.max(prevDays, Math.floor((now - base.lastReviewedAt) / DAY_MS))
      : prevDays
  const overdueDays = Math.max(0, elapsedDays - prevDays)

  const hardDays = Math.min(
    MAX_INTERVAL_DAYS,
    Math.max(prevDays + 1, Math.round((prevDays + overdueDays * 0.25) * 1.2))
  )
  const goodDays = Math.min(
    MAX_INTERVAL_DAYS,
    base.repetitions <= 1
      ? Math.max(hardDays + 1, 3)
      : Math.max(hardDays + 1, Math.round((prevDays + overdueDays * 0.5) * base.ease))
  )
  const easyDays = Math.min(
    MAX_INTERVAL_DAYS,
    base.repetitions <= 1
      ? Math.max(goodDays + 2, 6)
      : Math.max(goodDays + 2, Math.round((prevDays + overdueDays) * base.ease * 1.3))
  )

  if (rating === 'again') {
    const lapseBaseDays = Math.max(1, Math.round(prevDays * 0.3))
    return {
      nextState: {
        ...base,
        status: 'relearning',
        step: 0,
        intervalDays: 0,
        lapseBaseDays,
        lapses: base.lapses + 1,
        ease: Math.max(1.3, Number((base.ease - 0.2).toFixed(2))),
        dueAt: now + 3 * 60_000,
        lastReviewedAt: now,
        totalReviews
      },
      requeueOffset: 3,
      intervalLabel: '3 min'
    }
  }

  if (rating === 'hard') {
    return {
      nextState: {
        ...base,
        status: 'review',
        step: 0,
        repetitions: base.repetitions + 1,
        intervalDays: hardDays,
        ease: Math.max(1.3, Number((base.ease - 0.15).toFixed(2))),
        dueAt: nextStudyDayDue(now, hardDays),
        lastReviewedAt: now,
        totalReviews
      },
      requeueOffset: null,
      intervalLabel: formatIntervalDays(hardDays)
    }
  }

  if (rating === 'good') {
    return {
      nextState: {
        ...base,
        status: 'review',
        step: 0,
        repetitions: base.repetitions + 1,
        intervalDays: goodDays,
        dueAt: nextStudyDayDue(now, goodDays),
        lastReviewedAt: now,
        totalReviews
      },
      requeueOffset: null,
      intervalLabel: formatIntervalDays(goodDays)
    }
  }

  return {
    nextState: {
      ...base,
      status: 'review',
      step: 0,
      repetitions: base.repetitions + 1,
      intervalDays: easyDays,
      ease: Math.min(3.2, Number((base.ease + 0.15).toFixed(2))),
      dueAt: nextStudyDayDue(now, easyDays),
      lastReviewedAt: now,
      totalReviews
    },
    requeueOffset: null,
    intervalLabel: formatIntervalDays(easyDays)
  }
}

function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[items[i], items[j]] = [items[j], items[i]]
  }
  return items
}

function wordsBeforeCharacters(cards: AnkiCard[]): string[] {
  const lastWord = new Map<string, number>()
  cards.forEach(({ hanziChars }, i) => {
    if (hanziChars.length > 1) {
      for (const ch of hanziChars) lastWord.set(ch, i)
    }
  })
  // Solo se desplaza el carácter que aún tenga una palabra pendiente.
  const position = (card: AnkiCard, i: number) =>
    Math.max(i, (lastWord.get(card.hanzi) ?? -1) + 0.5)
  return cards.map((card, i) => ({ id: card.id, pos: position(card, i) }))
    .sort((a, b) => a.pos - b.pos).map(({ id }) => id)
}

export function useSrsStore(allCards: AnkiCard[], temas: AnkiTemaInfo[]) {
  const cardById = new Map<string, AnkiCard>(allCards.map((c) => [c.id, c]))

  const settings = ref<SrsSettings>({ ...DEFAULT_SETTINGS })
  const cardStates = ref<Record<string, CardSrsState>>({})
  const dailyLog = ref<DailyStudyLog>(createFreshDailyLog())
  const sessionQueue = ref<string[]>([])
  const isPracticeMode = ref(false)
  const undoSnapshot = ref<UndoSnapshot | null>(null)
  const isHydrated = ref(false)
  const queueTime = ref(Date.now())

  const validDeckFilters = computed(() => {
    const valid = new Set<string>(['ALL'])
    for (const t of temas) {
      valid.add(t.prefix)
      for (const sub of t.subdecks) {
        valid.add(sub.deck)
      }
    }
    return valid
  })

  function ensureTodayLog(now = Date.now()) {
    const todayKey = getStudyDayKey(now)
    if (dailyLog.value.date !== todayKey) {
      dailyLog.value = createFreshDailyLog(now)
    }
  }

  function persistToStorage() {
    if (typeof window === 'undefined' || !isHydrated.value) return
    try {
      const payload: PersistedSrsData = {
        app: 'hanyu-eoi-srs',
        version: 1,
        updatedAt: Date.now(),
        settings: { ...settings.value },
        dailyLog: cloneDailyLog(dailyLog.value),
        cards: cardStates.value
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    } catch {
      // Ignorar si localStorage está bloqueado en modo privado estricto
    }
  }

  function parsePersistedObject(parsed: unknown): {
    settings: SrsSettings
    dailyLog: DailyStudyLog
    cards: Record<string, CardSrsState>
  } | null {
    if (!parsed || typeof parsed !== 'object') return null
    const obj = parsed as Record<string, unknown>
    if (!obj.cards || typeof obj.cards !== 'object') return null

    const rawSettings = (obj.settings ?? {}) as Record<string, unknown>
    const loadedSettings: SrsSettings = {
      randomNewAcrossTopics: rawSettings.randomNewAcrossTopics === true,
      dailyNewLimit: clampInt(
        rawSettings.dailyNewLimit,
        0,
        500,
        DEFAULT_SETTINGS.dailyNewLimit
      ),
      dailyReviewLimit: clampInt(
        rawSettings.dailyReviewLimit,
        5,
        2000,
        DEFAULT_SETTINGS.dailyReviewLimit
      ),
      autoPlayAudio:
        typeof rawSettings.autoPlayAudio === 'boolean'
          ? rawSettings.autoPlayAudio
          : DEFAULT_SETTINGS.autoPlayAudio,
      showPinyinInWriting:
        typeof rawSettings.showPinyinInWriting === 'boolean'
          ? rawSettings.showPinyinInWriting
          : DEFAULT_SETTINGS.showPinyinInWriting,
      showOutlineInWriting:
        typeof rawSettings.showOutlineInWriting === 'boolean'
          ? rawSettings.showOutlineInWriting
          : DEFAULT_SETTINGS.showOutlineInWriting,
      deckFilter:
        typeof rawSettings.deckFilter === 'string' &&
        validDeckFilters.value.has(rawSettings.deckFilter)
          ? rawSettings.deckFilter
          : 'ALL',
      studyMode:
        rawSettings.studyMode === 'writing' ? 'writing' : 'recognition'
    }

    const loadedCards: Record<string, CardSrsState> = {}
    for (const [id, rawCard] of Object.entries(
      obj.cards as Record<string, unknown>
    )) {
      const clean = sanitizeCardState(rawCard)
      if (clean) {
        loadedCards[id] = clean
      }
    }

    const todayKey = getStudyDayKey()
    let loadedLog = createFreshDailyLog()
    if (obj.dailyLog && typeof obj.dailyLog === 'object') {
      const dl = obj.dailyLog as Record<string, unknown>
      if (dl.date === todayKey) {
        loadedLog = {
          date: todayKey,
          newCardIds: Array.isArray(dl.newCardIds)
            ? dl.newCardIds.filter((x): x is string => typeof x === 'string')
            : [],
          reviewedCardIds: Array.isArray(dl.reviewedCardIds)
            ? dl.reviewedCardIds.filter((x): x is string => typeof x === 'string')
            : [],
          totalAnswers: clampInt(dl.totalAnswers, 0, 100_000, 0),
          bonusNewAllowance: clampInt(dl.bonusNewAllowance, 0, 1000, 0)
        }
      }
    }

    return {
      settings: loadedSettings,
      dailyLog: loadedLog,
      cards: loadedCards
    }
  }

  function rebuildQueue(now = Date.now()) {
    ensureTodayLog(now)
    isPracticeMode.value = false
    undoSnapshot.value = null
    queueTime.value = now

    const filter = settings.value.deckFilter
    const states = cardStates.value

    const learning: AnkiCard[] = []
    const reviews: AnkiCard[] = []
    const fresh: AnkiCard[] = []

    for (const card of cardById.values()) {
      if (!matchesDeckFilter(card, filter)) continue
      const st = states[card.id]
      if (st?.discarded || (st?.snoozedUntil ?? 0) > now) continue

      if (!st || st.status === 'new') {
        fresh.push(card)
      } else if (st.status === 'learning' || st.status === 'relearning') {
        learning.push(card)
      } else if (st.status === 'review' && st.dueAt <= now) {
        reviews.push(card)
      }
    }

    learning.sort((a, b) => states[a.id].dueAt - states[b.id].dueAt)
    const daysLate = (card: AnkiCard) => Math.floor((now - states[card.id].dueAt) / DAY_MS)
    shuffle(reviews).sort((a, b) => daysLate(a) - daysLate(b))
    shuffle(fresh)
    if (!settings.value.randomNewAcrossTopics) {
      fresh.sort((a, b) => a.temaCode.localeCompare(b.temaCode, 'es', { numeric: true }))
    }

    const remainingReviewQuota = Math.max(
      0,
      settings.value.dailyReviewLimit - dailyLog.value.reviewedCardIds.length
    )
    const remainingNewQuota = Math.max(
      0,
      settings.value.dailyNewLimit +
        dailyLog.value.bonusNewAllowance -
        dailyLog.value.newCardIds.length
    )

    const pending = learning.concat(reviews.slice(0, remainingReviewQuota))
    const newCards = fresh.slice(0, remainingNewQuota)
    const mixed: AnkiCard[] = []
    let cursor = 0
    newCards.forEach((card, i) => {
      const gapEnd = Math.round((i + 1) * pending.length / (newCards.length + 1))
      mixed.push(...pending.slice(cursor, gapEnd), card)
      cursor = gapEnd
    })
    sessionQueue.value = wordsBeforeCharacters(mixed.concat(pending.slice(cursor)))
  }

  function hydrateFromStorage() {
    if (typeof window === 'undefined') return
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = parsePersistedObject(JSON.parse(raw))
        if (parsed) {
          settings.value = parsed.settings
          dailyLog.value = parsed.dailyLog
          cardStates.value = parsed.cards
        }
      }
    } catch {
      // Si el JSON guardado está corrupto, iniciar con valores limpios
    }
    isHydrated.value = true
    rebuildQueue()
  }

  function getDeckStats(filter: string, now = queueTime.value): DeckStatsSummary {
    const states = cardStates.value
    let totalInDeck = 0
    let discardedCount = 0
    let snoozedCount = 0
    let dueReviewCount = 0
    let learningCount = 0
    let unseenNewCount = 0
    let learnedCount = 0

    for (const card of allCards) {
      if (!matchesDeckFilter(card, filter)) continue
      totalInDeck++
      const st = states[card.id]
      if (st?.discarded) {
        discardedCount++
        continue
      }
      if ((st?.snoozedUntil ?? 0) > now) {
        snoozedCount++
        continue
      }
      if (!st || st.status === 'new') {
        unseenNewCount++
      } else if (st.status === 'learning' || st.status === 'relearning') {
        learningCount++
      } else if (st.status === 'review') {
        learnedCount++
        if (st.dueAt <= now) {
          dueReviewCount++
        }
      }
    }

    const remainingNewQuota = Math.max(
      0,
      settings.value.dailyNewLimit +
        dailyLog.value.bonusNewAllowance -
        dailyLog.value.newCardIds.length
    )

    return {
      totalInDeck,
      activeTotal: totalInDeck - discardedCount - snoozedCount,
      discardedCount,
      dueReviewCount,
      learningCount,
      unseenNewCount,
      todayNewAvailable: Math.min(unseenNewCount, remainingNewQuota),
      learnedCount
    }
  }

  const activeDeckStats = computed(() => getDeckStats(settings.value.deckFilter))

  const globalStats = computed(() => getDeckStats('ALL'))

  const snoozedCards = computed(() => allCards.filter((card) => {
    const st = cardStates.value[card.id]
    return !st?.discarded && (st?.snoozedUntil ?? 0) > queueTime.value
  }))

  function wakeCard(id: string) {
    const st = cardStates.value[id]
    if (!st?.snoozedUntil) return
    delete st.snoozedUntil
    undoSnapshot.value = null
    persistToStorage()
    if (!isPracticeMode.value) rebuildQueue()
  }

  const discardedCards = computed(() => {
    const list: { card: AnkiCard; discardedAt: number }[] = []
    for (const card of allCards) {
      const st = cardStates.value[card.id]
      if (st?.discarded) {
        list.push({ card, discardedAt: st.discardedAt ?? 0 })
      }
    }
    return list.sort((a, b) => b.discardedAt - a.discardedAt)
  })

  const currentCardId = computed(() => sessionQueue.value[0] ?? null)

  const currentCard = computed<AnkiCard | null>(() => {
    if (!currentCardId.value) return null
    return cardById.get(currentCardId.value) ?? null
  })

  const currentCardState = computed<CardSrsState | undefined>(() => {
    if (!currentCardId.value) return undefined
    return cardStates.value[currentCardId.value]
  })

  const currentRatingPreviews = computed<Record<SrsRating, string>>(() => {
    const st = currentCardState.value
    const now = Date.now()
    return {
      again: computeRatingOutcome(st, 'again', now).intervalLabel,
      hard: computeRatingOutcome(st, 'hard', now).intervalLabel,
      good: computeRatingOutcome(st, 'good', now).intervalLabel,
      easy: computeRatingOutcome(st, 'easy', now).intervalLabel
    }
  })

  function rateCurrentCard(rating: SrsRating) {
    const card = currentCard.value
    if (!card) return

    const now = Date.now()
    if (!isPracticeMode.value) ensureTodayLog(now)

    const prevState = cardStates.value[card.id]
      ? { ...cardStates.value[card.id] }
      : undefined

    undoSnapshot.value = {
      kind: 'rate',
      cardId: card.id,
      cardHanzi: card.hanzi,
      prevCardState: prevState,
      prevDailyLog: cloneDailyLog(dailyLog.value),
      prevQueue: [...sessionQueue.value]
    }

    if (isPracticeMode.value) {
      const rest = sessionQueue.value.slice(1)
      if (rating === 'again') {
        const insertAt = Math.min(3, rest.length)
        rest.splice(insertAt, 0, card.id)
      }
      sessionQueue.value = rest
      return
    }

    const wasNew = !prevState || prevState.status === 'new'
    const wasReview = prevState?.status === 'review'

    const outcome = computeRatingOutcome(prevState, rating, now)
    cardStates.value = {
      ...cardStates.value,
      [card.id]: outcome.nextState
    }

    if (wasNew && !dailyLog.value.newCardIds.includes(card.id)) {
      dailyLog.value.newCardIds.push(card.id)
    }
    if (wasReview && !dailyLog.value.reviewedCardIds.includes(card.id)) {
      dailyLog.value.reviewedCardIds.push(card.id)
    }
    dailyLog.value.totalAnswers++

    const remaining = sessionQueue.value.slice(1).filter((id) => id !== card.id)
    if (outcome.requeueOffset !== null) {
      const insertIdx = Math.min(outcome.requeueOffset, remaining.length)
      remaining.splice(insertIdx, 0, card.id)
    }
    sessionQueue.value = remaining
    persistToStorage()
  }

  function discardCard(cardId: string) {
    const card = cardById.get(cardId)
    if (!card) return

    const prevState = cardStates.value[cardId]
      ? { ...cardStates.value[cardId] }
      : undefined

    undoSnapshot.value = {
      kind: 'discard',
      cardId,
      cardHanzi: card.hanzi,
      prevCardState: prevState,
      prevDailyLog: cloneDailyLog(dailyLog.value),
      prevQueue: [...sessionQueue.value]
    }

    const base = prevState ?? createDefaultCardState()
    cardStates.value = {
      ...cardStates.value,
      [cardId]: {
        ...base,
        discarded: true,
        discardedAt: Date.now()
      }
    }

    sessionQueue.value = sessionQueue.value.filter((id) => id !== cardId)
    persistToStorage()
  }

  function restoreCard(cardId: string) {
    const existing = cardStates.value[cardId]
    if (!existing?.discarded) return

    const next = { ...existing }
    delete next.discarded
    delete next.discardedAt

    const updated = { ...cardStates.value }
    if (next.status === 'new' && next.totalReviews === 0) {
      delete updated[cardId]
    } else {
      updated[cardId] = next
    }
    cardStates.value = updated
    persistToStorage()
    if (!isPracticeMode.value) {
      rebuildQueue()
    }
  }

  function restoreAllDiscarded() {
    const updated: Record<string, CardSrsState> = {}
    for (const [id, st] of Object.entries(cardStates.value)) {
      if (st.discarded) {
        if (st.status !== 'new' || st.totalReviews > 0) {
          const clean = { ...st }
          delete clean.discarded
          delete clean.discardedAt
          updated[id] = clean
        }
      } else {
        updated[id] = st
      }
    }
    cardStates.value = updated
    persistToStorage()
    if (!isPracticeMode.value) {
      rebuildQueue()
    }
  }

  function undoLastAction(): UndoSnapshot | null {
    const snap = undoSnapshot.value
    if (!snap) return null

    const updated = { ...cardStates.value }
    if (snap.prevCardState) {
      updated[snap.cardId] = { ...snap.prevCardState }
    } else {
      delete updated[snap.cardId]
    }
    cardStates.value = updated
    dailyLog.value = cloneDailyLog(snap.prevDailyLog)
    sessionQueue.value = [...snap.prevQueue]
    undoSnapshot.value = null
    persistToStorage()
    return snap
  }

  function updateSettings(patch: Partial<SrsSettings>) {
    const prevRandom = settings.value.randomNewAcrossTopics
    const prevFilter = settings.value.deckFilter
    const prevNewLimit = settings.value.dailyNewLimit
    const prevRevLimit = settings.value.dailyReviewLimit

    settings.value = {
      ...settings.value,
      ...patch,
      dailyNewLimit:
        patch.dailyNewLimit !== undefined
          ? clampInt(patch.dailyNewLimit, 0, 500, settings.value.dailyNewLimit)
          : settings.value.dailyNewLimit,
      dailyReviewLimit:
        patch.dailyReviewLimit !== undefined
          ? clampInt(patch.dailyReviewLimit, 5, 2000, settings.value.dailyReviewLimit)
          : settings.value.dailyReviewLimit
    }

    persistToStorage()

    if (
      settings.value.deckFilter !== prevFilter ||
      settings.value.randomNewAcrossTopics !== prevRandom ||
      settings.value.dailyNewLimit !== prevNewLimit ||
      settings.value.dailyReviewLimit !== prevRevLimit
    ) {
      undoSnapshot.value = null
      if (!isPracticeMode.value) rebuildQueue()
      else if (settings.value.deckFilter !== prevFilter) startFreePractice()
    }
  }

  function addBonusNewCards(extraCount = 10) {
    ensureTodayLog()
    dailyLog.value.bonusNewAllowance += Math.max(1, extraCount)
    persistToStorage()
    rebuildQueue()
  }

  function startFreePractice() {
    const filter = settings.value.deckFilter
    queueTime.value = Date.now()
    const pool = [...cardById.values()].filter((card) => {
      const st = cardStates.value[card.id]
      return matchesDeckFilter(card, filter) && !st?.discarded &&
        (st?.snoozedUntil ?? 0) <= queueTime.value
    })

    isPracticeMode.value = true
    undoSnapshot.value = null
    sessionQueue.value = wordsBeforeCharacters(shuffle(pool))
  }

  function exportProgressJson(): string {
    ensureTodayLog()
    const payload: PersistedSrsData = {
      app: 'hanyu-eoi-srs',
      version: 1,
      updatedAt: Date.now(),
      settings: { ...settings.value },
      dailyLog: cloneDailyLog(dailyLog.value),
      cards: cardStates.value
    }
    return JSON.stringify(payload, null, 2)
  }

  function importProgressJson(
    rawJson: string
  ): { ok: true; studiedCount: number; discardedCount: number } | { ok: false; error: string } {
    try {
      const parsedJson = JSON.parse(rawJson)
      const parsed = parsePersistedObject(parsedJson)
      if (!parsed) {
        return {
          ok: false,
          error: 'El archivo no tiene el formato de progreso válido de Hanyu EOI.'
        }
      }

      settings.value = parsed.settings
      dailyLog.value = parsed.dailyLog
      cardStates.value = parsed.cards
      undoSnapshot.value = null
      persistToStorage()
      rebuildQueue()

      let studiedCount = 0
      let discardedCount = 0
      for (const st of Object.values(parsed.cards)) {
        if (st.discarded) discardedCount++
        else if (st.totalReviews > 0 || st.status !== 'new') studiedCount++
      }

      return {
        ok: true,
        studiedCount,
        discardedCount
      }
    } catch {
      return {
        ok: false,
        error: 'No se pudo leer el JSON. Comprueba que el archivo esté completo.'
      }
    }
  }

  function resetAllProgress() {
    cardStates.value = {}
    dailyLog.value = createFreshDailyLog()
    undoSnapshot.value = null
    isPracticeMode.value = false
    persistToStorage()
    rebuildQueue()
  }

  return {
    settings,
    cardStates,
    dailyLog,
    sessionQueue,
    isPracticeMode,
    undoSnapshot,
    isHydrated,
    activeDeckStats,
    globalStats,
    discardedCards,
    snoozedCards,
    wakeCard,
    currentCardId,
    currentCard,
    currentCardState,
    currentRatingPreviews,
    hydrateFromStorage,
    rebuildQueue,
    getDeckStats,
    rateCurrentCard,
    discardCard,
    restoreCard,
    restoreAllDiscarded,
    undoLastAction,
    updateSettings,
    addBonusNewCards,
    startFreePractice,
    exportProgressJson,
    importProgressJson,
    resetAllProgress
  }
}
