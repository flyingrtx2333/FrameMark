<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { previewHidden } from '@/composables/previewVisibility.js'
import FilmLookOverlay from './FilmLookOverlay.vue'
import FilmShotPrompt from './FilmShotPrompt.vue'
import FilmDissolveOverlay from './FilmDissolveOverlay.vue'
import { filmLookCss } from '../../desktop/film-look.mjs'
import WorkbenchIcon from './WorkbenchIcon.vue'
const props = defineProps({ src: String, still: String, shotPlaceholder: Object, poster: String, label: { type: String, default: '视频预览' }, film: Boolean, clipNavigation: Boolean, compact: Boolean, trackFrames: Boolean, timeline: Object, motion: Object, mirrorX: Boolean, look: Object, dissolve: Array, nextVideo: Object, placeholderAspect: { type: String, default: '16:9' }, windowFullscreen: Boolean })
const emit = defineEmits(['timeupdate', 'ended', 'error', 'frame', 'seek', 'playback', 'metadata', 'previous', 'next'])
const filterId = useId()
const root = ref(null)
const video = ref(null)
const activeSlot = ref(0)
const sources = ref([props.src, ''])
const players = []
const playing = ref(false)
const muted = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const aspect = ref(16 / 9)
const rate = ref(1)
const menu = ref(false)
const speedTrigger = ref(null)
const speedList = ref(null)
const speedOptions = [0.5, 1, 1.5, 2]
const failed = ref(false)
const fullscreenActive = ref(false)
const windowFullscreenActive = ref(false)
const fullscreenError = ref(false)
const isFullscreen = computed(() => fullscreenActive.value || windowFullscreenActive.value)
const controlDuration = computed(() => props.timeline?.duration ?? duration.value)
const clip = computed(() => props.timeline?.clip)
const blank = computed(() => Boolean(clip.value) && !props.src)
const blankSurface = ref(null)
const placeholderRatio = computed(() => {
  const [width, height] = props.placeholderAspect.split(':').map(Number)
  return width / height || 16 / 9
})
const controlTime = computed(() => Math.min(controlDuration.value,
  (props.timeline?.offset ?? 0) + Math.max(0, currentTime.value - (clip.value?.start ?? 0)) / (clip.value?.speed || 1)))
