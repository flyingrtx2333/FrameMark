// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { storyApi } from '@/api/story.js'
import { nextShotImageNumber } from '../../../desktop/shot-image-mention.mjs'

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
  /** @param {T.Shot} segment @param {File} [file] */
  function openCustomReferenceUploader(segment, file = null) {
    const settings = segmentSettings.value[segment.id]
    customReferenceUploader.value = {
      segment,
      file: null,
      previewUrl: settings?.customReferenceUrl || '',
      uploading: false,
      dragging: false,
      error: '',
    }
    if (file) setCustomReferenceFile(file)
  }

  function chooseCustomReferenceFile() {
    customReferenceFileInput.value?.click()
  }

  /**
   * @param {import('../../../shared/types/domain.d.ts').SegmentRecord} segment
   * @param {T.PasteImages} input
   */
  async function pastePromptImages(segment, { files, insert }) {
    const settings = segmentSettings.value[segment.id]
    if (!settings || !files.length) return
    if (pastingPromptImages.value || savingShotImageReference.value || shotImageBusy.value || savingSegmentId.value === segment.id) {
      error.value = '正在处理分镜，请稍后粘贴'
      return
    }
    error.value = files.map(referenceImageError).find(Boolean) || ''
    if (error.value) return
    if (settings.continuityMode === 'STRICT_FIRST_FRAME' && (settings.firstFrameUrl || settings.usePreviousTail || !supportsFrameInputs(settings))) {
      error.value = '请先切换到参考素材模式'
      return
    }
    if ((nextShotImageNumber(segment) > 1 || files.length > 1) && !usesCloudVideo(settings) && modelForSegment(segment.id)?.provider_key !== 'local-h3') {
      error.value = '请选用支持多图参考的视频模型'
      return
    }
    if (videoReferenceCount(segment) + files.length > 9) {
      error.value = '参考图最多 9 张'
      return
    }
    const target = shotImageTarget(segment, 'frame')
    pastingPromptImages.value = segment.id
    notice.value = ''
    try {
      for (const imageFile of files) {
        if (episode.value?.id !== target.episodeId) return
        // The media endpoint infers format from the filename. Clipboard images can be unnamed.
        const file = new File([imageFile], `clipboard.${referenceExtensions[imageFile.type]}`, { type: imageFile.type })
        const media = await storyApi.uploadMedia(file, 'segment_custom_reference', target.projectId)
        if (episode.value?.id !== target.episodeId) return
        await saveWorkbenchShotFrame(target, media.id)
        const shot = segments.value.find(item => item.id === target.segmentId)
        if (!shot) return
        const image = shotImages(shot).find(item => item.url === media.url)
        if (!image) throw new Error('未找到粘贴的分镜图')
        if (shotImageBusy.value || savingShotImageReference.value) throw new Error('分镜图已添加，请稍后手动引用')
        await setShotImageReference(shot, true, image.number, insert)
        if (error.value) return
      }
    } catch (reason) {
      error.value = reason.message || '粘贴图片失败'
    } finally {
      pastingPromptImages.value = ''
    }
  }

  /** @param {File} file */
  function setCustomReferenceFile(file) {
    const uploader = customReferenceUploader.value
    if (!uploader || !file) return
    uploader.error = referenceImageError(file)
    if (uploader.error) return
    uploader.file = file
    const reader = new FileReader()
    reader.addEventListener('load', () => {
      if (customReferenceUploader.value?.file === file) {
        customReferenceUploader.value.previewUrl = String(reader.result || '')
      }
    })
    reader.readAsDataURL(file)
  }

  /** @param {T.InputEvent} event */
  function onCustomReferenceFileChange(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) setCustomReferenceFile(file)
  }

  /** @param {DragEvent} event */
  function dropCustomReferenceInModal(event) {
    if (!customReferenceUploader.value) return
    customReferenceUploader.value.dragging = false
    const file = event.dataTransfer?.files?.[0]
    if (file) setCustomReferenceFile(file)
  }

  /** @param {T.Shot} segment @param {DragEvent} event */
  function dropCustomReferenceOnShot(segment, event) {
    customReferenceDragSegmentId.value = ''
    const file = event.dataTransfer?.files?.[0]
    openCustomReferenceUploader(segment, file || null)
  }

  async function uploadCustomReference() {
    const uploader = customReferenceUploader.value
    if (!uploader?.file || uploader.uploading) return
    uploader.uploading = true
    uploader.error = ''
    try {
      const uploaded = await storyApi.uploadMedia(
        uploader.file,
        'segment_custom_reference',
        project.value.id,
      )
      const settings = segmentSettings.value[uploader.segment.id]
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
    setCustomReferenceFile,
    onCustomReferenceFileChange,
    dropCustomReferenceInModal,
    dropCustomReferenceOnShot,
    uploadCustomReference,
    openCustomReferencePreview,
  }
}
