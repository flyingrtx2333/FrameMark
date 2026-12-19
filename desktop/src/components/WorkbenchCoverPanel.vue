<script setup>
import { computed, ref } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'

const props = defineProps({
  poster: Object,
  projectCover: String,
  output: Object,
  fallbackFrame: String,
  ratio: { type: String, default: '16:9' },
})
const emit = defineEmits(['preview', 'design'])
const unavailable = ref(new Set())
const ratioStyle = computed(() => {
  const parts = String(props.ratio || '16:9').split(':').map(Number)
  if (parts.length !== 2 || parts.some(value => !Number.isFinite(value) || value <= 0)) return {}
  return { '--cover-ratio-w': parts[0], '--cover-ratio-h': parts[1] }
})
const savedCover = computed(() => [props.poster?.url, props.projectCover]
  .find(url => url && !unavailable.value.has(url)))
const exportCover = computed(() => [props.output?.cover_url, props.output?.output_url]
  .find(url => url && !unavailable.value.has(url)))
const image = computed(() => savedCover.value
  || (exportCover.value === props.output?.cover_url ? exportCover.value : '')
  || (!exportCover.value && !unavailable.value.has(props.fallbackFrame) ? props.fallbackFrame : ''))
const video = computed(() => image.value ? '' : exportCover.value)
const canGenerate = computed(() => Boolean(props.output?.output_url))
const title = computed(() => savedCover.value && savedCover.value !== props.poster?.url ? '项目封面' : '剧集封面')
const status = computed(() => {
  if (savedCover.value) return ''
  if (props.poster?.url || props.projectCover) return '封面暂不可用'
  return canGenerate.value ? '封面未生成' : '导出成片后可生成'
})

function markUnavailable(event) {
  unavailable.value.add(event.currentTarget.getAttribute('src'))
}
function showVideoFrame(event) {
  const media = event.currentTarget
  if (Number.isFinite(media.duration) && media.duration > 0) {
    media.currentTime = Math.min(media.duration * .32, Math.max(0, media.duration - .05))
  }
}
</script>

<template>
  <section class="workbench-cover-panel" :style="ratioStyle" aria-label="剧集封面">
    <div class="workbench-cover-panel__media">
      <button v-if="savedCover" type="button" aria-label="查看封面"
        @click="emit('preview', { src: savedCover, title: poster?.url === savedCover ? poster.title || title : title })">
        <img :src="savedCover" alt="" @error="markUnavailable" />
      </button>
      <img v-else-if="image" :src="image" alt="封面参考画面" @error="markUnavailable" />
      <video v-else-if="video" :src="video" aria-label="成片预览帧" muted playsinline preload="metadata"
        @loadedmetadata="showVideoFrame" @error="markUnavailable"></video>
      <span v-else class="workbench-cover-panel__empty">
        <WorkbenchIcon name="image" />
        <small>暂无封面</small>
      </span>
    </div>
    <div class="workbench-cover-panel__details">
      <h2>{{ title }}</h2>
      <p v-if="status">{{ status }}</p>
      <button v-if="canGenerate" type="button" @click="emit('design')">{{ poster?.url ? '更新封面' : '生成封面' }}</button>
    </div>
  </section>
</template>
