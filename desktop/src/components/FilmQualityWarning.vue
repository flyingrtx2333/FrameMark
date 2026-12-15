<script setup>
import { computed } from 'vue'
import { useFilmSourceInfo } from '@/composables/useFilmSourceInfo.js'
import { defaultFilmEdge, defaultFilmFps, filmQualityWarnings } from '../../desktop/film-target.mjs'

const props = defineProps({
  url: String,
  ratio: String,
  edge: { type:Number, default:defaultFilmEdge },
  fps: { type:Number, default:defaultFilmFps },
})
const { info } = useFilmSourceInfo(() => props.url)
const warning = computed(() => filmQualityWarnings(info.value, props.edge, props.fps, props.ratio))
</script>

<template>
  <i v-if="warning.resolution || warning.fps" class="film-quality-warning">
    <span v-if="warning.resolution" role="img" :aria-label="warning.resolution" :title="warning.resolution">
      <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="#ffca57" stroke-width="1.6" stroke-linecap="round">
        <rect x="1" y="2" width="14" height="10" rx="1.5" />
        <path d="M5 14.5h6M8 12v2M8 4.5v2.6m0 2.3v.1" />
      </svg>
    </span>
    <span v-if="warning.fps" role="img" :aria-label="warning.fps" :title="warning.fps">
      <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="#ff937b" stroke-width="1.7" stroke-linecap="round">
        <circle cx="8" cy="8" r="6.5" />
        <path d="M8 4v4l3 2" />
      </svg>
    </span>
  </i>
</template>
