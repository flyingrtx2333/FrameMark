// @ts-check
/** @import { Store } from './store.cjs' */

/** @param {InstanceType<typeof Store>} store @param {string} id */
function deleteProjectDocuments(store, id) {
  if (!store.get(id, 'project')) throw Object.assign(Error('项目不存在或已删除'), { status: 404 })
  store.transaction(() => {
    const episodes = store.list('episode', id).map((item) => item.id)
    const segments = episodes.flatMap((episodeId) => store.list('segment', episodeId).map((item) => item.id))
    const parents = [id, ...episodes, ...segments]
    store.db.prepare(`DELETE FROM documents WHERE parent IN (${parents.map(() => '?').join(',')}) OR json_extract(body,'$.project_id') = ?`).run(...parents, id)
    store.delete(id)
  })
}

module.exports = { deleteProjectDocuments }
