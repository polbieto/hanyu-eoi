<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { data } from '../../../repaso/cards.data'
import {
  matchesDeckFilter,
  useSrsStore,
  type SrsRating,
  type SrsStudyMode
} from '../composables/useSrsStore'
import { useSpeech } from '../composables/useSpeech'
import { useStrokeModal } from '../composables/useStrokeModal'
import { usePwaStatus } from '../composables/usePwaStatus'
import SrsWriterPad from './SrsWriterPad.vue'

interface WriterSummary {
  totalMistakes: number
  hintsUsed: number
  revealedManually: boolean
}

const store = useSrsStore(data.cards, data.temas)
const {
  settings,
  cardStates,
  sessionQueue,
  isPracticeMode,
  undoSnapshot,
  isHydrated,
  activeDeckStats,
  discardedCards,
  snoozedCards,
  currentCard,
  currentCardState,
  currentRatingPreviews
} = store

const speech = useSpeech()
const { isOpen: strokeModalOpen } = useStrokeModal()
const pwa = usePwaStatus()

const revealed = ref(false)
const presentation = ref(0)
const writerSummary = ref<WriterSummary | null>(null)
const writerRef = ref<{ revealEntireWord: () => void } | null>(null)
const sessionAnswered = ref(0)
const toast = ref<{ text: string; canUndo: boolean } | null>(null)
const importInputRef = ref<HTMLInputElement | null>(null)
const isStandalone = ref(false)
const isIos = ref(false)
const canShareFiles = ref(false)
let toastTimer: number | null = null

const RATINGS: { key: SrsRating; label: string; shortcut: string }[] = [
  { key: 'again', label: 'Otra vez', shortcut: '1' },
  { key: 'hard', label: 'Difícil', shortcut: '2' },
  { key: 'good', label: 'Bien', shortcut: '3' },
  { key: 'easy', label: 'Fácil', shortcut: '4' }
]

const STATUS_LABELS: Record<string, string> = {
  new: 'Nueva',
  learning: 'Aprendiendo',
  relearning: 'Reaprendiendo',
  review: 'Repaso'
}

// ---------------------------------------------------------------------------
// Derivados
// ---------------------------------------------------------------------------

const effectiveMode = computed<SrsStudyMode>(() => {
  const card = currentCard.value
  if (settings.value.studyMode === 'writing' && card && card.hanziChars.length > 0) {
    return 'writing'
  }
  return 'recognition'
})

const cardStatusKey = computed(() => currentCardState.value?.status ?? 'new')

const writerSessionKey = computed(
  () => `${currentCard.value?.id ?? 'none'}#${presentation.value}`
)

const preloadChars = computed(() =>
  sessionQueue.value
    .slice(1, 4)
    .flatMap((id) => data.cards.find((c) => c.id === id)?.hanziChars ?? [])
)

const deckOptions = computed(() =>
  data.temas.map((tema) => ({
    ...tema,
    stats: store.getDeckStats(tema.prefix),
    subdecks: tema.subdecks.map((sub) => ({
      ...sub,
      stats: store.getDeckStats(sub.deck)
    }))
  }))
)

const allStats = computed(() => store.getDeckStats('ALL'))

const activeFilterLabel = computed(() => {
  const filter = settings.value.deckFilter
  if (filter === 'ALL') return 'Todo el vocabulario'
  for (const tema of data.temas) {
    if (tema.prefix === filter) return tema.title
    const sub = tema.subdecks.find((s) => s.deck === filter)
    if (sub) return `${tema.code} · ${sub.subtema}`
  }
  return filter
})

const queueBreakdown = computed(() => {
  let fresh = 0
  let learning = 0
  let review = 0
  for (const id of sessionQueue.value) {
    const st = cardStates.value[id]
    if (!st || st.status === 'new') fresh++
    else if (st.status === 'review') review++
    else learning++
  }
  return { fresh, learning, review }
})

const nextDueLabel = computed(() => {
  const now = Date.now()
  let min = Number.POSITIVE_INFINITY
  for (const card of data.cards) {
    if (!matchesDeckFilter(card, settings.value.deckFilter)) continue
    const st = cardStates.value[card.id]
    if (st && !st.discarded && st.status === 'review' && st.dueAt > now && st.dueAt < min) {
      min = st.dueAt
    }
  }
  if (!Number.isFinite(min)) return ''
  return new Date(min).toLocaleDateString('es-ES', {
    weekday: 'long',
    day: 'numeric',
    month: 'long'
  })
})

const suggestedRating = computed<SrsRating | null>(() => {
  const s = writerSummary.value
  if (!s || effectiveMode.value !== 'writing') return null
  if (s.revealedManually) return 'again'
  if (s.hintsUsed > 0 || s.totalMistakes > 3) return 'hard'
  return 'good'
})

const strokeProgressLabel = computed(() => {
  const total = pwa.totalStrokeTarget.value || data.uniqueAllChars.length
  return `${pwa.cachedStrokeCount.value} / ${total}`
})

const strokesComplete = computed(
  () =>
    pwa.totalStrokeTarget.value > 0 &&
    pwa.cachedStrokeCount.value >= pwa.totalStrokeTarget.value
)

// ---------------------------------------------------------------------------
// Acciones de repaso
// ---------------------------------------------------------------------------

