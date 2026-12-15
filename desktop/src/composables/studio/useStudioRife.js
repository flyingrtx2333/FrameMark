// @ts-check
/** @import * as T from '@/studio/ports' */
import { watch } from 'vue'
import { storyApi } from '../../api/story'
import { waitForJob, requireCompleted } from '@/api/jobs.js'

/** @param {T.StudioRifeDeps} deps */
export function useStudioRife({ callbacks, session, status, jobs, film, timeline }) {
  const { episode, segments, activeStep, notice, error, wb } = session
  const { currentFilmClip, filmShotVideoId, filmPlayer, rifeTask, startingRife, rifeBusy } = film
  const { filmPlayheadOffset, seekFilmPreview } = timeline
  const { videoHistory } = status
  const { applyEpisodePayloadInPlace } = jobs
  const { refreshRifeHistory } = callbacks
  /** @param {T.Job} task */
  async function syncRifeVideos(task) {
    const payload = await storyApi.episode(task.episode_id)
    if (session.signal.aborted || episode.value?.id !== task.episode_id || rifeTask.value?.id !== task.id) return
    const current = currentFilmClip.value
    const updated = payload.segments.find((shot) => shot.id === current?.segmentId)
    const resume = activeStep.value === 'film' && filmShotVideoId.value && updated?.video?.id !== filmShotVideoId.value
    const position = filmPlayheadOffset.value
    const playing = filmPlayer.value?.playing
    applyEpisodePayloadInPlace(payload)
    if (resume && currentFilmClip.value?.id === current.id) await seekFilmPreview(position, playing)
  }

  /** @param {T.TakeTarget[]} targets @param {Error} reason */
  function showRifeError(targets, reason) {
    const history = videoHistory.value
    if (history && targets.some((target) => target.segmentId === history.segment.id)) {
      history.upscaleStatus = { message: reason.message, failed: true }
    } else {
      error.value = reason.message
    }
  }

  /** @param {T.Job} task */
  async function followRife(task) {
    const id = task.id
    rifeTask.value = task
    try {
      const result = await waitForJob(task, {
        signal:session.signal, interval:1500, active:() => rifeTask.value?.id === id,
        async onUpdate(next, previous) {
          rifeTask.value = next
          if (next !== previous && (next.completed_count > (previous.completed_count || 0) || next.status === 'DONE')) {
            await syncRifeVideos(next)
          }
        },
      })
      if (!result) return
      task = requireCompleted(result,'补帧失败')
      const { results, failures, skipped, adopted, fps, version } = task.result_json
      if (results) {
        const count = results.filter((item) => item.adopted).length
        notice.value = [
          `已采用 ${count} 镜 · ${fps} FPS`,
          skipped && `跳过 ${skipped} 镜`,
          results.length > count && `${results.length - count} 镜已存入历史`,
        ].filter(Boolean).join('，')
        if (failures.length) {
          const labels = failures
            .map((item) => segments.value.find((shot) => shot.id === item.segmentId))
            .filter(Boolean)
            .map((shot) => wb.shotLabel(shot))
          error.value = `${labels.join('、') || failures.length + ' 镜'} 补帧失败，${failures[0].error}`
        }
      } else {
        const shot = segments.value.find((item) => item.id === task.payload_json.targets[0].segmentId)
        const name = shot ? `镜头 ${wb.shotLabel(shot)}` : '分镜'
        notice.value = adopted
          ? `${name} 已采用 ${fps} FPS · V${version}`
          : `${name} ${fps} FPS · V${version} 已存入历史`
      }
      await refreshRifeHistory(task)
    } catch (reason) {
      if (rifeTask.value?.id === id) showRifeError(task.payload_json.targets, reason)
    } finally {
      if (rifeTask.value?.id === id) rifeTask.value = null
    }
  }

  /** @param {T.TakeTarget[]} targets @param {number} fps */
  async function startRife(targets, fps) {
    const id = episode.value?.id
    if (!id || !targets.length || rifeBusy.value) return
    startingRife.value = true
    error.value = ''
    try {
      const task = targets.length === 1
        ? await storyApi.interpolateSegmentVideo(targets[0].segmentId, targets[0].videoId, fps, targets[0].historyOnly)
        : await storyApi.interpolateEpisodeVideos(id, targets, fps)
      if (episode.value?.id === id) void followRife(task)
    } catch (reason) {
      if (episode.value?.id === id) showRifeError(targets, reason)
    } finally {
      startingRife.value = false
    }
  }

  watch(() => episode.value?.id, (_id, _, cleanup) => {
    cleanup(() => { rifeTask.value = null })
    const task = episode.value?.jobs?.find((item) => item.job_type === 'VIDEO_EDIT'
      && item.payload_json?.mode === 'RIFE' && ['PENDING', 'RUNNING'].includes(item.status))
    if (task) void followRife(task)
  })

  return {
    syncRifeVideos,
    followRife,
    showRifeError,
    startRife,
  }
}
