// @ts-check
/** @typedef {InstanceType<typeof import('./store.cjs').Store>} Store */
/** @typedef {import('../shared/types/domain').StoreDocument} RecordRow */
/** @typedef {ReturnType<Store['projectEpisodes']>} Episodes */

// The user's cursor is independent of script approval, job writes and the episode list order.
/** @param {Store} store @param {string} id @param {Episodes} episodes */
function projectResume(store, id, episodes) {
  const cursor = store.get('resume-' + id, 'project-resume')
  const selected = episodes.find(item => item.id === cursor?.episode_id)
  if (selected) return { episode:selected, step:cursor.step }
  const latest = episodes.reduce((best, item) => item.edited_at > best.edited_at ? item : best, episodes[0])
  return { episode:latest, step:undefined }
}

/** @param {Store} store @param {RecordRow} project @param {Episodes} episodes */
function completion(store, project, episodes) {
  const saved = store.get('completion-' + project.id, 'episode-completion')
  const legacy = project.status === 'COMPLETED' && !saved
  const complete = new Set(saved?.completed ?? (legacy ? episodes.map(item => item.id) : []))
  const working = new Set(saved?.working ?? [])
  return { complete, working, legacy }
}

/** @param {Store} store @param {RecordRow} project @param {Episodes} episodes */
function production(store, project, episodes) {
  const { complete, working } = completion(store, project, episodes)
  const items = episodes.map(item => ({ ...item, production_status:complete.has(item.id) ? 'COMPLETED'
    : item.segment_count || item.has_script || working.has(item.id) ? 'WORKING' : 'EMPTY' }))
  const completed = items.filter(item => item.production_status === 'COMPLETED').length
  return { items, completed, status:completed && completed === items.length ? 'COMPLETED' : 'WORKING' }
}

/** @param {Store} store @param {RecordRow} project @param {string} episodeId @param {boolean} done */
function setCompletion(store, project, episodeId, done) {
  const episodes = store.projectEpisodes(project.id)
  const { complete, working } = completion(store, project, episodes)
  if (done) { complete.add(episodeId); working.delete(episodeId) }
  else { complete.delete(episodeId); working.add(episodeId) }
  store.put('episode-completion', { id:'completion-' + project.id, completed:[...complete], working:[...working] }, project.id)
  const allDone = episodes.every(item => complete.has(item.id))
  if (allDone !== (project.status === 'COMPLETED')) {
    store.put('project', { ...project, status:allDone ? 'COMPLETED' : 'APPROVED' })
  }
}

/** @param {Store} store @param {RecordRow} project */
function prepareNewEpisode(store, project) {
  if (project.status !== 'COMPLETED') return
  // Snapshot legacy project-wide completion before adding a new, empty episode.
  const episodes = store.projectEpisodes(project.id)
  const { complete, legacy } = completion(store, project, episodes)
  if (legacy) store.put('episode-completion', { id:'completion-' + project.id, completed:[...complete] }, project.id)
  store.put('project', { ...project, status:'APPROVED' })
}

/** @param {Store} store @param {RecordRow} project */
function episodePicker(store, project) {
  const { items } = production(store, project, store.projectEpisodes(project.id))
  return items.map(({ id, title, episode_no, segment_count, production_status }) => ({
    id, title, episode_no, segment_count, production_status, ...store.projectReads.episodeCover(id),
  }))
}

/** @param {Store} store @param {RecordRow} project */
function projectCard(store, project) {
  const { id, title, summary, genre, pinned, created_at, updated_at, target_duration_seconds, cover_url, cover_video_url } = project
  const { items, completed, status } = production(store, project, store.projectEpisodes(id))
  // The resume cursor can point to a different episode than the latest edit.
  const lastEdit = items.reduce((latest, item) => item.edited_at > latest ? item.edited_at : latest, updated_at || created_at || '')
  const { episode } = projectResume(store, id, items)
  const current = items.find(item => item.id === episode?.id)
  const cover = current && !cover_url && !cover_video_url ? store.projectReads.episodeCover(current.id) : {cover_url,cover_video_url}
  return { id, title, summary, genre, pinned, created_at, updated_at:lastEdit, target_duration_seconds, ...cover,
    status:status === 'COMPLETED' ? status : project.status === 'COMPLETED' ? 'APPROVED' : project.status,
    production_status:status, completed_episode_count:completed, episode_count:items.length,
    first_episode_id:items[0]?.id, resume_episode:current,
    segment_count:items.reduce((total, item) => total + item.segment_count, 0) }
}

module.exports = { projectResume, projectCard, episodePicker, setCompletion, prepareNewEpisode }
