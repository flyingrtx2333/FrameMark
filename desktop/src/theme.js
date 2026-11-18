import { readonly, ref } from 'vue'

const STORAGE_KEY = 'story-color-theme'
const themes = new Set(['light', 'dark'])

function preferredTheme() {
  if (typeof window === 'undefined') return 'light'
  const saved = window.localStorage.getItem(STORAGE_KEY)
  return themes.has(saved) ? saved : 'light'
}

const currentTheme = ref(preferredTheme())

export function applyStoryTheme(theme = currentTheme.value) {
  const nextTheme = themes.has(theme) ? theme : 'light'
  currentTheme.value = nextTheme
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = nextTheme
    document.documentElement.style.colorScheme = nextTheme
  }
  return nextTheme
}

export function setStoryTheme(theme) {
  const nextTheme = applyStoryTheme(theme)
  if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, nextTheme)
}

export function toggleStoryTheme() {
  setStoryTheme(currentTheme.value === 'light' ? 'dark' : 'light')
}

export function useStoryTheme() {
  return {
    theme: readonly(currentTheme),
    setTheme: setStoryTheme,
    toggleTheme: toggleStoryTheme,
  }
}

applyStoryTheme()
