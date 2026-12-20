// @ts-check
/**
 * @param {import('./types').VideoLocalServiceDeps['store']} store
 * @param {Pick<ReturnType<typeof import('./video-local.cjs').createVideoLocalService>,
 *   'reviewCompletedCut'|'reviewCandidate'|'videoPending'|'runLocalVideo'>} videoLocal
 * @param {Pick<ReturnType<typeof import('./video-cloud.cjs').createVideoCloudService>, 'runCloudVideo'>} videoCloud
 */
function resumeVideos(store, videoLocal, videoCloud) {
  const videos = store.videosForRecovery()
  for (const video of videos) {
    if (video.status !== 'SUCCEEDED') continue
    if ((video.agent_review || video.continuity_source) && video.continuity_review?.status === 'pending') void videoLocal.reviewCompletedCut(video)
    if (video.candidate_only && video.appearance_review?.verdict === 'pending') void videoLocal.reviewCandidate(video)
  }
  for (const video of videos.filter((item) => item.local_h3_config && videoLocal.videoPending(item)).reverse()) videoLocal.runLocalVideo(video)
  for (const video of videos.filter((item) => item.cloud_h3_provider && videoLocal.videoPending(item))) {
    if (video.provider_task_id) void videoCloud.runCloudVideo(video)
    else {
      store.put('video', {
        ...video, status: 'FAILED',
        error_message: video.status === 'SUBMITTING' ? '提交结果待核对，请先查看云平台任务记录再重试' : '提交前应用已退出，请重新生成',
      }, video.segment_id || 'quick')
    }
  }
}

module.exports = { resumeVideos }
