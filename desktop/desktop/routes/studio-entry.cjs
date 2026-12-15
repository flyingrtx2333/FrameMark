// @ts-check
/** @import * as T from '../../shared/types/services.d.ts' */
const { studioRoutes, studioRoute } = require('../../shared/contracts/studio.mjs')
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
    return studioRoutes.projectEntry.read({ id, title, active_step, episodes:store.entryEpisodes(id) })
  }

  const episode = contract === studioRoutes.studioEntry ? domain.episode(id) : null
  if (!episode) domain.require(id, 'episode')
  // Earlier image bindings wrote a workbench without its episode_id.
  const key = 'workbench-' + id
  const current = { revision:0, data:{}, ...store.get(key, 'workbench'), id:key, episode_id:id }
  if (episode) return studioRoutes.studioEntry.read({ episode:packEpisode(episode), workbench:current })
  if (contract === studioRoutes.workbench) return contract.read(current)

  contract.validate(data)
  if (Number(data.revision) !== current.revision) throw failure('编辑版本已变化，请重新打开项目', 409)
  const filmOnly = contract === studioRoutes.saveFilm
  const saved = store.put('workbench', {
    ...current, revision:current.revision + 1,
    data:filmOnly ? { ...current.data, film:data.film } : data.data,
  }, id)
  return filmOnly ? { revision:saved.revision } : saved
}

module.exports = { handleStudioRoute }
