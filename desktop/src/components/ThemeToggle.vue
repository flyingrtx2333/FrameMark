<script setup>
import { computed } from 'vue'

import { useStoryTheme } from '@/theme.js'

const { theme, toggleTheme } = useStoryTheme()
const isDark = computed(() => theme.value === 'dark')
const label = computed(() => (isDark.value ? '切换到日间模式' : '切换到夜间模式'))
</script>

<template>
  <button
    class="story-theme-toggle"
    type="button"
    :class="{ 'is-dark': isDark }"
    :title="label"
    :aria-label="label"
    :aria-pressed="isDark"
    @click="toggleTheme"
  >
    <span aria-hidden="true">
      <svg class="story-theme-toggle__sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.6" /><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.65 17.65l1.42 1.42M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.65 6.35l1.42-1.42" /></svg>
      <svg class="story-theme-toggle__moon" viewBox="0 0 24 24"><path d="M20.1 15.1A8.5 8.5 0 0 1 8.9 3.9 8.5 8.5 0 1 0 20.1 15.1Z" /></svg>
    </span>
  </button>
</template>
