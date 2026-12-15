// @ts-check
/** @import {ProjectRecord} from '../../shared/types/domain.d.ts' */
import { ref } from 'vue'
import { localVideoThumbnailUrl } from '@/utils/videoThumbnail.js'

export function useProjectCover() {
  const failedProjectMedia = ref(new Set())
  /** @param {ProjectRecord} project */
  function projectCoverImage(project) {
    const explicit = project?.cover_url
    if (explicit && !failedProjectMedia.value.has(explicit)) return explicit
    if (projectCoverVideo(project)) return ''
    const auto = project?.auto_cover
    const urls = [localVideoThumbnailUrl(auto?.video), auto?.video?.first_frame_url, auto?.frame_url]
    return urls.find(url => url && !failedProjectMedia.value.has(url)) || ''
  }

  /** @param {ProjectRecord} project */
  function projectCoverVideo(project) {
    const url = String(project?.cover_video_url || '')
    return url && !failedProjectMedia.value.has(url) ? url : ''
  }

  /** @param {string} url */
  function markProjectMediaFailed(url) {
    if (!url) return
    failedProjectMedia.value = new Set([...failedProjectMedia.value, String(url)])
  }

  return { projectCoverImage, projectCoverVideo, markProjectMediaFailed, reset: () => failedProjectMedia.value.clear() }
}
