// @ts-check
/** @import * as T from '@/studio/ports' */
import { normalizeVideoModelName } from '../../../desktop/vgenv-model.mjs'

/** @param {T.Shot} segment */
export function savedCharacterReferences(segment) {
  const saved = segment.video_settings_json
  return saved?.use_character_references ?? saved?.useCharacterReferences
    ?? segment.video_settings?.use_character_references ?? segment.video_settings?.useCharacterReferences
}

// An assistant attachment can also be the shot's own frame. Keep one editable reference.
/** @param {T.Shot} segment @param {T.Settings} settings */
export function mergeShotFrameReference(segment, settings) {
  if (!segment.frame_url || !settings.useCurrentFrame || settings.customReferenceUrl !== segment.frame_url) return
  if (settings.firstFrameKey === 'custom' && settings.firstFrameUrl === segment.frame_url) settings.firstFrameKey = 'current'
  if (settings.lastFrameKey === 'custom' && settings.lastFrameUrl === segment.frame_url) settings.lastFrameKey = 'current'
  settings.useCustomReference = false
  settings.customReferenceAssetId = ''
  settings.customReferenceUrl = ''
}

// Local edits win over saved settings. Preserve explicit empty references when changing versions.
/**
 * @param {T.EpisodeView} payload
 * @param {T.VideoOptions} options
 * @param {T.ImageOptions} frameOptions
 * @param {T.Modules['drafts']} drafts
 * @param {T.Modules['status']} status
 */
