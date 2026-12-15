// @ts-check
/** @import * as T from './services/types' */
/** @typedef {Pick<T.EpisodesRoutesDeps,'store'|'domain'|'failure'>} Services */
/** @typedef {{scope:string,label:string,content?:string,include_shots?:boolean,restore_target_duration?:boolean}} Options */

// A history entry owns only its part of the document, including for legacy full snapshots.
/** @param {string} scope @param {boolean} includeShots */
function fields(scope, includeShots) {
  if (scope === 'film') return ['film']
  if (scope === 'assets') return ['cast','props','scenes','voices']
  if (scope === 'shots' || (scope === 'script' && includeShots)) return ['images','shotAssets','storyboardPreview']
  return []
}

/** @param {T.Doc} shot */
function castLinks(shot) {
  const {id,character_ids,character_look_ids,manual_character_ids,excluded_character_ids} = shot
  return {id,character_ids,character_look_ids,manual_character_ids,excluded_character_ids}
}

/** @param {Services['store']} store @param {T.Doc} episode @param {Options} options */
function saveRevision(store, episode, {scope,label,content,include_shots,restore_target_duration}) {
  const id = episode.id
  const keys = fields(scope, include_shots)
  const data = keys.length && store.get('workbench-' + id, 'workbench')?.data || {}
  const project = (scope === 'assets' || restore_target_duration) && store.get(episode.project_id, 'project')
  const snapshot = {
    ...(scope === 'assets' && {cast:store.list('cast',episode.project_id)}),
    ...(project && {project:{active_style_version_id:project.active_style_version_id, target_duration_seconds:project.target_duration_seconds}}),
    ...((scope === 'shots' || include_shots) && {segments:store.list('segment',id)
      .sort((a,b)=>a.segment_index-b.segment_index)
      .map(shot=>scope === 'assets' ? castLinks(shot) : shot)}),
  }
  return store.put('revision', {
    episode_id:id, scope, label, include_shots, restore_target_duration,
    ...(scope === 'script' && {content:content ?? episode.script ?? ''}),
    ...(Object.keys(snapshot).length && {snapshot}),
    ...(keys.length && {workbench:{data:Object.fromEntries(keys.map(key => [key,data[key]]))}}),
  }, id)
}

/** @param {Services} deps @param {T.Doc} episode @param {T.Doc} entry @param {number} expected */
function restoreRevision({store,domain,failure}, episode, entry, expected) {
  const {scope, snapshot, include_shots, restore_target_duration} = entry
  const id = episode.id, key = 'workbench-' + id
  const saved = entry.workbench?.data ?? entry.data?.document?.data
  const shots = scope === 'shots' || (scope === 'script' && include_shots)
  const layout = scope === 'shots' && entry.scene_layout
  if (!['script','shots','film','assets'].includes(scope)) throw failure('此历史类型暂不支持恢复', 422)
  if ((scope === 'film' && !saved) || (scope === 'assets' && !Array.isArray(snapshot?.cast))
      || (shots && !layout && !Array.isArray(snapshot?.segments))) throw failure('此历史记录不包含可恢复快照', 422)

  return store.transaction(() => {
    const current = store.get(key,'workbench') ?? {revision:0, data:{}}
    if ((current.revision ?? 0) !== expected) throw failure('工作台已更新，请重新选择历史版本', 409)
    const data = {...current.data}
    if (layout) {
      domain.applySceneLayout(id, layout, undefined, true)
    } else {
      saveRevision(store, episode, {scope, label:'恢复前自动保存',include_shots,restore_target_duration})
      if (scope === 'script') domain.saveScript(id, {content:entry.content ?? snapshot?.script ?? ''})
      if (shots) {
        for (const shot of store.list('segment',id)) store.delete(shot.id)
        for (const shot of snapshot.segments) store.put('segment',shot,id)
      }
      if (restore_target_duration && snapshot?.project?.target_duration_seconds != null) {
        const project = domain.require(episode.project_id,'project')
        store.put('project', {...project, target_duration_seconds:snapshot.project.target_duration_seconds})
      }
      if (scope === 'assets') {
        for (const cast of store.list('cast',episode.project_id)) store.delete(cast.id)
        for (const cast of snapshot.cast) store.put('cast',cast,episode.project_id)
        const project = domain.require(episode.project_id,'project')
        store.put('project',{...project, active_style_version_id:snapshot.project?.active_style_version_id ?? null})
        if (include_shots) {
          const existing = new Map(store.list('segment',id).map(shot => [shot.id,shot]))
          for (const shot of snapshot.segments || []) if (existing.has(shot.id)) {
            store.put('segment',{...existing.get(shot.id),...castLinks(shot)},id)
          }
        }
      }
      if (saved) for (const field of fields(scope, include_shots)) {
        if (Object.hasOwn(saved,field)) data[field] = saved[field]
        else delete data[field]
      }
    }
    return store.put('workbench',{...current, id:key, episode_id:id, revision:expected+1, data},id)
  })
}

module.exports = { saveRevision, restoreRevision }
