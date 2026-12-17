// @ts-check
/** @import { Store } from '../store.cjs' */
/** @import { CharacterModel } from '../../shared/types/api' */
/** @import { LibraryRoutesDeps, Input } from '../services/types' */
const { modelReferences } = require('../stage/model-library.cjs')

/** @param {InstanceType<typeof Store>} store @returns {CharacterModel[]} */
function characterModels(store) {
  const projects = new Set(store.list('project').map(project => project.id))
  // A character sheet may reference a model already used by shots. Preserve the
  // asset's source attribution and resolve copies by their content hash.
  const sheets = new Map(store.list('character').filter(c => c.stage_model_sha).map(c => [c.stage_model_sha, c]))
  /** @type {CharacterModel[]} */
  const models = []
  for (const asset of store.list('stage-asset')) {
    if (asset.historyOnly || !projects.has(asset.project_id) || asset.type !== 'model' || asset.motionOnly) continue
    const [kind, posterId, characterId] = String(asset.source || '').split(':')
    const joints = asset.joints?.length || 0
    const shapes = asset.shapes?.length || 0
    const sheet = sheets.get(asset.sha)
    if (!sheet && kind !== 'character' && !joints && !shapes) continue
    const preview = sheet?.stage_poster_id || (kind === 'character' && posterId)
    const poster = preview ? store.get(preview, 'media') : null
    models.push({
      id: asset.id, projectId: asset.project_id, key: asset.sha || asset.id,
      name: asset.name, url: asset.url, joints, shapes, clips: asset.clips || [],
      poster: poster?.url?.startsWith('/media/') && poster.mime_type?.startsWith('image/') ? poster.url : '',
      characterId: sheet?.id || (kind === 'character' ? characterId || '' : ''),
      created: asset.created_at || '',
    })
  }
  return models.sort((a, b) => Number(!!b.poster) - Number(!!a.poster) || b.created.localeCompare(a.created))
}

/** @param {InstanceType<typeof Store>} store @param {string} keepId
 * @param {import('../services/types').Input} data
 * @param {import('../services/types').LibraryRoutesDeps['failure']} failure
 * @param {import('../services/types').LibraryRoutesDeps['storage']} storage */
async function consolidate(store, keepId, data, failure, storage) {
  const { characterId, projectId, removeIds } = data
  if (!characterId || !projectId || !Array.isArray(removeIds) || !removeIds.length ||
      removeIds.includes(keepId) || new Set(removeIds).size !== removeIds.length)
    throw failure('请选择要保留和移除的角色模型', 422)
  const result = store.transaction(() => {
    const sheet = store.get(characterId, 'character')
    const models = characterModels(store).filter(m => m.projectId === projectId && m.characterId === characterId)
    const keep = store.get(keepId, 'stage-asset')
    const remove = new Set(removeIds)
    if (!sheet || !keep?.sha || !models.some(m => m.id === keepId) ||
        models.filter(m => remove.has(m.id)).length !== remove.size)
      throw failure('模型列表已变化，请刷新', 409)
    const selected = models.filter(m => remove.has(m.id))
    const others = store.list('character').filter(c => c.id !== characterId)
    const affected = new Set([keep.sha, ...selected.map(m => m.key)])
    if (others.some(c => c.stage_model_sha && affected.has(c.stage_model_sha)))
      throw failure('模型已绑定其他角色', 409)
    const { active, prefabs, history } = modelReferences(store, projectId)
    if (selected.some(m => active.has(m.id) || prefabs.has(m.id))) throw failure('请先替换当前镜头或预制件使用的旧模型', 409)
    const [kind, poster] = String(keep.source || '').split(':')
    const posterId = keep.sha === sheet.stage_model_sha ? sheet.stage_poster_id : kind === 'character' && poster
    store.put('character', { ...sheet, stage_model_sha: keep.sha,
      stage_poster_id: posterId && store.get(posterId, 'media')?.mime_type?.startsWith('image/') ? posterId : '' })
    return retire(store, projectId, removeIds, history)
  })
  const { removed, detached } = result
  const trashed = await trashUnusedModels(store, storage, detached)
  return { kept: keepId, removed, archived: removed - detached.length, trashed }
}

