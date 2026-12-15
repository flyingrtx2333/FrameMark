// @ts-check
/** @import * as T from '../services/types' */
/** @typedef {Pick<T.EpisodesRoutesDeps,'store'|'domain'|'failure'|'bindWorkbenchImage'|'nextVideoVersion'>} Deps */
const { workbenchRoutes:routes } = require('../../shared/contracts/workbench.mjs')
const { saveRevision, restoreRevision } = require('../revisions.cjs')
const { saveAppearances } = require('./shot-cast.cjs')

/**
 * @param {Deps} deps
 * @param {ReturnType<typeof import('../../shared/contracts/workbench.mjs').workbenchRoute>} contract
 * @param {T.Doc} episode @param {string} item @param {URL} url @param {T.Input} data
 */
function handleWorkbench(deps, contract, episode, item, url, data) {
  const {store, domain, failure, bindWorkbenchImage} = deps
  const id = episode.id
  if (contract === routes.previewShotImport) return require('../shot-import.cjs').previewImport(deps,episode,data)
  if (contract === routes.importShots) return require('../shot-import.cjs').importShots(deps,episode,data)
  if (contract === routes.cancelWorkbenchMedia) return require('../local-jobs.cjs').cancelMedia(deps,id,item)
  if (contract === routes.applyWorkbenchMedia) return require('../region-edit.cjs').applyMedia(deps,id,item)
  if (contract === routes.saveWorkbenchAppearances) return saveAppearances(deps, id, item, data)
  if (contract === routes.attachWorkbenchAsset) return attachAsset(deps, episode, data)
  if (contract === routes.bindWorkbenchImage) return bindWorkbenchImage(id, item, data)

  // The desktop asks for summaries. Preserve full snapshots for older API clients.
  const summary = url.searchParams.get('summary') === 'true'
  if (contract === routes.saveWorkbenchRevision) {
    const saved = saveRevision(store, episode, {scope:data.scope, label:data.label || '', content:data.content})
    return summary ? {id:saved.id} : saved
  }
  if (contract === routes.workbenchHistory) {
    const scope = url.searchParams.get('scope')
    return {items:summary ? store.revisionList(id, scope) : store.list('revision', id).filter(row => !scope || row.scope === scope)}
  }
  const revision = domain.require(item, 'revision')
  if (revision.episode_id !== id) throw failure('历史记录不属于当前剧集', 422)
  if (contract === routes.restoreWorkbenchRevision) {
    const restored = restoreRevision(deps, episode, revision, data.revision)
    return url.searchParams.get('document') === 'true' ? restored : domain.episode(id)
  }
  return revision
}

/** @param {Deps} deps @param {T.Doc} episode @param {T.Input} data */
function attachAsset({store, domain, failure}, episode, data) {
  const source = store.get(data.id)
  let assetUrl
  let media
  if (data.category === 'character' && source) {
    const versions = store.list('character-version', source.id)
      .filter((item) => item.face_url || item.contact_sheet_url)
      .sort((a, b) => b.version_no - a.version_no)
    const version = data.variantId ? versions.find((item) => item.id === data.variantId) : versions[0]
    assetUrl = version?.face_url || version?.contact_sheet_url
    if (assetUrl && data.kind === 'character') return { url: assetUrl, characterVersionId: version.id }
  } else if (data.category === 'scene' && source) {
    assetUrl = source.reference_url
  } else if (data.category === 'project-character' && source?.project_id === episode.project_id) {
    const cast = domain.cast(source)
    assetUrl = cast.face_url || cast.contact_sheet_url
  } else if (['storyboard', 'media'].includes(data.category)) {
    media = source
  }
  if (assetUrl) media = store.mediaForUrl(assetUrl)
  if (!media?.url || !media.mime_type?.startsWith('image/')) throw failure('素材没有可用图片', 404)
  return media
}

module.exports = { handleWorkbench }