function speakText(text: string) {
  if (!text || speech.isSpeaking.value) return
  speech.speak(text)
}

function reveal() {
  if (!currentCard.value || revealed.value) return
  if (effectiveMode.value === 'writing') {
    writerRef.value?.revealEntireWord()
    return
  }
  revealed.value = true
  if (settings.value.autoPlayAudio) speakText(currentCard.value.hanzi)
}

function onWriterComplete(summary: WriterSummary) {
  writerSummary.value = summary
  revealed.value = true
  if (settings.value.autoPlayAudio && currentCard.value) {
    speakText(currentCard.value.hanzi)
  }
}

function rate(rating: SrsRating) {
  const card = currentCard.value
  if (!card || !revealed.value) return
  store.rateCurrentCard(rating)
  if (!isPracticeMode.value && (cardStates.value[card.id]?.snoozedUntil ?? 0) > Date.now()) {
    showToast(`«${card.hanzi}» en pausa durante 3 días.`, true)
  }
  sessionAnswered.value++
  presentation.value++
}

function showToast(text: string, canUndo = false) {
  toast.value = { text, canUndo }
  if (toastTimer !== null) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.value = null
    toastTimer = null
  }, 5000)
}

function discardCurrent() {
  const card = currentCard.value
  if (!card) return
  store.discardCard(card.id)
  presentation.value++
  showToast(`«${card.hanzi}» oculta: no volverá a salir.`, true)
}

function undo() {
  const snap = store.undoLastAction()
  if (!snap) return
  if (snap.kind === 'rate') sessionAnswered.value = Math.max(0, sessionAnswered.value - 1)
  presentation.value++
  showToast(
    snap.kind === 'discard'
      ? `«${snap.cardHanzi}» vuelve al repaso.`
      : `Valoración de «${snap.cardHanzi}» deshecha.`
  )
}

function setMode(mode: SrsStudyMode) {
  if (settings.value.studyMode === mode) return
  store.updateSettings({ studyMode: mode })
  presentation.value++
}

function onFilterChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  store.updateSettings({ deckFilter: value })
  presentation.value++
}

function onNumberSetting(key: 'dailyNewLimit' | 'dailyReviewLimit', event: Event) {
  const value = Number.parseInt((event.target as HTMLInputElement).value, 10)
  if (Number.isFinite(value)) store.updateSettings({ [key]: value })
}

function onToggleSetting(
  key: 'autoPlayAudio' | 'showPinyinInWriting' | 'showOutlineInWriting' | 'randomNewAcrossTopics',
  event: Event
) {
  store.updateSettings({ [key]: (event.target as HTMLInputElement).checked })
}

function toggleOutline() {
  store.updateSettings({ showOutlineInWriting: !settings.value.showOutlineInWriting })
}

function addMoreNew() {
  store.addBonusNewCards(10)
  presentation.value++
}

function startPractice() {
  store.startFreePractice()
  sessionAnswered.value = 0
  presentation.value++
}

function backToSrs() {
  store.rebuildQueue()
  sessionAnswered.value = 0
  presentation.value++
}

function restore(cardId: string, hanzi: string) {
  store.restoreCard(cardId)
  showToast(`«${hanzi}» restaurada.`)
}

function restoreAll() {
  if (!window.confirm('¿Restaurar todas las tarjetas ocultas?')) return
  store.restoreAllDiscarded()
  showToast('Todas las tarjetas ocultas se han restaurado.')
}

// ---------------------------------------------------------------------------
// Exportar / importar progreso
// ---------------------------------------------------------------------------

function progressFileName() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `hanyu-eoi-progreso-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`
}

function exportProgress() {
  const blob = new Blob([store.exportProgressJson()], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = progressFileName()
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
  showToast('Progreso exportado.')
}

async function shareProgress() {
  const file = new File([store.exportProgressJson()], progressFileName(), {
    type: 'application/json'
  })
  try {
    await navigator.share({ files: [file], title: 'Progreso Hanyu EOI' })
  } catch {
    // Cancelado por el usuario
  }
}

function pickImportFile() {
  importInputRef.value?.click()
}

async function onImportFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const text = await file.text()
  if (
    !window.confirm(
      'Se reemplazará el progreso guardado en este navegador por el del archivo. ¿Continuar?'
    )
  ) {
    return
  }
  const result = store.importProgressJson(text)
  presentation.value++
  if (result.ok) {
    showToast(
      `Importado: ${result.studiedCount} tarjetas estudiadas, ${result.discardedCount} ocultas.`
    )
  } else {
    window.alert(result.error)
  }
}

function resetProgress() {
  if (
    !window.confirm(
      'Se borrará TODO el progreso SRS y las tarjetas ocultas de este navegador. ¿Seguro? (Exporta antes si quieres conservarlo)'
    )
  ) {
    return
  }
  store.resetAllProgress()
  sessionAnswered.value = 0
  presentation.value++
  showToast('Progreso reiniciado.')
}

// ---------------------------------------------------------------------------
// Offline
// ---------------------------------------------------------------------------

function downloadStrokes() {
  pwa.warmUpStrokeCache(data.uniqueAllChars)
}

// ---------------------------------------------------------------------------
// Ciclo de vida y atajos de teclado
// ---------------------------------------------------------------------------

