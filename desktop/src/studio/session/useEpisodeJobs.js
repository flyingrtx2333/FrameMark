// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { previewHidden } from '@/composables/previewVisibility.js'
import { onBeforeUnmount, watch } from 'vue'
import { storyApi } from '@/api/story.js'

/** @param {Pick<T.Modules, 'session' | 'drafts'> & {callbacks:{pollVideo:T.Modules['execution']['pollVideo']}}} deps */
export function useEpisodeJobs({ session, drafts, callbacks }) {
  const { pollVideo } = callbacks
  const { signal, activeJob, refreshCreatorProfile, notice, load, currentShot, segments, route, comicPreparation,
    error, episode, activeStep, jobRunning, preparingJob, backgroundJobId, wb } = session
  const { recentlyAiWritten, segmentDrafts, segmentSettings, aiPromptHistory, aiPromptProposalDialog } = drafts

  let comicPollId = ''
  onBeforeUnmount(() => { comicPollId = '' })

  /** @param {T.Job} job */
  async function pollJob(job) {
    activeJob.value = job
    while (['PENDING', 'RUNNING'].includes(activeJob.value.status)) {
      await new Promise((resolve) => window.setTimeout(resolve, 1200))
      if (signal.aborted) return
      activeJob.value = await storyApi.job(activeJob.value.id)
      if (signal.aborted) return
    }
    if (activeJob.value.status === 'FAILED') throw new Error(activeJob.value.error_message || 'AI 任务失败')
    await refreshCreatorProfile().catch(() => {})
    notice.value = activeJob.value.job_type === 'STORYBOARD_GENERATE'
      ? `已生成 ${activeJob.value.result_json.segment_count} 个分镜`
      : activeJob.value.message || '任务完成'
    if (['SEGMENT_AI_WRITE', 'STORYBOARD_FIRST_FRAME', 'STORYBOARD_FIRST_FRAMES'].includes(activeJob.value.job_type)) {
      await refreshEpisodeInPlace()
    } else {
      await load()
    }
    if (activeJob.value.job_type === 'SEGMENT_AI_WRITE') {
      const proposals = activeJob.value.result_json?.proposals || []
      if (proposals.length) {
        const proposal = proposals.find(item => item.segment_id === currentShot.value?.id) || proposals[0]
        const segment = segments.value.find(item => item.id === proposal.segment_id)
        if (segment) openAiPromptProposal(segment, proposal)
        notice.value = ''
      } else {
        recentlyAiWritten.value = activeJob.value.result_json?.segment_ids || []
        window.setTimeout(() => { recentlyAiWritten.value = [] }, 3200)
      }
    }
  }

  /** @param {T.Job} initial @param {string} episodeId */
  async function trackComicPreparation(initial, episodeId) {
    if (comicPollId === initial.id) return
    comicPollId = initial.id
    const isCurrent = () => comicPollId === initial.id && route.params.episodeId === episodeId
    let current = initial
    try {
      while (isCurrent() && ['PENDING', 'RUNNING'].includes(current.status)) {
        await new Promise(resolve => window.setTimeout(resolve, 1600))
        if (!isCurrent()) return
        current = await storyApi.job(initial.id)
        if (isCurrent()) comicPreparation.value = current
      }
      if (isCurrent() && current.status === 'DONE') {
        await load()
        if (isCurrent()) notice.value = '剧情、修图和角色参考已保存，视频已进入队列'
      }
    } catch (reason) {
      if (isCurrent()) error.value = reason.message
    } finally {
      if (comicPollId === initial.id) comicPollId = ''
    }
  }

  async function retryComicPreparation() {
    error.value = ''
    try {
      comicPreparation.value = await storyApi.retryComicAnalysis(episode.value.id)
      void trackComicPreparation(comicPreparation.value, episode.value.id)
    } catch (reason) {
      error.value = reason.message
    }
  }

  /** @param {T.EpisodeView} payload */
  function applyEpisodePayloadInPlace(payload) {
    if (!payload) return
    if (!episode.value) {
      episode.value = payload
      return
    }
    const current = episode.value
    const currentSegments = new Map((current.segments || []).map((segment) => [segment.id, segment]))
    const mergedSegments = (payload.segments || []).map((segment) => {
      const existing = currentSegments.get(segment.id)
      if (!existing) return segment
      const draft = segmentDrafts.value[segment.id]
      if (draft && draft.videoPrompt === existing.video_prompt) draft.videoPrompt = segment.video_prompt
      const settings = segmentSettings.value[segment.id]
      if (settings && segment.duration_seconds > 0) settings.durationSeconds = Number(segment.duration_seconds)
      Object.assign(existing, segment)
      return existing
    })
    const currentProject = current.project || {}
    Object.assign(currentProject, payload.project || {})
    Object.assign(current, payload, {
      project: currentProject,
      segments: mergedSegments,
    })
  }

  async function refreshEpisodeInPlace() {
    const id = episode.value?.id
    if (!id || signal.aborted) return
    const payload = await storyApi.episode(id)
    if (!signal.aborted && episode.value?.id === id) applyEpisodePayloadInPlace(payload)
  }

  watch(() => !previewHidden.value && activeStep.value === 'shots' && episode.value?.id, (id, _, onCleanup) => {
    if (!id) return
    let stopped = false
    /** @type {number} */
    let timer
    async function sync() {
      try {
        const states = await storyApi.shotVideoState(id)
        if (stopped) return
        const shots = new Map(segments.value.map(shot => [shot.id, shot]))
        let needsRefresh = false
        for (const { segment_id, active_id, current_id, duration_seconds } of states) {
          const shot = shots.get(segment_id)
          if (!shot) continue
          const taskId = active_id || shot.pending_local_video?.id
          if (taskId) void pollVideo(taskId, segment_id)
          if ((shot.current_video_id || null) !== current_id
            || duration_seconds != null && Number(shot.duration_seconds) !== Number(duration_seconds)) needsRefresh = true
        }
        if (needsRefresh) await refreshEpisodeInPlace()
      } catch { /* Retry on the next pass while the shot workspace is open. */ }
      finally { if (!stopped) timer = window.setTimeout(sync, 2500) }
    }
    onCleanup(() => { stopped = true; window.clearTimeout(timer) })
    void sync()
  }, { immediate:true })

  /** @param {() => Promise<T.Job>} action */
  async function run(action) {
    if (jobRunning.value) return
    error.value = ''
    notice.value = ''
    preparingJob.value = true
    backgroundJobId.value = ''
    try {
      const job = await action()
      wb.confirm = null
      wb.confirming = false
      preparingJob.value = false
      await pollJob(job)
      return true
    } catch (requestError) {
      error.value = requestError.message
      if (activeJob.value && !['PENDING', 'RUNNING'].includes(activeJob.value.status)) activeJob.value = null
    } finally {
      preparingJob.value = false
    }
  }

  /** @param {T.Shot} segment */
  function openAiPromptProposal(segment, proposal = aiPromptHistory.value[segment.id]) {
    if (!proposal?.video_prompt) return
    aiPromptProposalDialog.value = { segment, prompt: proposal.video_prompt, framing:proposal.framing }
  }

  return {
    run, applyEpisodePayloadInPlace, trackComicPreparation, refreshEpisodeInPlace,
    openAiPromptProposal, retryComicPreparation,
  }
}
