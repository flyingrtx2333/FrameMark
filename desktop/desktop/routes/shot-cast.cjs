// @ts-check
/** @typedef {import('../../shared/types/services.d.ts').EpisodesRoutesDeps} Deps */

/** @param {import('../../shared/types/domain.d.ts').SegmentRecord} shot @param {string[]} exclusions
 * @param {string} castId @param {boolean} visible */
function shotCastPatch(shot, exclusions, castId, visible) {
  const ids = new Set(shot.character_ids || [])
  const manual = new Set(shot.manual_character_ids || [])
  const excluded = new Set(exclusions)
  if (visible) {
    ids.add(castId)
    manual.add(castId)
    excluded.delete(castId)
  } else {
    ids.delete(castId)
    manual.delete(castId)
    excluded.add(castId)
  }
  return {character_ids:[...ids], manual_character_ids:[...manual], excluded_character_ids:[...excluded]}
}

/** @param {Pick<Deps,'store'|'domain'|'failure'>} deps @param {string} id @param {string} castId
 * @param {import('../../shared/types/services.d.ts').Input} data */
function saveAppearances({store,domain,failure}, id, castId, data) {
  return store.transaction(() => {
    const episode = domain.require(id, 'episode')
    if (domain.require(castId, 'cast').project_id !== episode.project_id) throw failure('角色不属于当前项目', 422)
    const key = 'workbench-' + id
    const current = store.get(key, 'workbench') ?? { data:{} }
    const revision = current.revision ?? 0
    if (data.revision !== revision) throw failure('编辑版本已变化，请重新打开项目', 409)
    const shots = store.list('segment', id)
    const valid = new Set(shots.map(item => item.id))
    if (!Array.isArray(data.segmentIds) || data.segmentIds.some(item => !valid.has(item))) throw failure('分镜选择无效', 422)
    const selected = new Set(data.segmentIds)
    const context = { shotAssets:current.data?.shotAssets }
    for (const shot of shots) {
      const visible = selected.has(shot.id)
      if (domain.shotCharacterIds(shot, undefined, [], context).includes(castId) === visible) continue
      const patch = shotCastPatch(shot, domain.excludedShotCharacters(shot, context), castId, visible)
      store.put('segment', { ...shot, ...patch }, id)
    }
    return store.put('workbench', { ...current, id:key, episode_id:id, revision:revision + 1 }, id)
  })
}

module.exports = { shotCastPatch, saveAppearances }
