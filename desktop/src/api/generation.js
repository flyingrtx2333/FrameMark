// @ts-check
/** @import * as T from '../../shared/types/api.d.ts' */
import { jobPath } from './jobPolling.js'
import { request, requestNdjson } from './transport.js'
import { createCompshareH3Client } from './compshare-h3.js'

export const {
  loadCompshareH3Settings,
  createCompshareH3Video,
  getCompshareH3Video,
  syncCompshareH3SegmentVideo,
} = createCompshareH3Client((path, options) => request(path, options))

/** @template T @param {string} url @returns {Promise<T[]>} */
async function requestItems(url) {
  /** @type {T[] | {items:T[]}} */
  const data = await request(url)
  return Array.isArray(data) ? data : data?.items || []
}

/** @type {T.GenerationApi} */
export const generationApi = {
  generateStoryboards: (episodeId) =>
    request(`/api/story/episodes/${episodeId}/storyboards/generate`, { method: 'POST' }),
  regenerateSegment: (segmentId, chain = false, payload = null) =>
    request(`/api/story/segments/${segmentId}/${chain ? 'regenerate-chain' : 'regenerate'}`, {
      method: 'POST', body: payload ? JSON.stringify(payload) : undefined,
    }),
  approveFrame: (segmentId) => request(`/api/story/segments/${segmentId}/approve-frame`, { method: 'POST' }),
  imageOptions: () => request('/api/story/image-options'),
  videoOptions: () => request('/api/story/video-options'),
  quickVideos: (limit = 12) => request(`/api/story/quick-videos?${new URLSearchParams({ limit: String(limit) })}`),
  quickVideoConversation: ({ limit = 1, cursor = null } = {}) => {
    const params = new URLSearchParams({ limit: String(limit) })
    if (cursor?.created_at && cursor?.id) {
      params.set('before_created_at', cursor.created_at)
      params.set('before_id', cursor.id)
    }
    return request(`/api/story/quick-videos/conversation?${params}`)
  },
  quickVideoHistory: (params = {}) => request(`/api/story/quick-videos/history?${new URLSearchParams(params)}`),
  generationHistory: (params = {}) => request(`/api/story/generation-history?${new URLSearchParams(params)}`),
  generationHistoryOverview: (params = {}) => request(`/api/story/generation-history/overview?${new URLSearchParams(params)}`),
  syncGenerationPrices: (manual = false) => request('/api/story/generation-history/sync-prices', {
    method: 'POST', body: JSON.stringify({ manual }),
  }),
  aiUsageOverview: (params = {}) => request(`/api/story/ai-usage/overview?${new URLSearchParams(params)}`),
  quickVideo: (videoId) => request(`/api/story/quick-videos/${videoId}`),
  deleteQuickVideo: (videoId) => request(`/api/story/quick-videos/${videoId}`, { method: 'DELETE' }),
  polishQuickVideo: (payload, onEvent) => requestNdjson('/api/story/quick-videos/polish/stream', {
    method: 'POST', body: JSON.stringify(payload),
  }, onEvent),
  quickVideoPolishAudits: (params = {}) => request(`/api/story/quick-videos/polish-audits?${new URLSearchParams(params)}`),
  generateQuickVideo: (payload) => request('/api/story/quick-videos', {
    method: 'POST', body: JSON.stringify(payload),
  }),
  generateVideo: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/videos`, { method: 'POST', body: JSON.stringify(payload) }),
  previewVideoPrompt: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/video-prompt-preview`, { method: 'POST', body: JSON.stringify(payload) }),
  optimizeVideoPrompt: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/video-prompt-optimize`, { method: 'POST', body: JSON.stringify(payload) }),
  generateCompshareH3Video: (payload) => createCompshareH3Video(payload),
  syncCompshareH3SegmentVideo: (segmentId, task) => syncCompshareH3SegmentVideo(segmentId, task),
  selectContinuityFrame: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/continuity-frame`, { method: 'POST', body: JSON.stringify(payload) }),
  continuityVideos: (segmentId, { projectId = '', keyword = '' } = {}) => requestItems(
    `/api/story/segments/${segmentId}/continuity-videos?${new URLSearchParams({ project_id: projectId, keyword })}`,
  ),
  referenceVideos: (segmentId, { projectId = '', keyword = '' } = {}) => requestItems(
    `/api/story/segments/${segmentId}/reference-videos?${new URLSearchParams({ project_id: projectId, keyword })}`,
  ),
  selectReferenceVideoClip: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/reference-video-clip`, { method: 'POST', body: JSON.stringify(payload) }),
  updateSegmentVideoSettings: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/video-settings`, { method: 'PATCH', body: JSON.stringify(payload) }),
  importSegmentVideo: (segmentId, payload) => request(`/api/story/segments/${segmentId}/external-videos`, {
    method:'PUT', body:JSON.stringify(payload),
  }),
  segmentVideoHistory: (segmentId) => request(`/api/story/segments/${segmentId}/videos`),
  saveVideoNote: (segmentId, videoId, note) =>
    request(`/api/story/segments/${segmentId}/videos/${videoId}/note`, {
      method: 'PUT', body: JSON.stringify({ note }),
    }),
  selectSegmentVideo: (segmentId, videoId) =>
    request(`/api/story/segments/${segmentId}/videos/${videoId}/current`, { method: 'PUT' }),
  interpolateSegmentVideo: (segmentId, videoId, fps, historyOnly) =>
    request(`/api/story/segments/${segmentId}/videos/${videoId}/interpolate`, {
      method: 'POST', body: JSON.stringify({ fps, historyOnly }),
    }),
  interpolateEpisodeVideos: (episodeId, targets, fps) =>
    request(`/api/story/episodes/${episodeId}/video-interpolations`, {
      method: 'POST', body: JSON.stringify({ targets, fps }),
    }),
  submitVideoUpscale: (episodeId, payload) => request(`/api/story/episodes/${episodeId}/video-upscales`, {
    method: 'POST', body: JSON.stringify(payload),
  }),
  editSegmentVideo: (segmentId, videoId, payload) =>
    request(`/api/story/segments/${segmentId}/videos/${videoId}/edits`, {
      method: 'POST', body: JSON.stringify(payload),
    }),
  video: (videoId) => String(videoId || '').startsWith('compshare-h3:')
    ? getCompshareH3Video(videoId)
    : request(`/api/story/videos/${videoId}`),
  job: (jobId) => request(jobPath(jobId)),
}
