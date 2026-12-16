// @ts-check
/** @import * as T from '@/studio/ports' */
import { bypassedFilmShotIds } from '../../../desktop/film-shot-participation.mjs'
import { localVideoThumbnailUrl } from '@/utils/videoThumbnail.js'
import { computed, reactive, ref, watch } from 'vue'
import { storyApi } from '@/api/story.js'

/** @param {Pick<T.Modules, 'session'>} deps */
export function useVideoStatus({ session }) {
  const { segments, project, episode, projectVideoStats, wb, activeStep, currentShot, error } = session

  // A failed take can leave the previously adopted video in the player.
  // Keep its error with the shot, independently of the selected video version.
  const videoErrors = reactive(/** @type {Map<string, { message: string, toast: string }>} */ (new Map()))
  const visibleShotId = computed(() => activeStep.value === 'shots' ? currentShot.value?.id : '')

  /** @param {string} id */
  function clearVideoToast(id) {
    if (videoErrors.get(id)?.toast === error.value) error.value = ''
  }
  watch(visibleShotId, clearVideoToast)
  watch(() => episode.value?.id, () => {
    for (const id of videoErrors.keys()) clearVideoToast(id)
    videoErrors.clear()
  })

  /** @param {string} id @param {string} [message] */
  function setVideoError(id, message = '') {
    clearVideoToast(id)
    if (!message) {
      videoErrors.delete(id)
      return
    }
    const shot = segments.value.find(item => item.id === id)
    if (!shot) return
    const toast = `分镜 ${wb.shotLabel(shot)} · ${message}`
    videoErrors.set(id, { message, toast })
    if (visibleShotId.value !== id) error.value = toast
  }

  const failedShotPosters = ref(new Set())

  const batchUpscaling = ref(null)

  const videoHistory = ref(null)
  const videoHistoryLoading = ref(false)
  const videoHistoryPlayer = ref(null)
  const videoHistoryList = ref(null)
  const videoEdit = ref(null)
  const videoUpscaleTarget = ref(null)
  const videoEditTrack = ref(null)
  const videoEditDragging = ref('')
  const videoEditActiveHandle = ref('end')
  const selectingVideoId = ref('')
  const pollingVideoIds = ref([])
  const persistingCompshareVideoIds = ref([])

  const segmentPlanTotalSeconds = computed(() => segments.value.reduce(
    (total, segment) => total + Number(segment.duration_seconds || 0),
    0,
  ))
  const projectPlannedSeconds = computed(() => (project.value.episodes || []).reduce(
    (sum, item) => item.id === episode.value?.id ? sum : sum + Number(item.planned_duration_seconds || 0),
    segmentPlanTotalSeconds.value,
  ))

  const completedVideoSegments = computed(() => segments.value.filter((item) => videoHasPlayableOutput(item.video)))
  const bypassedFilmShots = computed(() => bypassedFilmShotIds(segments.value))
  const completedFilmVideoSegments = computed(() => completedVideoSegments.value.filter(shot => !bypassedFilmShots.value.has(shot.id)))
  const projectYieldLabel = computed(() => {
    const generated = projectVideoStats.value.durationSeconds
    if (!generated) return '—'
    const current = completedVideoSegments.value.reduce((sum, shot) => sum + Number(shot.duration_seconds || 0), 0)
    const produced = (project.value.episodes || []).reduce((sum, item) =>
      item.id === episode.value?.id ? sum : sum + Number(item.produced_design_seconds || 0), current)
    return `${Number((100 * produced / generated).toFixed(1))}%`
  })
  const completedVideos = computed(() => completedVideoSegments.value.length)
  async function refreshProjectVideoStats() {
    const id = project.value?.id
    if (!id) return
    try {
      const detail = await storyApi.project(id)
      if (project.value?.id === id && detail?.video_generation_stats) {
        project.value.video_generation_stats = detail.video_generation_stats
      }
    } catch {
    }
  }

  /** @param {T.Video} video */
  function videoUsesPreviousTail(video) {
    return (video?.reference_assets_json || []).some((item) => item?.purpose === 'continuity_frame')
  }

  /** @param {T.Video} video */
  function videoContinuityMode(video) {
    const strict = (video?.reference_assets_json || []).some((item) => (
      ['continuity_frame', 'frame_input'].includes(item?.purpose) && item?.mode === 'STRICT_FIRST_FRAME'
    )) || video?.usage_json?.continuity_mode === 'STRICT_FIRST_FRAME'
    return strict ? 'STRICT_FIRST_FRAME' : 'REFERENCE'
  }

  /** @param {T.Video} video */
  function videoContinuityReferences(video) {
    return (video?.reference_assets_json || []).filter((item) => item?.purpose === 'continuity_frame')
  }

  /** @param {T.Video} video */
  function videoFrameInputs(video) {
    const references = (video?.reference_assets_json || []).filter((item) => (
      ['first_frame', 'last_frame'].includes(item?.frame_role)
    ))
    if (references.length) return references
    const metadataInputs = video?.usage_json?.frame_inputs
    return Array.isArray(metadataInputs) ? metadataInputs : []
  }

  /** @param {T.Video} video */
  function videoCustomReference(video) {
    return (video?.reference_assets_json || []).find((item) => item?.purpose === 'custom_reference') || null
  }

  /** @param {T.Video} video */
  function videoUsesSceneReference(video) {
    return (video?.reference_assets_json || []).some((item) => item?.purpose === 'scene')
  }

  /** @param {T.Video} video */
  function videoUsesCurrentFrame(video) {
    if (video?.billing_mode === 'LOCAL_H3' && typeof video.request_json?.useCurrentFrame === 'boolean') {
      return video.request_json.useCurrentFrame
    }
    const firstFrame = videoFrameInputs(video).find((item) => item.frame_role === 'first_frame')
    if (firstFrame) return firstFrame.source_key === 'current'
    if (video?.cloud_h3_provider) return (video.reference_assets_json || []).some(item=>item.purpose==='current_frame')
    // MiniMax H3's first_frame_url is an extracted output preview after the task
    // completes, not a user-selected generation frame input.
    if (video?.credential_mode === 'LOCAL_COMPSHARE') return false
    return Boolean(video?.first_frame_url) && !videoUsesPreviousTail(video)
      && !(video?.reference_assets_json || []).length
  }

  /** @param {T.Video} video */
  function videoHasPlayableOutput(video) {
    const providerCompleted = h3ProviderSucceeded(video)
    return Boolean(video?.output_url && (['SUCCEEDED', 'STALE'].includes(video.status) || providerCompleted))
  }

  /** @param {T.Shot} segment */
  function shotVideoDownloadName(segment) {
    const version = segment.video.version_no ? `-第${segment.video.version_no}版` : ''
    const extension = /\.webm(?:[?#]|$)/i.test(segment.video.output_url) ? 'webm' : 'mp4'
    return `分镜-${wb.shotLabel(segment)}${version}.${extension}`
  }

  /** @param {T.Shot} segment */
  function shotVideoTask(segment) {
    return segment.pending_local_video || segment.video
  }

  /** @param {T.Video} video */
  function canCancelShotVideo(video) {
    return video?.cloud_h3_provider === 'vgenv' && video.status === 'QUEUED' && Boolean(video.provider_task_id)
  }

  /** @param {T.Shot} segment */
  function confirmCancelShotVideo(segment) {
    const task = shotVideoTask(segment)
    if (!canCancelShotVideo(task)) return
    wb.ask('取消生成', '确认取消当前视频生成？', () => wb.cancelVideo(segment.id, task.id))
  }

  /** @param {T.Shot} segment */
  function shotVideoProcessing(segment) {
    return ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(shotVideoTask(segment)?.status)
  }

  /** @param {T.Video} video */
  function videoMotionReference(video) {
    return (video?.reference_assets_json || []).find((item) => (
      item?.purpose === 'motion_reference' && item?.media_type === 'video'
    )) || null
  }

  /** @param {T.Video} video */
  function h3ProviderSucceeded(video) {
    return video?.credential_mode === 'LOCAL_COMPSHARE'
      && String(video?.usage_json?.provider_status || '').toLowerCase() === 'succeeded'
  }

  /** @param {T.Video} video */
  function previousTailReady(video) {
    return Boolean(video?.last_frame_url && (
      ['SUCCEEDED', 'STALE'].includes(video.status) || h3ProviderSucceeded(video)
    ))
  }

  /** @param {T.Video} video @param {T.Shot} segment */
  function segmentVideoPoster(video, segment) {
    const urls = [
      videoHasPlayableOutput(video) && localVideoThumbnailUrl(video),
      video?.last_frame_url,
      video?.first_frame_url,
      segment?.frame_url,
    ]
    return urls.find(url => url && !failedShotPosters.value.has(url)) || ''
  }

  /** @param {T.Shot} segment */
  function timelinePreview(segment) {
    return segmentVideoPoster(segment.video, segment)
  }

  return {
    videoUsesPreviousTail, bypassedFilmShots, videoHasPlayableOutput, completedFilmVideoSegments,
    completedVideoSegments, timelinePreview, previousTailReady, h3ProviderSucceeded,
    completedVideos, videoContinuityMode, videoContinuityReferences, videoFrameInputs,
    videoCustomReference, videoMotionReference, videoUsesCurrentFrame, videoHistory, videoEdit,
    videoHistoryLoading, videoHistoryPlayer, videoHistoryList, videoEditTrack, videoEditDragging,
    videoEditActiveHandle, videoUpscaleTarget, batchUpscaling, selectingVideoId,
    videoUsesSceneReference, failedShotPosters, shotVideoProcessing, pollingVideoIds,
    persistingCompshareVideoIds, refreshProjectVideoStats, projectPlannedSeconds,
    projectYieldLabel, segmentVideoPoster, shotVideoDownloadName, shotVideoTask,
    canCancelShotVideo, confirmCancelShotVideo, videoErrors, setVideoError,
  }
}