watch([() => currentCard.value?.id, presentation], () => {
  revealed.value = false
  writerSummary.value = null
  if (
    effectiveMode.value === 'writing' &&
    settings.value.autoPlayAudio &&
    currentCard.value
  ) {
    // En escritura el audio forma parte de la pregunta
    window.setTimeout(() => {
      if (currentCard.value && !revealed.value) speakText(currentCard.value.hanzi)
    }, 250)
  }
})

function onKeydown(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey || event.altKey || strokeModalOpen.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
  if (!currentCard.value) return

  const key = event.key
  if ((key === 'z' || key === 'Z') && undoSnapshot.value) {
    event.preventDefault()
    undo()
    return
  }
  if (!revealed.value) {
    if ((key === ' ' || key === 'Enter') && effectiveMode.value === 'recognition') {
      event.preventDefault()
      reveal()
    }
    return
  }

  const idx = ['1', '2', '3', '4'].indexOf(key)
  if (idx !== -1) {
    event.preventDefault()
    rate(RATINGS[idx].key)
  } else if (key === ' ' || key === 'Enter') {
    if (target?.closest('button')) return
    event.preventDefault()
    rate(suggestedRating.value ?? 'good')
  } else if (key === 'p' || key === 'P') {
    speakText(currentCard.value.hanzi)
  }
}

function onVisibility() {
  if (document.visibilityState !== 'visible') return
  // Si ha cambiado el día de estudio, recalcular la cola
  if (!isPracticeMode.value && sessionQueue.value.length === 0) {
    store.rebuildQueue()
  }
  pwa.inspectCachedStrokes(data.uniqueAllChars)
}

onMounted(() => {
  store.hydrateFromStorage()
  isStandalone.value =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  isIos.value = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  try {
    canShareFiles.value =
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({
        files: [new File(['{}'], 'test.json', { type: 'application/json' })]
      })
  } catch {
    canShareFiles.value = false
  }
  pwa.inspectCachedStrokes(data.uniqueAllChars)
  window.addEventListener('keydown', onKeydown)
  document.addEventListener('visibilitychange', onVisibility)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  document.removeEventListener('visibilitychange', onVisibility)
  if (toastTimer !== null) window.clearTimeout(toastTimer)
})

function deckOptionLabel(name: string, stats: { activeTotal: number; dueReviewCount: number; learningCount: number; todayNewAvailable: number }) {
  const pending = stats.dueReviewCount + stats.learningCount
  return `${name} · ${stats.activeTotal} (${pending} rep. · ${stats.todayNewAvailable} nuevas)`
}
</script>

