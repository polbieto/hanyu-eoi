<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useData } from 'vitepress'
import type HanziWriterType from 'hanzi-writer'

export interface WriterCompletionSummary {
  totalMistakes: number
  hintsUsed: number
  revealedManually: boolean
}

interface Props {
  /** Identificador de sesión de tarjeta para reiniciar al cambiar */
  sessionKey: string
  /** Caracteres Hanzi a trazar en orden */
  chars: string[]
  /** Caracteres siguientes en la cola para precarga silenciosa */
  preloadChars?: string[]
  /** Mostrar silueta gris de guía */
  showOutline: boolean
}

const props = withDefaults(defineProps<Props>(), {
  preloadChars: () => []
})

const emit = defineEmits<{
  complete: [summary: WriterCompletionSummary]
  'toggle-outline': []
}>()

const CANVAS_SIZE = 256

const { isDark } = useData()

const gridRef = ref<HTMLElement | null>(null)
const writerContainerRef = ref<HTMLElement | null>(null)

const activeIndex = ref(0)
const mode = ref<'quiz' | 'animate'>('quiz')
const isLoading = ref(false)
const loadError = ref(false)
const totalStrokes = ref(0)
const currentStroke = ref(0)
const currentCharMistakes = ref(0)
const wordTotalMistakes = ref(0)
const hintsUsed = ref(0)
const feedbackText = ref('')
const completedIndices = ref<Set<number>>(new Set())
const revealedIndices = ref<Set<number>>(new Set())
const wordCompleted = ref(false)

let writerInstance: HanziWriterType | null = null
let HanziWriterClass: typeof HanziWriterType | null = null
let initToken = 0
let autoAdvanceTimer: number | null = null

const activeChar = computed(() => props.chars[activeIndex.value] ?? '')
const isMultiChar = computed(() => props.chars.length > 1)

const themePalette = computed(() =>
  isDark.value
    ? {
        strokeColor: '#dfdfd6',
        radicalColor: '#a8b1ff',
        outlineColor: '#3f3f48',
        drawingColor: '#a8b1ff',
        highlightColor: '#5c73e7',
        highlightCompleteColor: '#34d399'
      }
    : {
        strokeColor: '#2c3e50',
        radicalColor: '#3451b2',
        outlineColor: '#dcdce4',
        drawingColor: '#3451b2',
        highlightColor: '#5c73e7',
        highlightCompleteColor: '#10b981'
      }
)

const statusLine = computed(() => {
  if (isLoading.value) return 'Cargando trazos…'
  if (loadError.value) return 'Sin datos de trazos sin conexión para este carácter'
  if (feedbackText.value) return feedbackText.value
  if (mode.value === 'animate') {
    return totalStrokes.value > 0
      ? `Animación · ${totalStrokes.value} ${totalStrokes.value === 1 ? 'trazo' : 'trazos'}`
      : 'Observa el orden de los trazos'
  }
  if (completedIndices.value.has(activeIndex.value)) {
    if (wordCompleted.value) {
      return wordTotalMistakes.value === 0 && hintsUsed.value === 0
        ? '¡Palabra completada sin errores!'
        : `Palabra completada (${wordTotalMistakes.value} ${wordTotalMistakes.value === 1 ? 'error' : 'errores'})`
    }
    return '¡Carácter completado!'
  }
  if (totalStrokes.value > 0) {
    return `Trazo ${Math.min(currentStroke.value + 1, totalStrokes.value)} de ${totalStrokes.value} · Dibuja con el dedo o ratón`
  }
  return 'Dibuja los trazos en orden sobre la cuadrícula'
})

function clearAutoAdvance() {
  if (autoAdvanceTimer !== null) {
    window.clearTimeout(autoAdvanceTimer)
    autoAdvanceTimer = null
  }
}

function destroyWriter() {
  initToken++
  clearAutoAdvance()
  if (writerInstance) {
    try {
      writerInstance.cancelQuiz()
      writerInstance._renderState?.cancelAll()
      writerInstance._hanziWriterRenderer?.destroy()
    } catch {
      // Ignorar limpieza si aún estaba inicializando
    }
    writerInstance = null
  }
  if (writerContainerRef.value) {
    writerContainerRef.value.innerHTML = ''
  }
}

