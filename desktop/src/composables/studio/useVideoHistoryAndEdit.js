// @ts-check
/** @import * as T from '@/studio/ports' */
import { nextTick, onBeforeUnmount } from 'vue'
import { storyApi } from '@/api/story.js'
import { waitForJob, requireCompleted } from '@/api/jobs.js'
import { clearPromptFrameRoleForKey } from './useContinuityFrameModal.js'
import { useStudioUpscale } from './useStudioUpscale.js'

/** @param {number} value */
export function roundVideoEditSecond(value) {
  return Math.round((Number(value) || 0) * 100) / 100
}

/** @param {number} value */
export function formatVideoEditSecond(value) {
  return roundVideoEditSecond(value).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')
}

/** @param {T.VideoHistoryAndEditDeps} deps */
export function useVideoHistoryAndEdit({ session, drafts, status, jobs, film, pickers, rife }) {
  const { route, episode, segments, activeJob, agentPanel, error, notice, wb } = session
  const { segmentSettings, videoOptions } = drafts
  const { completedVideoSegments, videoHistory, videoHistoryLoading, videoHistoryPlayer, videoHistoryList,
    videoEdit, videoEditTrack, videoEditDragging, videoEditActiveHandle, videoUpscaleTarget,
    batchUpscaling, selectingVideoId, videoHasPlayableOutput, videoUsesPreviousTail,
    videoContinuityMode, videoContinuityReferences, videoUsesSceneReference, videoCustomReference,
    videoMotionReference, videoFrameInputs, videoUsesCurrentFrame } = status
  const { filmDimensions, rifeBusy } = film
  const { startRife } = rife
  const { refreshEpisodeInPlace } = jobs
  const { syncLegacyPreviousFrameFields } = pickers
  /** @type {() => void} */
  let videoEditDragCleanup = null

  /** @param {T.Shot} segment */
  async function openVideoHistory(segment, mode = 'edit') {
    videoHistory.value = { segment, mode, items: [], preview: null }
    videoEdit.value = null
    videoHistoryLoading.value = true
    error.value = ''
    try {
      const items = await storyApi.segmentVideoHistory(segment.id)
      const preview = items.find((item) => item.is_current && videoHasPlayableOutput(item))
        || items.find(videoHasPlayableOutput)
        || items[0]
        || null
      videoHistory.value = { segment, mode, items, preview }
      initializeVideoEdit(preview)
    } catch (requestError) {
      closeVideoHistory()
      error.value = requestError.message
    } finally {
      videoHistoryLoading.value = false
    }
  }

  function closeVideoHistory() {
    stopVideoEditDrag()
    videoHistory.value = null
    videoEdit.value = null
  }

  /** @param {T.Video} video */
  function initializeVideoEdit(video) {
    if (!videoHasPlayableOutput(video)) {
      videoEdit.value = null
      return
    }
    const duration = Math.max(1, roundVideoEditSecond(Number(video.duration_seconds || 1)))
    videoEdit.value = {
      videoId: video.id,
      duration,
      playhead: 0,
      startSeconds: 0,
      endSeconds: Math.min(duration, 1),
      mode: 'KEEP_RANGE',
      previewing: false,
      saving: false,
      progress: 0,
      message: '',
      error: '',
    }
  }

  /** @param {T.Video} video */
  function previewVideoVersion(video) {
    if (!videoHistory.value) return
    videoHistory.value.preview = video
    initializeVideoEdit(video)
  }

  /** @param {number} fps */
  function interpolateHistoryVideo(fps) {
    const history = videoHistory.value
    if (!history?.preview || rifeBusy.value) return
    history.upscaleStatus = null
    void startRife([{ segmentId: history.segment.id, videoId: history.preview.id, historyOnly: !history.preview.is_current }], fps)
  }

  /** @param {T.Job} task */
  async function refreshRifeHistory(task) {
    const history = videoHistory.value
    if (!history?.preview) return
    const source = task.payload_json.targets.find(target => target.segmentId === history.segment.id)
    if (!source) return
    const items = await storyApi.segmentVideoHistory(source.segmentId)
    if (videoHistory.value !== history) return
    history.items = items
    const result = task.result_json.results?.find(item => item.segmentId === source.segmentId) || task.result_json
    const take = items.find(item => item.id === result.video_id)
    if (history.mode === 'history' && history.preview.id === source.videoId && take) {
      previewVideoVersion(take)
      await nextTick()
      if (videoHistory.value === history) videoHistoryList.value?.querySelector('article.active')?.scrollIntoView({ block: 'nearest' })
    } else {
      history.preview = items.find(item => item.id === history.preview.id) || history.preview
    }
  }

  /** @param {T.VideoEvent} event */
  function onVideoEditTimeUpdate(event) {
    const edit = videoEdit.value
    if (!edit) return
    edit.playhead = Number(event.target.currentTime || 0)
    if (edit.previewing && edit.playhead >= edit.endSeconds) {
      event.target.pause()
      edit.previewing = false
    }
  }

  /** @param {number} second */
  function videoEditPercent(second) {
    const edit = videoEdit.value
    if (!edit) return 0
    const duration = Math.max(0.01, Number(edit.duration) || 0.01)
    return Math.max(0, Math.min(100, (Number(second || 0) / duration) * 100))
  }

  function stopVideoEditDrag() {
    if (videoEditDragCleanup) {
      videoEditDragCleanup()
      videoEditDragCleanup = null
    }
    videoEditDragging.value = ''
  }

  /** @param {string} which @param {number} clientX */
  function applyVideoEditPointer(which, clientX) {
    const edit = videoEdit.value
    const track = videoEditTrack.value
    if (!edit || !track) return
    const rect = track.getBoundingClientRect()
    if (!rect.width) return
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const duration = Math.max(0.01, Number(edit.duration) || 1)
    const minGap = Math.min(0.1, Math.max(0.01, roundVideoEditSecond(duration * 0.03)))
    let nextSecond = roundVideoEditSecond(ratio * duration)
    if (which === 'start') {
      nextSecond = Math.max(0, Math.min(roundVideoEditSecond(edit.endSeconds - minGap), nextSecond))
      edit.startSeconds = nextSecond
    } else {
      nextSecond = Math.min(duration, Math.max(roundVideoEditSecond(edit.startSeconds + minGap), nextSecond))
      edit.endSeconds = nextSecond
    }
    edit.error = ''
    edit.previewing = false
    edit.playhead = nextSecond
    if (videoHistoryPlayer.value) videoHistoryPlayer.value.currentTime = nextSecond
  }

  /** @param {string} which @param {PointerEvent} event */
  function startVideoEditDrag(which, event) {
    const edit = videoEdit.value
    if (!edit || edit.saving) return
    stopVideoEditDrag()
    videoEditDragging.value = which
    videoEditActiveHandle.value = which
    applyVideoEditPointer(which, event.clientX)
    const onMove = /** @param {PointerEvent} moveEvent */ (moveEvent) => applyVideoEditPointer(which, moveEvent.clientX)
    const onUp = () => stopVideoEditDrag()
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    videoEditDragCleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }

  /** @param {PointerEvent} event */
  function onVideoEditTrackPointerDown(event) {
    const edit = videoEdit.value
    const track = videoEditTrack.value
    if (!edit || edit.saving || !track) return
    const rect = track.getBoundingClientRect()
    if (!rect.width) return
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
    const clicked = ratio * Math.max(0.01, Number(edit.duration) || 1)
    const distStart = Math.abs(clicked - edit.startSeconds)
    const distEnd = Math.abs(clicked - edit.endSeconds)
    const which = distEnd < distStart || (distEnd === distStart && clicked >= edit.endSeconds) ? 'end' : 'start'
    startVideoEditDrag(which, event)
  }

  /** @param {string} which @param {KeyboardEvent} event */
  function nudgeVideoEditHandle(which, event) {
    const edit = videoEdit.value
    if (!edit || edit.saving) return
    const step = event.shiftKey ? 0.5 : 0.1
    let delta = 0
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') delta = -step
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') delta = step
    else return
    event.preventDefault()
    const duration = Math.max(0.01, Number(edit.duration) || 1)
    const minGap = Math.min(0.1, Math.max(0.01, roundVideoEditSecond(duration * 0.03)))
    videoEditActiveHandle.value = which
    if (which === 'start') {
      edit.startSeconds = Math.max(0, Math.min(roundVideoEditSecond(edit.endSeconds - minGap), roundVideoEditSecond(edit.startSeconds + delta)))
      edit.playhead = edit.startSeconds
    } else {
      edit.endSeconds = Math.min(duration, Math.max(roundVideoEditSecond(edit.startSeconds + minGap), roundVideoEditSecond(edit.endSeconds + delta)))
      edit.playhead = edit.endSeconds
    }
    edit.error = ''
    edit.previewing = false
    if (videoHistoryPlayer.value) videoHistoryPlayer.value.currentTime = edit.playhead
  }

  /** @param {number} second */
  function seekVideoEditTo(second) {
    const edit = videoEdit.value
    if (!edit || !videoHistoryPlayer.value) return
    const clamped = Math.max(0, Math.min(edit.duration, Number(second || 0)))
    edit.playhead = clamped
    edit.previewing = false
    videoHistoryPlayer.value.currentTime = clamped
  }

  onBeforeUnmount(stopVideoEditDrag)

  function videoEditSelectedDuration() {
    const edit = videoEdit.value
    return edit ? Math.max(0, roundVideoEditSecond(Number(edit.endSeconds) - Number(edit.startSeconds))) : 0
  }

  function videoEditOutputDuration() {
    const edit = videoEdit.value
    if (!edit) return 0
    const selected = videoEditSelectedDuration()
    return roundVideoEditSecond(edit.mode === 'KEEP_RANGE' ? selected : edit.duration - selected)
  }

  function videoEditValid() {
    const edit = videoEdit.value
    if (!edit || edit.saving || videoEditSelectedDuration() < 0.01 || videoEditOutputDuration() < 1) return false
    return !(edit.mode === 'KEEP_RANGE' && edit.startSeconds === 0 && edit.endSeconds === edit.duration)
  }

  async function previewVideoEditSelection() {
    const edit = videoEdit.value
    const player = videoHistoryPlayer.value
    if (!edit || !player) return
    player.currentTime = edit.startSeconds
    edit.playhead = edit.startSeconds
    edit.previewing = true
    try {
      await player.play()
    } catch {
      edit.previewing = false
    }
  }

  const {
    upscalable480pSegments,
    upscalable1080pSegments,
    batchUpscaleHeight,
    batchUpscaleTargets,
    batchUpscaleRows,
    confirmBatchUpscale,
    runBatchUpscale,
    videoUpscaleTargets,
    submitVideoUpscale,
  } = useStudioUpscale({
    session, status, film, jobs, editor: { closeVideoHistory },
  })

  async function submitVideoEdit() {
    const edit = videoEdit.value
    const history = videoHistory.value
    if (!edit || !history || !videoEditValid()) return
    edit.saving = true
    edit.progress = 0
    edit.message = '正在创建剪辑任务'
    edit.error = ''
    error.value = ''
    try {
      const target = episode.value?.id
      const initial = await storyApi.editSegmentVideo(history.segment.id, edit.videoId, {
        mode: edit.mode,
        startSeconds: Number(edit.startSeconds),
        endSeconds: Number(edit.endSeconds),
      })
      const active = () => route.params.episodeId === target && videoEdit.value === edit
      const job = await waitForJob(initial, {
        signal:session.signal, active,
        onUpdate(next) {
          activeJob.value = next
          edit.progress = Number(next.progress || 0)
          edit.message = next.message || '正在剪辑视频'
        },
      })
      if (!job) return
      requireCompleted(job, '视频剪辑失败')
      notice.value = job.message || '剪辑版本已生成'
      await refreshEpisodeInPlace()
      if (!active() || session.signal.aborted) return
      const currentSegment = segments.value.find((item) => item.id === history.segment.id) || history.segment
      await openVideoHistory(currentSegment)
    } catch (requestError) {
      edit.error = requestError.message
      edit.saving = false
    }
  }

  /** @param {T.Video} video */
  async function selectVideoVersion(video) {
    if (!videoHistory.value || !videoHasPlayableOutput(video) || selectingVideoId.value) return
    const segment = videoHistory.value.segment
    selectingVideoId.value = video.id
    error.value = ''
    try {
      const selected = await storyApi.selectSegmentVideo(segment.id, video.id)
      segment.video = selected
      segment.video_outdated = Boolean(selected.prompt_outdated)
      const settings = segmentSettings.value[segment.id]
      const selectedModel = videoOptions.value.models?.find((item) => item.model_name === selected.model_name)
      if (settings && selectedModel) {
        settings.modelName = selected.model_name
        settings.resolution = selectedModel.resolutions?.includes(selected.resolution)
          ? selected.resolution
          : (selectedModel.default_resolution || selectedModel.resolutions?.[0] || settings.resolution)
        settings.generateAudio = Boolean(selectedModel.supports_audio)
        settings.usePreviousTail = videoUsesPreviousTail(selected)
        settings.continuityMode = videoContinuityMode(selected)
        settings.previousFrames = videoContinuityReferences(selected)
          .filter((reference) => reference?.media_asset_id && reference?.url)
          .map((reference) => ({
            id: reference.media_asset_id,
            url: reference.url,
            timeSeconds: Number(reference.source_time_seconds || 0),
            sourceVideoId: reference.source_video_id || '',
            sourceSegmentIndex: Number(reference.source_segment_index || 0),
          }))
        syncLegacyPreviousFrameFields(settings)
        settings.useSceneReference = videoUsesSceneReference(selected)
        const customReference = videoCustomReference(selected)
        settings.useCustomReference = Boolean(customReference)
        settings.customReferenceAssetId = customReference?.media_asset_id || ''
        settings.customReferenceUrl = customReference?.url || ''
        const videoReference = videoMotionReference(selected)
        settings.useVideoReference = Boolean(videoReference)
        settings.videoReferenceAssetId = videoReference?.media_asset_id || ''
        settings.videoReferenceUrl = videoReference?.url || ''
        settings.videoReferenceDuration = Number(videoReference?.duration_seconds || 0)
        settings.videoReferenceLabel = videoReference?.label || ''
        settings.videoReferenceSourceVideoId = videoReference?.source_video_id || ''
        settings.videoReferenceSourceAssetId = videoReference?.source_asset_id || ''
        const selectedFrameInputs = videoFrameInputs(selected)
        const selectedFirstFrame = selectedFrameInputs.find((item) => item.frame_role === 'first_frame') || null
        const selectedLastFrame = selectedFrameInputs.find((item) => item.frame_role === 'last_frame') || null
        settings.firstFrameKey = selectedFirstFrame?.source_key || ''
        settings.firstFrameUrl = settings.firstFrameKey === 'current' ? segment.frame_url || '' : selectedFirstFrame?.url || ''
        settings.lastFrameKey = selectedLastFrame?.source_key || ''
        settings.lastFrameUrl = settings.lastFrameKey === 'current' ? segment.frame_url || '' : selectedLastFrame?.url || ''
        if (!segment.frame_url) clearPromptFrameRoleForKey(settings, 'current')
        settings.useCurrentFrame = Boolean(segment.frame_url && videoUsesCurrentFrame(selected))
        await storyApi.updateSegmentVideoSettings(segment.id, {
          videoReferenceAssetId: videoReference?.media_asset_id || null,
          useCurrentFrame: settings.useCurrentFrame,
          continuityMode: settings.continuityMode,
          firstFrameKey: settings.firstFrameKey,
          firstFrameUrl: settings.firstFrameUrl,
          lastFrameKey: settings.lastFrameKey,
          lastFrameUrl: settings.lastFrameUrl,
        })
      }
      closeVideoHistory()
      notice.value = `分镜 ${wb.shotLabel(segment)} 已切换到第 ${selected.version_no} 版视频`
    } catch (requestError) {
      error.value = requestError.message
    } finally {
      selectingVideoId.value = ''
    }
  }

  return {
    openVideoHistory,
    closeVideoHistory,
    initializeVideoEdit,
    previewVideoVersion,
    interpolateHistoryVideo,
    refreshRifeHistory,
    onVideoEditTimeUpdate,
    videoEditPercent,
    stopVideoEditDrag,
    applyVideoEditPointer,
    startVideoEditDrag,
    onVideoEditTrackPointerDown,
    nudgeVideoEditHandle,
    seekVideoEditTo,
    videoEditSelectedDuration,
    videoEditOutputDuration,
    videoEditValid,
    previewVideoEditSelection,
    upscalable480pSegments,
    upscalable1080pSegments,
    batchUpscaleHeight,
    batchUpscaleTargets,
    batchUpscaleRows,
    confirmBatchUpscale,
    runBatchUpscale,
    videoUpscaleTargets,
    submitVideoUpscale,
    submitVideoEdit,
    selectVideoVersion,
  }
}