// Legacy GLBs predate character bindings. Require an explicit snapshot of
// each asset and never infer ownership from a name, rig or import order.
/** @param {InstanceType<typeof Store>} store @param {Input} data
 * @param {LibraryRoutesDeps['failure']} failure @param {LibraryRoutesDeps['storage']} storage */
async function retireUnbound(store, { projectId, items }, failure, storage) {
  if (!store.get(projectId, 'project') || !Array.isArray(items) || !items.length ||
      new Set(items.map(a => a?.id)).size !== items.length)
    throw failure('请选择项目和模型', 422)
  const { removed, detached } = store.transaction(() => {
    const bound = new Set(store.list('character').map(c => c.stage_model_sha))
    const ids = items.map(item => {
      const asset = store.get(item?.id, 'stage-asset')
      if (!asset?.sha || asset.sha !== item.sha || asset.project_id !== projectId ||
          asset.type !== 'model' || asset.motionOnly || asset.historyOnly ||
          bound.has(asset.sha) || String(asset.source).split(':')[0] === 'character')
        throw failure('模型已绑定或列表已变化，请刷新', 409)
      return asset.id
    })
    const { active, prefabs, history } = modelReferences(store, projectId)
    if (ids.some(id => active.has(id))) throw failure('当前镜头仍在使用该模型', 409)
    return retire(store, projectId, ids, new Set([...history, ...prefabs]))
  })
  const trashed = await trashUnusedModels(store, storage, detached)
  return { removed, archived: removed - detached.length, trashed }
}

/** @param {InstanceType<typeof Store>} store @param {string} projectId
 * @param {string[]} ids @param {Set<string>} dependencies */
function retire(store, projectId, ids, dependencies) {
  const detached = []
  for (const id of ids) {
    const asset = store.get(id, 'stage-asset')
    if (dependencies.has(id)) store.put('stage-asset', { ...asset, historyOnly: true }, projectId)
    else {
      detached.push(asset)
      store.delete(id)
    }
  }
  return { removed: ids.length, detached }
}

// Reuse the storage worker's full reference scan (including archived cuts and
// shared media). If the workspace changes mid-scan, leave the originals alone.
/** @param {InstanceType<typeof Store>} store
 * @param {import('../services/types').LibraryRoutesDeps['storage']} storage
 * @param {import('../../shared/types/domain').StoreDocument[]} detached */
async function trashUnusedModels(store, storage, detached) {
  if (!process.versions.electron || !detached.length) return 0
  const path = require('node:path')
  const { shell } = require('electron')
  const { mediaName } = require('../workspace-archive.cjs')
  const stamp = store.db.prepare('SELECT total_changes() AS writes, data_version FROM pragma_data_version')
  const before = stamp.get()
  /** @type {{ candidates: { name: string }[] }} */
  let report
  try { report = await storage.report() } catch { return 0 }
  const after = stamp.get()
  if (!report || !before || !after || before.writes !== after.writes || before.data_version !== after.data_version) return 0
  const unused = new Set(report.candidates.map(file => file.name))
  /** @type {Array<{ media: import('../../shared/types/domain').StoreDocument, file: string }>} */
  const files = []
  for (const asset of detached) {
    const name = path.basename(asset.url)
    const media = store.get(asset.media_id, 'media')
    if (mediaName(name) && name.endsWith('.glb') && unused.has(name) && media?.url === asset.url &&
        asset.url === '/media/' + name && media.mime_type === 'model/gltf-binary') {
      files.push({ media, file: path.join(store.directory, 'media', name) })
      unused.delete(name)
    }
  }
  store.transaction(() => { for (const { media } of files) store.delete(media.id) })
  let trashed = 0
  for (const { media, file } of files) {
    try {
      await shell.trashItem(file)
      trashed++
    } catch {
      store.put('media', media)
    }
  }
  return trashed
}

module.exports = { characterModels, consolidate, retireUnbound }