function preloadUpcoming() {
  if (!HanziWriterClass) return
  const queue = [
    ...props.chars.slice(activeIndex.value + 1),
    ...props.preloadChars.slice(0, 6)
  ]
  for (const ch of queue) {
    if (ch) {
      HanziWriterClass.loadCharacterData(ch).catch(() => {})
    }
  }
}

function startQuizOnActiveInstance(isFreshHiddenInit: boolean) {
  if (!writerInstance || loadError.value) return
  mode.value = 'quiz'
  currentStroke.value = 0
  currentCharMistakes.value = 0
  feedbackText.value = ''

  if (!isFreshHiddenInit) {
    if (props.showOutline) {
      writerInstance.showOutline()
    } else {
      writerInstance.hideOutline()
    }
    writerInstance.hideCharacter({ duration: 120 })
  }

  const capturedIdx = activeIndex.value

  writerInstance.quiz({
    leniency: 1.2,
    showHintAfterMisses: 3,
    highlightOnComplete: true,
    onCorrectStroke(data) {
      currentStroke.value = data.strokeNum + 1
      feedbackText.value = ''
    },
    onMistake(data) {
      currentCharMistakes.value = data.totalMistakes
      wordTotalMistakes.value++
      feedbackText.value =
        data.mistakesOnStroke >= 3
          ? 'Sigue la pista iluminada en azul'
          : 'Dirección u orden distinto, prueba de nuevo'
    },
    onComplete() {
      feedbackText.value = ''
      const nextDone = new Set(completedIndices.value)
      nextDone.add(capturedIdx)
      completedIndices.value = nextDone

      const nextRevealed = new Set(revealedIndices.value)
      nextRevealed.add(capturedIdx)
      revealedIndices.value = nextRevealed

      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(20)
        } catch {
          // Vibración no disponible en iOS Safari
        }
      }

      if (nextDone.size >= props.chars.length) {
        if (!wordCompleted.value) {
          wordCompleted.value = true
          emit('complete', {
            totalMistakes: wordTotalMistakes.value,
            hintsUsed: hintsUsed.value,
            revealedManually: false
          })
        }
        return
      }

      // Buscar el siguiente carácter pendiente y avanzar suavemente
      const nextPending = props.chars.findIndex((_, idx) => !nextDone.has(idx))
      if (nextPending !== -1) {
        clearAutoAdvance()
        autoAdvanceTimer = window.setTimeout(() => {
          autoAdvanceTimer = null
          goToChar(nextPending)
        }, 440)
      }
    }
  })
}

async function mountCharacter(char: string, targetMode: 'quiz' | 'animate' = 'quiz') {
  destroyWriter()
  if (!char) return
  const token = initToken

  isLoading.value = true
  loadError.value = false
  totalStrokes.value = 0
  currentStroke.value = 0
  currentCharMistakes.value = 0
  feedbackText.value = ''
  mode.value = targetMode

  await nextTick()
  if (!writerContainerRef.value) return

  try {
    if (!HanziWriterClass) {
      const mod = await import('hanzi-writer')
      HanziWriterClass = mod.default
    }
    if (token !== initToken || !writerContainerRef.value) return

    const colors = themePalette.value
    const startQuiz = targetMode === 'quiz'

    writerInstance = HanziWriterClass.create(writerContainerRef.value, char, {
      width: CANVAS_SIZE,
      height: CANVAS_SIZE,
      padding: 18,
      showOutline: startQuiz ? props.showOutline : true,
      showCharacter: !startQuiz,
      strokeAnimationSpeed: 1.05,
      delayBetweenStrokes: 200,
      strokeFadeDuration: 260,
      drawingWidth: 20,
      leniency: 1.2,
      showHintAfterMisses: 3,
      highlightOnComplete: true,
      strokeColor: colors.strokeColor,
      radicalColor: colors.radicalColor,
      outlineColor: colors.outlineColor,
      drawingColor: colors.drawingColor,
      highlightColor: colors.highlightColor,
      highlightCompleteColor: colors.highlightCompleteColor,
      onLoadCharDataSuccess(data) {
        if (token !== initToken) return
        isLoading.value = false
        loadError.value = false
        totalStrokes.value = data.strokes.length
        preloadUpcoming()

        if (mode.value === 'quiz') {
          startQuizOnActiveInstance(startQuiz)
        } else {
          writerInstance?.animateCharacter()
        }
      },
      onLoadCharDataError() {
        if (token !== initToken) return
        isLoading.value = false
        loadError.value = true
      }
    })
  } catch {
    if (token !== initToken) return
    isLoading.value = false
    loadError.value = true
  }
}

