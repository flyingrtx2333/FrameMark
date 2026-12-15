// @ts-check
import { onBeforeUnmount } from 'vue'
import { storyApi } from '../../api/story'

/** @param {import('../../../shared/types/studio.d.ts').ContinuityFramePickerDeps} deps */
export function useContinuityFramePicker({ session, pickers }) {
  const { continuityFramePicker } = pickers
  const { error } = session
  let continuityFrameSearchTimer = 0
  onBeforeUnmount(closeContinuityFramePicker)

  function closeContinuityFramePicker() {
    window.clearTimeout(continuityFrameSearchTimer)
    continuityFramePicker.value = null
  }

  async function loadContinuityFrameVideos({ preserveSelection = false } = {}) {
    const picker = continuityFramePicker.value
    if (!picker) return
    const requestId = ++picker.sourceRequestId
    picker.sourceLoading = true
    error.value = ''
    try {
      const videos = await storyApi.continuityVideos(picker.segment.id, {
        projectId: picker.projectId,
        keyword: picker.keyword,
      })
      if (!continuityFramePicker.value || picker.sourceRequestId !== requestId) return
      const current = preserveSelection ? picker.selectedVideo : null
      const selectedVideo = (current && videos.find((video) => video.id === current.id))
        || videos.find((video) => video.id === picker.previous?.video?.id)
        || videos[0]
        || null
      picker.videos = videos
      if (selectedVideo !== picker.selectedVideo) {
        picker.selectedVideo = selectedVideo
        const duration = Number(selectedVideo?.duration_seconds || picker.segment.duration_seconds || 5)
        picker.durationSeconds = duration
        picker.timeSeconds = Math.max(0, duration - 0.04)
      }
    } catch (requestError) {
      if (continuityFramePicker.value && picker.sourceRequestId === requestId) error.value = requestError.message || '读取视频失败'
    } finally {
      if (continuityFramePicker.value && picker.sourceRequestId === requestId) picker.sourceLoading = false
    }
  }

  function onContinuityFrameProjectChange() {
    void loadContinuityFrameVideos()
  }

  function queueContinuityFrameSearch() {
    window.clearTimeout(continuityFrameSearchTimer)
    continuityFrameSearchTimer = window.setTimeout(() => {
      void loadContinuityFrameVideos({ preserveSelection: true })
    }, 260)
  }

  return {
    closeContinuityFramePicker,
    loadContinuityFrameVideos,
    onContinuityFrameProjectChange,
    queueContinuityFrameSearch,
  }
}
