<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { filmClipTrim } from '@/utils/filmClipTrim.js'
import { snapFilmDelta } from '@/utils/filmSnapping.js'

const props = defineProps({
  clip: { type: Object, required: true },
  label: String,
  sourceDuration: { type: Number, required: true },
  pixelsPerSecond: { type: Number, required: true },
  fps: { type: Number, default: 30 },
  track: Object,
  disabled: Boolean,
  snapping: Boolean,
  snapPoints: { type: Function, required: true },
})
const emit = defineEmits(['start', 'preview', 'finish', 'snap'])
const dragging = ref(false)
let gesture, frame

function preview(delta, allowSnap = false) {
  const { clip, edge, limit, fps } = gesture
  const speed = clip.speed || 1
  const initial = edge === 'start' ? clip.trimStart || 0 : clip.end
  const minimum = (filmClipTrim(clip, edge, -Infinity, limit, fps)[edge] - initial) / speed
  const maximum = (filmClipTrim(clip, edge, Infinity, limit, fps)[edge] - initial) / speed
  const boundary = clip.start + (edge === 'end' ? clip.duration : 0)
  const result = snapFilmDelta(delta, [boundary], allowSnap && props.snapping && !gesture.alt ? gesture.points : [],
    props.pixelsPerSecond, minimum, maximum, fps)
  const range = filmClipTrim(clip, edge, result.delta, limit, fps, false)
  emit('snap', result.target)
  if (range.start === gesture.range?.start && range.end === gesture.range?.end) return
  gesture.range = range
  emit('preview', { ...range, edge: gesture.edge })
}
function update() {
  const delta = (gesture.x - gesture.downX + (props.track?.scrollLeft || 0) - gesture.scroll) / gesture.scale
  gesture.moved ||= Math.abs(delta * gesture.scale) >= 3
  preview(gesture.moved ? delta : 0, gesture.moved)
}
function scroll() {
  const track = props.track
  if (track) {
    const bounds = track.getBoundingClientRect()
    const before = track.scrollLeft
    if (gesture.x < bounds.left + 28) track.scrollLeft -= Math.min(18, (bounds.left + 28 - gesture.x) * .3)
    else if (gesture.x > bounds.right - 28) track.scrollLeft += Math.min(18, (gesture.x - bounds.right + 28) * .3)
    if (track.scrollLeft !== before) update()
  }
  frame = requestAnimationFrame(scroll)
}
function move(event) {
  if (event.pointerId !== gesture?.pointerId) return
  gesture.x = event.clientX
  gesture.alt = event.altKey
  update()
}
function stop(cancelled = false) {
  if (!gesture) return
  const previous = gesture
  gesture = null
  dragging.value = false
  cancelAnimationFrame(frame)
  window.removeEventListener('pointermove', move)
  window.removeEventListener('pointerup', release)
  window.removeEventListener('pointercancel', cancel)
  window.removeEventListener('keydown', keydown)
  if (previous.element?.hasPointerCapture(previous.pointerId)) previous.element.releasePointerCapture(previous.pointerId)
  emit('finish', { ...previous.range, cancelled })
  emit('snap', null)
}
function release(event) {
  if (event.pointerId !== gesture?.pointerId) return
  gesture.x = event.clientX
  gesture.alt = event.altKey
  update()
  stop()
}
function cancel() { stop(true) }
function keydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel() }
}
function begin(edge) {
  if (props.disabled || gesture || !(props.sourceDuration > 0)) return false
  gesture = { clip: { ...props.clip }, edge, limit: props.sourceDuration, fps: props.fps,
    points: props.snapPoints().filter(point => !(point.kind === 'video' && point.id === props.clip.id)) }
  emit('start', props.clip)
  return true
}
function start(event, edge) {
  if (!event.isPrimary || event.button !== 0 || !begin(edge)) return
  event.preventDefault()
  Object.assign(gesture, {
    pointerId: event.pointerId, element: event.currentTarget, x: event.clientX, downX: event.clientX,
    scroll: props.track?.scrollLeft || 0, scale: props.pixelsPerSecond,
    alt: event.altKey, moved: false,
  })
  event.currentTarget.setPointerCapture(event.pointerId)
  dragging.value = true
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('keydown', keydown)
  preview(0)
  frame = requestAnimationFrame(scroll)
}
function nudge(event, edge) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  if (!begin(edge)) return
  const delta = event.key === 'Home' ? -props.sourceDuration / (props.clip.speed || 1)
    : event.key === 'End' ? props.sourceDuration / (props.clip.speed || 1)
      : (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 1) / props.fps
  preview(delta)
  stop()
}
onBeforeUnmount(cancel)
</script>

<template>
  <div class="film-clip-trim" data-film-trim
    :style="{ '--timeline-offset': clip.start, '--clip-duration': clip.duration }">
    <button v-for="edge in ['start', 'end']" :key="edge" type="button" :class="`film-clip-trim-${edge}`"
      :disabled="disabled" :aria-label="`${label}：调整${edge === 'start' ? '入点' : '出点'}`"
      :title="`${edge === 'start' ? '入点' : '出点'} ${(edge === 'start' ? clip.trimStart || 0 : clip.end).toFixed(2)} 秒`"
      @pointerdown.stop="start($event, edge)" @lostpointercapture="cancel" @click.stop
      @keydown="nudge($event, edge)"><i aria-hidden="true"></i></button>
    <output v-if="dragging">{{ clip.duration.toFixed(2) }} 秒</output>
  </div>
</template>