function resetForNewSession() {
  clearAutoAdvance()
  activeIndex.value = 0
  wordTotalMistakes.value = 0
  hintsUsed.value = 0
  completedIndices.value = new Set()
  revealedIndices.value = new Set()
  wordCompleted.value = false
  mountCharacter(props.chars[0] ?? '', 'quiz')
}

async function goToChar(index: number) {
  if (index < 0 || index >= props.chars.length) return
  clearAutoAdvance()
  activeIndex.value = index
  const alreadyDone = completedIndices.value.has(index)
  await mountCharacter(props.chars[index], alreadyDone && wordCompleted.value ? 'animate' : 'quiz')
}

function handleHintNextStroke() {
  if (!writerInstance || isLoading.value || loadError.value) return
  if (mode.value !== 'quiz') {
    startQuizOnActiveInstance(false)
    return
  }
  if (currentStroke.value < totalStrokes.value) {
    hintsUsed.value++
    writerInstance.highlightStroke(currentStroke.value)
    feedbackText.value = `Pista del trazo ${currentStroke.value + 1}`
  }
}

function handleAnimateOrPractice() {
  if (!writerInstance || isLoading.value || loadError.value) return
  clearAutoAdvance()

  if (mode.value === 'animate') {
    startQuizOnActiveInstance(false)
    return
  }

  hintsUsed.value++
  const nextRev = new Set(revealedIndices.value)
  nextRev.add(activeIndex.value)
  revealedIndices.value = nextRev

  mode.value = 'animate'
  feedbackText.value = ''
  writerInstance.cancelQuiz()
  writerInstance.showOutline()
  writerInstance.animateCharacter()
}

function handleRetryCurrentChar() {
  if (!writerInstance || isLoading.value || loadError.value) return
  clearAutoAdvance()
  startQuizOnActiveInstance(false)
}

function handleToggleOutline() {
  emit('toggle-outline')
}

function revealEntireWord() {
  clearAutoAdvance()
  const allIdx = new Set(props.chars.map((_, idx) => idx))
  revealedIndices.value = allIdx
  completedIndices.value = allIdx

  if (writerInstance && !isLoading.value && !loadError.value) {
    mode.value = 'animate'
    writerInstance.cancelQuiz()
    writerInstance.showOutline()
    writerInstance.showCharacter()
    writerInstance.animateCharacter()
  }

  if (!wordCompleted.value) {
    wordCompleted.value = true
    emit('complete', {
      totalMistakes: wordTotalMistakes.value,
      hintsUsed: hintsUsed.value + 1,
      revealedManually: true
    })
  }
}

defineExpose({
  revealEntireWord
})

function preventTouchScroll(event: TouchEvent) {
  // Evita que iOS Safari desplace o haga "rubber-band" de la página mientras se traza con el dedo
  if (event.cancelable) {
    event.preventDefault()
  }
}

watch(
  () => props.sessionKey,
  () => {
    resetForNewSession()
  }
)

watch(
  () => props.showOutline,
  (visible) => {
    if (!writerInstance || isLoading.value || loadError.value) return
    if (mode.value === 'animate') return
    if (visible) {
      writerInstance.showOutline()
    } else {
      writerInstance.hideOutline()
    }
  }
)

watch(isDark, () => {
  if (!writerInstance || loadError.value) return
  const colors = themePalette.value
  writerInstance.updateColor('strokeColor', colors.strokeColor, { duration: 150 })
  writerInstance.updateColor('radicalColor', colors.radicalColor, { duration: 150 })
  writerInstance.updateColor('outlineColor', colors.outlineColor, { duration: 150 })
  writerInstance.updateColor('drawingColor', colors.drawingColor, { duration: 150 })
  writerInstance.updateColor('highlightColor', colors.highlightColor, { duration: 150 })
})

onMounted(() => {
  const el = gridRef.value
  if (el) {
    el.addEventListener('touchstart', preventTouchScroll, { passive: false })
    el.addEventListener('touchmove', preventTouchScroll, { passive: false })
  }
  resetForNewSession()
})

