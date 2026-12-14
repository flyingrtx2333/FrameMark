<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { snapFilmDelta } from '@/utils/filmSnapping.js'

const props = defineProps({
  markers: Array, duration: Number, pixelsPerSecond: Number, fps: Number,
  track: Object, snapPoints: Function, snapping: Boolean, disabled: Boolean, selected: String,
})
const emit = defineEmits(['select', 'change', 'snap'])
const preview = ref(null)
let gesture, frame, skipClick = false
const markerTime = marker => preview.value?.id === marker.id ? preview.value.time : marker.time

function update() {
  const delta = (gesture.x - gesture.x0 + (props.track?.scrollLeft || 0) - gesture.scroll) / gesture.scale
  if (!gesture.moved && Math.abs(delta * gesture.scale) < 3) return
  gesture.moved = true
  const result = snapFilmDelta(delta, [gesture.marker.time], props.snapping && !gesture.alt ? gesture.points : [],
    gesture.scale, -gesture.marker.time, props.duration - gesture.marker.time, props.fps)
  preview.value = { ...gesture.marker, time: gesture.marker.time + result.delta }
  emit('snap', result.target)
}
function scroll() {
  const track = props.track
  if (track) {
    const rect = track.getBoundingClientRect(), before = track.scrollLeft
    if (gesture.x < rect.left + 28) track.scrollLeft -= Math.min(18, (rect.left + 28 - gesture.x) * .3)
    else if (gesture.x > rect.right - 28) track.scrollLeft += Math.min(18, (gesture.x - rect.right + 28) * .3)
    if (before !== track.scrollLeft) update()
  }
  frame = requestAnimationFrame(scroll)
}
function move(event) {
  if (event.pointerId !== gesture?.pointerId) return
  gesture.x = event.clientX
  gesture.alt = event.altKey
  update()
}
function stop(cancelled = true) {
  if (!gesture) return
  const value = preview.value, previous = gesture
  gesture = null
  preview.value = null
  cancelAnimationFrame(frame)
  window.removeEventListener('pointermove', move)
  window.removeEventListener('pointerup', finish)
  window.removeEventListener('pointercancel', finish)
  window.removeEventListener('keydown', keydown)
  if (previous.element.hasPointerCapture(previous.pointerId)) previous.element.releasePointerCapture(previous.pointerId)
  emit('snap', null)
  skipClick = previous.moved
  if (!cancelled && value && value.time !== previous.marker.time) emit('change', value)
}
function finish(event) {
  if (event.pointerId !== gesture?.pointerId) return
  if (event.type === 'pointerup') { gesture.x = event.clientX; gesture.alt = event.altKey; update() }
  stop(event.type !== 'pointerup')
}
function keydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); stop() }
}
function start(event, marker) {
  if (props.disabled || !event.isPrimary || event.button !== 0 || gesture) return
  event.preventDefault()
  skipClick = false
  gesture = { marker: { ...marker }, element: event.currentTarget, pointerId: event.pointerId,
    x: event.clientX, x0: event.clientX, scroll: props.track?.scrollLeft || 0, scale: props.pixelsPerSecond,
    points: props.snapPoints().filter(point => !(point.kind === 'marker' && point.id === marker.id)), moved: false, alt: event.altKey }
  event.currentTarget.setPointerCapture(event.pointerId)
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
  window.addEventListener('keydown', keydown)
  frame = requestAnimationFrame(scroll)
}
function select(marker) {
  if (skipClick) { skipClick = false; return }
  emit('select', marker)
}
onBeforeUnmount(() => stop())
</script>

<template>
  <div class="film-marker-lane" data-film-markers>
    <button v-for="marker in markers.filter(item => item.time <= duration)" :key="marker.id" type="button"
      :style="{ '--timeline-offset': markerTime(marker) }" :aria-label="`${marker.label} · ${markerTime(marker).toFixed(2)} 秒`"
      :title="`${marker.label} · ${markerTime(marker).toFixed(2)} 秒`" :aria-pressed="selected === marker.id"
      @pointerdown.stop="start($event, marker)" @lostpointercapture="finish" @click.stop="select(marker)">
      <svg viewBox="0 0 16 18" aria-hidden="true"><path d="M2 1h12v10l-6 6-6-6z" /></svg>
    </button>
  </div>
</template>
