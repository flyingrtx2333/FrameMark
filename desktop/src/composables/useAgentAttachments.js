import { nextTick } from 'vue'
import { storyApi } from '@/api/story.js'
import {
  addCreativeAgentAttachment, draggedFilmstripPreview, filmstripReferenceMime,
} from '@/composables/creativeAgent.js'

// Reference-image attachments for the creative agent composer: uploads, drag/drop,
// clipboard paste, local file picker and library picker share one 4-image budget.
export function useAgentAttachments({
  attachments, projectDrafts, selectionScope, activeProjectId, uploading, error,
  addMenuOpen, libraryPickerOpen, fileInput, composer,
}) {
function removeAttachment(id) {
  attachments.value = attachments.value.filter(item => item.id !== id)
}

async function upload(filesOrPreviews) {
  const list = Array.isArray(filesOrPreviews) ? filesOrPreviews.filter(Boolean) : (filesOrPreviews ? [filesOrPreviews] : [])
  if (!list.length || uploading.value) return
  if (attachments.value.length >= 4) {
    error.value = '单轮最多添加 4 张参考图'
    return
  }
  uploading.value = true
  const scope = selectionScope.value
  error.value = ''
  try {
    for (const fileOrPreview of list) {
      if (attachments.value.length >= 4) {
        error.value = '单轮最多添加 4 张参考图'
        break
      }
      const file = typeof fileOrPreview === 'function' ? await fileOrPreview() : fileOrPreview
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
        throw new Error('请选择 10 MB 以内的 PNG、JPG 或 WebP 图片')
      }
      const media = await storyApi.uploadMedia(file, 'creative_agent_reference', scope || undefined)
      const attachment = { id: media.id, url: media.url, label: file.name }
      if (scope === activeProjectId.value) addCreativeAgentAttachment(attachment)
      else {
        const draft = projectDrafts.get(scope) || { text: '', attachments: [] }
        projectDrafts.set(scope, { ...draft, attachments: [...draft.attachments, attachment].slice(0, 4) })
      }
    }
  } catch (reason) { if (scope === activeProjectId.value) error.value = reason.message }
  finally { uploading.value = false }
}

function allowReferenceDrop(event) {
  const transfer = event.dataTransfer
  if (!transfer?.types.some(type => type === 'Files' || type === filmstripReferenceMime)) return
  event.preventDefault()
  transfer.dropEffect = uploading.value ? 'none' : 'copy'
}

async function encodePreviewFrame(canvas) {
  if (!canvas?.width || !canvas.height) return null
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset + 3] > 0 && Math.max(data[offset], data[offset + 1], data[offset + 2]) > 8) {
      return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92))
    }
  }
  return null
}

function dropReference(event) {
  const transfer = event.dataTransfer
  const preview = draggedFilmstripPreview.value
  if (!preview || transfer?.getData(filmstripReferenceMime) !== preview.id) {
    void upload([...(transfer?.files || [])])
    return
  }
  void upload(async () => {
    // A video frame event can leave the canvas black even when the stored thumbnail is usable.
    let image = await encodePreviewFrame(preview.canvas)
    if (!image) {
      if (!preview.url) throw new Error('无法读取镜头预览图')
      const response = await fetch(preview.url)
      if (!response.ok) throw new Error('无法读取镜头预览图')
      image = await response.blob()
    }
    const extension = image.type === 'image/jpeg' ? 'jpg' : image.type.split('/')[1]
    return new File([image], `${preview.label}.${extension}`, { type: image.type })
  })
}

function openLocalUpload() {
  addMenuOpen.value = false
  fileInput.value?.click()
}

function openLibraryPicker() {
  addMenuOpen.value = false
  libraryPickerOpen.value = true
}

function selectLibraryReference(item) {
  const mediaId = item?.media_id || item?.id
  if (!mediaId || !item?.url) {
    error.value = '该图片没有可用的本地文件'
    return
  }
  if (!addCreativeAgentAttachment({ id: mediaId, url: item.url, label: item.title || '资料库图片' })) {
    error.value = '单轮最多添加 4 张参考图'
    return
  }
  libraryPickerOpen.value = false
  void nextTick(() => composer.value?.focus())
}

function chooseFile(event) {
  void upload([...(event.target.files || [])])
  event.target.value = ''
}

function paste(event) {
  const text = event.clipboardData?.getData('text/plain')
  const file = event.clipboardData?.files[0]
  if (file && !text) { event.preventDefault(); void upload(file) }
}

  return {
    removeAttachment, upload, allowReferenceDrop, dropReference, openLocalUpload,
    openLibraryPicker, selectLibraryReference, chooseFile, paste,
  }
}