onBeforeUnmount(() => {
  const el = gridRef.value
  if (el) {
    el.removeEventListener('touchstart', preventTouchScroll)
    el.removeEventListener('touchmove', preventTouchScroll)
  }
  destroyWriter()
})
</script>

<template>
  <div class="srs-writer">
    <!-- Barra de progreso por carácter cuando la palabra tiene 2+ caracteres -->
    <div v-if="isMultiChar" class="srs-writer-pills" role="tablist" aria-label="Caracteres de la palabra">
      <button
        v-for="(ch, idx) in chars"
        :key="`${sessionKey}-${idx}`"
        type="button"
        role="tab"
        class="srs-char-pill"
        :class="{
          'is-active': idx === activeIndex,
          'is-done': completedIndices.has(idx)
        }"
        :aria-selected="idx === activeIndex"
        :aria-label="`Carácter ${idx + 1} de ${chars.length}`"
        lang="zh-CN"
        @click="goToChar(idx)"
      >
        <span class="srs-char-pill-num">{{ idx + 1 }}</span>
        <span class="srs-char-pill-glyph">
          {{ revealedIndices.has(idx) || completedIndices.has(idx) ? ch : '?' }}
        </span>
      </button>
    </div>

    <p class="srs-writer-status" aria-live="polite">{{ statusLine }}</p>

    <!-- Lienzo Mǐzìgé con bloqueo total de scroll táctil en iPhone / Safari -->
    <div class="srs-writer-stage">
      <div
        ref="gridRef"
        class="srs-writer-grid"
        :class="{
          'is-quiz': mode === 'quiz' && !loadError,
          'is-complete': completedIndices.has(activeIndex)
        }"
      >
        <svg class="srs-writer-grid-svg" viewBox="0 0 256 256" aria-hidden="true">
          <rect
            x="1"
            y="1"
            width="254"
            height="254"
            rx="12"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          />
          <line
            x1="128"
            y1="4"
            x2="128"
            y2="252"
            stroke="currentColor"
            stroke-width="1"
            stroke-dasharray="5 5"
            opacity="0.55"
          />
          <line
            x1="4"
            y1="128"
            x2="252"
            y2="128"
            stroke="currentColor"
            stroke-width="1"
            stroke-dasharray="5 5"
            opacity="0.55"
          />
          <line
            x1="6"
            y1="6"
            x2="250"
            y2="250"
            stroke="currentColor"
            stroke-width="1"
            stroke-dasharray="4 6"
            opacity="0.32"
          />
          <line
            x1="250"
            y1="6"
            x2="6"
            y2="250"
            stroke="currentColor"
            stroke-width="1"
            stroke-dasharray="4 6"
            opacity="0.32"
          />
        </svg>

        <div
          ref="writerContainerRef"
          class="srs-writer-canvas"
          :class="{ 'is-hidden': loadError }"
        />

        <div v-if="loadError" class="srs-writer-fallback">
          <span class="srs-writer-fallback-char" lang="zh-CN">{{ activeChar }}</span>
          <span class="srs-writer-fallback-hint">Conéctate una vez para guardar sus trazos en caché</span>
        </div>
      </div>
    </div>

    <!-- Controles de ayuda y animación -->
    <div class="srs-writer-toolbar">
      <button
        type="button"
        class="srs-tool-btn"
        :disabled="isLoading || loadError || completedIndices.has(activeIndex)"
        title="Iluminar el siguiente trazo como pista"
        @click="handleHintNextStroke"
      >
        <svg class="srs-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 18h6" />
          <path d="M10 22h4" />
          <path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" />
        </svg>
        <span>Pista</span>
      </button>

      <button
        type="button"
        class="srs-tool-btn"
        :class="{ 'is-active': mode === 'animate' && !loadError }"
        :disabled="isLoading || loadError"
        @click="handleAnimateOrPractice"
      >
        <svg v-if="mode !== 'animate'" class="srs-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polygon points="5 3 19 12 5 21 5 3" />
        </svg>
        <svg v-else class="srs-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
        </svg>
        <span>{{ mode === 'animate' ? 'Trazar' : 'Animar' }}</span>
      </button>

      <button
        type="button"
        class="srs-tool-btn"
        :class="{ 'is-active': showOutline }"
        :disabled="isLoading || loadError"
        :aria-pressed="showOutline"
        title="Mostrar u ocultar silueta gris de guía"
        @click="handleToggleOutline"
      >
        <svg class="srs-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
        <span>Guía</span>
      </button>

      <button
        type="button"
        class="srs-tool-btn"
        :disabled="isLoading || loadError"
        title="Volver a dibujar este carácter desde el primer trazo"
        @click="handleRetryCurrentChar"
      >
        <svg class="srs-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="1 4 1 10 7 10" />
          <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
        </svg>
        <span>Borrar</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.srs-writer {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  user-select: none;
  -webkit-user-select: none;
}

