// @ts-check
/** @import { Store } from '../store.cjs' */
/** @import { StoreDocument } from '../../shared/types/domain' */

/** @param {StoreDocument[]} nodes @param {Set<string>} ids */
function collectModels(nodes, ids) {
  for (const node of nodes) {
    if (node.asset) ids.add(node.asset)
    if (node.scatterAsset) ids.add(node.scatterAsset)
    for (const action of node.actions || []) if (action.asset) ids.add(action.asset)
  }
}

/** @param {StoreDocument | null} doc @param {Set<string>} ids */
function collectShots(doc, ids) {
  for (const shot of Object.values(doc?.shots || {})) collectModels(shot.nodes || [], ids)
}

/** @param {InstanceType<typeof Store>} store @param {string} pid */
function modelReferences(store, pid) {
  const active = new Set(), history = new Set(), prefabs = new Set()
  for (const prefab of store.list('stage-prefab', pid)) collectModels(prefab.nodes, prefabs)
  for (const { id } of store.list('episode', pid)) {
    collectShots(store.get('stage-' + id, 'stage'), active)
    for (const version of store.list('stage-version', id)) collectShots(version, history)
  }
  return { active, history, prefabs }
}

// A restored shot can still resolve a retired dependency by ID. Never substitute
// a newer rig for an old clip, and don't offer the dependency for new shots.
/** @param {InstanceType<typeof Store>} store @param {string} pid @param {StoreDocument} [doc]
 * @param {StoreDocument[]} [prefabs] */
function availableAssets(store, pid, doc, prefabs = []) {
  const items = store.list('stage-asset', pid)
  if (!items.some(a => a.historyOnly)) return items
  const needed = new Set()
  if (doc) collectShots(doc, needed)
  for (const prefab of prefabs) collectModels(prefab.nodes, needed)
  return items.filter(a => !a.historyOnly || needed.has(a.id))
}

/** @param {InstanceType<typeof Store>} store @param {string} pid @param {StoreDocument} doc */
function stageLibrary(store, pid, doc) {
  const prefabs = store.list('stage-prefab', pid)
  return { prefabs, assets: availableAssets(store, pid, doc, prefabs) }
}

/** @param {InstanceType<typeof Store>} store @param {StoreDocument} item */
function restoreAsset(store, item) {
  if (!item.historyOnly) return item
  const { historyOnly, ...asset } = item
  return store.put('stage-asset', asset, item.project_id)
}

module.exports = { modelReferences, availableAssets, stageLibrary, restoreAsset }
