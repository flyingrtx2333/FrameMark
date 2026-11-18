<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  video: { type: Object, required: true },
  disabled: Boolean,
})
const emit = defineEmits(['reference-tail'])
const root = ref(null)
const visible = ref(typeof IntersectionObserver === 'undefined')
const portrait = computed(() => String(props.video?.aspect_ratio || '9:16') !== '16:9')
const downloadName = computed(() => `${String(props.video?.id || 'FrameMark视频').replace(/[^a-zA-Z0-9_-]/g, '_')}.mp4`)
let observer = null

onMounted(() => {
  if (visible.value || !root.value) return
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    visible.value = true
    observer?.disconnect()
    observer = null
  }, { rootMargin: '240px 0px' })
  observer.observe(root.value)
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="root" class="story-quick-chat-video" :class="portrait ? 'is-portrait' : 'is-landscape'">
    <div v-if="!visible" class="story-quick-chat-video__placeholder" aria-hidden="true"></div>
    <video v-else :src="video.output_url" :poster="video.last_frame_url || ''" controls playsinline preload="none"></video>
    <a v-if="visible" class="story-quick-chat-video__download" :href="video.output_url" :download="downloadName" target="_blank" rel="noopener" title="下载此视频">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4M5 17v3h14v-3" /></svg>
      <span>下载</span>
    </a>
    <button v-if="visible && video.last_frame_url" class="story-quick-chat-video__reference" type="button" :disabled="disabled" title="引用该视频尾帧" @click="emit('reference-tail', video)">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM8 13l2.5-2.5 3 3L16 11l4 4M8 9h.01" /></svg>
      <span>引用尾帧</span>
    </button>
  </div>
</template>
