// @ts-check
/** @import * as T from '../services/types' */
/** @typedef {T.Turn['visualImages']} Images */
const { characterReferenceUrl } = require('../domain.cjs')

/** @param {Images} images */
function distinct(images) {
  return images.filter((image,i) => images.findIndex(item => item.id === image.id) === i)
}

// Keep image IDs available to tools independently of the pixels in this request.
/** @param {T.ProjectContext} context @param {Images} conversation @param {Images} attachments
 * @param {string} previousImageId */
function plannerImages(context, conversation, attachments, previousImageId) {
  const { research, episode, shot, selectedCharacters } = context
  const current = conversation.filter(image => attachments.some(item => item.id === image.id))
  if (!research) return { pool:conversation, initial:conversation, current, deferred:[] }
  const explicit = selectedCharacters.length > 0
  const targets = explicit ? selectedCharacters : (shot?.characters || []).map(cast => ({
    castId:cast.id, name:cast.extracted_name, lookId:shot.character_look_ids?.[cast.id],
  }))
  const byUrl = new Map([...research.images.values()].map(image => [image.url,image]))
  const portraits = targets.flatMap(target => {
    const cast = episode.cast.find(item => item.id === target.castId)
    const look = cast.looks?.find(item => item.id === target.lookId)
    return [cast, ...(look ? [look] : [])].flatMap(item => {
      const image = byUrl.get(characterReferenceUrl(item))
      return image ? [{...image, label:target.name + (item === cast ? ' · 定装' : ' · ' + look.name)}] : []
    })
  })
  const pool = distinct([...current, ...portraits, ...conversation])
  const initial = explicit ? distinct([...current,...portraits]).slice(0,8) : current
  const included = new Set(initial.map(image => image.id))
  const deferred = pool.filter(image => !included.has(image.id)).map(({id,label}) =>
    [id, id === previousImageId ? '上张 · ' + label : label])
  return {pool, initial, current, deferred}
}

/** @param {T.ProjectContext['research']} research @param {T.Input} lookup @param {Images} pool */
function readMaterials(research, lookup, pool) {
  const read = Array.isArray(lookup.ids)
  const result = read ? research.read(lookup.ids, lookup.offset) : research.search(lookup)
  const items = Array.isArray(result) ? result : result.items
  const matches = items.flatMap(item => {
    const image = research.images.get(item.imageId) || pool.find(entry => entry.id === item.id)
    if (!image) return []
    if (item.missing) {
      delete item.missing
      Object.assign(item,{imageId:image.id, title:image.label})
    }
    return [image]
  })
  return {result, matches, read}
}

/** @param {Images} current @param {Images} chosen @param {Images} previous */
function includeRequested(current, chosen, previous) {
  return distinct([...current,...chosen,...previous]).slice(0,8)
}

module.exports = {plannerImages, readMaterials, includeRequested}
