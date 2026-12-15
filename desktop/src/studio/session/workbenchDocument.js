// @ts-check
/** @typedef {import('../../../shared/types/workbench').WorkbenchData} Data */
/** @typedef {ReturnType<typeof import('../../../shared/contracts/studio.mjs').createStudioClient>} Studio */
/** @typedef {Awaited<ReturnType<Studio['workbench']>>} Document */
/** @typedef {Pick<Document,'revision'> & {data?:Data}} Saved */

/**
 * Only a confirmed write may advance the base revision. A queued snapshot can
 * include previous optimistic edits, so invalidate the whole tail on failure.
 * @param {{data:Data, revision:number, ready:boolean, syncError:string}} state
 * @param {() => string | undefined} episodeId
 * @param {Studio & Pick<import('../../../shared/types/api').WorkbenchApi,'saveWorkbenchAppearances'|'restoreWorkbenchRevision'>} api
 */
export function workbenchDocument(state, episodeId, api) {
  let generation = 0, readId = 0, writeId = 0
  let queue = Promise.resolve()
  /** @type {Data} */
  let confirmed = {}
  let attached = ''

  /** @param {Document} doc */
  function attachDocument(doc) {
    if (doc.episode_id !== episodeId()) return
    if (attached === doc.episode_id && doc.revision < state.revision) return
    generation++
    readId++
    attached = doc.episode_id
    confirmed = doc.data
    state.data = confirmed
    state.revision = doc.revision
    state.syncError = ''
    state.ready = true
  }

  /** @param {string} id */
  async function read(id) {
    const request = ++readId
    state.ready = false
    state.syncError = ''
    try {
      const doc = await api.workbench(id)
      if (request !== readId || id !== episodeId()) return
      if (doc.episode_id !== id || (attached === id && doc.revision < state.revision)) throw new Error('工作台版本不匹配')
      attachDocument(doc)
    } catch (error) {
      if (request === readId && id === episodeId()) state.syncError = '工作台同步失败，请重试'
    }
  }

  async function loadDocument() {
    const id = episodeId()
    if (!id) return
    let pending
    do {
      pending = queue
      await pending
    } while (pending !== queue)
    if (id === episodeId()) await read(id)
  }

  /**
   * @param {(id:string, revision:number) => Promise<Saved>} send
   * @param {Data} [optimistic]
   * @param {Data['film']} [film]
   */
  async function write(send, optimistic, film, restoring = false) {
    const id = episodeId()
    if (!state.ready || !id || attached !== id) throw new Error('工作台数据尚未同步，请重试')
    const batch = generation, order = ++writeId
    if (optimistic) state.data = optimistic
    const current = () => episodeId() === id && batch === generation
    const operation = queue.then(async () => {
      if (!current()) throw new Error('工作台已更新，待保存的修改已取消')
      try {
        const result = await send(id, state.revision)
        if (!current()) throw new Error('工作台已切换')
        if (result.revision !== state.revision + 1) throw new Error('工作台版本不匹配')
        confirmed = result.data ?? { ...confirmed, film }
        state.revision = result.revision
        if (restoring) generation++
        if (restoring || order === writeId) state.data = confirmed
        return result
      } catch (error) {
        if (current()) {
          generation++
          state.data = confirmed
          // A dropped response can also mean the server committed the write.
          await read(id)
          if (error.status === 409 && state.ready) {
            throw Object.assign(new Error('版本冲突，已载入最新草稿，请核对后重试'), { status:409 })
          }
        }
        throw error
      }
    })
    queue = operation.then(() => {}, () => {})
    return operation
  }

  async function persist(next = state.data, {filmOnly = false} = {}) {
    if (filmOnly) {
      if (!next.film) throw new Error('剪辑草稿无效')
      const film = JSON.parse(JSON.stringify(next.film))
      return write((id, revision) => api.saveFilm(id, revision, film), { ...state.data, film:next.film }, film)
    }
    const data = JSON.parse(JSON.stringify(next))
    return write((id, revision) => api.saveWorkbench(id, { revision, data }), next)
  }

  /** @param {string} characterId @param {string[]} selection */
  function persistAppearances(characterId, selection) {
    const segmentIds = [...selection]
    return write((id, revision) => api.saveWorkbenchAppearances(id, characterId, { revision, segmentIds }))
  }

  /** @param {string} item */
  function restoreDocument(item) {
    return write((id, revision) => api.restoreWorkbenchRevision(id, item, revision), undefined, undefined, true)
  }

  return { attachDocument, loadDocument, persist, persistAppearances, restoreDocument }
}
