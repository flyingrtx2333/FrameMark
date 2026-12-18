<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'
import { defaultFilmFps, filmFrameRates, filmResolutions, filmTargetEdge } from '../../desktop/film-target.mjs'

defineProps({
  editable: Boolean,
  trimming: Boolean,
  zoom: Number,
  zoomDisabled: Boolean,
  boxMode: Boolean,
  snapping: Boolean,
  subtitleFollowSpeed: Boolean,
  film: Object,
  position: Number,
  duration: Number,
})
const emit = defineEmits(['toggle-box', 'toggle-snap', 'zoom', 'fit-zoom', 'reset-zoom', 'add-marker', 'add-track', 'add-location', 'toggle-subtitle-follow', 'target'])
const root = ref(null)
const menuOpen = ref(false)
function onPointerDown(event) {
  if (menuOpen.value && !root.value?.contains(event.target)) menuOpen.value = false
}
function pick(action, ...args) {
  menuOpen.value = false
  emit(action, ...args)
}
function clock(value) {
  const tenths = Math.round(Math.max(0, Number(value) || 0) * 10)
  return `${String(Math.floor(tenths / 600)).padStart(2, '0')}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`
}
onMounted(() => document.addEventListener('pointerdown', onPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onPointerDown))
</script>

<template>
  <div ref="root" class="film-timeline-tools">
    <button type="button" :aria-pressed="boxMode" @click="$emit('toggle-box')">框选</button>
    <button type="button" :aria-pressed="snapping" title="吸附，按住 Alt 临时关闭" @click="$emit('toggle-snap')">吸附</button>
    <label>缩放
      <input :value="zoom" :disabled="zoomDisabled" type="range" min="50" max="400" step="10" aria-label="时间轴缩放"
        @input="$emit('zoom', $event.target.valueAsNumber)" />
      <output>{{ zoom }}%</output>
    </label>
    <button type="button" :disabled="zoomDisabled" title="缩放到完整显示" @click="$emit('fit-zoom')">适应</button>
    <button type="button" :disabled="zoomDisabled" title="恢复 100% 缩放" @click="$emit('reset-zoom')">100%</button>
    <div class="wb-menu-wrap film-timeline-more" @keydown.esc.stop="menuOpen = false">
      <button type="button" aria-haspopup="menu" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen"><WorkbenchIcon name="more" /><span>更多</span></button>
      <div v-if="menuOpen" class="wb-menu film-timeline-more-menu" role="menu" aria-label="更多时间轴操作">
        <button type="button" role="menuitem" :disabled="!editable || trimming" @click="pick('add-marker')">添加标记</button>
        <button type="button" role="menuitem" :disabled="!editable || trimming" @click="pick('add-track', 'audio')">添加音轨</button>
        <button type="button" role="menuitem" :disabled="!editable || trimming" @click="pick('add-track', 'subtitle')">添加字幕轨</button>
        <button type="button" role="menuitem" :disabled="!editable || trimming" @click="pick('add-location')">场景题字</button>
        <div class="wb-menu-divider" role="separator"></div>
        <button type="button" role="menuitemcheckbox" :aria-checked="subtitleFollowSpeed" :disabled="!editable || trimming" @click="pick('toggle-subtitle-follow')">字幕跟随变速</button>
      </div>
    </div>
    <span class="film-timeline-clock" :title="`当前位置 ${clock(position)} · 总时长 ${clock(duration)}`"><strong>{{ clock(position) }}</strong><em>/ {{ clock(duration) }}</em></span>
    <div class="film-target" role="group" aria-label="短片目标">
      目标
      <select aria-label="目标分辨率" :value="filmTargetEdge(film?.targetShortEdge)" :disabled="!editable || trimming" @change="$emit('target', 'targetShortEdge', $event)">
        <option v-for="(label, edge) in filmResolutions" :key="edge" :value="edge">{{ label }}</option>
      </select>
      <select aria-label="目标帧率" :value="film?.fps ?? defaultFilmFps" :disabled="!editable || trimming" @change="$emit('target', 'fps', $event)">
        <option v-for="rate in filmFrameRates" :key="rate" :value="rate">{{ rate }} fps</option>
      </select>
    </div>
  </div>
</template>