<template>
  <div class="srs-app">
    <!-- Cabecera -->
    <header class="srs-header">
      <div class="srs-title-row">
        <h1 class="srs-title">Repaso de vocabulario</h1>
        <span
          class="srs-net"
          :class="pwa.isOnline.value ? 'is-online' : 'is-offline'"
          :title="pwa.isOnline.value ? 'Con conexión' : 'Sin conexión: usando la caché'"
        >
          {{ pwa.isOnline.value ? 'online' : 'offline' }}
        </span>
      </div>
      <p class="srs-subtitle">
        {{ data.totalCards }} tarjetas de <code>anki_chino_por_temas.txt</code> ·
        repetición espaciada y práctica de trazos
      </p>
    </header>

    <!-- Controles: filtro y modo -->
    <section class="srs-controls" aria-label="Opciones de repaso">
      <label class="srs-field">
        <span class="srs-field-label">Mazo</span>
        <select
          class="srs-select"
          :value="settings.deckFilter"
          :disabled="!isHydrated"
          @change="onFilterChange"
        >
          <option value="ALL">{{ deckOptionLabel('Todo', allStats) }}</option>
          <optgroup v-for="tema in deckOptions" :key="tema.prefix" :label="tema.title">
            <option :value="tema.prefix">
              {{ deckOptionLabel(`${tema.code} completo`, tema.stats) }}
            </option>
            <option v-for="sub in tema.subdecks" :key="sub.deck" :value="sub.deck">
              {{ deckOptionLabel(`↳ ${sub.subtema}`, sub.stats) }}
            </option>
          </optgroup>
        </select>
      </label>

      <div class="srs-segmented" role="radiogroup" aria-label="Modo de estudio">
        <button
          type="button"
          role="radio"
          :aria-checked="settings.studyMode === 'recognition'"
          :class="{ 'is-active': settings.studyMode === 'recognition' }"
          @click="setMode('recognition')"
        >
          👁 Reconocer
        </button>
        <button
          type="button"
          role="radio"
          :aria-checked="settings.studyMode === 'writing'"
          :class="{ 'is-active': settings.studyMode === 'writing' }"
          @click="setMode('writing')"
        >
          ✍️ Escribir
        </button>
      </div>
    </section>

    <!-- Contadores de la sesión -->
    <div v-if="isHydrated" class="srs-counters">
      <template v-if="!isPracticeMode">
        <span class="srs-count is-new" title="Nuevas en cola">{{ queueBreakdown.fresh }} nuevas</span>
        <span class="srs-count is-learning" title="Aprendiendo">{{ queueBreakdown.learning }} aprendiendo</span>
        <span class="srs-count is-review" title="Repasos vencidos">{{ queueBreakdown.review }} repasos</span>
      </template>
      <span v-else class="srs-count is-practice">
        Práctica libre · quedan {{ sessionQueue.length }} (no afecta al SRS)
      </span>
      <button v-if="!isPracticeMode && activeDeckStats.activeTotal" type="button" class="srs-link-btn" @click="startPractice">
        Práctica libre del mazo ({{ activeDeckStats.activeTotal }})
      </button>
      <button v-if="isPracticeMode" type="button" class="srs-link-btn" @click="backToSrs">
        Volver a la cola SRS
      </button>
      <button
        v-if="undoSnapshot"
        type="button"
        class="srs-link-btn"
        title="Deshacer la última acción (Z)"
        @click="undo"
      >
        ↶ Deshacer
      </button>
    </div>

    <!-- Tarjeta -->
    <section class="srs-stage">
      <div v-if="!isHydrated" class="srs-card srs-card-empty">
        <p>Cargando tu progreso…</p>
      </div>

      <div v-else-if="currentCard" :key="writerSessionKey" class="srs-card">
        <div class="srs-card-meta">
          <span class="srs-chip" :title="currentCard.deck">
            {{ currentCard.temaCode }} · {{ currentCard.subtema }}
          </span>
          <span class="srs-status" :class="`is-${cardStatusKey}`">
            {{ STATUS_LABELS[cardStatusKey] }}
          </span>
          <button
            type="button"
            class="srs-hide-btn"
            title="Ocultar esta tarjeta: no volverá a salir (se puede restaurar abajo)"
            @click="discardCurrent"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
              <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
              <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
              <line x1="1" y1="1" x2="23" y2="23" />
            </svg>
            <span>Ocultar</span>
          </button>
        </div>

        <!-- Modo reconocimiento -->
        <template v-if="effectiveMode === 'recognition'">
          <div class="srs-front">
            <div class="srs-hanzi" lang="zh-CN">{{ currentCard.hanzi }}</div>
            <Speak v-if="revealed" :text="currentCard.hanzi" />
          </div>
          <div v-if="revealed" class="srs-answer">
            <p class="srs-pinyin">{{ currentCard.pinyin }}</p>
            <p class="srs-meaning">{{ currentCard.meaning }}</p>
            <p v-if="currentCard.example" class="srs-example" lang="zh-CN">
              {{ currentCard.example }} <Speak :text="currentCard.example" />
            </p>
          </div>
        </template>

        <!-- Modo escritura -->
        <template v-else>
          <div class="srs-prompt">
            <p class="srs-meaning is-prompt">{{ currentCard.meaning }}</p>
            <p class="srs-prompt-sub">
              <span v-if="settings.showPinyinInWriting || revealed" class="srs-pinyin is-small">
                {{ currentCard.pinyin }}
              </span>
              <span class="srs-prompt-chars">
                {{ currentCard.hanziChars.length }}
                {{ currentCard.hanziChars.length === 1 ? 'carácter' : 'caracteres' }}
              </span>
              <button
                type="button"
                class="srs-audio-btn"
                :class="{ 'is-speaking': speech.isSpeaking.value }"
                aria-label="Escuchar la palabra"
                @click="speech.speak(currentCard.hanzi)"
              >
                🔊
              </button>
            </p>
          </div>

          <SrsWriterPad
            ref="writerRef"
            :session-key="writerSessionKey"
            :chars="currentCard.hanziChars"
            :preload-chars="preloadChars"
            :show-outline="settings.showOutlineInWriting"
            @complete="onWriterComplete"
            @toggle-outline="toggleOutline"
          />

          <div v-if="revealed" class="srs-answer is-writing">
            <p class="srs-answer-word">
              <span class="srs-hanzi is-small" lang="zh-CN">{{ currentCard.hanzi }}</span>
              <Speak :text="currentCard.hanzi" />
            </p>
            <p v-if="writerSummary && !writerSummary.revealedManually" class="srs-writer-result">
              {{ writerSummary.totalMistakes === 0 && writerSummary.hintsUsed === 0
                ? '¡Perfecto, sin errores!'
                : `${writerSummary.totalMistakes} errores · ${writerSummary.hintsUsed} pistas` }}
            </p>
            <p v-if="currentCard.example" class="srs-example" lang="zh-CN">
              {{ currentCard.example }} <Speak :text="currentCard.example" />
            </p>
          </div>
        </template>

        <!-- Acciones -->
        <div class="srs-actions">
          <template v-if="!revealed">
            <button
              v-if="effectiveMode === 'recognition'"
              type="button"
              class="srs-primary-btn"
              @click="reveal"
            >
              Mostrar respuesta <kbd>Espacio</kbd>
            </button>
            <button v-else type="button" class="srs-secondary-btn" @click="reveal">
              No me acuerdo · ver solución
            </button>
          </template>
          <div v-else class="srs-ratings">
            <button
              v-for="r in RATINGS"
              :key="r.key"
              type="button"
              class="srs-rate-btn"
              :class="[`is-${r.key}`, { 'is-suggested': suggestedRating === r.key }]"
              @click="rate(r.key)"
            >
              <span class="srs-rate-label">{{ r.label }}</span>
              <span class="srs-rate-interval">
                {{ isPracticeMode ? (r.key === 'again' ? 'repetir' : '—') : currentRatingPreviews[r.key] }}
              </span>
            </button>
          </div>
        </div>
      </div>

      <!-- Cola vacía -->
      <div v-else class="srs-card srs-card-empty">
        <p class="srs-done-emoji" aria-hidden="true">🎉</p>
        <h2 class="srs-done-title">
          {{ isPracticeMode ? 'Práctica libre terminada' : '¡Repaso de hoy completado!' }}
        </h2>
        <p class="srs-done-text">
          <strong>{{ activeFilterLabel }}</strong>
          <template v-if="sessionAnswered > 0"> · {{ sessionAnswered }} respuestas en esta sesión</template>
        </p>
        <p v-if="!isPracticeMode && nextDueLabel" class="srs-done-text">
          Próximo repaso: {{ nextDueLabel }}.
        </p>
        <p v-if="!isPracticeMode && activeDeckStats.unseenNewCount > 0" class="srs-done-text">
          Quedan {{ activeDeckStats.unseenNewCount }} tarjetas nuevas sin ver en este mazo
          (límite diario: {{ settings.dailyNewLimit }}).
        </p>
        <div class="srs-done-actions">
          <button
            v-if="!isPracticeMode && activeDeckStats.unseenNewCount > 0"
            type="button"
            class="srs-primary-btn"
            @click="addMoreNew"
          >
            +10 nuevas hoy
          </button>
        </div>
      </div>
    </section>

    <!-- Paneles discretos -->
    <section class="srs-panels">
      <details class="srs-panel">
        <summary>⚙️ Ajustes</summary>
        <div class="srs-panel-body srs-settings">
          <label class="srs-setting">
            <span>Nuevas por día</span>
            <input
              type="number"
              inputmode="numeric"
              min="0"
              max="500"
              :value="settings.dailyNewLimit"
              @change="onNumberSetting('dailyNewLimit', $event)"
            />
          </label>
          <label class="srs-setting">
            <span>Repasos por día</span>
            <input
              type="number"
              inputmode="numeric"
              min="5"
              max="2000"
              :value="settings.dailyReviewLimit"
              @change="onNumberSetting('dailyReviewLimit', $event)"
            />
          </label>
          <label class="srs-setting is-check">
            <input type="checkbox" :checked="settings.randomNewAcrossTopics" @change="onToggleSetting('randomNewAcrossTopics', $event)" />
            <span>Mezclar nuevas de todos los temas (sin seguir T0 → T1 → T2)</span>
          </label>
          <label class="srs-setting is-check">
            <input
              type="checkbox"
              :checked="settings.autoPlayAudio"
              @change="onToggleSetting('autoPlayAudio', $event)"
            />
            <span>Reproducir audio automáticamente</span>
          </label>
          <label class="srs-setting is-check">
            <input
              type="checkbox"
              :checked="settings.showPinyinInWriting"
              @change="onToggleSetting('showPinyinInWriting', $event)"
            />
            <span>Mostrar pinyin como pista en escritura</span>
          </label>
          <label class="srs-setting is-check">
            <input
              type="checkbox"
              :checked="settings.showOutlineInWriting"
              @change="onToggleSetting('showOutlineInWriting', $event)"
            />
            <span>Mostrar silueta guía al escribir</span>
          </label>
          <p class="srs-hint">
            Las nuevas se intercalan entre los repasos. Por defecto se barajan dentro de cada tema.
            Si hay atraso, se repasan primero las que llevan menos días vencidas.
            Para estudiar todo un tema o submazo sin gastar cupo, selecciónalo en «Mazo» y pulsa «Práctica libre del mazo».
          </p>
          <p class="srs-hint">
            Atajos: <kbd>Espacio</kbd> mostrar / «Bien», <kbd>1</kbd>–<kbd>4</kbd> valorar,
            <kbd>P</kbd> audio. El día de estudio cambia a las 04:00.
          </p>
        </div>
      </details>

      <details class="srs-panel">
        <summary>💾 Copia de seguridad del progreso</summary>
        <div class="srs-panel-body">
          <p class="srs-hint">
            El progreso se guarda solo en este navegador. Exporta un archivo JSON para pasarlo a
            otro dispositivo o por si borras los datos del navegador.
          </p>
          <div class="srs-btn-row">
            <button type="button" class="srs-secondary-btn" @click="exportProgress">
              Exportar JSON
            </button>
            <button
              v-if="canShareFiles"
              type="button"
              class="srs-secondary-btn"
              @click="shareProgress"
            >
              Compartir…
            </button>
            <button type="button" class="srs-secondary-btn" @click="pickImportFile">
              Importar JSON
            </button>
            <input
              ref="importInputRef"
              type="file"
              accept="application/json,.json"
              class="srs-hidden-input"
              @change="onImportFile"
            />
          </div>
          <button type="button" class="srs-danger-link" @click="resetProgress">
            Reiniciar todo el progreso
          </button>
        </div>
      </details>

      <details class="srs-panel">
        <summary>Tarjetas en pausa ({{ snoozedCards.length }})</summary>
        <div class="srs-panel-body">
          <p class="srs-hint">Tres «Otra vez» seguidos en el SRS pausan la tarjeta durante 3 días. En práctica libre no se cuentan los fallos.</p>
          <ul v-if="snoozedCards.length" class="srs-discarded-list">
            <li v-for="card in snoozedCards" :key="card.id">
              <span lang="zh-CN">{{ card.hanzi }}</span>
              <span class="srs-discarded-info">{{ card.meaning }}</span>
              <button type="button" class="srs-link-btn" @click="store.wakeCard(card.id)">Reactivar</button>
            </li>
          </ul>
        </div>
      </details>

      <details class="srs-panel">
        <summary>🙈 Tarjetas ocultas ({{ discardedCards.length }})</summary>
        <div class="srs-panel-body">
          <p v-if="discardedCards.length === 0" class="srs-hint">
            No has ocultado ninguna tarjeta. Usa «Ocultar» durante el repaso para quitar las que
            no te interesen.
          </p>
          <template v-else>
            <ul class="srs-discarded-list">
              <li v-for="item in discardedCards" :key="item.card.id">
                <span class="srs-discarded-hanzi" lang="zh-CN">{{ item.card.hanzi }}</span>
                <span class="srs-discarded-info">
                  {{ item.card.pinyin }} · {{ item.card.meaning }}
                  <small>{{ item.card.temaCode }} · {{ item.card.subtema }}</small>
                </span>
                <button
                  type="button"
                  class="srs-link-btn"
                  @click="restore(item.card.id, item.card.hanzi)"
                >
                  Restaurar
                </button>
              </li>
            </ul>
            <button type="button" class="srs-link-btn" @click="restoreAll">Restaurar todas</button>
          </template>
        </div>
      </details>

      <details class="srs-panel">
        <summary>📶 Uso sin conexión</summary>
        <div class="srs-panel-body">
          <ul class="srs-offline-list">
            <li>
              Service Worker:
              <strong>{{ pwa.swActive.value ? 'activo (páginas y tarjetas en caché)' : 'no activo todavía' }}</strong>
            </li>
            <li>
              Trazos guardados: <strong>{{ strokeProgressLabel }}</strong>
              <span v-if="pwa.isCachingStrokes.value"> · descargando…</span>
              <span v-else-if="strokesComplete"> · ✓ completos</span>
            </li>
          </ul>
          <button
            type="button"
            class="srs-secondary-btn"
            :disabled="!pwa.isOnline.value || pwa.isCachingStrokes.value || strokesComplete"
            @click="downloadStrokes"
          >
            Descargar trazos que faltan
          </button>
          <p v-if="isIos && !isStandalone" class="srs-hint">
            En iPhone: Safari → botón <strong>Compartir</strong> → <strong>Añadir a pantalla de
            inicio</strong>. Abre la app una vez con conexión para que se guarde todo. Ojo: la app
            de inicio y Safari guardan el progreso por separado (usa Exportar/Importar).
          </p>
          <p v-else-if="isStandalone" class="srs-hint">Estás usando la app instalada. ✓</p>
        </div>
      </details>
    </section>

    <Transition name="srs-toast">
      <div v-if="toast" class="srs-toast" role="status">
        <span>{{ toast.text }}</span>
        <button v-if="toast.canUndo && undoSnapshot" type="button" class="srs-toast-btn" @click="undo">
          Deshacer
        </button>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.srs-app {
  max-width: 720px;
  margin: 0 auto;
  padding: 1.5rem 1rem calc(4rem + env(safe-area-inset-bottom));
}

