// @ts-check
/** @import * as T from '../../shared/types/api.d.ts' */
import { request } from './transport.js'

/** @type {T.LibraryApi & T.MediaApi} */
export const assetsApi = {
  workbenchImageSource: (episodeId, url) => url.startsWith('/media/') ? request(url, {responseType:'blob'}) : request(`/api/story/episodes/${episodeId}/workbench/image-source`, {method:'POST',body:JSON.stringify({url}),responseType:'blob'}),
  washShotFrame: (segmentId, url) => request(`/api/story/segments/${segmentId}/wash-frame`, { method: 'POST', body: JSON.stringify({ url }) }),
  setFrameWashTag: (mediaId, isWashed) => request(`/api/story/media/${mediaId}/wash-tag`, { method: 'PATCH', body: JSON.stringify({ isWashed }) }),
  workbenchMedia: (episodeId, payload) => request(`/api/story/episodes/${episodeId}/workbench/media`, { method: 'POST', body: JSON.stringify(payload) }),

  cancelVideo: (projectId, segmentId, videoId) => request(`/api/story/projects/${projectId}/segments/${segmentId}/videos/${videoId}/cancel`, { method: 'POST', body: JSON.stringify({ reason: '用户取消视频生成' }) }),
  assetPage: query => request('/api/story/assets/query', {method:'POST',body:JSON.stringify(query)}),
  assets: (params = {}) => request(`/api/story/assets?${new URLSearchParams(Object.entries(params).map(([key,value]) => [key,String(value)]))}`),
  characterModels: () => request('/api/story/character-models'),
  consolidateCharacterModels: (id, payload) => request('/api/story/character-models/' + id + '/consolidate', {
    method: 'POST', body: JSON.stringify(payload),
  }),
  uploadCharacterModel: (projectId, file) => request(`/api/story/projects/${projectId}/assets-3d?${new URLSearchParams({name: file.name, source: 'character'})}`, {
    method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' },
  }),
  characters: ({ latestOnly = false } = {}) => request(`/api/story/characters?${new URLSearchParams({ latest_only: String(latestOnly), project_names_only: 'true' })}`),
  createCharacter: (payload) => request('/api/story/characters', { method: 'POST', body: JSON.stringify(payload) }),
  updateCharacter: (characterId, payload) =>
    request(`/api/story/characters/${characterId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  updateArkPresetPreview: (characterId, payload) =>
    request(`/api/story/characters/${characterId}/ark-preset-preview`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteCharacter: (characterId) => request(`/api/story/characters/${characterId}`, { method: 'DELETE' }),
  characterDuplicates: () => request('/api/story/characters/duplicates'),
  mergeCharacters: (payload) => request('/api/story/characters/merge', { method: 'POST', body: JSON.stringify(payload) }),
  importArkPresetCharacter: (payload) =>
    request('/api/story/characters/ark-presets', { method: 'POST', body: JSON.stringify(payload) }),
  createCharacterVersion: (characterId, payload) =>
    request(`/api/story/characters/${characterId}/versions`, { method: 'POST', body: JSON.stringify(payload) }),
  updateCharacterVersion: (versionId, payload) =>
    request(`/api/story/character-versions/${versionId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  generateCharacterView: (versionId, view, projectId) =>
    request(`/api/story/character-versions/${versionId}/generate`, {
      method: 'POST', body: JSON.stringify({ view, projectId }),
    }),
  lockCharacterVersion: (versionId, { createVirtualAsset = true } = {}) =>
    request(`/api/story/character-versions/${versionId}/lock?${new URLSearchParams({
      create_virtual_asset: String(Boolean(createVirtualAsset)),
    })}`, { method: 'POST' }),
  createCharacterVirtualAsset: (versionId) =>
    request(`/api/story/character-versions/${versionId}/virtual-asset`, {
      method: 'POST', body: JSON.stringify({ confirmRights: true }),
    }),
  createAllCharacterVirtualAssets: () =>
    request('/api/story/characters/virtual-assets/batch', { method: 'POST' }),
  migrateCharacterVirtualAssets: () =>
    request('/api/story/characters/virtual-assets/migrate-current-account', { method: 'POST' }),
  setCharacterArkAsset: (versionId, payload) =>
    request(`/api/story/character-versions/${versionId}/ark-asset`, { method: 'PUT', body: JSON.stringify(payload) }),
  removeCharacterArkAsset: (versionId) =>
    request(`/api/story/character-versions/${versionId}/ark-asset`, { method: 'DELETE' }),
  stylePresets: () => request('/api/story/style-presets'),
  styleLibrary: (keyword = '') => request(`/api/story/style-library?${new URLSearchParams({ keyword })}`),
  createLibraryStyle: (payload) => request('/api/story/style-library', { method: 'POST', body: JSON.stringify(payload) }),
  updateLibraryStyle: (styleId, payload) =>
    request(`/api/story/style-library/${styleId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteLibraryStyle: (styleId) => request(`/api/story/style-library/${styleId}`, { method: 'DELETE' }),
  createStyleVersion: (styleId, payload) =>
    request(`/api/story/style-library/${styleId}/versions`, { method: 'POST', body: JSON.stringify(payload) }),
  bindProjectStyle: (projectId, styleVersionId) =>
    request(`/api/story/projects/${projectId}/style`, { method: 'PUT', body: JSON.stringify({ styleVersionId }) }),
  bindCast: (projectId, castId, characterVersionId) =>
    request(`/api/story/projects/${projectId}/cast/${castId}`, {
      method: 'PUT', body: JSON.stringify({ characterVersionId }),
    }),
  generateCastCharacter: (episodeId, castId, lookId) =>
    request(`/api/story/episodes/${episodeId}/cast/${castId}/generate-character`, { method: 'POST', ...(lookId ? {body:JSON.stringify({lookId})} : {}) }),
  createStyle: (projectId, payload) =>
    request(`/api/story/projects/${projectId}/styles`, { method: 'POST', body: JSON.stringify(payload) }),
  updateStyle: (styleId, payload) =>
    request(`/api/story/styles/${styleId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  generateStyle: (styleId) => request(`/api/story/styles/${styleId}/generate`, { method: 'POST' }),
  lockStyle: (styleId) => request(`/api/story/styles/${styleId}/lock`, { method: 'POST' }),
  sceneLibrary: (keyword = '') => request(`/api/story/scene-library?${new URLSearchParams({ keyword, project_names_only: 'true' })}`),
  createLibraryScene: (payload) => request('/api/story/scene-library', { method: 'POST', body: JSON.stringify(payload) }),
  updateLibraryScene: (sceneId, payload) =>
    request(`/api/story/scene-library/${sceneId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteLibraryScene: (sceneId) => request(`/api/story/scene-library/${sceneId}`, { method: 'DELETE' }),
  createSceneVersion: (sceneId, payload) =>
    request(`/api/story/scene-library/${sceneId}/versions`, { method: 'POST', body: JSON.stringify(payload) }),
  updateSceneVersion: (versionId, payload) =>
    request(`/api/story/scene-versions/${versionId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteSceneVersion: (versionId) => request(`/api/story/scene-versions/${versionId}`, { method: 'DELETE' }),
  generateScene: (versionId, options = {}) => request(`/api/story/scene-versions/${versionId}/generate`, { method: 'POST', body: JSON.stringify(options) }),
  lockScene: (versionId) => request(`/api/story/scene-versions/${versionId}/lock`, { method: 'POST' }),
}
