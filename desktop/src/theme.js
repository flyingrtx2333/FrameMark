import { computed, readonly, ref, watchEffect } from 'vue'

const STORAGE_KEY = 'story-theme-mode'
const modes = new Set(['system', 'light', 'dark'])
const saved = localStorage.getItem(STORAGE_KEY)
const mode = ref(modes.has(saved) ? saved : 'system')
const systemQuery = window.matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(systemQuery.matches)
const theme = computed(() => mode.value === 'system' ? (systemDark.value ? 'dark' : 'light') : mode.value)

systemQuery.addEventListener('change', event => { systemDark.value = event.matches })
watchEffect(() => { document.documentElement.dataset.theme = theme.value })

function setMode(next) {
  if (!modes.has(next)) return
  mode.value = next
  localStorage.setItem(STORAGE_KEY, next)
}

export function useStoryTheme() {
  return {
    mode: readonly(mode),
    setMode,
  }
}
