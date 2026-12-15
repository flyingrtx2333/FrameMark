// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { isCompshareVideo } from '@/composables/studio/useShotVideoExecution.js'
import { isCompshareH3Enabled } from '@/api/story.js'

/** @param {Pick<T.Modules, 'session' | 'status' | 'execution' | 'delivery' | 'jobs'>} deps */
export function resumeEpisodeJobs({ session, status, execution, delivery, jobs }) {
  const { signal, comicPreparation, comicPreparationPending } = session
  const { videoHasPlayableOutput } = status
  const { pollVideo, resumeCompshareVideo } = execution
  const { trackComicPreparation } = jobs
  const { pollExportJob, pollCoverJob } = delivery
  /** @param {() => void} action */
  function defer(action) {
    window.setTimeout(() => { if (!signal.aborted) action() }, 0)
  }

  /** @param {T.EpisodeView} payload */
  return function resume(payload) {
    for (const segment of payload.segments || []) {
      if (segment.pending_local_video) {
        defer(() => pollVideo(segment.pending_local_video.id, segment.id))
        continue
      }
      if (isCompshareVideo(segment.video) && isCompshareH3Enabled() && segment.video?.provider_request_id) {
        const stillProcessing = ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(segment.video.status)
        const persistenceIncomplete = segment.video.status === 'SUCCEEDED'
          && (!videoHasPlayableOutput(segment.video) || !segment.video.last_frame_url)
        if (stillProcessing || persistenceIncomplete) {
          defer(() => resumeCompshareVideo(segment, { notify: false }))
        }
        continue
      }
      if (segment.video && ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(segment.video.status)) {
        defer(() => pollVideo(segment.video.id, segment.id))
      }
    }
    comicPreparation.value = (payload.jobs || []).filter(job => job.job_type === 'COMIC_ANALYSIS').at(-1) || null
    if (comicPreparationPending.value) void trackComicPreparation(comicPreparation.value, payload.id)
    if (payload.latest_export && ['PENDING', 'RUNNING'].includes(payload.latest_export.status)) {
      defer(() => pollExportJob(payload.latest_export))
    }
    if (payload.latest_cover_job && ['PENDING', 'RUNNING'].includes(payload.latest_cover_job.status)) {
      defer(() => pollCoverJob(payload.latest_cover_job))
    }
  }
}
