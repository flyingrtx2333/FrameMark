// @ts-check
/** @import * as T from '@/studio/ports' */
import { characterReferenceUrl } from '../../../desktop/character-reference.mjs'
import { trustedFrameReady } from '@/composables/studio/useContinuityFrameModal.js'
import { usesArkCharacterAssets } from '@/utils/videoCharacterReferences.js'
import { formatBillingAmount } from '@/utils/billingUnits.js'
import { formatSeconds } from '@/utils/labels.js'
import { copyPlainText } from '@/utils/clipboard.js'
import { computed, ref, watch } from 'vue'
import { storyApi } from '@/api/story.js'

/**
 * @param {Pick<T.Modules, 'session' | 'drafts' | 'status' | 'pickers' | 'roles' | 'inputs' | 'shots'> & {callbacks:Pick<T.Modules['execution'], 'confirmVideoGeneration' | 'videoGenerationBlockReason'>}} deps
 */
export function useVideoConfirmation({ session, drafts, status, pickers, roles, inputs, shots, callbacks }) {
  const { confirmVideoGeneration, videoGenerationBlockReason } = callbacks
  const { currentShot, activeStep, wb, selectWorkbenchShot, segments, error, episode, notice } = session
  const { segmentSettings, usesCompshareH3Direct, segmentDraftChanged, storyboardPromptText,
    savingSegmentDurationId, savingSegmentId, modelForSegment, supportedVideoDurations,
    aiWritingScope, previousSegment, supportsFrameInputs, usesCloudVideo,
    segmentReferenceCharacters, segmentMissingReferenceCharacters, supportsVideoReference,
    videoConfirmation, characterReferenceCount, promptOptimizationErrors } = drafts
  const { saveSegment } = shots
  const { promptPreviousFrameReferences, extraShotImageReferences } = pickers
  const { hasSelectedPreviousFrame } = roles
  const { previousTailReady, h3ProviderSucceeded } = status
  const { promptReferenceCharacters, directReferenceCharacters, directMissingReferenceCharacters,
    usesSceneImage, shotVideoPromptRequest } = inputs

  const videoQuote = ref(null)
  const videoQuoteLoading = ref(false)
  let videoQuoteRequest = 0
  watch(() => {
    const shot = currentShot.value
    const settings = shot && segmentSettings.value[shot.id]
    return activeStep.value === 'shots' && settings ? {modelName:settings.modelName, resolution:settings.resolution, durationSeconds:Number(settings.durationSeconds), direct:usesCompshareH3Direct(settings)} : null
  }, async (selection) => {
    const request = ++videoQuoteRequest
    videoQuote.value = null
    videoQuoteLoading.value = Boolean(selection)
    if (!selection) return
    try {
      const {modelName, resolution, durationSeconds, direct} = selection
      const result = direct ? { billing_mode: 'LOCAL_COMPSHARE', sufficient: true } : await storyApi.videoCostEstimate({ modelName, resolution, durationSeconds })
      if (request === videoQuoteRequest) videoQuote.value = result
    } catch { /* Confirmation retries the estimate and exposes any billing error. */ }
    finally { if (request === videoQuoteRequest) videoQuoteLoading.value = false }
  })
  const videoQuoteLabel = computed(() => {
    const quote = videoQuote.value
    if (videoQuoteLoading.value) return '估算中'
    if (!quote) return '生成视频'
    if (['BYOK', 'LOCAL_COMPSHARE', 'LOCAL_H3'].includes(quote.billing_mode)) return '生成视频'
    if (quote.reserve_amount == null && quote.reserve_amount_credits == null) return '生成视频'
    return formatBillingAmount(quote, 'reserve_amount', 'reserve_amount_credits')
  })

  /** @param {T.Shot[]} targets @param {() => void} resume */
  function needsVideoPromptSave(targets, resume) {
    const changed = targets.filter(segmentDraftChanged)
    const empty = targets.find(item => !storyboardPromptText(item))
    if (!empty && !changed.length) return false
    wb.error = ''
    if (empty) {
      wb.ask('提示词为空', `请先填写分镜 ${wb.shotLabel(empty)} 的提示词。`, () => {
        wb.modal = ''
        selectWorkbenchShot(empty)
      })
      wb.confirm.confirmLabel = '返回编辑'
      return true
    }
    const label = changed.length === 1 ? `分镜 ${wb.shotLabel(changed[0])} 的提示词` : `${changed.length} 个分镜的提示词`
    wb.ask('提示词未保存', `${label}有修改，请先保存再生成视频。`, async () => {
      for (const item of changed) {
        if (!segments.value.includes(item)) throw new Error('分镜已更新，请重新选择')
        if (!segmentDraftChanged(item)) continue
        if (!await saveSegment(item)) throw new Error(error.value || '提示词保存失败')
        if (segmentDraftChanged(item)) throw new Error('提示词已变更，请重新保存')
      }
      await resume()
    })
    wb.confirm.confirmLabel = '保存并继续'
    return true
  }

  /** @param {T.Shot} segment @param {T.Shot[]} [remaining] */
  async function openVideoConfirmation(segment, remaining = []) {
    if (savingSegmentDurationId.value === segment.id || savingSegmentId.value === segment.id) return
    if (needsVideoPromptSave([segment], () => openVideoConfirmation(segment, remaining))) return
    const blockReason = videoGenerationBlockReason(segment)
    if (blockReason) {
      error.value = blockReason
      return
    }
    const savedPrompt = segment.video_prompt
    const settings = segmentSettings.value[segment.id]
    if (!settings?.modelName) {
      error.value = '当前没有可用的视频模型'
      return
    }
    const model = modelForSegment(segment.id)
    if (!supportedVideoDurations(model).includes(Number(settings.durationSeconds))) {
      error.value = `当前模型不支持 ${formatSeconds(settings.durationSeconds)} 秒视频，请更换模型或时长`
      return
    }
    const localH3 = model.provider_key === 'local-h3'
    if (aiWritingScope.value === segment.id) return
    const previous = previousSegment(segment)
    const explicitFirstFrame = Boolean(supportsFrameInputs(settings) && settings.firstFrameUrl)
    const selectedVideoFrames = promptPreviousFrameReferences(segment)
    const usesPreviousTail = !localH3 && (explicitFirstFrame
      ? Boolean(settings.firstFrameKey.startsWith('previous:'))
      : Boolean(selectedVideoFrames.length || (settings.usePreviousTail && previous)))
    const strictFirstFrame = Boolean(explicitFirstFrame || (usesPreviousTail && settings.continuityMode === 'STRICT_FIRST_FRAME'))
    const selectedPreviousFrame = hasSelectedPreviousFrame(segment)
    if (usesPreviousTail && !explicitFirstFrame && !selectedPreviousFrame && previous && !previousTailReady(previous.video)) {
      error.value = h3ProviderSucceeded(previous.video)
        ? '上一分镜尾帧正在提取，请稍候'
        : ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(previous.video?.status)
          ? '上一分镜视频正在生成，请等待完成'
          : '请先成功生成上一分镜视频'
      return
    }
    const namedCharacters = (segment.characters || []).filter((item) => item.role_type !== 'EXTRA')
    const wantsCharacterReferences = Boolean(!strictFirstFrame && settings.useCharacterReferences && namedCharacters.length)
    const directCompshare = usesCompshareH3Direct(settings)
    const cloud = usesCloudVideo(settings)
    const availableCharacters = wantsCharacterReferences
      ? (cloud ? promptReferenceCharacters(segment) : directCompshare ? directReferenceCharacters(segment) : segmentReferenceCharacters(segment))
      : []
    const missingAssets = wantsCharacterReferences
      ? (cloud ? namedCharacters.filter(item=>!characterReferenceUrl(item)) : directCompshare ? directMissingReferenceCharacters(segment) : segmentMissingReferenceCharacters(segment))
      : []
    const trustedFrame = trustedFrameReady(segment)
    const usesSceneReference = !strictFirstFrame && usesSceneImage(segment, settings)
    const customReference = !strictFirstFrame && settings.useCustomReference && settings.customReferenceAssetId && settings.customReferenceUrl
      ? { id: settings.customReferenceAssetId, url: settings.customReferenceUrl }
      : null
    const videoReference = !strictFirstFrame && settings.useVideoReference
      && settings.videoReferenceAssetId && settings.videoReferenceUrl
      ? {
          id: settings.videoReferenceAssetId,
          url: settings.videoReferenceUrl,
          durationSeconds: Number(settings.videoReferenceDuration || 0),
          label: settings.videoReferenceLabel || '视频参考',
        }
      : null
    if (!strictFirstFrame && settings.useVideoReference && !supportsVideoReference(settings)) {
      error.value = '视频参考当前仅支持 MiniMax H3'
      return
    }
    if (!strictFirstFrame && settings.useVideoReference && !videoReference) {
      error.value = '请先选择视频参考片段'
      return
    }
    if (!localH3 && wantsCharacterReferences && !availableCharacters.length) {
      error.value = usesArkCharacterAssets(settings.modelName) ? '当前分镜没有可用的角色参考素材，请先完成至少一个角色入库或取消采用角色参考' : '当前分镜缺少角色参考图，请先添加角色图片或取消采用角色素材'
      return
    }
    if (!localH3 && wantsCharacterReferences && missingAssets.length) {
      error.value = `${usesArkCharacterAssets(settings.modelName) ? '当前方舟账号未入库' : '缺少角色图'}：${missingAssets.map((item) => item.extracted_name).join('、')}`
      return
    }
    const usesShotImage = Boolean(segment.frame_url && (strictFirstFrame
      ? [settings.firstFrameKey,settings.lastFrameKey].includes('current') : settings.useCurrentFrame))
    const hasReferenceAssets = wantsCharacterReferences || usesSceneReference || Boolean(customReference) || Boolean(videoReference)
      || ((cloud || directCompshare) && usesShotImage)
      || extraShotImageReferences(segment, settings).length > 0
      || (localH3 && selectedVideoFrames.length > 0)
    const usesTrustedFrame = !usesPreviousTail && !hasReferenceAssets && settings.useCurrentFrame
      && (localH3 ? Boolean(segment.frame_url) : trustedFrame)
    const textOnly = !strictFirstFrame && !usesPreviousTail && !hasReferenceAssets && !usesTrustedFrame
    error.value = ''
    const requestSettings = { ...settings, generateAudio: Boolean(model.supports_audio && settings.generateAudio !== false) }
    const promptRequest = localH3 || (cloud && !directCompshare) ? shotVideoPromptRequest(segment, requestSettings) : null
    try {
      const [estimate, finalPrompt] = await Promise.all([
        directCompshare
        ? { billing_mode: 'LOCAL_COMPSHARE', sufficient: true }
        : storyApi.videoCostEstimate({
          modelName: settings.modelName,
          resolution: settings.resolution,
          durationSeconds: Number(settings.durationSeconds),
          ...(model.provider_key === 'vgenv' && settings.continuityMode === 'STRICT_FIRST_FRAME' &&
            settings.firstFrameUrl && settings.lastFrameUrl && {
              framePair: true, aspectRatio: episode.value.project.aspect_ratio, combatEnhancement: settings.combatEnhancement,
            }),
        }),
        promptRequest ? storyApi.previewVideoPrompt(segment.id, promptRequest) : null,
      ])
      if (!segments.value.includes(segment) || segmentDraftChanged(segment) || segment.video_prompt !== savedPrompt) return
      const tier = 'model_tier' in estimate ? estimate.model_tier || '' : ''
      const allowed = 'allowed_tiers' in estimate ? estimate.allowed_tiers : undefined
      videoConfirmation.value = {
        segment,
        remaining,
        savedPrompt,
        settings: requestSettings,
        model,
        styleVersionId: '',
        refreshingStyle: false,
        assetCount: finalPrompt
          ? finalPrompt.references.filter(item=>item.role==='identity').length
          : directCompshare || cloud
          ? availableCharacters.length
          : availableCharacters.reduce((sum, item) => sum + characterReferenceCount(item, settings.modelName), 0),
        skippedCharacterNames: (!strictFirstFrame && !settings.useCharacterReferences
          ? namedCharacters : finalPrompt ? [] : missingAssets).map(item => item.extracted_name),
        sceneReference: usesSceneReference ? segment.scene : null,
        usesShotImage,
        customReference,
        videoReference,
        trustedFrame,
        usesPreviousTail,
        strictFirstFrame,
        textOnly: finalPrompt ? finalPrompt.references.length === 0 : textOnly,
        estimate,
        vgenvTier: allowed && !allowed.includes(tier) ? '' : tier,
        directCompshare,
        finalPrompt,
        promptRequest,
      }
    } catch (requestError) {
      status.setVideoError(segment.id, requestError.message || '视频生成预检失败')
    }
  }

  const optimizingConfirmationPrompt = ref(false)
  const optimizeBeforeGeneratePrompt = ref(false)
  const copiedConfirmationPrompt = ref(false)
  let copiedConfirmationPromptTimer = 0

  /** @param {string} styleVersionId */
  async function selectVideoConfirmationStyle(styleVersionId) {
    const confirmation = videoConfirmation.value
    if (!confirmation || confirmation.styleVersionId === styleVersionId || confirmation.refreshingStyle || optimizingConfirmationPrompt.value) return
    if (!confirmation.promptRequest) {
      confirmation.styleVersionId = styleVersionId
      return
    }
    confirmation.refreshingStyle = true
    confirmation.finalPrompt.error = ''
    const promptRequest = { ...confirmation.promptRequest, styleVersionId }
    try {
      const finalPrompt = await storyApi.previewVideoPrompt(confirmation.segment.id, promptRequest)
      if (videoConfirmation.value === confirmation) {
        Object.assign(confirmation, { styleVersionId, promptRequest, finalPrompt })
        copiedConfirmationPrompt.value = false
      }
    } catch (requestError) {
      if (videoConfirmation.value === confirmation) confirmation.finalPrompt.error = requestError.message || '风格预览更新失败'
    } finally {
      confirmation.refreshingStyle = false
    }
  }

  async function copyConfirmationPrompt() {
    const text = videoConfirmation.value?.finalPrompt?.prompt?.trim()
    if (!text) return
    try {
      await copyPlainText(text)
      copiedConfirmationPrompt.value = true
      clearTimeout(copiedConfirmationPromptTimer)
      copiedConfirmationPromptTimer = window.setTimeout(() => { copiedConfirmationPrompt.value = false }, 1800)
    } catch (copyError) {
      if (videoConfirmation.value?.finalPrompt) {
        videoConfirmation.value.finalPrompt.error = copyError.message || '复制失败'
      }
    }
  }

  async function optimizeConfirmationPrompt() {
    const confirmation = videoConfirmation.value
    if (!confirmation?.finalPrompt || !confirmation.promptRequest || confirmation.refreshingStyle || optimizingConfirmationPrompt.value) return false
    const episodeId = episode.value?.id
    optimizingConfirmationPrompt.value = true
    confirmation.finalPrompt.error = ''
    try {
      const result = await storyApi.optimizeVideoPrompt(confirmation.segment.id, {
        ...confirmation.promptRequest,
        persistDraft: !confirmation.styleVersionId,
      })
      if (episode.value?.id === episodeId && result.segment) {
        const current = segments.value.find(item => item.id === confirmation.segment.id)
        if (current) Object.assign(current, result.segment)
      }
      if (videoConfirmation.value === confirmation) {
        confirmation.finalPrompt = { ...confirmation.finalPrompt, ...result, error: '' }
        copiedConfirmationPrompt.value = false
      }
      notice.value = confirmation.styleVersionId ? '本次提示词已优化' : '提示词已优化并保存'
      return true
    } catch (requestError) {
      if (videoConfirmation.value === confirmation && confirmation.finalPrompt) {
        confirmation.finalPrompt.error = requestError.message || '提示词优化失败'
      }
      return false
    } finally {
      optimizingConfirmationPrompt.value = false
    }
  }

  function requestConfirmVideoGeneration() {
    const confirmation = videoConfirmation.value
    if (!confirmation || confirmation.refreshingStyle || optimizingConfirmationPrompt.value) return
    if (confirmation.estimate?.allowed_tiers && !confirmation.estimate.allowed_tiers.includes(confirmation.vgenvTier)) return
    if (confirmation.model?.provider_key === 'local-h3' && confirmation.finalPrompt && !confirmation.finalPrompt.optimized) {
      optimizeBeforeGeneratePrompt.value = true
      return
    }
    void confirmVideoGeneration()
  }

  async function optimizeAndConfirmVideoGeneration() {
    const confirmation = videoConfirmation.value
    optimizeBeforeGeneratePrompt.value = false
    if (!confirmation?.finalPrompt || !confirmation.promptRequest) return
    const episodeId = episode.value?.id
    const segment = confirmation.segment
    videoConfirmation.value = null
    copiedConfirmationPrompt.value = false
    error.value = ''
    delete promptOptimizationErrors.value[segment.id]
    notice.value = `分镜 ${wb.shotLabel(segment)} 正在后台优化提示词并提交视频生成…`
    try {
      const result = await storyApi.optimizeVideoPrompt(segment.id, {
        ...confirmation.promptRequest,
        persistDraft: !confirmation.styleVersionId,
      })
      if (episode.value?.id === episodeId && result.segment) {
        const current = segments.value.find(item => item.id === segment.id)
        if (current) Object.assign(current, result.segment)
      }
      const nextConfirmation = {
        ...confirmation,
        finalPrompt: { ...confirmation.finalPrompt, ...result, error: '' },
      }
      await confirmVideoGeneration(nextConfirmation)
    } catch (requestError) {
      const message = requestError.message || '提示词优化失败'
      promptOptimizationErrors.value[segment.id] = message
      error.value = `分镜 ${wb.shotLabel(segment)} 优化失败：${message}`
    }
  }

  function skipOptimizeAndConfirmVideoGeneration() {
    optimizeBeforeGeneratePrompt.value = false
    void confirmVideoGeneration()
  }

  return {
    openVideoConfirmation, needsVideoPromptSave, videoQuoteLabel, optimizingConfirmationPrompt,
    copiedConfirmationPrompt, selectVideoConfirmationStyle, optimizeConfirmationPrompt,
    copyConfirmationPrompt, requestConfirmVideoGeneration, optimizeBeforeGeneratePrompt,
    skipOptimizeAndConfirmVideoGeneration, optimizeAndConfirmVideoGeneration,
  }
}
