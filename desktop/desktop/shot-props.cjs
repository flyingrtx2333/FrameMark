// @ts-check
/** @import * as T from './services/types' */
/** @typedef {Pick<T.EpisodesRoutesDeps,'store'|'domain'|'failure'>} Deps */
const { randomUUID } = require('node:crypto')
const { saveRevision } = require('./revisions.cjs')

/** @param {Deps['store']} store @param {string} episodeId */
function propLibrary(store, episodeId) {
  /** @type {import('../shared/types/workbench').WorkbenchData} */
  const data = store.get('workbench-' + episodeId, 'workbench')?.data || {}
  return { props: data.props || [], shotAssets: data.shotAssets || {} }
}

/** @param {Deps['store']} store @param {T.Shot} shot */
function shotProps(store, shot) {
  if (!shot?.episode_id) return []
  const { props, shotAssets } = propLibrary(store, shot.episode_id)
  const ids = shotAssets[shot.id]?.props || []
  return props.filter(prop => ids.includes(prop.id))
}

/** @param {Deps['store']} store @param {T.Shot} shot */
function propImages(store, shot) {
  return shotProps(store, shot).filter(prop => prop.url).map(prop => {
    const media = prop.mediaId ? store.get(prop.mediaId, 'media') : store.mediaForUrl(prop.url)
    if (!media || media.url !== prop.url || !media.mime_type?.startsWith('image/')) {
      throw new Error('道具图已失效，请重新选择：' + prop.name)
    }
    return { ...prop, mediaId: media.id }
  })
}

/** @param {Deps} deps @param {T.Action} action */
function checkProp({ store, domain, failure }, action) {
  const { episodeId, propId, name, propShotIds } = action
  const episode = domain.require(episodeId, 'episode')
  const { props, shotAssets } = propLibrary(store, episodeId)
  const previous = props.find(prop => prop.id === propId)
  if (propId ? !previous || previous.name !== name || previous.url !== action.propUrl
    : props.some(prop => prop.name === name)) throw failure('道具已变更，请重新选择', 409)
  for (const id of propShotIds) {
    if (store.get(id, 'segment')?.episode_id !== episode.id) throw failure('目标镜头已变更，请重新选择', 409)
  }
  return { props, shotAssets, previous, episode }
}

// Save only accepted images. Read the current document inside the transaction, so additions
// made while the image was rendering are preserved, including other references on this shot.
/** @param {Deps} deps @param {T.Action} action @param {string} [mediaId] */
function saveProp(deps, action, mediaId) {
  const { store, domain, failure } = deps
  const { props, shotAssets, previous, episode } = checkProp(deps, action)
  const key = 'workbench-' + episode.id
  const wb = store.get(key, 'workbench') || { id:key, data:{}, revision:0 }
  let prop = previous
  if (action.tool === 'create_prop') {
    const media = domain.require(mediaId, 'media')
    if (!media.url || !media.mime_type?.startsWith('image/')) throw failure('道具图片不可用', 422)
    const variants = [...(previous?.variants || [])]
    if (previous?.url && !variants.some(v => v.url === previous.url)) {
      variants.push({ id:previous.mediaId, url:previous.url, prompt:previous.description, name:'原版' })
    }
    if (!variants.some(v => v.url === media.url)) {
      variants.push({ id:media.id, url:media.url, name:'版本 ' + (variants.length + 1), prompt:action.text })
    }
    prop = { ...previous, id: previous?.id || randomUUID(), name: action.name, description: action.text,
      url: media.url, mediaId: media.id, variants, sourceTimeSeconds:null, sourceVideoId:null }
    saveRevision(store, episode, { scope:'assets', label:'保存道具前 · ' + prop.name })
  } else if (!previous?.url) throw failure('请先生成道具图', 422)
  const links = { ...shotAssets }
  let changed = false
  for (const id of action.propShotIds) {
    const refs = links[id] || {}
    const ids = refs.props || []
    if (ids.includes(prop.id)) continue
    links[id] = { ...refs, props:[...ids, prop.id] }
    changed = true
  }
  if (changed) saveRevision(store, episode, { scope:'shots', label:'绑定道具前 · ' + prop.name })
  if (changed || prop !== previous) {
    const next = previous ? props.map(item => item.id === prop.id ? prop : item) : [...props, prop]
    store.put('workbench', { ...wb, episode_id:episode.id, revision:(wb.revision || 0) + 1,
      data:{ ...wb.data, props:next, ...(changed && { shotAssets:links }) } }, episode.id)
  }
  return prop.id
}

module.exports = { propLibrary, shotProps, propImages, checkProp, saveProp }
