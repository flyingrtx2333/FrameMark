<script setup>
import WorkbenchIcon from './WorkbenchIcon.vue'
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
const props = defineProps({ title: { type: String, default: '' }, kind: { type: String, default: 'dialog' }, busy: Boolean, width: { type: String, default: '' } })
const emit = defineEmits(['close'])
const root = ref(null)
const previousFocus = document.activeElement
function keydown(event) {
  if (event.key === 'Escape') {
    event.stopPropagation()
    if (!props.busy) emit('close')
    return
  }
  if (event.key !== 'Tab') return
  const elements = [...root.value.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[contenteditable="true"],[tabindex="0"]')].filter(element => element.getClientRects().length)
  if (!elements.length) { event.preventDefault(); root.value.focus(); return }
  if (event.shiftKey && (document.activeElement === elements[0] || document.activeElement === root.value)) { event.preventDefault(); elements.at(-1).focus() }
  else if (!event.shiftKey && document.activeElement === elements.at(-1)) { event.preventDefault(); elements[0].focus() }
}
function handleWindowKeydown(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || props.busy || !root.value) return
  const panels = [...document.querySelectorAll('.wb-overlay-panel, .image-preview-dialog')]
  if (panels.at(-1) !== root.value) return
  if (event.target instanceof Element && root.value.contains(event.target) && event.target.closest('.story-select.open')) return
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}
onMounted(async () => {
  window.addEventListener('keydown', handleWindowKeydown, true)
  await nextTick()
  ;(root.value?.querySelector('[autofocus]') || root.value)?.focus()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWindowKeydown, true)
  previousFocus?.isConnected && previousFocus.focus()
})
</script>
<template>
  <Teleport to="body"><div class="wb-overlay" :class="`wb-overlay--${kind}`" @pointerdown.self="!busy && $emit('close')"><section ref="root" class="wb-overlay-panel" :style="width ? { width } : undefined" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" @keydown="keydown"><header v-if="title" class="wb-overlay-heading"><h2>{{ title }}</h2><slot name="heading" /><button type="button" :disabled="busy" :aria-label="`关闭${title}`" @click="$emit('close')"><WorkbenchIcon name="close" /></button></header><slot /><footer v-if="$slots.footer" class="wb-overlay-footer"><slot name="footer" /></footer></section></div></Teleport>
</template>
