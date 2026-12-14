<script setup>
import { computed, ref, useId, watch } from 'vue'
import { previewHidden } from '@/composables/previewVisibility.js'
import FilmLookOverlay from './FilmLookOverlay.vue'
import { filmLookCss } from '../../desktop/film-look.mjs'
const props = defineProps({ layer: Array, area: Object })
const filterId = useId()
const players = []
const ready = ref([false, false])
const style = computed(() => props.area ? { left: `${props.area.left || 0}px`, top: `${props.area.top || 0}px`, width: `${props.area.width}px`, height: `${props.area.height}px` } : { inset: 0 })
function seek(index) {
  const video = players[index]
  if (!video || video.readyState < 1) return
  const time = Math.max(0, Math.min(video.duration - .001, props.layer?.[index]?.time || 0))
  if (Math.abs(video.currentTime - time) > .001) { ready.value[index] = false; video.currentTime = time }
  else ready.value[index] = true
}
watch(() => JSON.stringify(props.layer?.map(item => [item.url, item.time])), () => {
  ready.value = [false, false]
  players.forEach((_, index) => seek(index))
}, { flush: 'post' })
</script>

<template>
  <div v-for="(edge, index) in previewHidden ? [] : layer || []" :key="index" class="film-dissolve-overlay" :style="{ ...style, opacity: ready[index] || !edge.url || edge.kind === 'image' ? edge.opacity : 0 }" aria-hidden="true">
    <img v-if="edge.kind === 'image' && edge.url" :src="edge.url" :style="{ filter: filmLookCss(edge.look, filterId + '-' + index) }" alt="" />
    <video v-else-if="edge.url" :ref="element => players[index] = element" :src="edge.url" muted playsinline preload="auto" :style="{ filter: filmLookCss(edge.look, filterId + '-' + index), transform: edge.mirrorX ? 'scaleX(-1)' : undefined }" @loadstart="ready[index] = false" @loadeddata="seek(index)" @seeked="ready[index] = true"></video>
    <FilmLookOverlay :source="edge.url" :look="edge.look" :filter-id="filterId + '-' + index" :source-time="edge.time" :mirror-x="edge.mirrorX" :area="area ? { width: area.width, height: area.height } : undefined" />
  </div>
</template>
