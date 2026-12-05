<script setup>
import StorySelect from '@/components/StorySelect.vue'
import { useStoryTheme } from '@/theme.js'

const { mode, setMode } = useStoryTheme()
const options = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]
</script>

<template>
  <StorySelect class="story-theme-toggle" :model-value="mode" :options="options" :menu-min-width="116"
    aria-label="外观" :title="options.find(option => option.value === mode).label" @update:model-value="setMode">
    <template #trigger>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path v-if="mode === 'system'" d="M3 4.5h18v12H3Zm9 12v3m-4 0h8" />
        <path v-else-if="mode === 'dark'" d="M20.1 15.1A8.5 8.5 0 0 1 8.9 3.9 8.5 8.5 0 1 0 20.1 15.1Z" />
        <template v-else>
          <circle cx="12" cy="12" r="3.6" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.65 17.65l1.42 1.42M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.65 6.35l1.42-1.42" />
        </template>
      </svg>
    </template>
  </StorySelect>
</template>
