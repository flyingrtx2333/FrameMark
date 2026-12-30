// @ts-check
/** @import { VideoCloudServiceDeps } from './types' */
const { needsVideoPrice, providerPrice } = require('../../shared/contracts/video-cost.mjs')

/** @param {Pick<VideoCloudServiceDeps, 'store'|'cloudH3'|'vault'>} deps */
function createHistoryPriceSync({ store, cloudH3, vault }) {
  /** @type {Promise<{updated: number}> | undefined} */
  let running
  let lastSync = 0

  async function sync() {
    const key = (await vault.load()).vgenvApiKey
    if (!key) return { updated: 0 }
    const missing = new Map()
    for (const { body } of store.db.prepare("SELECT body FROM documents WHERE kind='video'").iterate()) {
      const video = JSON.parse(String(body))
      if (needsVideoPrice(video)) missing.set(video.provider_task_id, video.id)
    }
    // A billing receipt must not reorder history or change the take's edit timestamp.
    const save = store.db.prepare(`UPDATE documents SET body=json_set(body,'$.provider_price',json(?))
      WHERE id=? AND kind='video' AND json_extract(body,'$.provider_task_id')=?
        AND json_extract(body,'$.status')='SUCCEEDED'`)
    let updated = 0
    let after = ''
    const cursors = new Set()
    while (missing.size && !cursors.has(after)) {
      cursors.add(after)
      const page = await cloudH3.listVgenvVideos(key, after)
      store.transaction(() => {
        for (const task of page.data) {
          const id = missing.get(task.id)
          const price = providerPrice(task.price)
          if (!id || task.status !== 'succeeded' || !price) continue
          if (save.run(JSON.stringify(price), id, task.id).changes) {
            store.changed('video', id)
            updated++
          }
          missing.delete(task.id)
        }
      })
      if (!page.has_more || !page.next_cursor || !page.data.length) break
      after = page.next_cursor
    }
    lastSync = Date.now()
    return { updated }
  }

  return (manual = false) => {
    if (!manual && Date.now() - lastSync < 3600000) return { updated: 0 }
    running ||= sync().finally(() => { running = undefined })
    return running
  }
}

module.exports = { createHistoryPriceSync }