const videoLayout = ref(null)
let videoObserver
function measureVideo() {
  const media = blank.value ? blankSurface.value : video.value
  if (!media) return
  videoLayout.value = { width: media.clientWidth, height: media.clientHeight, left: media.offsetLeft, top: media.offsetTop }
}
const videoArea = computed(() => {
  const layout = videoLayout.value
  if (!layout?.width || !layout.height) return null
  const ratio = blank.value ? placeholderRatio.value : aspect.value
  const width = Math.min(layout.width, layout.height * ratio)
  const height = width / ratio
  return { width, height, left: layout.left + (layout.width - width) / 2,
    top: layout.top + (layout.height - height) / 2 }
})
const motionStyle = computed(() => {
  const motion = props.motion
  const width = videoArea.value?.width
  const position = width && (motion?.shift || motion?.scale)
    ? `translateX(${(motion.shift || 0) * width}px) scale(${motion.scale || 1})` : ''
  return {
    transform: [position, props.mirrorX && 'scaleX(-1)'].filter(Boolean).join(' ') || undefined,
    filter: `${filmLookCss(props.look, filterId)} ${width && motion?.blur ? `blur(${width * motion.blur}px)` : ''}`,
  }
})
const veilStyle = computed(() => {
  const area = videoArea.value
  if (!area || !props.motion?.veil) return null
  return { left: `${area.left}px`, top: `${area.top}px`, width: `${area.width}px`, height: `${area.height}px`,
    background: props.motion.veil, opacity: props.motion.opacity }
})
let clipEnded = false
let continuing = false
watch([playing, muted], ([playing, muted]) => emit('playback', { playing, muted }), { flush: 'sync' })
let pendingSeek = null
let frameRequest = null
let blankRequest = null
let blankTime = 0
function stopBlankClock() {
  if (blankRequest !== null) cancelAnimationFrame(blankRequest)
  blankRequest = null
  blankTime = 0
}
function startBlankClock() {
  if (blankRequest !== null || !playing.value || !blank.value) return
  blankTime = performance.now()
  const tick = now => {
    blankRequest = null
    if (!playing.value || !blank.value) return
    currentTime.value = Math.min(clip.value.end, currentTime.value + (now - blankTime) / 1000 * (clip.value.speed || 1))
    blankTime = now
    emit('timeupdate', currentTime.value)
    if (currentTime.value >= clip.value.end) finish()
    else blankRequest = requestAnimationFrame(tick)
  }
  blankRequest = requestAnimationFrame(tick)
}
function pause() {
  stopBlankClock()
  stopTrackingFrames()
  playing.value = false
  video.value?.pause()
}
function time(value) {
  if (controlDuration.value > 0 && controlDuration.value < 1) return Number(value).toFixed(2)
  const seconds = Math.max(0, Math.floor(Number(value) || 0))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
async function toggle() {
  if (playing.value) pause()
  else await play()
}
async function play() {
  if (previewHidden.value) return
  if (clipEnded || currentTime.value >= clip.value?.end) {
    clipEnded = false
    if (clip.value) seek(clip.value.start)
  }
  if (blank.value) { playing.value = true; startBlankClock(); return }
  const media = video.value
  try {
    await media?.play()
    if (media === video.value) trackNextFrame()
  } catch (error) { if (media === video.value && error.name !== 'AbortError') failed.value = true }
}
function seekControl(seconds) {
  if (props.timeline) emit('seek', seconds, playing.value)
  else seek(seconds)
}
function seek(value) {
  const seconds = Number(value)
  if (!Number.isFinite(seconds)) return
  clipEnded = false
  if (blank.value) {
    currentTime.value = Math.max(clip.value.start || 0, Math.min(clip.value.end, seconds))
    video.value?.pause()
    pendingSeek = null
    blankTime = performance.now()
    emit('timeupdate', currentTime.value)
    startBlankClock()
    return
  }
  stopBlankClock()
  if (!Number.isFinite(video.value?.duration) || video.value.readyState === 0 || video.value.currentSrc !== video.value.src) {
    pendingSeek = seconds
    return
  }
  pendingSeek = null
  clipEnded = false
  prepareNextVideo()
  const target = Math.max(0, Math.min(video.value.duration, seconds))
  // An already prepared in-point must not seek again at the cut.
  if (Math.abs(video.value.currentTime - target) > .001) video.value.currentTime = target
  updateTime()
}
function updateTime() {
  if (blank.value || !video.value) return
  currentTime.value = video.value.currentTime
  const end = clip.value?.end
  if (end != null && end < duration.value && currentTime.value >= end) {
    emit('timeupdate', end)
    if (!video.value.paused) finish()
    return
  }
  emit('timeupdate', currentTime.value)
  if (!video.value.requestVideoFrameCallback) reportFrame()
}
function reportFrame(time = video.value?.currentTime) {
  if (!blank.value && props.trackFrames && video.value?.readyState >= 2) emit('frame', video.value, time)
}
function trackNextFrame() {
  const media = video.value
  if ((!props.trackFrames && !clip.value) || !media?.requestVideoFrameCallback || frameRequest !== null) return
  frameRequest = media.requestVideoFrameCallback((_, frame) => {
    frameRequest = null
    if (media !== video.value) return
    reportFrame(frame.mediaTime)
    if (clip.value) updateTime()
    if (!media.paused && !media.ended) trackNextFrame()
  })
}
function stopTrackingFrames() {
  if (frameRequest !== null) video.value?.cancelVideoFrameCallback(frameRequest)
  frameRequest = null
}
function loadMetadata(slot = activeSlot.value) {
  if (slot !== activeSlot.value) { prepareNextVideo(); return }
  const media = players[slot]
  if (!media) return
  duration.value = Number.isFinite(media.duration) ? media.duration : 0
  emit('metadata', props.src, duration.value, media.videoWidth, media.videoHeight)
  if (media.videoWidth && media.videoHeight) aspect.value = media.videoWidth / media.videoHeight
  media.playbackRate = clip.value?.speed || rate.value
  media.volume = Math.max(0, Math.min(1, clip.value?.volume ?? 1))
  if (pendingSeek !== null || clip.value) seek(pendingSeek ?? clip.value.start)
}
function setPlayer(slot, media) {
  players[slot] = media
  if (slot === activeSlot.value) video.value = media
}
function prepareNextVideo() {
  const slot = 1 - activeSlot.value
  const next = previewHidden.value ? null : props.nextVideo
  sources.value[slot] = next?.src || ''
  const media = players[slot]
  if (!next?.src || !media || media.readyState < 1 || media.currentSrc !== media.src
    || media.getAttribute('src') !== next.src) return
  media.pause()
  media.muted = true
  media.playbackRate = next.speed || 1
  const start = Math.min(media.duration, Math.max(0, next.start || 0))
  if (Math.abs(media.currentTime - start) > .001) media.currentTime = start
}
function onPlay(slot) {
  if (slot !== activeSlot.value) return
  if (previewHidden.value) { pause(); return }
  playing.value = true
  failed.value = false
  trackNextFrame()
}
function onPause(slot) {
  if (slot !== activeSlot.value || blank.value || continuing || (players[slot]?.ended && props.nextVideo)) return
  playing.value = false
  stopTrackingFrames()
  prepareNextVideo()
}
function onError(slot) {
  if (slot !== activeSlot.value || blank.value) return
  failed.value = true
  emit('error')
}
watch(() => props.nextVideo, prepareNextVideo, { immediate: true, flush: 'post' })
watch(previewHidden, hidden => {
  if (hidden) {
    continuing = false
    pause()
  }
  // Drop the standby decoder, keeping the current frame and playhead intact.
  prepareNextVideo()
}, { flush: 'sync' })
function mute() { muted.value = !muted.value }
watch([muted, () => clip.value?.muted, () => clip.value?.volume], ([isMuted, clipMuted, volume]) => {
  if (!video.value) return
  video.value.muted = isMuted || Boolean(clipMuted)
  video.value.volume = Math.max(0, Math.min(1, volume ?? 1))
}, { flush: 'post' })
async function toggleSpeedMenu() {
  menu.value = !menu.value
  if (!menu.value) return
  await nextTick()
  speedList.value?.querySelector('[aria-checked="true"]')?.focus()
}
function dismissSpeedMenu() {
  menu.value = false
  speedTrigger.value?.focus()
}
function speed(value) {
  rate.value = value
  video.value.playbackRate = value
  dismissSpeedMenu()
}
function speedMenuKeyboard(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const options = [...speedList.value.querySelectorAll('button')]
  const index = options.indexOf(document.activeElement)
  if (event.key === 'Home') options[0].focus()
  else if (event.key === 'End') options.at(-1).focus()
  else {
    const direction = event.key === 'ArrowDown' ? 1 : -1
    options[(index + direction + options.length) % options.length].focus()
  }
}
function syncFullscreen() {
  fullscreenActive.value = Boolean(root.value && document.fullscreenElement === root.value)
}
function toggleWindowFullscreen() {
  windowFullscreenActive.value = !windowFullscreenActive.value
  if (windowFullscreenActive.value) void nextTick().then(() => root.value?.focus({ preventScroll: true }))
}
async function fullscreen() {
  fullscreenError.value = false
  if (props.windowFullscreen) { toggleWindowFullscreen(); return }
  try {
    if (fullscreenActive.value) await document.exitFullscreen()
    else await root.value.requestFullscreen()
  } catch {
    fullscreenError.value = true
  }
}
function windowKeydown(event) {
  if (!windowFullscreenActive.value || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.target.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return
  if (event.key === ' ') { event.preventDefault(); if (!event.repeat) toggle() }
  else if (event.key === 'Escape') { event.preventDefault(); windowFullscreenActive.value = false }
}
watch(windowFullscreenActive, active => document.documentElement.classList.toggle('film-window-fullscreen', active))
function closeMenu(event) { if (!root.value?.querySelector('.story-video-player__menu')?.contains(event.target)) menu.value = false }
onMounted(() => {
  measureVideo()
  videoObserver = new ResizeObserver(measureVideo)
  if (root.value) videoObserver.observe(root.value)
  document.addEventListener('pointerdown', closeMenu)
  document.addEventListener('fullscreenchange', syncFullscreen)
  window.addEventListener('keydown', windowKeydown)
})
onBeforeUnmount(() => {
  videoObserver?.disconnect()
  stopTrackingFrames()
  stopBlankClock()
  document.removeEventListener('pointerdown', closeMenu)
  document.removeEventListener('fullscreenchange', syncFullscreen)
  window.removeEventListener('keydown', windowKeydown)
  document.documentElement.classList.remove('film-window-fullscreen')
})
function keyboard(event) {
  if (event.key === 'Escape' && windowFullscreenActive.value) { event.preventDefault(); event.stopPropagation(); windowFullscreenActive.value = false; return }
  if (event.key === 'Escape' && menu.value) { event.stopPropagation(); dismissSpeedMenu(); return }
  if (['INPUT', 'BUTTON', 'A'].includes(event.target.tagName)) return
  if (event.key === ' ' || event.key === 'k') { event.preventDefault(); toggle() }
  if (event.key === 'ArrowRight') { event.preventDefault(); seekControl(controlTime.value + 5) }
  if (event.key === 'ArrowLeft') { event.preventDefault(); seekControl(controlTime.value - 5) }
}
function mediaEnded() {
  if (previewHidden.value || blank.value || clipEnded) return
  finish()
}
function finish() {
  if (clipEnded) return
  clipEnded = true
  // The parent advances the timeline without stopping its music tracks.
  continuing = Boolean(props.nextVideo)
  stopBlankClock()
  if (clip.value) video.value?.pause()
  if (!continuing) playing.value = false
  stopTrackingFrames()
  reportFrame()
  emit('ended')
}
watch([() => props.src, () => clip.value?.id], ([src,id], [previousSrc,previousId]) => {
  const switchProxy = id && id === previousId && [src,previousSrc].some(url => url?.startsWith('/api/story/preview-proxies/'))
  stopTrackingFrames()
  stopBlankClock()
  const previous = video.value
  const nextSlot = 1 - activeSlot.value
  const prepared = props.src && sources.value[nextSlot] === props.src && players[nextSlot]
  if (prepared) activeSlot.value = nextSlot
  else sources.value[activeSlot.value] = props.src
  video.value = players[activeSlot.value]
  if (previous !== video.value) previous?.pause()
  pendingSeek = switchProxy ? currentTime.value : null
  clipEnded = false
  if (!continuing) { video.value?.pause(); playing.value = false }
  continuing = false
  currentTime.value = pendingSeek ?? clip.value?.start ?? 0
  duration.value = 0
  failed.value = false
  menu.value = false
  if (prepared && video.value.readyState >= 1) {
    video.value.muted = muted.value || Boolean(clip.value?.muted)
    loadMetadata()
  }
  prepareNextVideo()
  void nextTick().then(() => { measureVideo(); reportFrame(); if (playing.value) trackNextFrame() })
})
watch(() => clip.value?.speed, value => { if (video.value) video.value.playbackRate = value || rate.value })
watch(blank, () => { void nextTick().then(measureVideo) })
defineExpose({ seek, play, playing, pause })
</script>

<template>
  <section ref="root" class="story-video-player" :class="{ 'is-film': film, 'is-compact': compact, 'is-window-fullscreen': windowFullscreenActive }" :style="compact ? { '--preview-aspect': aspect } : undefined" tabindex="0" :aria-label="label" @keydown="keyboard">
    <template v-for="(source, slot) in sources" :key="slot">
      <video v-if="source" :ref="media => setPlayer(slot, media)" :src="source" :poster="slot === activeSlot ? poster : undefined"
        :class="{ 'story-video-player__standby': slot !== activeSlot || blank }" :aria-hidden="slot !== activeSlot || blank"
        :style="slot === activeSlot ? motionStyle : undefined" :muted="slot !== activeSlot || muted || Boolean(clip?.muted)"
        playsinline :preload="!previewHidden && (nextVideo || timeline) ? 'auto' : 'metadata'" @click="toggle" @loadedmetadata="loadMetadata(slot)"
        @timeupdate="slot === activeSlot && updateTime()" @loadeddata="slot === activeSlot && reportFrame()"
        @seeked="slot === activeSlot && reportFrame()" @play="onPlay(slot)" @pause="onPause(slot)"
        @ended="slot === activeSlot && mediaEnded()" @error="onError(slot)"></video>
    </template>
    <div v-if="blank" ref="blankSurface" class="story-video-player__blank" :style="{ aspectRatio: placeholderRatio }" :aria-label="still ? '图片片段' : shotPlaceholder?.name || '空白片段'" @click="toggle">
      <img v-if="still" :src="still" alt="" :style="{ ...motionStyle, width: videoArea?.width + 'px', height: videoArea?.height + 'px' }" />
      <FilmShotPrompt v-else-if="shotPlaceholder?.prompt" :key="clip.id" :placeholder="shotPlaceholder" />
    </div>
    <FilmLookOverlay :source="src || still" v-if="look" :look="look" :area="videoArea" :filter-id="filterId" :source-time="currentTime" :mirror-x="mirrorX" />
    <FilmDissolveOverlay :layer="dissolve" :area="videoArea" />
    <i v-if="veilStyle" class="film-transition-veil" :style="veilStyle" aria-hidden="true"></i>
    <slot :video-area="videoArea" />
    <p v-if="failed" class="story-video-player__error" role="status">视频暂时无法播放<button type="button" @click="failed = false; video.load()">重试</button></p>
    <p v-if="fullscreenError" class="story-video-player__fullscreen-status" role="status">无法切换全屏，请重试</p>
    <div class="story-video-player__controls">
      <span class="story-video-player__time">{{ time(controlTime) }} / {{ time(controlDuration) }}{{ controlDuration > 0 && controlDuration < 1 ? ' 秒' : '' }}</span>
      <div class="story-video-player__transport"><button v-if="!compact" type="button" :aria-label="clipNavigation ? '上一个片段' : '后退 5 秒'" @click="clipNavigation ? emit('previous') : seekControl(controlTime - 5)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 5-8 7 8 7Zm10 0-8 7 8 7Z" /></svg></button><button type="button" :aria-label="playing ? '暂停' : '播放'" @click="toggle"><svg v-if="playing" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14M17 5v14" fill="none" stroke="currentColor" stroke-width="4" /></svg><WorkbenchIcon v-else name="play" /></button><button v-if="!compact" type="button" :aria-label="clipNavigation ? '下一个片段' : '前进 5 秒'" @click="clipNavigation ? emit('next') : seekControl(controlTime + 5)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 5 8 7-8 7Zm10 0 8 7-8 7Z" /></svg></button></div>
      <div class="story-video-player__options">
        <button type="button" :aria-label="muted ? '取消静音' : '静音'" @click="mute">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-5v16l-5-5H4ZM17 8a6 6 0 0 1 0 8" fill="none" stroke="currentColor" stroke-width="1.6" /><path v-if="muted" d="m16 5 5 14" fill="none" stroke="currentColor" stroke-width="1.6" /></svg>
        </button>
        <button type="button" :aria-label="isFullscreen ? '退出全屏' : '全屏播放'" :title="isFullscreen ? '退出全屏' : '全屏播放'" @click="fullscreen">
          <WorkbenchIcon :name="isFullscreen ? 'shrink' : 'expand'" />
        </button>
        <div v-if="!clip" class="story-video-player__menu" @focusout="menu = menu && $event.currentTarget.contains($event.relatedTarget)">
          <button ref="speedTrigger" class="story-video-player__speed-trigger" type="button" aria-label="播放速度" aria-haspopup="menu" :aria-expanded="menu" @click="toggleSpeedMenu">
            <WorkbenchIcon v-if="rate === 1" name="more" />
            <template v-else>{{ rate }}×</template>
          </button>
          <div v-if="menu" ref="speedList" class="story-video-player__speed-list" role="menu" aria-label="播放速度" @keydown="speedMenuKeyboard">
            <button v-for="value in speedOptions" :key="value" type="button" role="menuitemradio" tabindex="-1" :aria-checked="rate === value" @click="speed(value)">
              <span>{{ value }}×</span>
              <svg v-if="rate === value" class="wb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.2 4.2L19 6.5" /></svg>
            </button>
          </div>
        </div>
      </div>
      <input class="story-video-player__seek" type="range" min="0" :max="controlDuration || 0" step="0.01" :value="controlTime" :disabled="!controlDuration" aria-label="视频时间进度" @input="seekControl($event.target.value)" />
    </div>
  </section>
</template>
