const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { mediaName } = require('../workspace-archive.cjs')
const { restoreAsset } = require('./model-library.cjs')
const { textureSlots } = require('./timeline.mjs')

// Resolve all dependencies before publishing a prefab. The destination owns
// its media, so source deletion or archive restores cannot break references.
function library({ store, domain, mediaDir, check }) {
  const list = (pid) => [...store.list('stage-prefab', pid), ...store.list('stage-asset', pid)]
  return async (method, destination, source, itemId) => {
    if (method === 'GET' && !source) {
      const projects = new Set([...store.list('stage-prefab'), ...store.list('stage-asset')].filter(a => !a.historyOnly).map((a) => a.project_id))
      return {
        items: store
          .list('project')
          .filter((p) => p.id !== destination && projects.has(p.id))
          .map(({ id, title }) => ({ id, title })),
      }
    }
    check(source && source !== destination)
    domain.require(source, 'project')
    const collection = list(source)
    if (method === 'GET') return { items: collection.filter(a => !a.historyOnly) }
    const byId = new Map(collection.map((a) => [a.id, a]))
    const item = byId.get(itemId)
    check(method === 'POST' && item && !item.historyOnly, '找不到源资产')
    const prefab = item.type === 'prefab'
    const nodes = prefab ? structuredClone(item.nodes) : []
    const fields = ['asset', 'scatterAsset', ...textureSlots]
    const refs = []
    for (const n of nodes) {
      delete n.castId
      for (const k of fields) if (n[k]) refs.push([n, k])
      for (const finish of n.finishes || []) for (const k of textureSlots) if (finish[k]) refs.push([finish,k])
      for (const act of n.actions || []) if (act.asset) refs.push([act, 'asset'])
    }
    const needed = new Set(prefab ? refs.map(([n, k]) => n[k]) : [item.id])
    const destinationAssets = () =>
      new Map(
        store
          .list('stage-asset', destination)
          .filter((a) => a.sha)
          .map((a) => [a.sha, a]),
      )
    const existing = destinationAssets()
    const staged = new Map()
    const unused = new Set()
    try {
      for (const id of needed) {
        const asset = byId.get(id)
        check(asset && asset.type !== 'prefab', '预制件引用的素材已丢失')
        if (existing.has(asset.sha)) continue
        const file = path.basename(asset.url)
        check(mediaName(file) && asset.url === '/media/' + file, '素材路径无效')
        const media = domain.require(asset.media_id, 'media')
        check(media.url === asset.url)
        const name = randomUUID() + path.extname(file)
        const dest = path.join(mediaDir, name)
        await fs.copyFile(path.join(mediaDir, file), dest, fs.constants.COPYFILE_FICLONE)
        unused.add(dest)
        staged.set(id, { name, dest, size: media.size, mime_type: media.mime_type })
      }
      const retained = []
      const result = store.transaction(() => {
        domain.require(destination, 'project')
        // A concurrent import may have finished while the files were copying.
        const matches = destinationAssets()
        const saved = new Map()
        for (const id of needed) {
          const asset = byId.get(id)
          if (matches.has(asset.sha)) {
            const match = matches.get(asset.sha)
            saved.set(id, asset.historyOnly ? match : restoreAsset(store, match))
            continue
          }
          const file = staged.get(id)
          check(file, '资产库已更新，请重试')
          const url = '/media/' + file.name
          const media = store.put('media', { url, name: file.name, size: file.size, mime_type: file.mime_type })
          const copy = { ...asset, id: randomUUID(), media_id: media.id, project_id: destination, url }
          delete copy.created_at
          const stored = store.put('stage-asset', copy, destination)
          saved.set(id, stored)
          if (asset.sha) matches.set(asset.sha, stored)
          retained.push(file.dest)
        }
        for (const [n, k] of refs) n[k] = saved.get(n[k]).id
        const result = prefab
          ? store.put('stage-prefab', { type: 'prefab', name: item.name, project_id: destination, nodes }, destination)
          : saved.get(item.id)
        return { item: result, assets: [...new Set(saved.values())] }
      })
      for (const file of retained) unused.delete(file)
      return result
    } finally {
      await Promise.allSettled([...unused].map((file) => fs.unlink(file)))
    }
  }
}
module.exports = { library }
