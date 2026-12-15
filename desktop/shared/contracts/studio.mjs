// @ts-check
import { unpackEpisode } from './episode-transfer.mjs'
/** @typedef {Record<string, unknown>} Data */
/** @typedef {{ id:string, episode_id:string, revision:number, data:Data }} WorkbenchDocument */
/** @typedef {{ id:string, title:string, active_step?:string, episodes:Array<{id:string, segment_count:number}> }} ProjectEntry */
/** @typedef {{ episode:import('./episode-transfer.mjs').PackedEpisode, workbench:WorkbenchDocument }} StudioEntry */

/** @param {unknown} value @returns {value is Data} */
const object = value => !!value && typeof value === 'object' && !Array.isArray(value)

/** @param {unknown} value @returns {value is WorkbenchDocument} */
function document(value) {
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
 * @template T
 * @param {'GET'|'PATCH'|'PUT'} method
 * @param {string} path
 * @param {(value:unknown) => value is T} valid
 * @param {'data'|'film'} [field]
 */
function endpoint(method, path, valid, field) {
  return {
    method, path, field,
    /** @param {string} id */
    url(id) {
      if (!id || id.includes('/') || id === '.' || id === '..') throw new Error('无效的工作台标识')
      return '/api/story/' + path.replace(':id', encodeURIComponent(id))
    },
    /** @param {unknown} input */
    validate(input) {
      if (!field) return
      if (!object(input) || !['number', 'string'].includes(typeof input.revision)
        || String(input.revision).trim() === '' || !Number.isSafeInteger(Number(input.revision))
        || Number(input.revision) < 0 || !object(input[field])) {
        throw Object.assign(new Error(field === 'film' ? '剪辑草稿无效' : '工作台草稿无效'), { status:422 })
      }
    },
    /** @param {unknown} value @returns {T} */
    read(value) {
      if (!valid(value)) throw new Error('工作台响应格式错误')
      return value
    },
  }
}

const workbench = 'episodes/:id/workbench'
export const studioRoutes = {
  projectEntry: endpoint('GET', 'projects/:id/entry', project),
  studioEntry: endpoint('GET', 'episodes/:id/studio-entry', entry),
  workbench: endpoint('GET', workbench, document),
  saveWorkbench: endpoint('PUT', workbench, document, 'data'),
  saveFilm: endpoint('PATCH', workbench, revision, 'film'),
}

/** @param {string} method @param {string[]} parts */
export function studioRoute(method, parts) {
  if (parts.length !== 5 || parts[0] !== 'api' || parts[1] !== 'story') return
  return Object.values(studioRoutes).find(route =>
    route.method === method && route.path === parts[2] + '/:id/' + parts[4])
}

/** @param {(path:string, options?:RequestInit) => Promise<unknown>} request */
export function createStudioClient(request) {
  /**
   * @template T
   * @param {{method:string, url:(id:string)=>string, validate:(data:unknown)=>void, read:(value:unknown)=>T}} route
   * @param {string} id
   * @param {Record<string,unknown>} [payload]
   */
  async function call(route, id, payload) {
    route.validate(payload)
    const value = await request(route.url(id), { method:route.method, body:JSON.stringify(payload) })
    return route.read(value)
  }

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
    /** @param {string} id @param {{revision:number|string, data:Record<string, unknown>}} payload */
    saveWorkbench: (id, payload) => call(studioRoutes.saveWorkbench, id, payload),
    /** @param {string} id @param {number|string} revision @param {Record<string,unknown>} film */
    saveFilm: (id, revision, film) => call(studioRoutes.saveFilm, id, { revision, film }),
  }
}
