<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useDialogFocus } from '@/composables/useDialogFocus.js'
defineProps({
  src: { type: String, default: '' },
  title: { type: String, default: '图片预览' },
  meta: { type: String, default: '' },
})

const emit = defineEmits(['close'])
const dialog = ref(null)
const dialogKeydown = useDialogFocus(dialog, { close: () => emit('close') })

function handleWindowKeydown(event) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}

onMounted(() => window.addEventListener('keydown', handleWindowKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', handleWindowKeydown, true))
</script>

<template>
  <Teleport to="body">
    <div v-if="src" class="image-preview-layer" @wheel.prevent>
      <div class="image-preview-backdrop" aria-hidden="true" @click="emit('close')"></div>
      <section ref="dialog" class="image-preview-dialog" tabindex="-1" @keydown="dialogKeydown" role="dialog" aria-modal="true" aria-labelledby="image-preview-title">
        <header>
          <div><strong id="image-preview-title">{{ title }}</strong><span v-if="meta">{{ meta }}</span></div>
          <button type="button" aria-label="关闭大图预览" @click="emit('close')"><StoryCloseIcon /></button>
        </header>
        <div class="image-preview-canvas"><img :src="src" :alt="title" /></div>
      </section>
    </div>
  </Teleport>
</template>
