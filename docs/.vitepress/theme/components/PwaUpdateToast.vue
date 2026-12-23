<script setup lang="ts">
import { usePwaStatus } from '../composables/usePwaStatus'

const { swUpdateAvailable, applySwUpdate } = usePwaStatus()

function dismiss() {
  swUpdateAvailable.value = false
}
</script>

<template>
  <Transition name="pwa-toast">
    <div v-if="swUpdateAvailable" class="pwa-toast" role="status">
      <span class="pwa-toast-text">Hay una versión nueva de los apuntes.</span>
      <button type="button" class="pwa-toast-btn is-primary" @click="applySwUpdate">
        Actualizar
      </button>
      <button type="button" class="pwa-toast-btn" aria-label="Más tarde" @click="dismiss">
        ✕
      </button>
    </div>
  </Transition>
</template>

<style scoped>
.pwa-toast {
  position: fixed;
  left: 50%;
  bottom: calc(1rem + env(safe-area-inset-bottom));
  z-index: 120;
  display: flex;
  align-items: center;
  gap: 0.6rem;
  max-width: calc(100vw - 2rem);
  padding: 0.6rem 0.7rem 0.6rem 1rem;
  font-size: 0.88rem;
  color: var(--vp-c-text-1);
  background-color: var(--vp-c-bg-elv);
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  box-shadow: var(--vp-shadow-3);
  transform: translateX(-50%);
}

.pwa-toast-text {
  line-height: 1.3;
}

.pwa-toast-btn {
  flex-shrink: 0;
  padding: 0.35rem 0.7rem;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--vp-c-text-2);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  touch-action: manipulation;
}

.pwa-toast-btn.is-primary {
  color: var(--vp-button-brand-text);
  background-color: var(--vp-button-brand-bg);
  border-color: var(--vp-button-brand-border);
}

.pwa-toast-enter-active,
.pwa-toast-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.pwa-toast-enter-from,
.pwa-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 12px);
}
</style>
