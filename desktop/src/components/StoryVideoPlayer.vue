<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'
const props = defineProps({ src: String, poster: String, label: { type: String, default: '视频预览' }, film: Boolean, compact: Boolean })
const emit = defineEmits(['timeupdate', 'ended', 'error'])
const root = ref(null)
const video = ref(null)
const playing = ref(false)
const muted = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const aspect = ref(16 / 9)
const rate = ref(1)
const menu = ref(false)
const failed = ref(false)
const fullscreenActive = ref(false)
const fullscreenError = ref(false)
let pendingSeek = null
function time(value) {
  if (duration.value > 0 && duration.value < 1) return Number(value).toFixed(2)
  const seconds = Math.max(0, Math.floor(Number(value) || 0))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
async function toggle() {
  if (!video.value) return
  if (!video.value.paused) video.value.pause()
  else { try { await video.value.play() } catch { failed.value = true } }
}
function seek(value) {
  const seconds = Number(value)
  if (!Number.isFinite(seconds)) return
  if (!Number.isFinite(video.value?.duration)) {
    pendingSeek = seconds
    return
  }
  pendingSeek = null
  video.value.currentTime = Math.max(0, Math.min(video.value.duration, seconds))
  updateTime()
}
function updateTime() { currentTime.value = video.value.currentTime; emit('timeupdate', currentTime.value) }
function loadMetadata() {
  const media = video.value
  duration.value = Number.isFinite(media.duration) ? media.duration : 0
  if (media.videoWidth && media.videoHeight) aspect.value = media.videoWidth / media.videoHeight
  media.playbackRate = rate.value
  if (pendingSeek !== null) seek(pendingSeek)
}
function mute() { muted.value = !muted.value; video.value.muted = muted.value }
function speed(value) { rate.value = value; video.value.playbackRate = value; menu.value = false }
function syncFullscreen() {
  fullscreenActive.value = Boolean(root.value && document.fullscreenElement === root.value)
}
async function fullscreen() {
  fullscreenError.value = false
  try {
    if (fullscreenActive.value) await document.exitFullscreen()
    else await root.value.requestFullscreen()
  } catch {
    fullscreenError.value = true
  }
}
function closeMenu(event) { if (!root.value?.querySelector('.story-video-player__menu')?.contains(event.target)) menu.value = false }
onMounted(() => {
  document.addEventListener('pointerdown', closeMenu)
  document.addEventListener('fullscreenchange', syncFullscreen)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', closeMenu)
  document.removeEventListener('fullscreenchange', syncFullscreen)
})
function keyboard(event) {
  if (event.key === 'Escape' && menu.value) { event.stopPropagation(); menu.value = false; return }
  if (['INPUT', 'BUTTON', 'A'].includes(event.target.tagName)) return
  if (event.key === ' ' || event.key === 'k') { event.preventDefault(); toggle() }
  if (event.key === 'ArrowRight') { event.preventDefault(); seek(currentTime.value + 5) }
  if (event.key === 'ArrowLeft') { event.preventDefault(); seek(currentTime.value - 5) }
}
watch(() => props.src, () => { pendingSeek = null; playing.value = false; currentTime.value = 0; duration.value = 0; aspect.value = 16 / 9; failed.value = false; menu.value = false })
defineExpose({ seek })
</script>

<template>
  <section ref="root" class="story-video-player" :class="{ 'is-film': film, 'is-compact': compact }" :style="compact ? { '--preview-aspect': aspect } : undefined" tabindex="0" :aria-label="label" @keydown="keyboard">
    <video ref="video" :src="src" :poster="poster" playsinline preload="metadata" @click="toggle" @loadedmetadata="loadMetadata" @timeupdate="updateTime" @play="playing = true; failed = false" @pause="playing = false" @ended="playing = false; emit('ended')" @error="failed = true; emit('error')"></video>
    <slot />
    <p v-if="failed" class="story-video-player__error" role="status">视频暂时无法播放<button type="button" @click="failed = false; video.load()">重试</button></p>
    <p v-if="fullscreenError" class="story-video-player__fullscreen-status" role="status">无法切换全屏，请重试</p>
    <div class="story-video-player__controls">
      <span class="story-video-player__time">{{ time(currentTime) }} / {{ time(duration) }}{{ duration > 0 && duration < 1 ? ' 秒' : '' }}</span>
      <div class="story-video-player__transport"><button v-if="!compact" type="button" aria-label="后退 5 秒" @click="seek(currentTime - 5)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 5-8 7 8 7Zm10 0-8 7 8 7Z" /></svg></button><button type="button" :aria-label="playing ? '暂停' : '播放'" @click="toggle"><svg v-if="playing" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14M17 5v14" fill="none" stroke="currentColor" stroke-width="4" /></svg><WorkbenchIcon v-else name="play" /></button><button v-if="!compact" type="button" aria-label="前进 5 秒" @click="seek(currentTime + 5)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 5 8 7-8 7Zm10 0 8 7-8 7Z" /></svg></button></div>
      <div class="story-video-player__options"><button type="button" :aria-label="muted ? '取消静音' : '静音'" @click="mute"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-5v16l-5-5H4ZM17 8a6 6 0 0 1 0 8" fill="none" stroke="currentColor" stroke-width="1.6" /><path v-if="muted" d="m16 5 5 14" fill="none" stroke="currentColor" stroke-width="1.6" /></svg></button><button type="button" :aria-label="fullscreenActive ? '退出全屏' : '全屏播放'" :title="fullscreenActive ? '退出全屏' : '全屏播放'" @click="fullscreen"><WorkbenchIcon :name="fullscreenActive ? 'shrink' : 'expand'" /></button><div class="story-video-player__menu"><button type="button" aria-label="播放速度" :aria-expanded="menu" @click="menu = !menu">{{ rate === 1 ? '···' : `${rate}×` }}</button><div v-if="menu" role="menu"><button v-for="value in [0.5, 1, 1.5, 2]" :key="value" type="button" role="menuitemradio" :aria-checked="rate === value" @click="speed(value)">{{ value }}×</button></div></div></div>
      <input class="story-video-player__seek" type="range" min="0" :max="duration || 0" step="0.01" :value="currentTime" :disabled="!duration" aria-label="视频时间进度" @input="seek($event.target.value)" />
    </div>
  </section>
</template>
