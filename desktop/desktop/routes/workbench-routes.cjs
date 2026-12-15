// @ts-check
/** @import * as T from '../../shared/types/services.d.ts' */
/** @typedef {Pick<T.EpisodesRoutesDeps,'store'|'domain'|'failure'|'bindWorkbenchImage'>} Deps */
const { workbenchRoutes:routes } = require('../../shared/contracts/workbench.mjs')
const { saveAppearances } = require('./shot-cast.cjs')

/**
 * @param {Deps} deps
 * @param {ReturnType<typeof import('../../shared/contracts/workbench.mjs').workbenchRoute>} contract
 * @param {T.Doc} episode @param {string} item @param {URL} url @param {T.Input} data
 */
function handleWorkbench(deps, contract, episode, item, url, data) {
  const {store, domain, failure, bindWorkbenchImage} = deps
  const id = episode.id
  if (contract === routes.saveWorkbenchAppearances) return saveAppearances(deps, id, item, data)
  if (contract === routes.attachWorkbenchAsset) return attachAsset(deps, episode, data)
  if (contract === routes.bindWorkbenchImage) return bindWorkbenchImage(id, item, data)

  // The desktop asks for summaries. Preserve full snapshots for older API clients.
  const summary = url.searchParams.get('summary') === 'true'
  if (contract === routes.saveWorkbenchRevision) {
    const saved = store.put('revision', {
      scope:data.scope, label:data.label, episode_id:id, content:data.content ?? episode.script ?? '',
      snapshot:domain.episode(id), workbench:store.get('workbench-' + id),
    }, id)
    return summary ? {id:saved.id} : saved
  }
  if (contract === routes.workbenchHistory) {
    const scope = url.searchParams.get('scope')
    return {items:summary ? store.revisionList(id, scope) : store.list('revision', id).filter(row => !scope || row.scope === scope)}
  }
  const revision = domain.require(item, 'revision')
  if (revision.episode_id !== id) throw failure('历史记录不属于当前剧集', 422)
  if (contract === routes.restoreWorkbenchRevision) return restoreRevision(deps, episode, revision)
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

/** @param {Deps} deps @param {T.Doc} episode @param {T.Doc} revision */
function restoreRevision({store, domain, failure}, episode, revision) {
  const id = episode.id
  if (revision.scope === 'shots' && revision.scene_layout) {
    domain.applySceneLayout(id, revision.scene_layout)
    return domain.episode(id)
  }
  if (!['script', 'shots', 'assets', 'film'].includes(revision.scope)) throw failure('此历史类型暂不支持恢复', 422)
  if (revision.scope !== 'script' && !revision.snapshot) throw failure('此历史记录不包含可恢复快照', 422)
  if (revision.scope === 'film' && !revision.workbench) throw failure('此历史记录不包含剪辑草稿', 422)
  store.transaction(() => {
    store.put('revision', {
      episode_id: id, scope: revision.scope, label: '恢复前自动保存', content: episode.script || '',
      snapshot: domain.episode(id), workbench: store.get('workbench-' + id),
      include_shots: revision.include_shots, restore_target_duration: revision.restore_target_duration,
    }, id)
    if (revision.scope === 'script') domain.saveScript(id, { content: revision.content || revision.snapshot?.script || '' })
    if (revision.scope === 'shots' || (revision.scope === 'script' && revision.include_shots)) {
      for (const segment of store.list('segment', id)) store.delete(segment.id)
      for (const segment of revision.snapshot.segments || []) store.put('segment', segment, id)
    }
    if (revision.restore_target_duration && revision.snapshot?.project?.target_duration_seconds != null) {
      const project = domain.require(episode.project_id, 'project')
      store.put('project', { ...project, target_duration_seconds: revision.snapshot.project.target_duration_seconds })
    }
    if (revision.scope === 'assets') {
      for (const cast of store.list('cast', episode.project_id)) store.delete(cast.id)
      for (const cast of revision.snapshot.cast || []) store.put('cast', cast, episode.project_id)
      const project = domain.require(episode.project_id, 'project')
      store.put('project', { ...project, active_style_version_id: revision.snapshot.project?.active_style_version_id || null })
    }
    if (revision.scope === 'assets' && revision.include_shots) {
      const existing = new Set(store.list('segment', id).map((shot) => shot.id))
      for (const shot of revision.snapshot.segments || []) if (existing.has(shot.id)) domain.saveSegment(shot.id, { characterIds: shot.character_ids || [], characterLookIds: shot.character_look_ids || {} })
    }
    if (revision.workbench) {
      const current = store.get('workbench-' + id)
      store.put('workbench', { ...revision.workbench, revision: (current?.revision || 0) + 1 }, id)
    }
  })
  return domain.episode(id)
}

module.exports = { handleWorkbench }
