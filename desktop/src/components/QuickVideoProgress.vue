<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'

import { formatVideoElapsed, localH3ProgressLabel, videoElapsedSeconds } from '@/utils/videoProgress.js'

const props = defineProps({ video: { type: Object, required: true } })
const elapsed = ref(null)
let timer = null

function stopClock() {
  if (timer !== null) window.clearInterval(timer)
  timer = null
}

watch(() => props.video, (video) => {
  stopClock()
  const baseline = videoElapsedSeconds(video.elapsed_seconds)
  elapsed.value = baseline
  if (baseline === null || !['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(video.status)) return
  const receivedAt = performance.now()
  timer = window.setInterval(() => {
    elapsed.value = baseline + Math.floor((performance.now() - receivedAt) / 1000)
  }, 1000)
}, { immediate: true })

onBeforeUnmount(stopClock)
</script>

<template>
  <span class="quick-video-progress" aria-live="off">
    <span v-if="localH3ProgressLabel(video)">{{ localH3ProgressLabel(video) }}</span>
    <span v-if="elapsed !== null || video.billing_mode !== 'LOCAL_H3'">已耗时 <time :datetime="elapsed === null ? undefined : `PT${elapsed}S`">{{ formatVideoElapsed(elapsed) }}</time></span>
  </span>
</template>
