// @ts-check
/** @import * as T from '@/studio/ports' */
import { clearPromptFrameRoleForKey, clearPromptFrameRoles, promptFrameRoleSettings } from '@/composables/studio/useContinuityFrameModal.js'
import { storyApi } from '@/api/story.js'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'catalog' | 'pickers' | 'roles' | 'inputs' | 'references' | 'uploads'>} deps */
export function usePromptReferences({ session, drafts, catalog, pickers, roles, inputs, references, uploads }) {
  const { modelForSegment, segmentSettings, supportsFrameInputs, supportsVideoReference } = drafts
  const { jobRunning, notice, wb, error, imagePreview, segments } = session
  const { referenceActionMenuSegmentId, bindingSceneId } = catalog
  const { persistPromptFrameRoles } = roles
  const { clearVideoReference } = references
  const { syncLegacyPreviousFrameFields } = pickers
  const { promptCharacterUrl } = inputs

  /** @param {T.Shot} segment */
  function addPromptReferenceImage(segment) {
    referenceActionMenuSegmentId.value = ''
    uploads.openCustomReferenceUploader(segment)
  }

  /** @param {T.Shot} segment */
  function supportsAutodlReferenceInputs(segment) {
    return modelForSegment(segment.id)?.provider_key === 'autodl'
      && segmentSettings.value[segment.id]?.continuityMode !== 'STRICT_FIRST_FRAME'
  }

  /** @param {T.Shot} segment */
  function autodlInputsDisabled(segment) {
    return jobRunning.value || ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(segment.video?.status)
  }

  /** @param {T.Shot} segment @param {string} kind */
  function openAutodlReferenceInput(segment, kind) {
    if (!supportsAutodlReferenceInputs(segment) || autodlInputsDisabled(segment)) return
    segmentSettings.value[segment.id].autodlEditor = kind
    referenceActionMenuSegmentId.value = ''
  }

  /** @param {string} segmentId */
  function toggleReferenceActionMenu(segmentId) {
    referenceActionMenuSegmentId.value = referenceActionMenuSegmentId.value === segmentId ? '' : segmentId
  }

  /** @param {T.Shot} segment */
  async function removePromptCustomReference(segment) {
    const settings = segmentSettings.value[segment.id]
    if (!settings) return
    referenceActionMenuSegmentId.value = ''
    const next = {
      useCustomReference: false, customReferenceAssetId: '', customReferenceUrl: '',
      firstFrameKey: settings.firstFrameKey, firstFrameUrl: settings.firstFrameUrl,
      lastFrameKey: settings.lastFrameKey, lastFrameUrl: settings.lastFrameUrl, continuityMode: settings.continuityMode,
    }
    clearPromptFrameRoleForKey(next, 'custom')
    try {
      await storyApi.updateSegmentVideoSettings(segment.id, next)
      Object.assign(settings, next)
      notice.value = `分镜 ${wb.shotLabel(segment)} 已移除参考图片`
    } catch (requestError) {
      error.value = requestError.message || '参考图片设置保存失败'
    }
  }

  /** @param {T.Shot} segment */
  async function removePromptSceneReference(segment) {
    const settings = segmentSettings.value[segment.id]
    if (!settings || bindingSceneId.value) return
    referenceActionMenuSegmentId.value = ''
    bindingSceneId.value = segment.id
    error.value = ''
    const next = { useSceneReference: false, ...promptFrameRoleSettings(settings) }
    clearPromptFrameRoleForKey(next, 'scene')
    try {
      const updated = await storyApi.updateSegmentVideoSettings(segment.id, next)
      segment.video_settings_json = updated.video_settings_json
      Object.assign(settings, next)
      notice.value = '已关闭场景参考'
    } catch (requestError) {
      error.value = requestError.message || '关闭场景参考失败'
    } finally {
      bindingSceneId.value = ''
    }
  }

  /** @param {T.Shot} segment @param {T.Frame} [frame] */
  async function removePromptPreviousFrame(segment, frame = null) {
    const settings = segmentSettings.value[segment.id]
    if (!settings) return
    const previousState = {
      previousFrames: Array.isArray(settings.previousFrames) ? [...settings.previousFrames] : [],
      usePreviousTail: settings.usePreviousTail,
      previousFrameAssetId: settings.previousFrameAssetId,
      previousFrameUrl: settings.previousFrameUrl,
      previousFrameTimeSeconds: settings.previousFrameTimeSeconds,
      previousFrameSourceVideoId: settings.previousFrameSourceVideoId,
      previousFrameSourceSegmentIndex: settings.previousFrameSourceSegmentIndex,
      firstFrameKey: settings.firstFrameKey,
      firstFrameUrl: settings.firstFrameUrl,
      lastFrameKey: settings.lastFrameKey,
      lastFrameUrl: settings.lastFrameUrl,
    }
    const frameKey = frame ? `previous:${frame.id}` : settings.firstFrameKey
    clearPromptFrameRoleForKey(settings, frameKey)
    const frames = Array.isArray(settings.previousFrames) ? settings.previousFrames : []
    settings.previousFrames = frame && !frame.defaultTail
      ? frames.filter((item) => item.id !== frame.id)
      : []
    settings.usePreviousTail = modelForSegment(segment.id)?.provider_key !== 'local-h3' && Boolean(settings.previousFrames.length)
    syncLegacyPreviousFrameFields(settings)
    try {
      await storyApi.updateSegmentVideoSettings(segment.id, {
        previousFrames: settings.previousFrames,
        previousFrameAssetIds: settings.previousFrames.map((item) => item.id),
        usePreviousTail: settings.usePreviousTail,
        continuityMode: settings.continuityMode || 'REFERENCE',
        firstFrameKey: settings.firstFrameKey || '',
        firstFrameUrl: settings.firstFrameUrl || '',
        lastFrameKey: settings.lastFrameKey || '',
        lastFrameUrl: settings.lastFrameUrl || '',
      })
      notice.value = `分镜 ${wb.shotLabel(segment)} 已移除之前视频帧`
    } catch (requestError) {
      Object.assign(settings, previousState)
      error.value = requestError.message || '视频帧设置保存失败'
    }
  }

  /** @param {T.Shot} segment */
  async function removePromptVideoReference(segment) {
    if (await clearVideoReference(segment.id)) {
      notice.value = `分镜 ${wb.shotLabel(segment)} 已移除视频参考`
    }
  }

  /** @param {T.Shot} segment @param {string} source @param {T.Frame} [frame] */
  function openPromptFramePreview(segment, source, frame = null) {
    const url = source === 'previous' ? frame?.url : segment.frame_url
    if (!url) return
    imagePreview.value = {
      src: url,
      title: source === 'previous' ? '之前视频帧' : '生成帧',
      meta: `分镜 ${wb.shotLabel(segment)}`,
    }
  }

  /** @param {T.Shot} segment @param {T.Cast} character */
  function openPromptCharacterPreview(segment, character) {
    const url = promptCharacterUrl(segment, character)
    if (!url) return
    imagePreview.value = {
      src: url,
      title: character.extracted_name,
      meta: `分镜 ${wb.shotLabel(segment)} 角色参考`,
    }
  }

  /** @param {string} segmentId */
  async function onVideoReferenceChange(segmentId) {
    const settings = segmentSettings.value[segmentId]
    if (!settings) return
    const selected = Boolean(settings.useCharacterReferences)
    if (selected) {
      if (settings.continuityMode === 'STRICT_FIRST_FRAME') settings.continuityMode = 'REFERENCE'
      if (supportsFrameInputs(settings)) clearPromptFrameRoles(settings)
      else if (modelForSegment(segmentId)?.provider_key !== 'local-h3') settings.useCurrentFrame = false
    }
    try {
      const updated = await storyApi.updateSegmentVideoSettings(segmentId, {
        useCharacterReferences: selected,
        ...(supportsFrameInputs(settings) ? {
          continuityMode: settings.continuityMode,
          firstFrameKey: settings.firstFrameKey,
          firstFrameUrl: settings.firstFrameUrl,
          lastFrameKey: settings.lastFrameKey,
          lastFrameUrl: settings.lastFrameUrl,
        } : {}),
      })
      const shot = segments.value.find(item => item.id === segmentId)
      if (shot && settings.useCharacterReferences === selected) shot.video_settings_json = updated.video_settings_json
    } catch (requestError) {
      settings.useCharacterReferences = !selected
      error.value = requestError.message || '角色素材设置保存失败'
    }
  }

  /** @param {string} segmentId */
  function onMotionVideoReferenceChange(segmentId) {
    const settings = segmentSettings.value[segmentId]
    if (!settings?.useVideoReference) return
    if (!supportsVideoReference(settings)) {
      settings.useVideoReference = false
      error.value = '视频参考当前仅支持 MiniMax H3'
      return
    }
    settings.continuityMode = 'REFERENCE'
    settings.useCurrentFrame = false
    clearPromptFrameRoles(settings)
    const segment = segments.value.find((item) => item.id === segmentId)
    if (segment) persistPromptFrameRoles(segment).catch((requestError) => {
      error.value = requestError.message || '视频参考设置保存失败'
    })
  }

  return {
    onVideoReferenceChange, openPromptFramePreview, removePromptPreviousFrame,
    removePromptCustomReference, removePromptSceneReference, openPromptCharacterPreview,
    removePromptVideoReference, supportsAutodlReferenceInputs, autodlInputsDisabled,
    toggleReferenceActionMenu, openAutodlReferenceInput, addPromptReferenceImage,
  }
}
