import { h } from 'vue'
import DefaultTheme from 'vitepress/theme'
import { inBrowser, withBase } from 'vitepress'
import type { Theme } from 'vitepress'
import Speak from './components/Speak.vue'
import Sentence from './components/Sentence.vue'
import StrokeModal from './components/StrokeModal.vue'
import PwaUpdateToast from './components/PwaUpdateToast.vue'
import { registerServiceWorker } from './composables/usePwaStatus'

export default {
  extends: DefaultTheme,
  Layout: () => {
    return h(DefaultTheme.Layout, null, {
      'layout-bottom': () => [h(StrokeModal), h(PwaUpdateToast)]
    })
  },
  enhanceApp({ app }) {
    app.component('Speak', Speak)
    app.component('Sentence', Sentence)

    // El SW solo existe en el build (dist/sw.js); en `docs:dev` no se registra
    if (inBrowser && import.meta.env.PROD) {
      registerServiceWorker(withBase('/sw.js'), withBase('/'))
    }
  }
} satisfies Theme
