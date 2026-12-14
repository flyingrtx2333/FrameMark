<script setup>
import { computed } from 'vue'
import { useFilmSourceInfo } from '@/composables/useFilmSourceInfo.js'
import { defaultFilmEdge, defaultFilmFps, filmQualityWarning } from '../../desktop/film-target.mjs'

const props = defineProps({
  url: String,
  ratio: String,
  edge: { type:Number, default:defaultFilmEdge },
  fps: { type:Number, default:defaultFilmFps },
})
const { info } = useFilmSourceInfo(() => props.url)
const warning = computed(() => filmQualityWarning(info.value, props.edge, props.fps, props.ratio))
</script>

<template>
  <i v-if="warning" class="film-quality-warning" role="img" :aria-label="warning" :title="warning">
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path fill="#ffca57" d="M6.8 2a1.4 1.4 0 0 1 2.4 0l6 10.5a1.4 1.4 0 0 1-1.2 2H2a1.4 1.4 0 0 1-1.2-2z"/>
      <path stroke="#362309" stroke-linecap="round" stroke-width="1.6" d="M8 5.8v3.4m0 2.6v.1"/>
    </svg>
  </i>
</template>
