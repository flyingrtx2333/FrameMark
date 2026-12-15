// @ts-check
/** @import * as T from '../../shared/types/api.d.ts' */
import { request } from './transport.js'

/** @type {T.StageApi} */
export const stageApi = {
  stage3d: id => request(`/api/story/episodes/${id}/stage3d`),
  stageCornea: (project, asset, options) => request(`/api/story/projects/${project}/assets-3d/${asset}/cornea`, {
    method: 'POST', body: JSON.stringify(options),
  }),
  stagePhysics: (project, asset) => request(`/api/story/projects/${project}/assets-3d/${asset}/physics`),
  stageCharacter: (project, asset) => request(`/api/story/projects/${project}/assets-3d/${asset}/character`),
  stageLibrary: (id, project = '') => request(`/api/story/episodes/${id}/stage3d/library${project ? '/' + project : ''}`),
  copyStageAsset: (id, project, itemId) => request(`/api/story/episodes/${id}/stage3d/library/${project}`, {method:'POST',body:JSON.stringify({itemId})}),
  saveStage: (id, payload) => request(`/api/story/episodes/${id}/stage3d`, { method:'PUT', body:JSON.stringify(payload) }),
  stageBackends: id => request(`/api/story/episodes/${id}/stage3d/backends`),
  stageMaster: (id,key) => request(`/api/story/episodes/${id}/stage3d/masters/${key}`),
  processMaster: (id,key,action,data) => request(`/api/story/episodes/${id}/stage3d/masters/${key}/${action}`,{method:'POST',body:JSON.stringify(data)}),
  stageHistory: id => request(`/api/story/episodes/${id}/stage3d/history`),
  restoreStage: (id, version, payload) => request(`/api/story/episodes/${id}/stage3d/history/${version}`, { method:'POST', body:JSON.stringify(payload) }),
  uploadStageAsset: (projectId,file) => request(`/api/story/projects/${projectId}/assets-3d?${new URLSearchParams({name:file.name})}`, {
    method:'POST',body:file,headers:{'Content-Type':'application/octet-stream'},
  }),
  saveStagePrefab: (id,payload) => request(`/api/story/episodes/${id}/stage3d/prefabs`,{method:'POST',body:JSON.stringify(payload)}),
  deleteStagePrefab: (id,item) => request(`/api/story/episodes/${id}/stage3d/prefabs/${item}`,{method:'DELETE'}),
  renderStage: (id, payload) => request(`/api/story/episodes/${id}/stage3d/renders`, {method:'POST',body:JSON.stringify(payload)}),
  controlStageRender: (id, job, action) => request(`/api/story/episodes/${id}/stage3d/renders/${job}/${action}`,{method:'POST'}),
}