.srs-app button {
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}

/* Cabecera */
.srs-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.srs-title {
  margin: 0;
  font-size: 1.6rem;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.01em;
}

.srs-subtitle {
  margin: 0.35rem 0 0;
  font-size: 0.85rem;
  color: var(--vp-c-text-2);
}

.srs-subtitle code {
  font-size: 0.8em;
  padding: 0.1em 0.35em;
  border-radius: 4px;
  background-color: var(--vp-c-default-soft);
}

.srs-net {
  flex-shrink: 0;
  padding: 0.15rem 0.55rem;
  font-size: 0.72rem;
  font-weight: 600;
  border-radius: 999px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.srs-net.is-online {
  color: var(--vp-c-green-1);
  background-color: var(--vp-c-green-soft);
}

.srs-net.is-offline {
  color: var(--vp-c-yellow-1);
  background-color: var(--vp-c-yellow-soft);
}

/* Controles */
.srs-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.75rem;
  margin-top: 1.1rem;
}

.srs-field {
  display: flex;
  flex: 1 1 260px;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}

.srs-field-label {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--vp-c-text-2);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.srs-select {
  width: 100%;
  padding: 0.5rem 0.65rem;
  font-size: 16px; /* evita el zoom automático de iOS */
  color: var(--vp-c-text-1);
  background-color: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  appearance: auto;
}

