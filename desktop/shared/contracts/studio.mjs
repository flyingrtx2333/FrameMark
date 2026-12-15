// @ts-check
import { unpackEpisode } from './episode-transfer.mjs'
import { clientFor, endpoint, object, requireInput } from './endpoint.mjs'
/** @typedef {import('../types/workbench').WorkbenchData} Data */
/** @typedef {{ id:string, episode_id:string, revision:number, data:Data }} WorkbenchDocument */
/** @typedef {{ id:string, title:string, active_step?:string, episodes:Array<{id:string, segment_count:number}> }} ProjectEntry */
/** @typedef {{ episode:import('./episode-transfer.mjs').PackedEpisode, workbench:WorkbenchDocument }} StudioEntry */

/** @param {unknown} value @returns {value is WorkbenchDocument} */
export function document(value) {
  return object(value) && typeof value.id === 'string' && typeof value.episode_id === 'string'
    && Number.isSafeInteger(value.revision) && Number(value.revision) >= 0 && object(value.data)
}

/** @param {unknown} value @returns {value is StudioEntry} */
function entry(value) {
  if (!object(value) || !document(value.workbench) || !object(value.episode)) return false
  const ep = value.episode
  const table = ep.character_table
  return ep.id === value.workbench.episode_id && object(ep.project) && ep.project.id === ep.project_id
    && Array.isArray(ep.project.cast) && Array.isArray(ep.project.episodes)
    && Array.isArray(table) && table.every(object) && Array.isArray(ep.segments)
    && ep.segments.every(shot => object(shot) && typeof shot.id === 'string'
      && Array.isArray(shot.characters) && shot.characters.every(index =>
        Number.isSafeInteger(index) && index >= 0 && index < table.length))
}

/** @param {unknown} value @returns {value is ProjectEntry} */
function project(value) {
  return object(value) && typeof value.id === 'string' && typeof value.title === 'string' && Array.isArray(value.episodes)
    && value.episodes.every(item => object(item) && typeof item.id === 'string' && Number.isSafeInteger(item.segment_count) && Number(item.segment_count) >= 0)
}

/** @param {unknown} value @returns {value is {revision:number}} */
const revision = value => object(value) && Number.isSafeInteger(value.revision)

/**
 * @param {'data'|'film'} field
 * @returns {(input:unknown)=>void}
 */
function draft(field) {
  return input => requireInput(object(input) && ['number', 'string'].includes(typeof input.revision)
    && String(input.revision).trim() !== '' && Number.isSafeInteger(Number(input.revision))
    && Number(input.revision) >= 0 && object(input[field]),
  field === 'film' ? '剪辑草稿无效' : '工作台草稿无效')
}

const workbench = 'episodes/:id/workbench'
export const studioRoutes = {
  projectEntry: endpoint('GET', 'projects/:id/entry', project),
  studioEntry: endpoint('GET', 'episodes/:id/studio-entry', entry),
  workbench: endpoint('GET', workbench, document),
  saveWorkbench: endpoint('PUT', workbench, document, draft('data')),
  saveFilm: endpoint('PATCH', workbench, revision, draft('film')),
}

/** @param {string} method @param {string[]} parts */
export function studioRoute(method, parts) {
  return Object.values(studioRoutes).find(route => route.matches(method, parts))
}

/** @param {import('./endpoint.mjs').Request} request */
export function createStudioClient(request) {
  const call = clientFor(request)
  return {
    /** @param {string} id */
    projectEntry: id => call(studioRoutes.projectEntry, id),
    /** @param {string} id */
    async studioEntry(id) {
      const result = await call(studioRoutes.studioEntry, id)
      if (result.episode.id !== id) throw new Error('剧集已变化')
      return { workbench:result.workbench, episode:unpackEpisode(result.episode) }
    },
    /** @param {string} id */
    workbench: id => call(studioRoutes.workbench, id),
    /** @param {string} id @param {{revision:number|string, data:Data}} payload */
    saveWorkbench: (id, payload) => call(studioRoutes.saveWorkbench, id, {body:payload}),
    /** @param {string} id @param {number|string} revision @param {Partial<import('../types/studio').FilmDraft>} film */
    saveFilm: (id, revision, film) => call(studioRoutes.saveFilm, id, { body:{ revision, film } }),
  }
}
