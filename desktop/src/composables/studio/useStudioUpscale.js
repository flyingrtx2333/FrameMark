// @ts-check
/** @import * as T from '@/studio/ports' */
import { computed } from 'vue'
import { storyApi } from '@/api/story.js'
import { waitForJob, requireCompleted } from '@/api/jobs.js'
import { creativeAgentTaskChat, openCreativeAgent } from '@/composables/creativeAgent.js'

/** @param {T.Shot} segment */
export function videoResolutionHeight(segment) {
  const res = String(segment.video?.resolution || '').trim().toLowerCase()
  return Number.parseInt(res, 10) || 0
}

/** @param {T.StudioUpscaleDeps} deps */
export function useStudioUpscale({ editor, session, status, jobs, film }) {
  const { route, episode, agentPanel, error, wb } = session
  const { completedVideoSegments, videoHistory, videoUpscaleTarget, batchUpscaling, videoHasPlayableOutput } = status
  const { filmDimensions } = film
  const { refreshEpisodeInPlace } = jobs
  const { closeVideoHistory } = editor
  const upscalable480pSegments = computed(() => completedVideoSegments.value.filter(segment => videoResolutionHeight(segment) === 480))
  const upscalable1080pSegments = computed(() => {
    if (!completedVideoSegments.value.length || upscalable480pSegments.value.length) return []
    return completedVideoSegments.value.filter(segment => {
      const h = videoResolutionHeight(segment)
      return h >= 768 && h < 1080
    })
  })

  const batchUpscaleHeight = computed(() => batchUpscaling.value?.targetHeight || (upscalable480pSegments.value.length ? 768 : 1080))
  const batchUpscaleTargets = computed(() => batchUpscaleHeight.value === 768 ? upscalable480pSegments.value : upscalable1080pSegments.value)
  const batchUpscaleRows = computed(() => batchUpscaleTargets.value.map(segment => {
    const size = filmDimensions.get(segment.video.output_url)
    const height = size ? Math.min(size.width, size.height) : videoResolutionHeight(segment)
    return { id: segment.id, label: wb.shotLabel(segment), size, resolution: height + 'P' }
  }))

  /** @param {number} targetHeight */
  function confirmBatchUpscale(targetHeight) {
    const targets = [...batchUpscaleTargets.value]
    if (!targets.length || batchUpscaling.value) return
    wb.ask(
      `批量超分到 ${targetHeight}P`,
      `将当前 ${targets.length} 个分镜视频依次超分辨率到 ${targetHeight}P，并自动设为各镜头当前采用版本？`,
      () => { void runBatchUpscale(targets, targetHeight) },
    )
  }

  /** @param {string} episodeId @param {T.TakeTarget[]} targets @param {number} targetHeight */
  async function submitUpscaleToAgent(episodeId, targets, targetHeight, adopt = false) {
    const chatId = agentPanel.value?.workspaceChatId()
    const { job, chat } = await storyApi.submitVideoUpscale(episodeId, { targets, targetHeight, adopt, chatId })
    creativeAgentTaskChat.value = chat
    if (route.params.episodeId === episodeId) openCreativeAgent()
    return job
  }

  /** @param {T.Shot[]} targets @param {number} targetHeight */
  async function runBatchUpscale(targets, targetHeight) {
    if (!targets.length || batchUpscaling.value || videoUpscaleTarget.value) return
    const episodeId = episode.value.id
    batchUpscaling.value = { targetHeight, total: targets.length, done: 0 }
    error.value = ''
    let job
    try {
      job = await submitUpscaleToAgent(episodeId, targets.map(segment => ({
        segmentId: segment.id, videoId: segment.video.id,
      })), targetHeight, true)
      const result = await waitForJob(job, {
        signal:session.signal, interval:1700, active:() => route.params.episodeId === episodeId,
        onUpdate(next) { batchUpscaling.value.done = next.completed_count || 0 },
      })
      if (!result) return
      requireCompleted(result,'超分失败')
      await refreshEpisodeInPlace()
    } catch (requestError) {
      if (route.params.episodeId === episodeId) error.value = requestError.message || (job ? '超分失败' : '提交超分任务失败')
    } finally {
      if (route.params.episodeId === episodeId) batchUpscaling.value = null
    }
  }

  /** @param {T.Video} video */
  function videoUpscaleTargets(video) {
    if (!videoHasPlayableOutput(video)) return []
    const resolution = String(video.resolution || '').trim().toLowerCase()
    if (resolution.endsWith('k')) return []
    const sourceHeight = Number.parseInt(resolution, 10) || 0
    return [768, 1080].filter(target => target > sourceHeight)
  }

  /** @param {number} targetHeight */
  async function submitVideoUpscale(targetHeight) {
    const history = videoHistory.value
    if (batchUpscaling.value || videoUpscaleTarget.value || !videoUpscaleTargets(history?.preview).includes(targetHeight)) return
    const episodeId = episode.value.id
    videoUpscaleTarget.value = targetHeight
    history.upscaleStatus = { message: '正在提交超分…' }
    try {
      await submitUpscaleToAgent(episodeId, [{ segmentId: history.segment.id, videoId: history.preview.id }], targetHeight)
      if (videoHistory.value === history) closeVideoHistory()
    } catch (requestError) {
      const message = requestError.message || '提交超分任务失败'
      history.upscaleStatus = { message, failed: true }
      if (videoHistory.value !== history && route.params.episodeId === episodeId) error.value = message
    } finally {
      videoUpscaleTarget.value = null
    }
  }

  return {
    upscalable480pSegments,
    upscalable1080pSegments,
    batchUpscaleHeight,
    batchUpscaleTargets,
    batchUpscaleRows,
    confirmBatchUpscale,
    runBatchUpscale,
    videoUpscaleTargets,
    submitVideoUpscale,
  }
}
