// @ts-check
/** @import * as T from '../../shared/types/api.d.ts' */
import { createWorkbenchClient } from '../../shared/contracts/workbench.mjs'
import { request } from './transport.js'

/** @type {T.WorkbenchApi & T.EditingApi & T.FilmApi} */
export const editingApi = {
  ...createWorkbenchClient(request),
  workbenchVoices: () => request('/api/story/workbench/voices'),
  workbenchVoicePreview: (id, payload) => request(`/api/story/episodes/${id}/workbench/voices/preview`, { method: 'POST', body: JSON.stringify(payload) }),
  workbenchVoiceUpload: (id, file) => { const body = new FormData(); body.append('file', file); return request(`/api/story/episodes/${id}/workbench/voices/upload`, { method: 'POST', body }) },
  workbenchRemoveBackground: (episodeId, file) => { const form=new FormData();form.append('file',file);return request(`/api/story/episodes/${episodeId}/workbench/remove-background`,{method:'POST',body:form,responseType:'blob'}) },
  workbenchFilmAssets: episodeId => request(`/api/story/episodes/${episodeId}/workbench/film-assets`),
  workbenchFilmExports: (episodeId,scope='episode') => request(`/api/story/episodes/${episodeId}/workbench/film-exports?scope=${scope}`),
  uploadWorkbenchFilmAsset: (episodeId,file,kind) => { const form=new FormData();form.append('file',file);return request(`/api/story/episodes/${episodeId}/workbench/film-assets${kind ? `?kind=${kind}` : ''}`,{method:'POST',body:form}) },
  cancelWorkbenchMedia: (episodeId,jobId) => request(`/api/story/episodes/${episodeId}/workbench/media-jobs/${jobId}/cancel`,{method:'POST'}),
  previewShotImport: (episodeId, file) => { const form = new FormData(); form.append('file', file); return request(`/api/story/episodes/${episodeId}/workbench/import/preview`, { method: 'POST', body: form }) },
  importShots: (episodeId, rows) => request(`/api/story/episodes/${episodeId}/workbench/import`, { method: 'POST', body: JSON.stringify({ rows, confirmReplace: true }) }),
  copySegment: (segmentId) => request(`/api/story/segments/${segmentId}/copy`, { method: 'POST' }),
  exportStoryboardPreview: (episodeId, settings) => request(`/api/story/episodes/${episodeId}/storyboard-previews`, {
    method: 'POST', body: JSON.stringify(settings),
  }),
  addFilmSubtitles: (episodeId, exportId) => request(`/api/story/episodes/${episodeId}/exports/${exportId}/subtitles`, {
    method: 'POST',
  }),
  episodeCovers: (episodeId) => request(`/api/story/episodes/${episodeId}/covers`),
  generateEpisodeCover: (episodeId, payload) => request(`/api/story/episodes/${episodeId}/covers`, {
    method: 'POST', body: JSON.stringify({ ...payload, confirmGenerate: true }),
  }),
  exportManifest: (episodeId) => request(`/api/story/episodes/${episodeId}/export-manifest`),
}
