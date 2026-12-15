// @ts-check
/** @import * as T from '@/studio/ports' */
import { formatVideoEditSecond } from '@/composables/studio/useVideoHistoryAndEdit.js'
import { formatExportTimecode } from '@/composables/studio/useEpisodeExportAndCover.js'
import { clearPromptFrameRoles } from '@/composables/studio/useContinuityFrameModal.js'
import { aiSettingsRevision } from '@/composables/aiSettings.js'
import { usesArkCharacterAssets, characterImageReferenceCount } from '@/utils/videoCharacterReferences.js'
import { computed, ref, watch } from 'vue'
import { isCompshareH3Enabled, storyApi } from '@/api/story.js'
import { normalizeVideoModelName, vgenvTiers, vgenvUpscaleSource } from '../../../desktop/vgenv-model.mjs'

/** @param {Pick<T.Modules, 'session'>} deps */
export function useShotDrafts({ session }) {
  const { episode, segments, project } = session

  /** @type {import('vue').Ref<Record<string, {videoPrompt:string,framing?:string,cameraAngle?:string,movement?:string}>>} */
  const segmentDrafts = ref({})
  const shotPromptEditor = ref(null)

  /** @type {import('vue').Ref<Record<string,T.Settings>>} */
  const segmentSettings = ref({})
  const savingSegmentId = ref('')
  const savingSegmentDurationId = ref('')
  const savingFilmParticipation = ref(new Set())

  const aiWritingScope = ref('')
  const savingVideoModelId = ref('')
  const savingCombatId = ref('')
  const recentlyAiWritten = ref([])
  const aiPromptProposalDialog = ref(null)
  const aiPromptHistory = computed(() => Object.fromEntries((episode.value?.jobs || [])
    .filter(job => job.job_type === 'SEGMENT_AI_WRITE' && job.status === 'DONE')
    .flatMap(job => (job.result_json?.proposals || []).map(proposal => [proposal.segment_id, proposal]))))
  /** @type {import('vue').Ref<Record<string,string>>} */
  const promptOptimizationErrors = ref({})
  /** @type {import('vue').Ref<T.ImageOptions>} */
  const imageOptions = ref({ models: [], default_model: '' })
  /** @type {import('vue').Ref<Record<string,T.Data>>} */
  const frameSettings = ref({})
  const frameConfirmation = ref(null)
  /** @type {import('vue').Ref<T.VideoOptions>} */
  const videoOptions = ref({ models: [], default_model: '', default_resolution: '480p', duration_seconds: 5 })
  const videoConfirmation = ref(null)
  const confirmationUpscale = computed(() => videoConfirmation.value?.estimate?.model_tier && vgenvUpscaleSource(videoConfirmation.value.settings.resolution))
  const confirmationTiers = computed(() => vgenvTiers.filter(tier =>
    (!videoConfirmation.value?.estimate?.allowed_tiers || videoConfirmation.value.estimate.allowed_tiers.includes(tier.value)) &&
    (!confirmationUpscale.value || tier.supportsUpscale) &&
    (!videoConfirmation.value?.settings.combatEnhancement || tier.value !== 'swift')))

  const DEFAULT_VIDEO_DURATIONS = Array.from({ length: 12 }, (_, index) => index + 4)
  const COMPSHARE_H3_MODEL = {
    model_name: 'MiniMax-H3',
    display_name: '优云智算 MiniMax H3',
    resolutions: ['768P', '1080P', '2K'],
    default_resolution: '768P',
    duration_seconds: DEFAULT_VIDEO_DURATIONS,
    supports_audio: false,
  }

  /** @param {T.VideoOptions} options */
  function withCompshareH3VideoOption(options) {
    if (!isCompshareH3Enabled()) return options
    return {
      ...options,
      default_model: COMPSHARE_H3_MODEL.model_name,
      default_resolution: COMPSHARE_H3_MODEL.default_resolution,
      models: [COMPSHARE_H3_MODEL, ...(options.models || []).filter((model) => model.provider_key === 'autodl')],
    }
  }

  async function syncCompshareH3Mode() {
    if (!isCompshareH3Enabled()) {
      videoOptions.value = await storyApi.videoOptions().catch(() => videoOptions.value)
      return
    }
    const options = withCompshareH3VideoOption(videoOptions.value)
    videoOptions.value = options
    for (const settings of Object.values(segmentSettings.value)) {
      settings.modelName = COMPSHARE_H3_MODEL.model_name
      if (!COMPSHARE_H3_MODEL.resolutions.includes(settings.resolution)) {
        settings.resolution = COMPSHARE_H3_MODEL.default_resolution
      }
    }
  }

  /** @param {Pick<T.Settings, 'modelName'>} settings */
  function usesCompshareH3Direct(settings) {
    return settings?.modelName === 'MiniMax-H3' && isCompshareH3Enabled()
  }

  /** @param {Partial<T.Settings>} settings */
  function usesCloudVideo(settings) {
    return videoOptions.value.models.some(model => model.model_name === settings?.modelName
      && ['compshare', 'autodl', 'vgenv'].includes(model.provider_key))
  }

  /** @param {T.Settings} settings */
  function supportsVideoReference(settings) {
    return settings?.modelName === 'MiniMax-H3' || videoOptions.value.models.some(
      model => model.model_name === settings?.modelName && model.supports_video_reference,
    )
  }

  /** @param {Pick<T.Settings,'modelName'>} settings */
  function supportsFrameInputs(settings) {
    return usesCompshareH3Direct(settings) || Boolean(videoOptions.value.models?.find(
      (model) => model.model_name === settings?.modelName && model.supports_first_last_frame,
    ))
  }

  /** @param {T.Model} model */
  function supportedVideoDurations(model) {
    if (!model?.duration_seconds?.length) return DEFAULT_VIDEO_DURATIONS
    return [...new Set(model.duration_seconds.map(Number))]
      .filter((duration) => Number.isInteger(duration))
      .sort((left, right) => left - right)
  }

  /** @param {T.Shot} segment */
  function shotDurationLabel(segment) {
    return `${formatVideoEditSecond(segmentSettings.value[segment.id]?.durationSeconds ?? segment.duration_seconds)} 秒`
  }

  const segmentTimeline = computed(() => {
    let elapsedSeconds = 0
    return Object.fromEntries(segments.value.map((segment) => {
      const configuredDuration = Number(segmentSettings.value[segment.id]?.durationSeconds || 0)
      const durationSeconds = configuredDuration > 0
        ? configuredDuration
        : Number(segment.duration_seconds || segment.video?.duration_seconds || 5)
      const startSeconds = elapsedSeconds
      elapsedSeconds += durationSeconds
      return [segment.id, {
        durationSeconds,
        timecode: `${formatExportTimecode(startSeconds)}–${formatExportTimecode(elapsedSeconds)}`,
      }]
    }))
  })
  /** @param {T.Shot} segment */
  function storyboardPromptText(segment) {
    return String(segmentDrafts.value[segment.id]?.videoPrompt ?? segment.video_prompt ?? '').trim()
  }

  const storyboardTextItems = computed(() => segments.value.map(storyboardPromptText).filter(Boolean))
  const exportableStoryboardText = computed(() => storyboardTextItems.value.join('\r\n\r\n'))

  watch(aiSettingsRevision, async (revision) => {
    const [video, image] = await Promise.all([
      storyApi.videoOptions().catch(() => videoOptions.value),
      storyApi.imageOptions().catch(() => imageOptions.value),
    ])
    if (revision !== aiSettingsRevision.value) return

    const options = withCompshareH3VideoOption(video)
    videoOptions.value = options
    imageOptions.value = image
    for (const [id, settings] of Object.entries(segmentSettings.value)) {
      if (options.models.some(model => model.model_name === settings.modelName)) continue
      settings.modelName = options.models.find(model => model.model_name === normalizeVideoModelName(project.value.default_video_model_name))?.model_name
        || options.default_model || options.models[0]?.model_name || ''
      onModelChange(id)
    }
    for (const settings of Object.values(frameSettings.value)) {
      if (!image.models.some(model => model.model_name === settings.modelName)) {
        settings.modelName = image.default_model || image.models[0]?.model_name || ''
      }
    }
  })

  /** @param {T.Shot} segment */
  function draftFromSegment(segment) {
    return {
      framing: segment.framing,
      cameraAngle: segment.camera_angle,
      movement: segment.movement || 'Seedance 智能多镜头',
      videoPrompt: segment.video_prompt,
    }
  }

  /** @param {T.Shot} segment */
  function segmentDraftChanged(segment) {
    const draft = segmentDrafts.value[segment.id]
    if (!draft) return false
    /** @param {unknown} value */
    const normalize = (value) => String(value ?? '').trim()
    return normalize(draft.videoPrompt) !== normalize(segment.video_prompt)
      || normalize(draft.framing) !== normalize(segment.framing)
      || normalize(draft.cameraAngle) !== normalize(segment.camera_angle)
  }

  /** @param {string} segmentId */
  function modelForSegment(segmentId) {
    const modelName = segmentSettings.value[segmentId]?.modelName
    return videoOptions.value.models?.find((item) => item.model_name === modelName) || null
  }

  /** @param {string} segmentId */
  function imageModelForSegment(segmentId) {
    const modelName = frameSettings.value[segmentId]?.modelName
    return imageOptions.value.models?.find((item) => item.model_name === modelName) || null
  }

  /** @param {T.Shot} segment */
  function hasNamedCharacters(segment) {
    return (segment.characters || []).some((item) => item.role_type !== 'EXTRA')
  }

  /** @param {T.Cast} character @param {string} [modelName] */
  function characterReferenceCount(character, modelName) {
    if (modelName && !usesArkCharacterAssets(modelName)) return characterImageReferenceCount(character)
    if (Number(character?.video_reference_count || 0) > 0) return Number(character.video_reference_count)
    const assetIds = Array.isArray(character?.ark_asset_ids) ? character.ark_asset_ids.filter(Boolean) : []
    return assetIds.length || (character?.ark_asset_id ? 1 : 0)
  }

  /** @param {T.Cast} character */
  function characterReferenceReady(character) {
    return character?.video_reference_ready === true || characterReferenceCount(character) > 0
  }

  /** @param {T.Shot} segment */
  function segmentReferenceCharacters(segment) {
    return (segment.characters || []).filter((item) => item.role_type !== 'EXTRA' && (usesArkCharacterAssets(segmentSettings.value[segment.id]?.modelName) ? characterReferenceReady(item) : characterImageReferenceCount(item) > 0))
  }

  /** @param {T.Shot} segment */
  function segmentMissingReferenceCharacters(segment) {
    return (segment.characters || []).filter((item) => item.role_type !== 'EXTRA' && (usesArkCharacterAssets(segmentSettings.value[segment.id]?.modelName) ? !characterReferenceReady(item) : !characterImageReferenceCount(item)))
  }

  /** @param {string} segmentId */
  function onImageModelChange(segmentId) {
    const settings = frameSettings.value[segmentId]
    if (settings?.referenceMode === 'VIDEO' && !imageModelForSegment(segmentId)?.seedance_text_to_image_compatible) {
      settings.referenceMode = 'CONSISTENT'
    }
  }

  /** @param {string} segmentId */
  function onReferenceModeChange(segmentId) {
    const settings = frameSettings.value[segmentId]
    if (settings?.referenceMode !== 'VIDEO') return
    const compatible = imageOptions.value.models?.find((item) => item.seedance_text_to_image_compatible)
    if (compatible) settings.modelName = compatible.model_name
  }

  /** @param {string} segmentId @param {boolean} enabled */
  function onFrameCharacterReferenceToggle(segmentId, enabled) {
    const settings = frameSettings.value[segmentId]
    if (!settings) return
    settings.referenceMode = enabled ? 'CONSISTENT' : 'VIDEO'
    onReferenceModeChange(segmentId)
  }

  /** @param {string} [modelName] */
  function modelLabel(modelName) {
    return videoOptions.value.models?.find((item) => item.model_name === modelName)?.display_name || modelName || '未选择'
  }

  /** @param {string} segmentId */
  function onModelChange(segmentId) {
    const model = modelForSegment(segmentId)
    if (!model) return
    const settings = segmentSettings.value[segmentId]
    if (model.provider_key === 'local-h3') settings.usePreviousTail = false
    if (!supportsFrameInputs(settings)) {
      if (settings.firstFrameUrl || settings.lastFrameUrl) settings.continuityMode = 'REFERENCE'
      clearPromptFrameRoles(settings)
    }
    if (!model.resolutions.includes(settings.resolution)) {
      settings.resolution = model.default_resolution || model.resolutions[0]
    }
    settings.generateAudio = Boolean(model.supports_audio)
    if (!supportsVideoReference(settings)) settings.useVideoReference = false
  }

  /** @param {T.Shot} segment */
  function previousSegment(segment) {
    const index = segments.value.findIndex((item) => item.id === segment.id)
    return index > 0 ? segments.value[index - 1] : null
  }

  /** @param {string} segmentId */
  function onCurrentFrameChange(segmentId, settings = segmentSettings.value[segmentId]) {
    if (!settings?.useCurrentFrame) return
    if (settings.modelName === 'AutoDL-MiniMax-H3') return
    if (supportsFrameInputs(settings)) return
    settings.usePreviousTail = false
    settings.continuityMode = 'REFERENCE'
    if (modelForSegment(segmentId)?.provider_key === 'local-h3') return
    settings.useCharacterReferences = false
    settings.useSceneReference = false
    settings.useCustomReference = false
    settings.useVideoReference = false
  }

  return {
    recentlyAiWritten, segmentDrafts, segmentSettings, aiPromptHistory, aiPromptProposalDialog,
    supportsFrameInputs, storyboardPromptText, previousSegment, usesCloudVideo, modelForSegment,
    onCurrentFrameChange, usesCompshareH3Direct, segmentReferenceCharacters,
    characterReferenceCount, hasNamedCharacters, supportsVideoReference, savingSegmentDurationId,
    supportedVideoDurations, savingFilmParticipation, frameSettings, promptOptimizationErrors,
    savingSegmentId, aiWritingScope, frameConfirmation, savingCombatId, segmentDraftChanged,
    segmentMissingReferenceCharacters, videoConfirmation, syncCompshareH3Mode,
    withCompshareH3VideoOption, videoOptions, imageOptions, draftFromSegment, segmentTimeline,
    exportableStoryboardText, storyboardTextItems, savingVideoModelId, characterReferenceReady,
    shotPromptEditor, onModelChange, modelLabel, shotDurationLabel, onImageModelChange,
    onFrameCharacterReferenceToggle, confirmationUpscale, confirmationTiers,
  }
}