export function restoreShotDrafts(payload, options, frameOptions, drafts, status) {
  const { segmentDrafts, draftFromSegment, frameSettings, hasNamedCharacters, segmentSettings, supportsFrameInputs } = drafts
  const { videoUsesPreviousTail, videoContinuityMode, videoContinuityReferences, videoFrameInputs,
    videoCustomReference, videoMotionReference, videoUsesCurrentFrame } = status
  segmentDrafts.value = Object.fromEntries((payload.segments || []).map((segment) => [segment.id, draftFromSegment(segment)]))
  const defaultFrameModel = frameOptions.default_model || frameOptions.models?.[0]?.model_name || ''
  frameSettings.value = Object.fromEntries((payload.segments || []).map((segment) => {
    const metadata = segment.provider_metadata_json || {}
    const savedMode = frameSettings.value[segment.id]?.referenceMode
    const generatedMode = metadata.generation_mode === 'text_to_image' ? 'VIDEO' : 'CONSISTENT'
    return [segment.id, {
      modelName: metadata.model_name || frameSettings.value[segment.id]?.modelName || defaultFrameModel,
      referenceMode: savedMode || (hasNamedCharacters(segment) ? 'CONSISTENT' : generatedMode),
    }]
  }))
  const projectDefaultModel = normalizeVideoModelName(payload.project?.default_video_model_name)
  const defaultModel = options.models?.some((model) => model.model_name === projectDefaultModel)
    ? projectDefaultModel
    : (options.default_model || options.models?.[0]?.model_name || '')
  segmentSettings.value = Object.fromEntries((payload.segments || []).map((segment, index) => {
    /** @type {Partial<T.Settings>} */
    const savedSettings = segmentSettings.value[segment.id] || {}
    const draftVideoSettings = segment.video_settings_json || {}
    const modelName = [savedSettings.modelName, draftVideoSettings.model_name, segment.video?.model_name, defaultModel]
      .map(normalizeVideoModelName)
      .find(name => options.models?.some(item => item.model_name === name)) || defaultModel
    const model = options.models?.find((item) => item.model_name === modelName)
    const resolution = [savedSettings.resolution, draftVideoSettings.resolution, segment.video?.resolution, modelName === projectDefaultModel ? payload.project.default_video_resolution : undefined,
      modelName === options.default_model ? options.default_resolution : model?.default_resolution]
      .find(value => model?.resolutions?.includes(value))
      || model?.resolutions?.[0]
      || '480p'
    const durationSeconds = Number(
      segment.duration_seconds
      || savedSettings.durationSeconds
      || segment.video?.duration_seconds
      || 5,
    )
    const defaultUsePreviousTail = index > 0
      ? (Object.prototype.hasOwnProperty.call(draftVideoSettings, 'use_previous_tail')
        ? Boolean(draftVideoSettings.use_previous_tail)
        : (segment.video ? videoUsesPreviousTail(segment.video) : (savedSettings.usePreviousTail ?? !['compshare','autodl','vgenv'].includes(model?.provider_key))))
      : false
    const continuityMode = model?.provider_key === 'local-h3' ? 'REFERENCE' : (savedSettings.continuityMode
      || draftVideoSettings.continuity_mode
      || (segment.video ? videoContinuityMode(segment.video) : 'REFERENCE'))
    const continuityReferences = videoContinuityReferences(segment.video)
    const selectedContinuityFrames = continuityReferences
      .filter((reference) => reference?.media_asset_id && reference?.url)
      .map((reference) => ({
        id: reference.media_asset_id,
        url: reference.url,
        timeSeconds: Number(reference.source_time_seconds || 0),
        sourceVideoId: reference.source_video_id || '',
        sourceSegmentIndex: Number(reference.source_segment_index || 0),
      }))
    const storedFrameInputs = videoFrameInputs(segment.video)
    const selectedPreviousFrameInputs = storedFrameInputs
      .filter((input) => input?.source_key?.startsWith('previous:') && input?.url)
      .map((input) => ({
        id: input.media_asset_id || input.source_key.slice('previous:'.length),
        url: input.url,
        timeSeconds: Number(input.source_time_seconds || 0),
        sourceVideoId: input.source_video_id || '',
        sourceSegmentIndex: Number(input.source_segment_index || 0),
      }))
    const localHasPreviousFrames = Object.prototype.hasOwnProperty.call(savedSettings, 'previousFrames')
    const persistedHasPreviousFrames = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'previousFrames')
    const savedPreviousFrames = localHasPreviousFrames && Array.isArray(savedSettings.previousFrames)
      ? savedSettings.previousFrames
      : (persistedHasPreviousFrames && Array.isArray(draftVideoSettings.previousFrames)
        ? draftVideoSettings.previousFrames
      : (savedSettings.previousFrameAssetId && savedSettings.previousFrameUrl
        ? [{
          id: savedSettings.previousFrameAssetId,
          url: savedSettings.previousFrameUrl,
          timeSeconds: Number(savedSettings.previousFrameTimeSeconds || 0),
          sourceVideoId: savedSettings.previousFrameSourceVideoId || '',
          sourceSegmentIndex: Number(savedSettings.previousFrameSourceSegmentIndex || 0),
        }]
        : []))
    const hasDraftPreviousFrames = localHasPreviousFrames || persistedHasPreviousFrames
    const previousFrames = hasDraftPreviousFrames
      ? savedPreviousFrames
      : (segment.video ? (selectedContinuityFrames.length ? selectedContinuityFrames : selectedPreviousFrameInputs) : savedPreviousFrames)
    const latestPreviousFrame = previousFrames[previousFrames.length - 1] || null
    const customReference = videoCustomReference(segment.video)
    const storedFirstFrame = storedFrameInputs.find((item) => item.frame_role === 'first_frame') || null
    const storedLastFrame = storedFrameInputs.find((item) => item.frame_role === 'last_frame') || null
    const storedFirstFrameKey = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'first_frame_key')
      ? String(draftVideoSettings.first_frame_key || '')
      : String(storedFirstFrame?.source_key || (storedFirstFrame?.url ? 'input:first_frame' : ''))
    const storedFirstFrameUrl = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'first_frame_url')
      ? String(draftVideoSettings.first_frame_url || '')
      : String(storedFirstFrame?.url || '')
    const storedLastFrameKey = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'last_frame_key')
      ? String(draftVideoSettings.last_frame_key || '')
      : String(storedLastFrame?.source_key || (storedLastFrame?.url ? 'input:last_frame' : ''))
    const storedLastFrameUrl = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'last_frame_url')
      ? String(draftVideoSettings.last_frame_url || '')
      : String(storedLastFrame?.url || '')
    // 首尾帧只属于严格首尾帧模式。历史视频留下的 frame inputs 不能在
    // 普通参考模式里继续占用“图片 1”，否则场景和角色会被错误标为未引用。
    const strictFrameMode = continuityMode === 'STRICT_FIRST_FRAME'
      && (storedFirstFrameKey !== 'current' || Boolean(segment.frame_url))
      && (!supportsFrameInputs({ modelName }) || Boolean(storedFirstFrameKey
        && (storedFirstFrameKey === 'current' ? segment.frame_url : storedFirstFrameUrl)))
    const firstFrameKey = strictFrameMode ? storedFirstFrameKey : ''
    const firstFrameUrl = firstFrameKey === 'current' ? segment.frame_url : (strictFrameMode ? storedFirstFrameUrl : '')
    const lastFrameKey = strictFrameMode && (storedLastFrameKey !== 'current' || segment.frame_url) ? storedLastFrameKey : ''
    const lastFrameUrl = lastFrameKey === 'current' ? segment.frame_url : (lastFrameKey ? storedLastFrameUrl : '')
    const hasVideoReferenceOverride = Object.prototype.hasOwnProperty.call(
      draftVideoSettings,
      'video_reference_asset_id',
    )
    const videoReference = hasVideoReferenceOverride
      ? segment.draft_video_reference
      : videoMotionReference(segment.video)
    const defaultSceneReference = Boolean(segment.scene?.reference_url)
    const defaultCustomReference = Boolean(customReference || savedSettings.customReferenceAssetId)
    const hasCustomReferenceOverride = Object.hasOwn(draftVideoSettings, 'custom_reference_asset_id')
    // 首帧是视频输入素材而非自动默认项：由创作者在分镜卡片上明确决定是否引用。
    const draftUsesCurrentFrame = draftVideoSettings.use_current_frame ?? draftVideoSettings.useCurrentFrame
    const settings = {
      modelName,
      resolution,
      durationSeconds,
      deoil: draftVideoSettings.deoil ?? savedSettings.deoil ?? true,
      combatEnhancement: savedSettings.combatEnhancement ?? draftVideoSettings.combat_enhancement ?? false,
      motionSpeed: savedSettings.motionSpeed ?? draftVideoSettings.motion_speed ?? 3,
      generateAudio: Boolean(model?.supports_audio && (savedSettings.generateAudio ?? draftVideoSettings.generate_audio ?? true)),
      // A manually selected video frame is valid even for the first segment.
      // Only the automatic tail needs a preceding segment.
      usePreviousTail: model?.provider_key !== 'local-h3' && Boolean(defaultUsePreviousTail || previousFrames.length),
      continuityMode: strictFrameMode ? 'STRICT_FIRST_FRAME' : 'REFERENCE',
      previousFrames,
      previousFrameAssetId: latestPreviousFrame?.id || '',
      previousFrameUrl: latestPreviousFrame?.url || '',
      previousFrameTimeSeconds: latestPreviousFrame?.timeSeconds ?? null,
      previousFrameSourceVideoId: latestPreviousFrame?.sourceVideoId || '',
      previousFrameSourceSegmentIndex: Number(latestPreviousFrame?.sourceSegmentIndex || 0),
      // Roles can be attached after the shot editor opens, including when saving the prompt.
      useCharacterReferences: savedCharacterReferences(segment) ?? savedSettings.useCharacterReferences ?? true,
      useSceneReference: savedSettings.useSceneReference ?? draftVideoSettings.use_scene_reference ?? defaultSceneReference,
      useCustomReference: hasCustomReferenceOverride
        ? Boolean(draftVideoSettings.custom_reference_asset_id)
        : segment.video
        ? Boolean(customReference)
        : (savedSettings.useCustomReference ?? defaultCustomReference),
      customReferenceAssetId: hasCustomReferenceOverride
        ? (draftVideoSettings.custom_reference_asset_id || '')
        : (customReference?.media_asset_id || savedSettings.customReferenceAssetId || ''),
      customReferenceUrl: hasCustomReferenceOverride
        ? (draftVideoSettings.custom_reference_url || '')
        : (customReference?.url || savedSettings.customReferenceUrl || ''),
      useVideoReference: hasVideoReferenceOverride || segment.video
        ? Boolean(videoReference)
        : Boolean(savedSettings.useVideoReference && savedSettings.videoReferenceAssetId),
      videoReferenceAssetId: videoReference?.media_asset_id || savedSettings.videoReferenceAssetId || '',
      videoReferenceUrl: videoReference?.url || savedSettings.videoReferenceUrl || '',
      videoReferenceDuration: Number(videoReference?.duration_seconds || savedSettings.videoReferenceDuration || 0),
      videoReferenceLabel: videoReference?.label || savedSettings.videoReferenceLabel || '',
      videoReferenceSourceVideoId: videoReference?.source_video_id || savedSettings.videoReferenceSourceVideoId || '',
      videoReferenceSourceAssetId: videoReference?.source_asset_id || savedSettings.videoReferenceSourceAssetId || '',
      firstFrameKey,
      firstFrameUrl,
      lastFrameKey,
      lastFrameUrl,
      referenceAudioUrls: savedSettings.referenceAudioUrls ?? draftVideoSettings.reference_audio_urls ?? segment.video?.usage_json?.reference_audio_urls ?? [],
      seed: savedSettings.seed !== undefined ? savedSettings.seed : (draftVideoSettings.seed ?? segment.video?.usage_json?.seed ?? null),
      autodlEditor: '',
      useCurrentFrame: Boolean(segment.frame_url && (draftUsesCurrentFrame
        ?? (segment.video ? videoUsesCurrentFrame(segment.video) : savedSettings.useCurrentFrame))),
      shotImageReferenceIds: draftVideoSettings.shot_image_reference_ids ?? draftVideoSettings.shotImageReferenceIds ?? [],
    }
    mergeShotFrameReference(segment, settings)
    return [segment.id, settings]
  }))
}
