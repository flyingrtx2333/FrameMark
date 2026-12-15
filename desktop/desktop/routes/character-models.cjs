// @ts-check
/** @import { Store } from '../store.cjs' */
/** @import { CharacterModel } from '../../shared/types/api' */

/** @param {InstanceType<typeof Store>} store @returns {CharacterModel[]} */
function characterModels(store) {
  const projects = new Set(store.list('project').map(project => project.id))
  // A character sheet may reference a model already used by shots. Preserve the
  // asset's source attribution and resolve copies by their content hash.
  const sheets = new Map(store.list('character').filter(c => c.stage_model_sha).map(c => [c.stage_model_sha, c]))
  /** @type {CharacterModel[]} */
  const models = []
  for (const asset of store.list('stage-asset')) {
    if (!projects.has(asset.project_id) || asset.type !== 'model' || asset.motionOnly) continue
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

module.exports = { characterModels }