.srs-segmented {
  display: inline-flex;
  padding: 3px;
  background-color: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  border-radius: 11px;
}

.srs-segmented button {
  padding: 0.42rem 0.85rem;
  font-size: 0.9rem;
  font-weight: 500;
  color: var(--vp-c-text-2);
  border-radius: 8px;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.srs-segmented button.is-active {
  color: var(--vp-c-brand-1);
  background-color: var(--vp-c-bg);
  box-shadow: var(--vp-shadow-1);
}

/* Contadores */
.srs-counters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.9rem;
  font-size: 0.82rem;
}

.srs-count {
  padding: 0.12rem 0.55rem;
  font-weight: 600;
  border-radius: 999px;
  font-variant-numeric: tabular-nums;
}

.srs-count.is-new {
  color: var(--vp-c-brand-1);
  background-color: var(--vp-c-brand-soft);
}

.srs-count.is-learning {
  color: var(--vp-c-red-1);
  background-color: var(--vp-c-red-soft);
}

.srs-count.is-review {
  color: var(--vp-c-green-1);
  background-color: var(--vp-c-green-soft);
}

.srs-count.is-practice {
  color: var(--vp-c-purple-1);
  background-color: var(--vp-c-purple-soft);
}

.srs-link-btn {
  margin-left: auto;
  padding: 0.15rem 0.4rem;
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--vp-c-brand-1);
}

