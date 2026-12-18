// @ts-check
/** @import * as T from '../../shared/types/api.d.ts' */
import { request } from './transport.js'
import { unpackEpisode } from '../../shared/contracts/episode-transfer.mjs'

/** @type {T.ProjectsApi & T.ProjectCastApi & T.SegmentsApi & T.AgentApi} */
export const projectsApi = {
  episodePicker: projectId => request(`/api/story/projects/${projectId}/episodes`),
  resumeEpisode: (projectId, episodeId, step) => request(`/api/story/projects/${projectId}/episodes/${episodeId}/resume`,
    { method:'PUT', body:JSON.stringify({ step }), keepalive:true }),
  completeEpisode: (projectId, episodeId, completed) => request(`/api/story/projects/${projectId}/episodes/${episodeId}/completion`,
    { method:'PUT', body:JSON.stringify({ completed }) }),
  createEpisode: (projectId, title) => request(`/api/story/projects/${projectId}/episodes`, { method: 'POST', body: JSON.stringify({ title }) }),
  renameProjectCast: (projectId, id, name, description) => request(`/api/story/projects/${projectId}/cast/${id}/name`, { method: 'PATCH', body: JSON.stringify({ name, description }) }),
  projectCast: (projectId) => request(`/api/story/projects/${projectId}/cast`),
  createProjectCast: (projectId, payload) => request(`/api/story/projects/${projectId}/cast`, { method: 'POST', body: JSON.stringify(payload) }),
  updateProjectCast: (projectId, id, payload) => request(`/api/story/projects/${projectId}/cast/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteProjectCast: (projectId, id) => request(`/api/story/projects/${projectId}/cast/${id}`, { method: 'DELETE' }),
  bootstrap: () => request('/api/story/bootstrap'),
  projects: (keyword = '') => request(`/api/story/projects?${new URLSearchParams({ keyword })}`),
  projectCards: (keyword = '') => request(`/api/story/projects?${new URLSearchParams({ keyword, view: 'cards' })}`),
  projectNavigation: () => request('/api/story/projects?navigation_only=true'),
  project: (projectId) => request(`/api/story/projects/${projectId}`),
  episode: (episodeId) => request(`/api/story/episodes/${episodeId}?compact=true`).then(unpackEpisode),
  shotVideoState: (episodeId) => request(`/api/story/episodes/${episodeId}/shot-video-state`),
  createProject: (payload) => request('/api/story/projects', { method: 'POST', body: JSON.stringify(payload) }),
  createComicProject: (payload) => request('/api/story/comic-projects', { method: 'POST', body: JSON.stringify(payload) }),
  comicOptions: () => request('/api/story/comic-options'),
  retryComicAnalysis: (episodeId) => request(`/api/story/episodes/${episodeId}/comic-analysis`, { method: 'POST' }),
  updateProject: (projectId, payload) =>
    request(`/api/story/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteProject: (projectId) => request(`/api/story/projects/${projectId}`, { method: 'DELETE' }),
  saveScript: (episodeId, content) =>
    request(`/api/story/episodes/${episodeId}/script`, { method: 'PUT', body: JSON.stringify({ content }) }),
  analyzeScript: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/scripts/analyze`, { method: 'POST', body: JSON.stringify(payload) }),
  generateScript: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/scripts/generate`, { method: 'POST', body: JSON.stringify(payload) }),
  generateStoryboard: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/scripts/storyboard`, { method: 'POST', body: JSON.stringify(payload) }),
  reviewScriptCast: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/scripts/cast`, { method: 'POST', body: JSON.stringify(payload) }),
  previewProxy: (url,signal) => request('/api/story/media/preview-proxy', {signal,method:'POST', body:JSON.stringify({url})}),
  videoInfo: (url) => request(`/api/story/media/video-info?${new URLSearchParams({ url })}`),
  uploadMedia: (file, assetType, projectId = '') => {
    const form = new FormData()
    form.append('file', file)
    const params = new URLSearchParams({ asset_type: assetType })
    if (projectId) params.set('project_id', projectId)
    return request(`/api/story/media/uploads?${params}`, { method: 'POST', body: form })
  },
  updateSegment: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  addSegmentCharacter: (segmentId, projectCharacterId) =>
    request(`/api/story/segments/${segmentId}/characters`, {
      method: 'PUT', body: JSON.stringify({ projectCharacterId }),
    }),
  removeSegmentCharacter: (segmentId, projectCharacterId) =>
    request(`/api/story/segments/${segmentId}/characters/${projectCharacterId}`, { method: 'DELETE' }),
  bindSegmentScene: (segmentId, sceneVersionId, mediaId) =>
    request(`/api/story/segments/${segmentId}/scene`, {
      method: 'PUT', body: JSON.stringify({ sceneVersionId: sceneVersionId || null, mediaId }),
    }),
  bindEpisodeSegmentScenes: (episodeId, segmentIds, sceneVersionId, mediaId) =>
    request(`/api/story/episodes/${episodeId}/segment-scenes?changes=true`, {
      method: 'PUT',
      body: JSON.stringify({ segmentIds, sceneVersionId: sceneVersionId || null, mediaId }),
    }),
  createSegment: (episodeId, afterSegmentId = '', durationSeconds = null) =>
    request(`/api/story/episodes/${episodeId}/segments`, {
      method: 'POST', body: JSON.stringify({
        afterSegmentId: afterSegmentId || null,
        durationSeconds: Number(durationSeconds) || null,
      }),
    }),
  deleteSegment: (segmentId) => request(`/api/story/segments/${segmentId}`, { method: 'DELETE' }),
  reorderSegments: (episodeId, segmentIds, expectedOrder) =>
    request(`/api/story/episodes/${episodeId}/segments/order`, {
      method: 'PUT', body: JSON.stringify({ segmentIds, expectedOrder }),
    }),
  updateSceneLayout: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/scene-layout`, {
      method: 'PUT', body: JSON.stringify(payload),
    }),
  mergeSegment: (segmentId, direction) => request(`/api/story/segments/${segmentId}/merge`, {
    method: 'POST', body: JSON.stringify({ direction }),
  }),
  aiWriteSegments: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/segments/ai-write`, { method: 'POST', body: JSON.stringify(payload) }),
  agentBudget: () => request('/api/story/creative-agent/prompt-budget'),
  agentChats: () => request('/api/story/creative-agent'),
  submitAgentTask: payload => request('/api/story/creative-agent/submissions', { method: 'POST', body: JSON.stringify(payload) }),
  createAgentChat: (context = {}) => request('/api/story/creative-agent', { method: 'POST', body: JSON.stringify(context) }),
  pollAgentChat: (id, since) => request(`/api/story/creative-agent/${id}?${new URLSearchParams({ since })}`),
  agentChat: (id) => request(`/api/story/creative-agent/${id}`),
  sendAgentMessage: (id, payload) =>
    request(`/api/story/creative-agent/${id}/messages`, { method: 'POST', body: JSON.stringify(payload) }),
  compactAgentChat: (id) => request(`/api/story/creative-agent/${id}/compact`, { method: 'POST' }),
  decideAgentAction: (id, actionId, decision, retryToken, referenceKey, portraitIds) =>
    request(`/api/story/creative-agent/${id}/actions/${actionId}`, { method: 'POST', body: JSON.stringify({ decision, retryToken, referenceKey, portraitIds }) }),
}
