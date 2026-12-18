<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'

import { formatVideoElapsed, localH3ProgressLabel, videoElapsedSeconds } from '@/utils/videoProgress.js'
import { previewHidden } from '@/composables/previewVisibility.js'

const props = defineProps({ video: { type: Object, required: true } })
const elapsed = ref(null)
let timer = null
let clockBase = null
let clockStart = 0

function stopClock() {
  if (timer !== null) window.clearInterval(timer)
  timer = null
}

watch([() => props.video, previewHidden], ([video, hidden], old) => {
  stopClock()
  const baseline = videoElapsedSeconds(video.elapsed_seconds)
  const receivedAt = performance.now()
  if (!old || old[0] !== video) {
    elapsed.value = baseline
    clockBase = baseline
    clockStart = receivedAt
  }
  if (hidden || clockBase === null || !['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(video.status)) return
  const update = () => { elapsed.value = clockBase + Math.floor((performance.now() - clockStart) / 1000) }
  update()
  timer = window.setInterval(update, 1000)
}, { immediate: true })

onBeforeUnmount(stopClock)
</script>

<template>
  <span class="quick-video-progress" aria-live="off">
    <span v-if="localH3ProgressLabel(video)">{{ localH3ProgressLabel(video) }}</span>
    <span v-if="elapsed !== null || video.billing_mode !== 'LOCAL_H3'">已耗时 <time :datetime="elapsed === null ? undefined : `PT${elapsed}S`">{{ formatVideoElapsed(elapsed) }}</time></span>
  </span>
</template>