.srs-writer-pills {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.4rem;
  margin-bottom: 0.55rem;
}

.srs-char-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.26rem 0.62rem;
  font-size: 0.96rem;
  font-weight: 600;
  color: var(--vp-c-text-2);
  background-color: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 9px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease,
    color 0.16s ease;
}

.srs-char-pill-num {
  font-size: 0.72rem;
  font-weight: 600;
  opacity: 0.65;
  font-variant-numeric: tabular-nums;
}

.srs-char-pill-glyph {
  font-size: 1.05rem;
  line-height: 1;
}

.srs-char-pill.is-done {
  color: #059669;
  border-color: rgba(16, 185, 129, 0.5);
  background-color: rgba(16, 185, 129, 0.1);
}

:global(.dark) .srs-char-pill.is-done {
  color: #34d399;
  border-color: rgba(52, 211, 153, 0.45);
  background-color: rgba(52, 211, 153, 0.12);
}

.srs-char-pill.is-active {
  color: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
  background-color: var(--vp-c-brand-soft);
  box-shadow: 0 0 0 1px var(--vp-c-brand-1);
}

.srs-writer-status {
  margin: 0 0 0.55rem;
  min-height: 1.3rem;
  font-size: 0.82rem;
  line-height: 1.35;
  text-align: center;
  color: var(--vp-c-text-2);
}

.srs-writer-stage {
  display: flex;
  justify-content: center;
  width: 100%;
  margin-bottom: 0.75rem;
}

.srs-writer-grid {
  position: relative;
  width: 256px;
  height: 256px;
  border-radius: 14px;
  background-color: var(--vp-c-bg);
  touch-action: none;
  overscroll-behavior: none;
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
  transition: box-shadow 0.2s ease;
}

.srs-writer-grid.is-quiz {
  cursor: crosshair;
  box-shadow: 0 0 0 2px var(--vp-c-brand-soft);
}

.srs-writer-grid.is-complete {
  box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.38);
}

.srs-writer-grid-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  color: var(--vp-c-divider);
  pointer-events: none;
}

.srs-writer-canvas {
  position: relative;
  z-index: 1;
  width: 256px;
  height: 256px;
  touch-action: none;
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
}

.srs-writer-canvas :deep(svg),
.srs-writer-canvas :deep(canvas) {
  display: block;
  touch-action: none;
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
}

.srs-writer-canvas.is-hidden {
  display: none;
}

.srs-writer-fallback {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  text-align: center;
}

.srs-writer-fallback-char {
  font-size: 6.5rem;
  line-height: 1.05;
  color: var(--vp-c-text-1);
}

.srs-writer-fallback-hint {
  margin-top: 0.45rem;
  font-size: 0.74rem;
  line-height: 1.3;
  color: var(--vp-c-text-2);
}

.srs-writer-toolbar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.42rem;
  width: 100%;
  max-width: 340px;
}

.srs-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.28rem;
  padding: 0.48rem 0.4rem;
  font-size: 0.8rem;
  font-weight: 500;
  line-height: 1.15;
  color: var(--vp-c-text-1);
  background-color: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition:
    color 0.16s ease,
    border-color 0.16s ease,
    background-color 0.16s ease,
    transform 0.1s ease;
}

.srs-tool-btn:hover:not(:disabled) {
  color: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
  background-color: var(--vp-c-brand-soft);
}

.srs-tool-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.srs-tool-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.srs-tool-btn.is-active {
  color: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
  background-color: var(--vp-c-brand-soft);
}

.srs-tool-icon {
  width: 0.9rem;
  height: 0.9rem;
  flex-shrink: 0;
}
</style>
