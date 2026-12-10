<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useDialogFocus } from '@/composables/useDialogFocus.js'
const props = defineProps({
  src: { type: String, default: '' },
  title: { type: String, default: '图片预览' },
  meta: { type: String, default: '' },
})

const emit = defineEmits(['close'])
const dialog = ref(null)
const contextMenu = ref(null)
const busyAction = ref('')
const statusMessage = ref('')
let statusTimer = 0
const dialogKeydown = useDialogFocus(dialog, {
  close: () => {
    if (contextMenu.value) {
      contextMenu.value = null
      return
    }
    emit('close')
  },
})

function setStatus(message) {
  window.clearTimeout(statusTimer)
  statusMessage.value = message
  if (message) {
    statusTimer = window.setTimeout(() => { statusMessage.value = '' }, 2200)
  }
}

function closeContextMenu() {
  contextMenu.value = null
}

function openContextMenu(event) {
  if (!props.src) return
  const menuWidth = 152
  const menuHeight = 88
  const margin = 12
  contextMenu.value = {
    left: Math.max(margin, Math.min(event.clientX, window.innerWidth - menuWidth - margin)),
    top: Math.max(margin, Math.min(event.clientY, window.innerHeight - menuHeight - margin)),
  }
}

function imageExtension(blob, source) {
  const byType = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[blob?.type]
  if (byType) return byType
  const matched = String(source || '').split('?')[0].match(/\.(png|jpe?g|webp|gif)$/i)
  return matched ? matched[1].toLowerCase().replace('jpeg', 'jpg') : 'png'
}

function downloadFileName(blob) {
  const base = String(props.title || '图片').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 80) || '图片'
  return `${base}.${imageExtension(blob, props.src)}`
}

async function fetchImageBlob() {
  const response = await fetch(props.src)
  if (!response.ok) throw new Error('无法读取图片')
  return response.blob()
}

async function toPngBlob(blob) {
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法转换图片格式')
    context.drawImage(bitmap, 0, 0)
    return await new Promise((resolve, reject) => {
      canvas.toBlob((result) => (result ? resolve(result) : reject(new Error('无法导出 PNG 图片'))), 'image/png')
    })
  } finally {
    bitmap.close()
  }
}

async function copyImage() {
  if (!props.src || busyAction.value) return
  closeContextMenu()
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    setStatus('当前环境不支持复制图片')
    return
  }
  busyAction.value = 'copy'
  try {
    const pngBlob = await toPngBlob(await fetchImageBlob())
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
    setStatus('已复制图片')
  } catch {
    setStatus('复制图片失败')
  } finally {
    busyAction.value = ''
  }
}

async function downloadImage() {
  if (!props.src || busyAction.value) return
  closeContextMenu()
  busyAction.value = 'download'
  try {
    const blob = await fetchImageBlob()
    const objectUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = downloadFileName(blob)
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    setStatus('已下载图片')
  } catch {
    const link = document.createElement('a')
    link.href = props.src
    link.download = downloadFileName(null)
    link.target = '_blank'
    link.rel = 'noopener'
    link.click()
    setStatus('已开始下载')
  } finally {
    busyAction.value = ''
  }
}

function handleWindowKeydown(event) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  event.preventDefault()
  event.stopPropagation()
  if (contextMenu.value) {
    closeContextMenu()
    return
  }
  emit('close')
}

watch(() => props.src, () => {
  closeContextMenu()
  setStatus('')
})

onMounted(() => {
  window.addEventListener('keydown', handleWindowKeydown, true)
  window.addEventListener('pointerdown', closeContextMenu)
  window.addEventListener('resize', closeContextMenu)
  window.addEventListener('blur', closeContextMenu)
})
onBeforeUnmount(() => {
  window.clearTimeout(statusTimer)
  window.removeEventListener('keydown', handleWindowKeydown, true)
  window.removeEventListener('pointerdown', closeContextMenu)
  window.removeEventListener('resize', closeContextMenu)
  window.removeEventListener('blur', closeContextMenu)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="src" class="image-preview-layer" @wheel.prevent="closeContextMenu">
      <div class="image-preview-backdrop" aria-hidden="true" @click="emit('close')"></div>
      <section ref="dialog" class="image-preview-dialog" tabindex="-1" @keydown="dialogKeydown" role="dialog" aria-modal="true" aria-labelledby="image-preview-title">
        <header>
          <div>
            <strong id="image-preview-title">{{ title }}</strong>
            <span v-if="meta">{{ meta }}</span>
            <span v-if="statusMessage" class="image-preview-status" role="status">{{ statusMessage }}</span>
            <slot name="status" />
          </div>
          <div class="image-preview-actions">
            <slot name="actions" />
            <button class="image-preview-action" type="button" :disabled="Boolean(busyAction)" title="复制图片" aria-label="复制图片" @click="copyImage"><WorkbenchIcon name="copy" /><span>复制</span></button>
            <button class="image-preview-action" type="button" :disabled="Boolean(busyAction)" title="下载图片" aria-label="下载图片" @click="downloadImage"><WorkbenchIcon name="download" /><span>下载</span></button>
            <button class="image-preview-close" type="button" aria-label="关闭大图预览" @click="emit('close')"><StoryCloseIcon /></button>
          </div>
        </header>
        <div class="image-preview-canvas" @contextmenu.prevent="openContextMenu">
          <img :src="src" :alt="title" @contextmenu.prevent.stop="openContextMenu" />
        </div>
        <div v-if="contextMenu" class="image-preview-context-menu" role="menu" aria-label="图片操作"
          :style="{ left: `${contextMenu.left}px`, top: `${contextMenu.top}px` }" @pointerdown.stop @click.stop>
          <button type="button" role="menuitem" :disabled="Boolean(busyAction)" @click="copyImage"><WorkbenchIcon name="copy" /><span>复制图片</span></button>
          <button type="button" role="menuitem" :disabled="Boolean(busyAction)" @click="downloadImage"><WorkbenchIcon name="download" /><span>下载图片</span></button>
        </div>
      </section>
    </div>
  </Teleport>
</template>
