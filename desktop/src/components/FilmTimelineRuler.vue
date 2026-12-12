<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'

const props = defineProps({ duration: Number, extent: Number, position: Number, pixelsPerSecond: { type: Number, default: 14 }, snapTime: Function })
const emit = defineEmits(['seek', 'scrub-start', 'scrub-end', 'snap-end'])
const ruler = ref(null)
const scaleDuration = computed(() => props.extent ?? props.duration)
const length = computed(() => Math.max(120, Math.ceil(scaleDuration.value / 10) * 10))
const ticks = computed(() => {
  const step = [1, 2, 5, 10, 15, 30, 60].find(interval => interval * props.pixelsPerSecond >= 68) || 120
  return Array.from({ length: Math.floor(scaleDuration.value / step) + 1 }, (_, index) => index * step)
})
const clamped = value => Math.max(0, Math.min(props.duration, value))
let pointer = null, pointerX = 0, frame = 0, last = null, bypass = false

function label(seconds) {
  const value = Math.floor(seconds)
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}
function positionAt(x) {
  const rect = ruler.value.getBoundingClientRect()
  const time = clamped((x - rect.left) / rect.width * length.value)
  return props.snapTime ? props.snapTime(time, bypass) : time
}
function seekAt(x) {
  const time = positionAt(x)
  if (last === null || Math.abs(last - time) >= .005) {
    last = time
    emit('seek', time)
  }
}
function dragFrame() {
  if (pointer === null || !ruler.value) return
  const track = ruler.value.parentElement
  const bounds = track.getBoundingClientRect()
  const edge = 28
  if (pointerX < bounds.left + edge) track.scrollLeft -= Math.min(24, (bounds.left + edge - pointerX) * .4)
  else if (pointerX > bounds.right - edge) track.scrollLeft += Math.min(24, (pointerX - bounds.right + edge) * .4)
  seekAt(pointerX)
  frame = requestAnimationFrame(dragFrame)
}
function start(event) {
  if (!event.isPrimary || event.button !== 0 || !props.duration) return
  event.preventDefault()
  ruler.value.focus({ preventScroll: true })
  ruler.value.setPointerCapture(event.pointerId)
  pointer = event.pointerId
  pointerX = event.clientX
  bypass = event.altKey
  last = null
  emit('scrub-start')
  seekAt(pointerX)
  frame = requestAnimationFrame(dragFrame)
}
function move(event) {
  if (event.pointerId === pointer) { pointerX = event.clientX; bypass = event.altKey }
}
function finish(event) {
  if (event.pointerId !== pointer) return
  bypass = event.altKey
  const time = event.type === 'pointerup' ? positionAt(event.clientX) : last ?? props.position
  pointer = null
  cancelAnimationFrame(frame)
  emit('scrub-end', time)
  emit('snap-end')
}
function keyboard(event) {
  const step = event.shiftKey ? 1 : .1
  const positions = {
    ArrowLeft: props.position - step, ArrowRight: props.position + step,
    PageDown: props.position - 5, PageUp: props.position + 5, Home: 0, End: props.duration,
  }
  if (!Object.hasOwn(positions, event.key)) return
  event.preventDefault()
  emit('seek', clamped(positions[event.key]))
}
onBeforeUnmount(() => cancelAnimationFrame(frame))
</script>

<template>
  <div ref="ruler" class="film-timeline-ruler" :style="{ '--timeline-length': length }"
    role="slider" tabindex="0" aria-label="时间轴播放头" aria-valuemin="0" :aria-valuemax="duration"
    :aria-valuenow="Number(position.toFixed(2))" :aria-valuetext="`${label(position)} · ${position.toFixed(2)} 秒`"
    @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="finish" @lostpointercapture="finish" @keydown="keyboard">
    <span v-for="tick in ticks" :key="tick" :style="{ '--timeline-offset': tick }">{{ label(tick) }}</span>
    <i class="film-ruler-handle" :style="{ '--timeline-offset': position }" aria-hidden="true"></i>
  </div>
</template>
