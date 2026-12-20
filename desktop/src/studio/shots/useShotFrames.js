// @ts-check
/** @import * as T from '@/studio/ports' */
import { hasShotImageMention, normalizeShotImageMention, removeShotImageMention, shotImageMentionNameFor } from '../../../desktop/shot-image-mention.mjs'
import { clearPromptFrameRoleForKey } from '@/composables/studio/useContinuityFrameModal.js'
import { computed, ref } from 'vue'
import { storyApi } from '@/api/story.js'
import { mergeShotFrameReference } from './restoreShotDrafts.js'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'catalog' | 'assets' | 'pickers' | 'inputs' | 'shots'>} deps */
export function useShotFrames({ session, drafts, catalog, assets, pickers, inputs, shots }) {
  const { shotImageTask, bindingSceneId, availableScenes, scenePicker } = catalog
  const { currentShot, error, notice, wb, segments, episode } = session
  const { currentShotImages, shotImageTab, selectedShotImageNumber, selectedShotImage, shotImageBusy,
    savingShotImageReference, shotImages, shotImageKey } = pickers
  const { segmentSettings, segmentDrafts, usesCloudVideo, modelForSegment, supportsFrameInputs,
    onCurrentFrameChange } = drafts
  const { openFrameConfirmation } = shots
  const { videoReferenceCount } = inputs
  const { closeScenePicker, applyScenePickerSelection } = assets

  const currentShotImageTask = computed(() => shotImageTask.value?.segmentId === currentShot.value?.id ? shotImageTask.value : null)
  const pendingAddedShotImage = computed(() => {
    const task = currentShotImageTask.value
    return task?.operation === 'generate' && !currentShotImages.value.some(image => image.number === task.number) ? task : null
  })
  /** @param {number} number */
  function isWashingShotImage(number) {
    return currentShotImageTask.value?.operation === 'wash' && currentShotImageTask.value.number === number
  }

  /** @param {T.Shot} segment @param {T.ShotImageRef} image */
  async function washWorkbenchShotImage(segment, image, skipConfirm = false) {
    if (!segment || !image?.url || shotImageTask.value) return
    const execute = async () => {
      shotImageTask.value = { segmentId: segment.id, number: image.number, operation: 'wash' }
      error.value = ''
      notice.value = `正在后台对镜头 ${wb.shotLabel(segment)} 的分镜图 ${image.number} 进行高清洗图…`
      try {
        const { media } = await storyApi.washShotFrame(segment.id, image.url)
        if (!media?.id) throw new Error('洗图未返回有效图片')
        const target = shotImageTarget(segment, 'frame')
        const settings = segmentSettings.value[segment.id]
        /** @type {import('../../../shared/types/workbench').FrameEdit} */
        const payload = image.number === 1
          ? { kind: 'frame', mediaId: media.id, useCurrentFrame: Boolean(settings?.useCurrentFrame ?? true) }
          : { kind: 'frame', mediaId: media.id, replaceImageId: image.media_id }
        const updated = await storyApi.bindWorkbenchImage(target.episodeId, target.segmentId, payload)
        const current = segments.value.find(item => item.id === segment.id)
        if (current) applyWorkbenchShotFrameUpdate(current, updated)
        if (currentShot.value?.id === segment.id) {
          shotImageTab.value = 'frame'
          selectedShotImageNumber.value = image.number
        }
        notice.value = `已完成镜头 ${wb.shotLabel(segment)} 分镜图 ${image.number} 高清洗图`
        window.dispatchEvent(new Event('story:frame-library-updated'))
      } catch (requestError) {
        error.value = requestError.message || '洗图失败'
      } finally {
        shotImageTask.value = null
      }
    }
    if (skipConfirm) {
      void execute()
      return
    }
    wb.ask('高清洗图', `对镜头 ${wb.shotLabel(segment)} 的分镜图 ${image.number} 进行高清重绘并替换原图？将在后台处理。`, () => { void execute() })
  }

  function createWorkbenchShotImage() {
    if (!currentShot.value) return
    if (shotImageTab.value === 'frame') {
      if (selectedShotImage.value?.url) washWorkbenchShotImage(currentShot.value, selectedShotImage.value)
      else openFrameConfirmation(currentShot.value)
    } else {
      wb.openBatch(shotImageTab.value)
      wb.selected = [currentShot.value.id]
    }
  }

  /** @param {T.Shot} segment @param {number} number @param {T.PasteImages['insert']} [insert] */
  function addPromptImageMention(segment, number, insert) {
    const draft = segmentDrafts.value[segment.id]
    if (!draft) return
    const text = number === 1 ? normalizeShotImageMention(draft.videoPrompt, wb.shotLabel(segment)) : draft.videoPrompt
    if (hasShotImageMention(text, number)) draft.videoPrompt = text
    else if (currentShot.value?.id !== segment.id || !insert?.(number, text)) {
      draft.videoPrompt = [`@${shotImageMentionNameFor(number)}`, text].filter(Boolean).join('\n')
    }
  }

  /** @param {T.Shot} segment @param {boolean} enabled @param {number} number @param {T.PasteImages['insert']} [insert] */
  async function setExtraShotImageReference(segment, enabled, number, insert) {
    const settings = segmentSettings.value[segment.id]
    const image = segment.shot_images?.find(item => item.number === number)
    if (!settings || !image || shotImageBusy.value || savingShotImageReference.value) return
    error.value = ''
    if (enabled && !(usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3')) {
      error.value = '请选用支持多图参考的视频模型'
      return
    }
    const emptyFirstFrame = settings.continuityMode === 'STRICT_FIRST_FRAME'
      && supportsFrameInputs(settings) && !settings.firstFrameUrl
    const frameChanges = emptyFirstFrame ? {
      continuityMode: 'REFERENCE', firstFrameKey: '', firstFrameUrl: '', lastFrameKey: '', lastFrameUrl: '',
    } : {}
    if (enabled && settings.continuityMode === 'STRICT_FIRST_FRAME' && !emptyFirstFrame) {
      error.value = '请先取消首帧设置，再引用分镜图'
      return
    }
    const ids = new Set((segment.shot_images || []).filter(item =>
      settings.shotImageReferenceIds?.includes(item.media_id)).map(item => item.media_id))
    if (enabled) ids.add(image.media_id)
    else ids.delete(image.media_id)
    const shotImageReferenceIds = [...ids]
    if (enabled && videoReferenceCount(segment, { ...settings, ...frameChanges, shotImageReferenceIds }) > 9) {
      error.value = '参考图已满 9 张'
      return
    }
    savingShotImageReference.value = segment.id
    try {
      const updated = await storyApi.updateSegmentVideoSettings(segment.id, { ...frameChanges, shotImageReferenceIds })
      Object.assign(settings, frameChanges)
      segment.video_settings_json = updated.video_settings_json
      segment.video_prompt = updated.video_prompt
      settings.shotImageReferenceIds = updated.video_settings_json?.shot_image_reference_ids
        ?? updated.video_settings_json?.shotImageReferenceIds ?? shotImageReferenceIds
      const draft = segmentDrafts.value[segment.id]
      if (draft && !enabled) draft.videoPrompt = removeShotImageMention(draft.videoPrompt, number)
      if (enabled) addPromptImageMention(segment, number, insert)
      notice.value = enabled ? `已引用分镜图 ${number}` : `已取消引用分镜图 ${number}`
    } catch (reason) {
      error.value = reason.message || '保存分镜图引用失败'
    } finally {
      savingShotImageReference.value = ''
    }
  }

  /** @param {T.Shot} segment @param {boolean} enabled @param {T.PasteImages['insert']} [insert] */
  async function setShotImageReference(segment, enabled, number = 1, insert) {
    if (number !== 1) return setExtraShotImageReference(segment, enabled, number, insert)
    const settings = segmentSettings.value[segment.id]
    if (!settings || !segment.frame_url || shotImageBusy.value || savingShotImageReference.value) return
    error.value = ''
    if (enabled && supportsFrameInputs(settings) && settings.continuityMode === 'STRICT_FIRST_FRAME' && settings.firstFrameUrl) {
      if (settings.firstFrameKey !== 'current' && settings.lastFrameKey !== 'current') {
        error.value = '请先取消当前首尾帧设置，再引用分镜图'
      }
      return
    }
    const next = {...settings, useCurrentFrame:enabled}
    mergeShotFrameReference(segment, next)
    if (enabled) onCurrentFrameChange(segment.id, next)
    else clearPromptFrameRoleForKey(next, 'current')
    const changes = Object.fromEntries(Object.entries(next).filter(([key,value])=>settings[key] !== value))
    // An explicit empty override prevents the same image returning from video history on reload.
    if (!enabled && !settings.useCustomReference) {
      const customUrl = segment.video_settings_json?.custom_reference_url
        ?? segment.video?.reference_assets_json?.find(item => item.purpose === 'custom_reference')?.url
      if (customUrl === segment.frame_url) Object.assign(changes, { customReferenceAssetId: '', customReferenceUrl: '' })
    }
    if (enabled && !settings.useCurrentFrame && videoReferenceCount(segment, next) > 9) {
      error.value = '参考图已满 9 张'
      return
    }
    savingShotImageReference.value = segment.id
    try {
      if (Object.keys(changes).length) {
        const updated = await storyApi.updateSegmentVideoSettings(segment.id, changes)
        const current = segments.value.find(item=>item.id===segment.id)
        if (current) Object.assign(current, updated)
        Object.assign(segmentSettings.value[segment.id] || settings, changes)
      }
      const draft = segmentDrafts.value[segment.id]
      if (enabled) addPromptImageMention(segment, number, insert)
      else if (draft) draft.videoPrompt = removeShotImageMention(draft.videoPrompt)
      notice.value = enabled ? '已引用分镜图' : '已取消引用分镜图'
    } catch (requestError) {
      error.value = requestError.message || '分镜图引用设置保存失败'
    } finally {
      savingShotImageReference.value = ''
    }
  }

  const shotImageUpload = ref(null)
  /** @type {ReturnType<typeof shotImageTarget>} */
  let shotImageUploadTarget = null
  const shotFramePicker = ref(null)
  const selectingLibraryFrame = ref(false)
  const imagePickerBusy = computed(() => Boolean(bindingSceneId.value || selectingLibraryFrame.value))
  const selectedLibrarySceneUrl = computed(() =>
    availableScenes.value.find(scene => scene.id === scenePicker.value?.versionId)?.reference_url || '')

  function closeImagePicker() {
    if (imagePickerBusy.value) return
    closeScenePicker()
    shotFramePicker.value = null
  }

  /** @param {{id:string, media_id:string, url?:string, category?:string}} item */
  function selectLibraryImage(item) {
    if (scenePicker.value) {
      return item.category === 'scene' ? applyScenePickerSelection(item.id) : applyScenePickerSelection('', item.media_id)
    }
    return selectShotFrameFromLibrary(item)
  }

  /** @param {T.Shot} segment @param {'frame'|'position'|'storyboard'} kind */
  function shotImageTarget(segment, kind) {
    return { segmentId: segment.id, episodeId: segment.episode_id, projectId: segment.project_id, kind, expectedUrl: segment.frame_url || '' }
  }
  /** @param {T.Shot} segment */
  function openShotFrameLibrary(segment) {
    shotFramePicker.value = { ...shotImageTarget(segment, 'frame'), error: '' }
  }
  /** @param {{id:string, media_id:string, url?:string, category?:string}} item */
  async function selectShotFrameFromLibrary(item) {
    const target = shotFramePicker.value
    if (!target || selectingLibraryFrame.value) return
    const segment = segments.value.find(shot => shot.id === target.segmentId)
    const existing = shotImages(segment).find(image => image.url === item.url)
    if (existing) {
      if (currentShot.value?.id === target.segmentId) selectedShotImageNumber.value = existing.number
      shotFramePicker.value = null
      return
    }
    selectingLibraryFrame.value = true
    target.error = ''
    try {
      await saveWorkbenchShotFrame(target, item.media_id)
      shotFramePicker.value = null
    } catch (reason) { target.error = reason.message }
    finally { selectingLibraryFrame.value = false }
  }
  /** @param {T.Shot} segment @param {'frame'|'position'|'storyboard'} kind */
  function chooseWorkbenchShotImage(segment, kind) {
    shotImageUploadTarget = shotImageTarget(segment, kind)
    shotImageUpload.value.click()
  }
  /** @param {T.InputEvent} event */
  async function uploadWorkbenchShotImage(event) {
    const file = event.target.files[0], target = shotImageUploadTarget
    event.target.value = ''
    shotImageUploadTarget = null
    if (!file || !target) return
    await wb.guard(async () => {
      const media = await storyApi.uploadMedia(file, 'segment_custom_reference', target.projectId)
      if (target.kind === 'frame') {
        await saveWorkbenchShotFrame(target, media.id)
      } else {
        await storyApi.bindWorkbenchImage(target.episodeId, target.segmentId, { kind: target.kind, mediaId: media.id })
        if (episode.value?.id === target.episodeId) {
          await wb.loadDocument()
          notice.value = '镜头图片已保存'
        }
      }
    })
  }
  /** @param {T.Shot} segment */
  function deleteWorkbenchShotFrame(segment) {
    const target = shotImageTarget(segment, 'frame')
    const image = selectedShotImage.value
    if (!image) return
    wb.ask('删除分镜图', `从镜头 ${wb.shotLabel(segment)} 中移除分镜图 ${image.number}？`, () => saveWorkbenchShotFrame(target, null, image), true)
  }
  /** @param {T.Shot} segment @param {T.Shot} updated @param {T.ShotImageRef} [removedImage] */
  function applyWorkbenchShotFrameUpdate(segment, updated, removedImage = null) {
    segment.shot_images = updated.shot_images
    segment.frame_url = updated.frame_url
    segment.frame_review_status = updated.frame_review_status
    segment.provider_metadata_json = updated.provider_metadata_json
    segment.video_settings_json = updated.video_settings_json
    segment.video_prompt = updated.video_prompt
    const settings = segmentSettings.value[segment.id]
    if (!settings) return
    const saved = updated.video_settings_json || {}
    settings.useCurrentFrame = Boolean(saved.use_current_frame ?? saved.useCurrentFrame
      ?? (updated.frame_url && settings.useCurrentFrame))
    mergeShotFrameReference(segment, settings)
    settings.shotImageReferenceIds = saved.shot_image_reference_ids ?? saved.shotImageReferenceIds ?? []
    if (removedImage) clearPromptFrameRoleForKey(settings, shotImageKey(removedImage))
    if (!updated.frame_url) clearPromptFrameRoleForKey(settings, 'current')
    for (const role of ['first', 'last']) {
      const image = shotImages(segment).find(item => shotImageKey(item) === settings[`${role}FrameKey`])
      if (image) settings[`${role}FrameUrl`] = image.url
    }
  }

  /**
   * @param {{episodeId:string,segmentId:string,expectedUrl?:string}} target
   * @param {string} [mediaId]
   * @param {T.ShotImageRef} [removedImage]
   */
  async function saveWorkbenchShotFrame({ episodeId, segmentId, expectedUrl }, mediaId, removedImage = null, mediaUrl = '') {
    const settings = segmentSettings.value[segmentId]
    /** @type {Omit<import('../../../shared/types/workbench').FrameEdit,'kind'>} */
    const changes = removedImage?.number === 1 ? { mediaId: null, expectedUrl }
      : removedImage ? { removeImageId: removedImage.media_id }
      : { ...(mediaId ? { mediaId } : { mediaUrl }), append: true, useCurrentFrame: Boolean(settings?.useCurrentFrame) }
    const updated = await storyApi.bindWorkbenchImage(episodeId, segmentId, { kind: 'frame', ...changes })
    const segment = segments.value.find(item => item.id === segmentId)
    if (!segment) return
    applyWorkbenchShotFrameUpdate(segment, updated, removedImage)
    const draft = segmentDrafts.value[segmentId]
    if (removedImage && draft) draft.videoPrompt = removeShotImageMention(draft.videoPrompt, removedImage.number)
    if (!removedImage && currentShot.value?.id === segmentId) {
      selectedShotImageNumber.value = segment.shot_images?.find(image => (mediaId ? image.media_id === mediaId : image.url === mediaUrl))?.number ?? 1
    }
    notice.value = mediaId || mediaUrl ? '分镜图已添加' : '分镜图已移除'
  }

  return {
    setShotImageReference, shotFramePicker, closeImagePicker, shotImageTarget, saveWorkbenchShotFrame,
    washWorkbenchShotImage, chooseWorkbenchShotImage, openShotFrameLibrary,
    createWorkbenchShotImage, deleteWorkbenchShotFrame, currentShotImageTask, isWashingShotImage,
    pendingAddedShotImage, uploadWorkbenchShotImage, imagePickerBusy, selectedLibrarySceneUrl,
    selectLibraryImage, shotImageUpload,
  }
}
