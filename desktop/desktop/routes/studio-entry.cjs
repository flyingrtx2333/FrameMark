// @ts-check
/** @import * as T from '../services/types' */
const { studioRoutes, studioRoute } = require('../../shared/contracts/studio.mjs')
const { projectResume } = require('../episode-navigation.cjs')
const { packEpisode } = require('../../shared/contracts/episode-transfer.mjs')

/**
 * @param {string} method
 * @param {string[]} parts
 * @param {T.Input} data
 * @param {Pick<T.EpisodesRoutesDeps,'store'|'domain'|'failure'>} deps
 */
function handleStudioRoute(method, parts, data, { store, domain, failure }) {
  const contract = studioRoute(method, parts)
  if (!contract) return
  const id = parts[3]
  if (contract === studioRoutes.projectEntry) {
    const { title, active_step } = domain.require(id, 'project')
    const items = store.projectEpisodes(id)
    const { episode, step } = projectResume(store, id, items)
    return studioRoutes.projectEntry.read({ id, title, active_step, episodes:store.entryEpisodes(id, items),
      resume_episode_id:episode?.id, resume_step:step })
  }

  if (contract === studioRoutes.studioChanges) {
    contract.validate(data)
    return selectedShots({store,domain,failure}, id, data.segmentIds, data.cast)
  }
  if (contract === studioRoutes.studioEpisode) return contract.read(packEpisode(domain.episode(id, true)))
  const key = 'workbench-' + id
  // Earlier image bindings wrote a workbench without its episode_id.
  const document = () => ({ revision:0, data:{}, ...store.get(key, 'workbench'), id:key, episode_id:id })
  if (contract === studioRoutes.studioEntry) {
    const workbench = document()
    const episode = domain.episode(id, true, workbench)
    return studioRoutes.studioEntry.read({ episode:packEpisode(episode), workbench })
  }
  if (contract === studioRoutes.workbench) {
    domain.require(id, 'episode')
    return contract.read(document())
  }

  contract.validate(data)
  return store.transaction(() => {
    domain.require(id, 'episode')
    const current = document()
    if (Number(data.revision) !== current.revision) throw failure('编辑版本已变化，请重新打开项目', 409)
    const filmOnly = contract === studioRoutes.saveFilm
    const saved = store.put('workbench', {
      ...current, revision:current.revision + 1,
      data:filmOnly ? { ...current.data, film:data.film } : data.data,
    }, id)
    return filmOnly ? { revision:saved.revision } : saved
  })
}

/**
 * @param {Pick<T.EpisodesRoutesDeps,'store'|'domain'|'failure'>} deps
 * @param {string} id @param {string[]} segmentIds @param {boolean} [includeCast]
 */
function selectedShots({store, domain, failure}, id, segmentIds, includeCast = false) {
  const episode = domain.require(id,'episode')
  const shots = [...new Set(segmentIds)].map(key => domain.require(key,'segment'))
  if (shots.some(shot => shot.episode_id !== id)) throw failure('镜头不属于当前剧集',422)
  const cast = domain.projectCast(episode.project_id)
  const context = {cast, castById:new Map(cast.map(item=>[item.id,item])),
    shotAssets:store.get('workbench-'+id)?.data?.shotAssets}
  const takes = store.projectReads.shotVideos(shots)
  return {id, ...(includeCast && {cast}), segments:shots.map(shot => domain.segment(shot,undefined,context,takes.get(shot.id)))}
}

module.exports = { handleStudioRoute, selectedShots }