.srs-link-btn:hover {
  text-decoration: underline;
}

/* Tarjeta */
.srs-stage {
  margin-top: 0.75rem;
}

.srs-card {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 1rem 1rem 0;
  background-color: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
}

.srs-card-empty {
  align-items: center;
  padding: 2rem 1.25rem;
  text-align: center;
}

.srs-card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}

.srs-chip {
  max-width: 100%;
  overflow: hidden;
  padding: 0.12rem 0.55rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--vp-c-text-2);
  white-space: nowrap;
  text-overflow: ellipsis;
  background-color: var(--vp-c-default-soft);
  border-radius: 999px;
}

.srs-status {
  padding: 0.12rem 0.5rem;
  font-size: 0.72rem;
  font-weight: 600;
  border-radius: 999px;
}

.srs-status.is-new {
  color: var(--vp-c-brand-1);
  background-color: var(--vp-c-brand-soft);
}

.srs-status.is-learning,
.srs-status.is-relearning {
  color: var(--vp-c-red-1);
  background-color: var(--vp-c-red-soft);
}

.srs-status.is-review {
  color: var(--vp-c-green-1);
  background-color: var(--vp-c-green-soft);
}

.srs-hide-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  margin-left: auto;
  padding: 0.28rem 0.6rem;
  font-size: 0.78rem;
  font-weight: 500;
  color: var(--vp-c-text-2);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  transition:
    color 0.15s ease,
    border-color 0.15s ease;
}

.srs-hide-btn svg {
  width: 0.9rem;
  height: 0.9rem;
}

.srs-hide-btn:hover {
  color: var(--vp-c-danger-1);
  border-color: var(--vp-c-danger-1);
}

.srs-front {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 1.6rem 0 1.2rem;
}

.srs-hanzi {
  font-size: clamp(3.4rem, 17vw, 5.6rem);
  font-weight: 500;
  line-height: 1.1;
  color: var(--vp-c-text-1);
  text-align: center;
  word-break: keep-all;
}

.srs-hanzi.is-small {
  font-size: 2.6rem;
}

.srs-answer {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
  padding: 0.9rem 0 0.4rem;
  text-align: center;
  border-top: 1px dashed var(--vp-c-divider);
  animation: srs-fade-in 0.2s ease;
}

.srs-pinyin {
  margin: 0;
  font-size: 1.45rem;
  font-weight: 600;
  color: var(--vp-c-brand-1);
}

.srs-pinyin.is-small {
  font-size: 1rem;
}

.srs-meaning {
  margin: 0;
  font-size: 1.1rem;
  line-height: 1.4;
  color: var(--vp-c-text-1);
}

.srs-meaning.is-prompt {
  font-size: 1.35rem;
  font-weight: 600;
}

.srs-example {
  margin: 0.35rem 0 0;
  font-size: 1.1rem;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}

.srs-prompt {
  padding: 1rem 0 0.6rem;
  text-align: center;
}

.srs-prompt-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.6rem;
  margin: 0.35rem 0 0;
  font-size: 0.85rem;
  color: var(--vp-c-text-2);
}

.srs-audio-btn {
  padding: 0.2rem 0.5rem;
  font-size: 1rem;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
}

.srs-audio-btn.is-speaking {
  border-color: var(--vp-c-brand-1);
  background-color: var(--vp-c-brand-soft);
}

.srs-answer-word {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin: 0;
}

.srs-writer-result {
  margin: 0;
  font-size: 0.85rem;
  color: var(--vp-c-text-2);
}

/* Acciones (fijas abajo en móvil para tener los botones a mano) */
.srs-actions {
  position: sticky;
  bottom: 0;
  z-index: 5;
  margin: 0.75rem -1rem 0;
  padding: 0.75rem 1rem calc(0.75rem + env(safe-area-inset-bottom));
  background-color: var(--vp-c-bg-soft);
  border-top: 1px solid var(--vp-c-divider);
  border-radius: 0 0 16px 16px;
}

.srs-primary-btn,
.srs-secondary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 0.65rem 1.1rem;
  font-size: 0.95rem;
  font-weight: 600;
  border-radius: 12px;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    opacity 0.15s ease;
}

.srs-actions .srs-primary-btn,
.srs-actions .srs-secondary-btn {
  width: 100%;
}

.srs-primary-btn {
  color: var(--vp-button-brand-text);
  background-color: var(--vp-button-brand-bg);
  border: 1px solid var(--vp-button-brand-border);
}

.srs-primary-btn:hover {
  background-color: var(--vp-button-brand-hover-bg);
}

.srs-secondary-btn {
  color: var(--vp-c-text-1);
  background-color: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
}

