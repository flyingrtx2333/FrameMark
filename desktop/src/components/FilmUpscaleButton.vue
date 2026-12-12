<script setup>
import { ref, useId } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'

defineProps({ height: Number, targets: Array, progress: Object, disabled: Boolean })
defineEmits(['confirm'])
const root = ref(null)
const tooltip = ref(null)
const tooltipId = useId()

function show() {
  const popup = tooltip.value
  if (!popup) return
  const rect = root.value.getBoundingClientRect()
  popup.style.top = rect.bottom + 'px'
  popup.style.left = Math.max(8, Math.min(window.innerWidth - 300, rect.left)) + 'px'
  popup.style.maxHeight = Math.max(80, window.innerHeight - rect.bottom - 16) + 'px'
  popup.showPopover()
}
function hide() {
  tooltip.value?.hidePopover()
}
</script>

<template>
  <div ref="root" @mouseenter="show" @mouseleave="hide" @focusin="show" @focusout="hide" @keydown.esc="hide">
    <button type="button" :disabled="disabled" :aria-describedby="tooltipId" @click="hide(); $emit('confirm', height)">
      <WorkbenchIcon name="sparkles" />
      <span>{{ progress ? `超分中 ${progress.done}/${progress.total}` : `超到${height}P (${targets.length})` }}</span>
    </button>
    <div v-if="targets.length" :id="tooltipId" ref="tooltip" popover="manual" role="tooltip" class="film-upscale-hint">
      <div><strong>待超分镜头</strong><span>当前分辨率</span></div>
      <div v-for="item in targets" :key="item.id">
        <span>镜头 {{ item.label }}</span>
        <span><small v-if="item.size">{{ item.size.width }} × {{ item.size.height }}</small>{{ item.resolution }}</span>
      </div>
    </div>
  </div>
</template>
