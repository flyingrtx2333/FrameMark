// @ts-check
/** @import * as T from '@/studio/ports' */
import { promptImages, promptImageFile } from '@/studio/shots/promptImages.js'
import { storyApi } from '@/api/story.js'
import { nextShotImageNumber, shotImageMentionNameFor } from '../../../desktop/shot-image-mention.mjs'

/** @type {Record<string, string>} */
const referenceExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

/** @param {File} file */
export function referenceImageError(file) {
  if (!Object.hasOwn(referenceExtensions, file.type)) return '请选择 JPEG、PNG 或 WebP 图片'
  if (!file.size || file.size > 10 * 1024 * 1024) return '图片不能为空或超过 10MB'
  return ''
}

/** @param {T.CustomReferenceUploaderDeps} deps */
export function useCustomReferenceUploader({ session, drafts, pickers, inputs, frames }) {
  const { episode, project, segments, imagePreview, error, notice, wb } = session
  const { segmentSettings, savingSegmentId, supportsFrameInputs, usesCloudVideo, modelForSegment } = drafts
  const { customReferenceUploader, customReferenceFileInput, customReferenceDragSegmentId,
    pastingPromptImages, savingShotImageReference, shotImageBusy, shotImages } = pickers
  const { videoReferenceCount } = inputs
  const { shotImageTarget, saveWorkbenchShotFrame, setShotImageReference } = frames
  /** @param {T.Shot} segment */
  function openCustomReferenceUploader(segment) {
    const settings = segmentSettings.value[segment.id]
    customReferenceUploader.value = {
      segment,
      files: [],
      previewUrl: settings?.customReferenceUrl || '',
      uploading: false,
      dragging: false,
      error: '',
    }
  }

  function chooseCustomReferenceFile() {
    customReferenceFileInput.value?.click()
  }

  /**
   * @param {import('../../../shared/types/domain.d.ts').SegmentRecord} segment
   * @param {T.PasteImages} input
   */
  async function pastePromptImages(segment, { files, sources = [], insert }) {
    const items = [...files, ...sources]
    const settings = segmentSettings.value[segment.id]
    if (!settings || !items.length) return
    if (pastingPromptImages.value || savingShotImageReference.value || shotImageBusy.value || savingSegmentId.value === segment.id) {
      error.value = '正在处理分镜，请稍后再试'
      return
    }
    error.value = ''
    if (settings.continuityMode === 'STRICT_FIRST_FRAME' && (settings.firstFrameUrl || settings.usePreviousTail || !supportsFrameInputs(settings))) {
      error.value = '请先切换到参考素材模式'
      return
    }
    if ((nextShotImageNumber(segment) > 1 || items.length > 1 || settings.useCustomReference) && !usesCloudVideo(settings) && modelForSegment(segment.id)?.provider_key !== 'local-h3') {
      error.value = '请选用支持多图参考的视频模型'
      return
    }
    if (videoReferenceCount(segment) + items.length > 9) {
      error.value = '参考图最多 9 张'
      return
    }
    // A drop has no editor caret. Keep the prompt tokens in file order as well.
    const target = shotImageTarget(segment, 'frame')
    const place = insert ?? ((number, text) => {
      const draft = drafts.segmentDrafts.value[target.segmentId]
      if (!draft) return false
      draft.videoPrompt = [text, `@${shotImageMentionNameFor(number)}`].filter(Boolean).join('\n')
      return true
    })
    pastingPromptImages.value = segment.id
    notice.value = ''
    try {
      const images = []
      for (const item of items) {
        const imageFile = await promptImageFile(item)
        const invalid = referenceImageError(imageFile)
        if (invalid) throw new Error(invalid)
        images.push(imageFile)
      }
      for (const imageFile of images) {
        if (episode.value?.id !== target.episodeId) return
        // The media endpoint infers format from the filename. Clipboard images can be unnamed.
        const file = new File([imageFile], `clipboard.${referenceExtensions[imageFile.type]}`, { type: imageFile.type })
        const media = await storyApi.uploadMedia(file, 'segment_custom_reference', target.projectId)
        if (episode.value?.id !== target.episodeId) return
        await saveWorkbenchShotFrame(target, media.id)
        const shot = segments.value.find(item => item.id === target.segmentId)
        if (!shot) return
        const image = shotImages(shot).find(item => item.url === media.url)
        if (!image) throw new Error('未找到新增的分镜图')
        if (shotImageBusy.value || savingShotImageReference.value) throw new Error('分镜图已添加，请稍后手动引用')
        await setShotImageReference(shot, true, image.number, place)
        if (error.value) return
      }
    } catch (reason) {
      error.value = reason.message || '添加参考图失败'
    } finally {
      pastingPromptImages.value = ''
    }
  }

  /** @param {File[]} files */
  function selectFiles(files) {
    const uploader = customReferenceUploader.value
    if (!uploader || uploader.uploading || !files.length) return
    uploader.error = files.map(referenceImageError).find(Boolean) || ''
    uploader.files = []
    uploader.previewUrl = ''
    if (uploader.error) return
    uploader.files = files
    const [file] = files
    const reader = new FileReader()
    reader.addEventListener('load', () => {
      if (customReferenceUploader.value?.files[0] === file) {
        customReferenceUploader.value.previewUrl = String(reader.result || '')
      }
    })
    reader.readAsDataURL(file)
  }

  /** @param {T.InputEvent} event */
  function onCustomReferenceFileChange(event) {
    selectFiles(Array.from(event.target.files || []))
    event.target.value = ''
  }

  /** @param {DragEvent} event */
  function dropCustomReferenceInModal(event) {
    if (!customReferenceUploader.value) return
    customReferenceUploader.value.dragging = false
    selectFiles(Array.from(event.dataTransfer?.files || []))
  }

  /** @param {T.Shot} segment @param {DragEvent} event */
  function dropCustomReferenceOnShot(segment, event) {
    customReferenceDragSegmentId.value = ''
    if (event.dataTransfer) return pastePromptImages(segment, promptImages(event.dataTransfer))
  }

  async function uploadCustomReference() {
    const uploader = customReferenceUploader.value
    if (!uploader?.files.length || uploader.uploading) return
    uploader.uploading = true
    uploader.error = ''
    try {
      const settings = segmentSettings.value[uploader.segment.id]
      if (uploader.files.length > 1 || settings.customReferenceAssetId || settings.customReferenceUrl) {
        await pastePromptImages(uploader.segment, { files: uploader.files })
        if (error.value) uploader.error = error.value
        else customReferenceUploader.value = null
        return
      }
      const uploaded = await storyApi.uploadMedia(
        uploader.files[0],
        'segment_custom_reference',
        project.value.id,
      )
      const referenceSettings = {
        customReferenceAssetId: uploaded.id,
        customReferenceUrl: uploaded.url,
        useCustomReference: true,
        continuityMode: 'REFERENCE',
        useCurrentFrame: (supportsFrameInputs(settings) || modelForSegment(uploader.segment.id)?.provider_key === 'local-h3')
          && settings.useCurrentFrame,
        firstFrameKey: '',
        firstFrameUrl: '',
        lastFrameKey: '',
        lastFrameUrl: '',
      }
      await storyApi.updateSegmentVideoSettings(uploader.segment.id, referenceSettings)
      Object.assign(settings, referenceSettings)
      customReferenceUploader.value = null
      notice.value = `分镜 ${wb.shotLabel(uploader.segment)} 已上传并启用自定义参考图`
    } catch (requestError) {
      uploader.error = requestError.message
    } finally {
      uploader.uploading = false
    }
  }

  /** @param {T.Shot} segment */
  function openCustomReferencePreview(segment) {
    const url = segmentSettings.value[segment.id]?.customReferenceUrl
    if (!url) return
    imagePreview.value = {
      src: url,
      title: '自定义参考图',
      meta: `分镜 ${wb.shotLabel(segment)}`,
    }
  }

  return {
    openCustomReferenceUploader,
    chooseCustomReferenceFile,
    referenceImageError,
    pastePromptImages,
    onCustomReferenceFileChange,
    dropCustomReferenceInModal,
    dropCustomReferenceOnShot,
    uploadCustomReference,
    openCustomReferencePreview,
  }
}