.srs-secondary-btn:hover:not(:disabled) {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.srs-secondary-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.srs-primary-btn kbd {
  padding: 0 0.35rem;
  font-size: 0.7rem;
  font-family: inherit;
  border: 1px solid currentColor;
  border-radius: 4px;
  opacity: 0.75;
}

.srs-ratings {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.45rem;
}

.srs-rate-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.1rem;
  padding: 0.55rem 0.25rem;
  background-color: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  transition:
    transform 0.1s ease,
    border-color 0.15s ease;
}

.srs-rate-btn:active {
  transform: scale(0.96);
}

.srs-rate-label {
  font-size: 0.9rem;
  font-weight: 600;
}

.srs-rate-interval {
  font-size: 0.72rem;
  color: var(--vp-c-text-2);
  font-variant-numeric: tabular-nums;
}

.srs-rate-btn.is-again .srs-rate-label {
  color: var(--vp-c-red-1);
}

.srs-rate-btn.is-hard .srs-rate-label {
  color: var(--vp-c-yellow-1);
}

.srs-rate-btn.is-good .srs-rate-label {
  color: var(--vp-c-green-1);
}

.srs-rate-btn.is-easy .srs-rate-label {
  color: var(--vp-c-brand-1);
}

.srs-rate-btn.is-suggested {
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 0 0 1px var(--vp-c-brand-1);
}

/* Pantalla de fin */
.srs-done-emoji {
  margin: 0;
  font-size: 2.5rem;
}

.srs-done-title {
  margin: 0.4rem 0 0.6rem;
  font-size: 1.3rem;
  font-weight: 700;
}

.srs-done-text {
  margin: 0.2rem 0;
  font-size: 0.92rem;
  color: var(--vp-c-text-2);
}

.srs-done-actions,
.srs-btn-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.6rem;
  margin-top: 1rem;
}

.srs-btn-row {
  justify-content: flex-start;
  margin: 0.6rem 0;
}

/* Paneles */
.srs-panels {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-top: 1.5rem;
}

.srs-panel {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
}

.srs-panel summary {
  padding: 0.6rem 0.9rem;
  font-size: 0.9rem;
  font-weight: 500;
  color: var(--vp-c-text-2);
  cursor: pointer;
  user-select: none;
}

.srs-panel[open] summary {
  color: var(--vp-c-text-1);
  border-bottom: 1px solid var(--vp-c-divider);
}

.srs-panel-body {
  padding: 0.8rem 0.9rem 0.9rem;
}

.srs-settings {
  display: grid;
  gap: 0.6rem;
}

.srs-setting {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  font-size: 0.9rem;
}

.srs-setting input[type='number'] {
  width: 5.5rem;
  padding: 0.35rem 0.5rem;
  font-size: 16px;
  text-align: right;
  color: var(--vp-c-text-1);
  background-color: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
}

.srs-setting.is-check {
  justify-content: flex-start;
}

.srs-setting.is-check input {
  width: 1.05rem;
  height: 1.05rem;
  accent-color: var(--vp-c-brand-1);
}

.srs-hint {
  margin: 0.4rem 0;
  font-size: 0.8rem;
  line-height: 1.45;
  color: var(--vp-c-text-2);
}

.srs-hint kbd {
  padding: 0 0.3rem;
  font-size: 0.72rem;
  font-family: inherit;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
}

.srs-hidden-input {
  display: none;
}

.srs-danger-link {
  margin-top: 0.3rem;
  font-size: 0.78rem;
  color: var(--vp-c-danger-1);
}

.srs-danger-link:hover {
  text-decoration: underline;
}

.srs-discarded-list {
  margin: 0 0 0.6rem;
  padding: 0;
  list-style: none;
}

.srs-discarded-list li {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  padding: 0.45rem 0;
  border-bottom: 1px solid var(--vp-c-divider);
}

.srs-discarded-hanzi {
  flex-shrink: 0;
  min-width: 3rem;
  font-size: 1.3rem;
}

.srs-discarded-info {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  font-size: 0.82rem;
  color: var(--vp-c-text-2);
}

.srs-discarded-info small {
  font-size: 0.72rem;
  opacity: 0.8;
}

.srs-discarded-list .srs-link-btn {
  margin-left: 0;
}

.srs-offline-list {
  margin: 0 0 0.75rem;
  padding-left: 1.1rem;
  font-size: 0.88rem;
  line-height: 1.7;
}

/* Toast */
.srs-toast {
  position: fixed;
  left: 50%;
  bottom: calc(1rem + env(safe-area-inset-bottom));
  z-index: 110;
  display: flex;
  align-items: center;
  gap: 0.8rem;
  max-width: calc(100vw - 2rem);
  padding: 0.6rem 0.9rem;
  font-size: 0.86rem;
  color: var(--vp-c-bg);
  background-color: var(--vp-c-text-1);
  border-radius: 12px;
  box-shadow: var(--vp-shadow-3);
  transform: translateX(-50%);
}

.srs-toast-btn {
  flex-shrink: 0;
  font-weight: 700;
  color: var(--vp-c-brand-3);
}

.srs-toast-enter-active,
.srs-toast-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.srs-toast-enter-from,
.srs-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 10px);
}

@keyframes srs-fade-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (min-width: 640px) {
  .srs-app {
    padding-top: 2.25rem;
  }

  .srs-title {
    font-size: 1.9rem;
  }
}
</style>
