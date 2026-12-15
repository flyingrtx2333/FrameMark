// @ts-check
/** @import * as T from '@/studio/ports' */
import { isCompshareH3Enabled, storyApi } from '@/api/story.js'
import { formatShotFrameMentions, formatShotImageMention } from '../../../desktop/shot-image-mention.mjs'
import { characterReferenceUrl } from '../../../desktop/character-reference.mjs'
import { appendVideoStyle } from '../../../desktop/video-style.mjs'
import { usesArkCharacterAssets } from '@/utils/videoCharacterReferences.js'

/** @param {string} shotNumber @param {string} message */
export function shotVideoAlert(shotNumber, message) {
  return shotNumber ? `分镜 ${shotNumber} · ${message}` : message
}

/** @param {T.Video} video */
export function isCompshareVideo(video) {
  return Boolean(video && !video.cloud_h3_provider && (video.direct_provider === 'compshare' || video.model_name === 'MiniMax-H3'))
}

/** @param {T.ShotVideoExecutionDeps} deps */
export function useShotVideoExecution({ session, drafts, status, catalog, pickers, inputs, delivery, confirmation }) {
  const { signal, project, episode, segments, creatingAllCharacterAssets, error, notice, wb, refreshCreatorProfile,
    load } = session
  const { segmentSettings, videoConfirmation, savingCombatId, savingSegmentId, savingSegmentDurationId,
    savingVideoModelId, aiWritingScope, modelForSegment, supportedVideoDurations,
    supportsFrameInputs, supportsVideoReference, usesCloudVideo, usesCompshareH3Direct,
    segmentDraftChanged, previousSegment, segmentMissingReferenceCharacters,
    characterReferenceReady, storyboardPromptText } = drafts
  const { styleVersions, currentStyle } = catalog
  const { completedVideos, pollingVideoIds, persistingCompshareVideoIds, shotVideoProcessing,
    previousTailReady, h3ProviderSucceeded, videoUsesPreviousTail, videoHasPlayableOutput,
    refreshProjectVideoStats } = status
  const { pastingPromptImages, savingShotImageReference, addingFilmstripFrame, promptPreviousFrameReferences,
    shotImages } = pickers
  const { hasSelectedPreviousFrame, videoReferenceCount, promptFrameInput, directReferenceImageUrls,
    directReferenceAssets, videoRequestSettings } = inputs
  const { openVideoConfirmation } = confirmation
  const { pollExportJob } = delivery
  /** @param {T.Shot} segment */
  function videoInputSummary(segment) {
    const settings = segmentSettings.value[segment.id]
    if (settings?.continuityMode === 'STRICT_FIRST_FRAME'
      && supportsFrameInputs(settings)
      && settings.firstFrameUrl) {
      return `首帧 1/1 · 尾帧 ${settings.lastFrameUrl ? 1 : 0}/1`
    }
    const videoCount = segmentSettings.value[segment.id]?.useVideoReference ? 1 : 0
    const videoLimit = ['local-h3', 'vgenv'].includes(modelForSegment(segment.id)?.provider_key) ? 1 : 3
    return `参考图 ${videoReferenceCount(segment)}/9 · 参考视频 ${videoCount}/${videoLimit}`
  }

  /** @param {T.Shot} segment */
  function videoGenerationBlockReason(segment) {
    if (pastingPromptImages.value === segment.id) return '正在添加参考图'
    if (savingCombatId.value === segment.id) return '正在保存武打设置'
    if (savingSegmentId.value === segment.id) return '正在保存提示词'
    if (savingSegmentDurationId.value === segment.id) return '正在保存分镜时长'
    if (savingVideoModelId.value === segment.id) return '正在保存视频模型'
    if (savingShotImageReference.value === segment.id) return '正在保存分镜图引用'
    if (addingFilmstripFrame.value === segment.id) return '正在添加分镜参考图'
    if (episode.value?.comic_enrich && !episode.value.comic_analysis_complete) return '请先完成漫画解析'
    if (shotVideoProcessing(segment)) return '当前视频正在生成'
    const model = modelForSegment(segment.id)
    if (aiWritingScope.value === segment.id) return '正在优化提示词'
    // Saving can change the cast and reference count. Validate those against the saved shot.
    if (segmentDraftChanged(segment)) return ''
    const selectedDuration = Number(segmentSettings.value[segment.id]?.durationSeconds || segment.duration_seconds)
    if (model && !supportedVideoDurations(model).includes(selectedDuration)) return `当前模型不支持 ${selectedDuration} 秒`
    const settings = segmentSettings.value[segment.id]
    if (!settings?.modelName || settings.modelName === '本机导入') return '请先配置视频模型'
    if (supportsFrameInputs(settings) && settings?.lastFrameUrl && !settings.firstFrameUrl) return '设置尾帧前必须先设置首帧'
    if (usesCloudVideo(settings) && !model.aspect_ratios.includes(project.value.aspect_ratio)) return '当前云模型不支持项目画幅'
    if (supportsFrameInputs(settings) && settings?.firstFrameUrl && settings.lastFrameUrl === settings.firstFrameUrl) return '首帧和尾帧不能使用同一张画面'
    if (settings?.useVideoReference && !supportsVideoReference(settings)) return '视频参考仅支持 MiniMax H3'
    if (settings?.useVideoReference && (!settings.videoReferenceAssetId || !settings.videoReferenceUrl)) return '请先选择视频参考片段'
    if (model?.provider_key === 'autodl' && settings.continuityMode === 'STRICT_FIRST_FRAME') {
      if (!settings.firstFrameUrl) return 'AutoDL 首尾帧模式请先设置首帧'
      if (!settings.lastFrameUrl) return 'AutoDL 首尾帧模式还需要设置尾帧'
      return ''
    }
    const previous = previousSegment(segment)
    const usePreviousTail = Boolean(
      previous && segmentSettings.value[segment.id]?.usePreviousTail && !hasSelectedPreviousFrame(segment),
    )
    const namedCharacters = (segment.characters || []).filter((item) => item.role_type !== 'EXTRA')
    if (model?.provider_key !== 'local-h3' && settings?.useCharacterReferences && settings.continuityMode !== 'STRICT_FIRST_FRAME' && !settings.firstFrameUrl && namedCharacters.length) {
      const missingCharacters = usesCloudVideo(settings)
        ? namedCharacters.filter(item => !characterReferenceUrl(item))
        : segmentMissingReferenceCharacters(segment)
      if (missingCharacters.length) return `${usesArkCharacterAssets(settings.modelName) ? '当前方舟账号未入库' : '缺少角色图'}：${missingCharacters.map((item) => item.extracted_name).join('、')}`
    }
    const referenceCount = videoReferenceCount(segment)
    if (referenceCount > 9) return `参考图已选择 ${referenceCount}/9，请减少参考素材`
    if (usePreviousTail) {
      if (!hasSelectedPreviousFrame(segment)) {
        if (previousTailReady(previous.video)) return ''
        if (h3ProviderSucceeded(previous.video)) return '上一分镜尾帧正在提取'
        if (['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(previous.video?.status)) return '等待上一分镜视频完成'
        if (previous.video?.status !== 'SUCCEEDED') return '请先成功生成上一分镜视频或选择其他历史视频画面'
        if (!previous.video?.last_frame_url) return '上一分镜视频没有可用尾帧，请选择其他历史视频画面'
      }
    }
    return ''
  }

  async function createCurrentAccountCharacterAssets() {
    if (creatingAllCharacterAssets.value) return
    creatingAllCharacterAssets.value = true
    error.value = ''
    notice.value = '正在为当前方舟账号提交私域角色素材'
    try {
      const result = await storyApi.migrateCharacterVirtualAssets()
      /** @type {T.Job[]} */
      let jobs = Array.isArray(result.jobs) ? result.jobs : []
      while (jobs.some((job) => ['PENDING', 'RUNNING'].includes(job.status))) {
        await new Promise((resolve) => window.setTimeout(resolve, 1400))
        if (signal.aborted) return
        jobs = await Promise.all(jobs.map((job) => (
          ['PENDING', 'RUNNING'].includes(job.status) ? storyApi.job(job.id) : job
        )))
      }
      const failed = jobs.filter((job) => job.status === 'FAILED')
      await load()
      if (failed.length) throw new Error(`${failed.length} 个角色素材入库失败，请前往角色库查看`)
      notice.value = jobs.length ? '当前方舟账号的角色素材已入库' : '没有可自动入库的角色，请前往角色库检查真人授权素材'
    } catch (requestError) {
      error.value = requestError.message || '角色素材入库失败'
    } finally {
      creatingAllCharacterAssets.value = false
    }
  }

  /** @param {T.Shot} segment */
  function segmentAssetsReady(segment) {
    const namedCharacters = (segment.characters || []).filter((item) => item.role_type !== 'EXTRA')
    return namedCharacters.length > 0 && namedCharacters.every(characterReferenceReady)
  }

  /** @param {T.VideoConfirmation} [explicitConfirmation] */
  async function confirmVideoGeneration(explicitConfirmation = null) {
    const confirmation = explicitConfirmation || videoConfirmation.value
    if (!confirmation || confirmation.refreshingStyle) return
    const { segment, settings, finalPrompt, promptRequest, vgenvTier, styleVersionId } = confirmation
    const episodeId = episode.value?.id
    if (videoConfirmation.value === confirmation) videoConfirmation.value = null
    if (!segments.value.includes(segment)) return
    if (segmentDraftChanged(segment) || segment.video_prompt !== confirmation.savedPrompt) {
      return openVideoConfirmation(segment, confirmation.remaining)
    }
    error.value = ''
    let submitted = false
    try {
      const blockReason = videoGenerationBlockReason(segment)
      if (blockReason) throw new Error(blockReason)
      const directCompshare = usesCompshareH3Direct(settings)
      const explicitFirstFrame = Boolean(supportsFrameInputs(settings) && settings.continuityMode === 'STRICT_FIRST_FRAME' && settings.firstFrameUrl)
      const continuityFrames = promptPreviousFrameReferences(segment)
      const strictFirstFrame = Boolean(explicitFirstFrame || (continuityFrames.length && settings.continuityMode === 'STRICT_FIRST_FRAME'))
      const continuityFrameUrls = continuityFrames.map((frame) => frame.url).filter(Boolean)
      const continuityFrameUrl = continuityFrameUrls[0] || ''
      const firstFrameUrl = settings.firstFrameUrl || (strictFirstFrame ? continuityFrameUrl : (directCompshare ? '' : (settings.useCurrentFrame ? segment.frame_url : '')))
      const firstFrameInput = explicitFirstFrame
        ? promptFrameInput(segment, settings.firstFrameKey, settings.firstFrameUrl, 'first_frame')
        : null
      const lastFrameInput = settings.lastFrameUrl
        ? promptFrameInput(segment, settings.lastFrameKey, settings.lastFrameUrl, 'last_frame')
        : null
      const directImages = directCompshare && !firstFrameUrl ? directReferenceImageUrls(segment, settings) : []
      const directFrameIndex = settings.useCurrentFrame && segment.frame_url ? directImages.indexOf(segment.frame_url) : -1
      const directFrameLabel = directFrameIndex >= 0 ? `<Picture ${directFrameIndex + 1}>` : ''
      let video = directCompshare
        ? await storyApi.generateCompshareH3Video({
          segmentId: segment.id,
          prompt: appendVideoStyle(firstFrameUrl
            ? formatShotFrameMentions(storyboardPromptText(segment), shotImages(segment), firstFrameUrl, settings.lastFrameUrl)
            : formatShotImageMention(storyboardPromptText(segment), directFrameLabel),
          styleVersionId ? styleVersions.value.find(version => version.id === styleVersionId) : currentStyle.value, Boolean(styleVersionId)),
          resolution: settings.resolution,
          durationSeconds: Number(settings.durationSeconds),
          aspectRatio: project.value.aspect_ratio || '9:16',
          firstFrameUrl,
          lastFrameUrl: settings.lastFrameUrl || '',
          firstFrameInput,
          lastFrameInput,
          referenceImageUrls: directImages,
          referenceAssets: explicitFirstFrame ? [] : directReferenceAssets(segment, settings),
          referenceVideos: !explicitFirstFrame && settings.useVideoReference && settings.videoReferenceUrl
            ? [{ url: settings.videoReferenceUrl, durationSeconds: Number(settings.videoReferenceDuration || 0) }]
            : [],
          videoReferenceAssetId: !explicitFirstFrame && settings.useVideoReference ? settings.videoReferenceAssetId : '',
          continuityMode: settings.continuityMode,
          versionNo: Number(segment.video?.version_no || 0) + 1,
        })
        : await storyApi.generateVideo(segment.id, {
          ...(promptRequest || videoRequestSettings(segment, settings)),
          ...(styleVersionId ? { styleVersionId } : {}),
          ...(finalPrompt ? { prompt: finalPrompt.prompt, sourcePrompt: promptRequest.prompt, referenceSignature: finalPrompt.signature, useOriginalPrompt: true } : {}),
          ...(vgenvTier ? { vgenvTier } : {}),
          confirmCost: true,
        })
      if (directCompshare) {
        video.use_previous_tail = Boolean(
          (explicitFirstFrame && settings.firstFrameKey.startsWith('previous:'))
          || (!explicitFirstFrame && continuityFrames.length),
        )
        video.continuity_frame_urls = video.use_previous_tail ? continuityFrameUrls : []
        video.continuity_frames = video.use_previous_tail
          ? continuityFrames
            .filter((frame) => !frame.defaultTail && frame.id && frame.url)
            .map((frame) => ({
              mediaAssetId: frame.id,
              url: frame.url,
              sourceVideoId: frame.sourceVideoId || '',
              sourceSegmentIndex: Number(frame.sourceSegmentIndex || 0),
              sourceTimeSeconds: Number(frame.timeSeconds || 0),
            }))
          : []
        video.continuity_frame_url = video.use_previous_tail ? continuityFrameUrl : ''
        video.continuity_mode = settings.continuityMode
        video.first_frame_input = firstFrameInput
        video.last_frame_input = lastFrameInput
        video.video_reference_asset_id = !explicitFirstFrame && settings.useVideoReference ? settings.videoReferenceAssetId : ''
        video = await storyApi.syncCompshareH3SegmentVideo(segment.id, video)
      }
      if (video.billing_mode === 'LOCAL_H3' || video.cloud_h3_provider) segment.pending_local_video = video
      else segment.video = video
      submitted = true
      if (!directCompshare) await refreshCreatorProfile().catch(() => {})
      const currentIndex = segments.value.findIndex((item) => item.id === segment.id)
      for (const downstream of segments.value.slice(currentIndex + 1)) {
        if (downstream.video && !videoUsesPreviousTail(downstream.video)) break
        if (downstream.video && !['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(downstream.video.status)) {
          downstream.video = {
            ...downstream.video,
            status: 'STALE',
            error_message: '上一分镜视频已重新生成，请重新生成本段',
          }
        }
      }
      // Cloud jobs are still preparing locally. The shot card tracks submission.
      notice.value = video.cloud_h3_provider ? '' : directCompshare
        ? `分镜 ${wb.shotLabel(segment)} 已提交优云智算视频生成`
        : `分镜 ${wb.shotLabel(segment)} 已提交视频生成`
      const [next, ...remaining] = confirmation.remaining
      if (next) await openVideoConfirmation(next, remaining)
      await pollVideo(video.id, segment.id)
    } catch (requestError) {
      if (episode.value?.id !== episodeId) return
      if (finalPrompt && !submitted) {
        finalPrompt.error = requestError.message || '视频提交失败'
        videoConfirmation.value = confirmation
        return
      }
      error.value = shotVideoAlert(wb.shotLabel(segment), requestError.message || '视频提交失败')
    }
  }

  /** @param {string} videoId @param {string} segmentId */
  async function pollVideo(videoId, segmentId) {
    if (signal.aborted || pollingVideoIds.value.includes(videoId)) return
    pollingVideoIds.value = [...pollingVideoIds.value, videoId]
    const episodeId = episode.value?.id
    const target = segments.value.find(item => item.id === segmentId)
    const targetNumber = target ? wb.shotLabel(target) : ''
    const reportError = /** @param {string} message */ message => {
      if (episode.value?.id !== episodeId) return
      const current = segments.value.find(item => item.id === segmentId)
      error.value = shotVideoAlert(current ? wb.shotLabel(current) : targetNumber, message)
    }
    const directCompshare = String(videoId || '').startsWith('compshare-h3:')
    try {
      let video = await storyApi.video(videoId)
      while (['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(video.status)) {
        const segment = segments.value.find((item) => item.id === segmentId)
        if (segment) {
          if (video.production_job_id || video.billing_mode === 'LOCAL_H3' || video.cloud_h3_provider) segment.pending_local_video = video
          else segment.video = video
        }
        await new Promise((resolve) => window.setTimeout(resolve, 3000))
        if (signal.aborted) return
        video = await storyApi.video(videoId)
      }
      if (signal.aborted) return
      const segment = segments.value.find((item) => item.id === segmentId)
      if (directCompshare && segment) {
        video = await storyApi.syncCompshareH3SegmentVideo(segmentId, video)
      }
      if (segment) {
        const pendingSeparate = video.production_job_id || video.billing_mode === 'LOCAL_H3' || video.cloud_h3_provider
        if (pendingSeparate && segment.pending_local_video?.id === video.id) segment.pending_local_video = null
        if (!video.production_job_id && video.status !== 'CANCELLED' && (!pendingSeparate || video.status === 'SUCCEEDED' || !videoHasPlayableOutput(segment.video))) {
          segment.video = video
        }
      }
      await refreshCreatorProfile().catch(() => {})
      if (video.status === 'SUCCEEDED') {
        notice.value = `分镜 ${segment ? wb.shotLabel(segment) : ''} 视频生成完成`
        void refreshProjectVideoStats()
        if (directCompshare && video.story_video_id && segment) {
          void waitForCompsharePersistence(segment, video)
        }
        if (episode.value?.analysis_method === 'COMIC_PANELS' && completedVideos.value === segments.value.length) {
          const detail = await storyApi.episode(episode.value.id)
          const exportJob = detail.latest_export
          if (episode.value?.id === detail.id && exportJob?.payload_json?.comic_auto_export) {
            episode.value.latest_export = exportJob
            if (['PENDING', 'RUNNING'].includes(exportJob.status)) void pollExportJob(exportJob)
          }
        }
      }
      if (video.status === 'FAILED') reportError(video.error_message || '视频生成失败')
    } catch (requestError) {
      reportError(requestError.message || '获取视频状态失败')
    } finally {
      pollingVideoIds.value = pollingVideoIds.value.filter((id) => id !== videoId)
    }
  }

  /** @param {T.Shot} segment */
  async function resumeCompshareVideo(segment, { notify = false } = {}) {
    const persisted = segment.video
    if (!persisted?.provider_request_id || !isCompshareH3Enabled()) return
    try {
      let video = await storyApi.video(`compshare-h3:${persisted.provider_request_id}`)
      video = await storyApi.syncCompshareH3SegmentVideo(segment.id, video)
      segment.video = video
      if (['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(video.status)) {
        await pollVideo(video.id, segment.id)
      } else if (video.status === 'SUCCEEDED' && video.story_video_id) {
        await waitForCompsharePersistence(segment, video, { notify })
      }
    } catch (requestError) {
      error.value = requestError.message || '优云智算视频状态恢复失败'
    }
  }

  /** @param {T.Shot} segment @param {T.Video} video */
  async function waitForCompsharePersistence(segment, video, { notify = true } = {}) {
    const storedVideoId = video.story_video_id
    if (!storedVideoId || persistingCompshareVideoIds.value.includes(storedVideoId)) return
    persistingCompshareVideoIds.value = [...persistingCompshareVideoIds.value, storedVideoId]
    try {
      for (let attempt = 0; attempt < 24; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 2500))
        if (signal.aborted) return
        const persisted = await storyApi.video(storedVideoId)
        // The worker writes the continuity tail before it finishes transferring
        // the complete MP4. Keep the in-memory segment fresh so the next card
        // immediately unlocks without a page reload.
        if (persisted.last_frame_url || videoHasPlayableOutput(persisted)) {
          segment.video = persisted
        }
        if (['SUCCEEDED', 'FAILED', 'STALE'].includes(persisted.status)) {
          segment.video = persisted
          await refreshCreatorProfile().catch(() => {})
          if (persisted.status === 'SUCCEEDED') void refreshProjectVideoStats()
          if (notify && persisted.status === 'SUCCEEDED' && persisted.last_frame_url) {
            notice.value = `分镜 ${wb.shotLabel(segment)} 成片与尾帧已保存`
          }
          if (persisted.status === 'FAILED') error.value = persisted.error_message || '优云智算视频转存失败'
          return
        }
      }
    } catch (requestError) {
      error.value = requestError.message || '优云智算成片保存状态查询失败'
    } finally {
      persistingCompshareVideoIds.value = persistingCompshareVideoIds.value.filter((id) => id !== storedVideoId)
    }
  }

  return {
    videoInputSummary,
    videoGenerationBlockReason,
    createCurrentAccountCharacterAssets,
    segmentAssetsReady,
    confirmVideoGeneration,
    pollVideo,
    resumeCompshareVideo,
    waitForCompsharePersistence,
  }
}
