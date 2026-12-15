// @ts-check
/** @import * as W from './types' */
import { storyApi } from '@/api/story.js'
import { isFavorite, libraryFavoriteId } from '@/composables/assetFavorites.js'

/** @param {W.Session} session */
export function useAssetLibrary({ state, context, episodeId, guard }) {
  /** @type {W.LibraryAsset[] | null} */
  let images = null
  const mediaIds = new Set()
  let pageLoaded = false

  async function openLibrary() {
    const episode = context.episode()
    state.modal = 'library'
    state.menu = ''
    state.libraryFocus = null
    images = null
    pageLoaded = false
    mediaIds.clear()
    state.libraryFavorites = []
    state.libraryOffset = state.libraryTotal = 0
    state.library = [
      ...episode.cast.filter(item => item.face_url).map(item => ({
        id:item.id, favorite_id:item.character_id, category:'character', sourceCategory:'project-character',
        media_type:'image', url:item.face_url, title:item.extracted_name, project_title:episode.project.title, owned:true,
      })),
      ...(state.data.props || []).filter(item => item.mediaId && item.url).map(item => ({
        ...item, title:item.name, category:'prop', sourceCategory:'media', sourceId:item.mediaId,
        media_type:'image', project_title:episode.project.title, owned:true,
      })),
    ]
    for (const item of state.library) if (item.sourceId) mediaIds.add(item.sourceId)
    if (state.libraryScope === 'favorites') await loadLibraryFavorites()
    else await loadMoreLibrary()
  }

  /** @param {string} scope */
  async function selectLibraryScope(scope) {
    if (state.libraryScope === scope) return
    state.libraryScope = scope
    state.libraryFocus = null
    if (scope === 'favorites') await loadLibraryFavorites()
    else if (!pageLoaded) await loadMoreLibrary()
  }

  // One image catalogue per opening. Pagination only fetches the next media page.
  async function imageLibrary() {
    return images ?? (await storyApi.assets({ category:'image-library' })).items
  }

  /** @param {W.LibraryAsset[]} items */
  function includeImages(items) {
    if (images) return
    images = items
    for (const item of images) {
      if (item.media_id) mediaIds.add(item.media_id)
      state.library.push(item)
    }
  }

  async function loadLibraryFavorites() {
    await guard(async () => {
      const target = episodeId()
      const items = await imageLibrary()
      if (target !== episodeId() || state.modal !== 'library') return
      includeImages(items)
      state.libraryFavorites = items.filter(item => item.url && isFavorite(item.category, libraryFavoriteId(item)))
    })
  }

  async function loadMoreLibrary() {
    await guard(async () => {
      const target = episodeId(), offset = state.libraryOffset
      const [result, catalog] = await Promise.all([
        storyApi.assets({ limit:48, offset, category:'all' }), imageLibrary(),
      ])
      if (target !== episodeId() || state.modal !== 'library') return
      includeImages(catalog)
      pageLoaded = true
      for (const item of result.items) {
        if (!item.url || item.media_type === 'video' || (item.mime_type && !item.mime_type.startsWith('image/'))) continue
        if (mediaIds.has(item.id)) continue
        mediaIds.add(item.id)
        state.library.push({...item, sourceCategory:'media'})
      }
      state.libraryOffset += result.items.length
      state.libraryTotal = result.items.length ? result.total ?? state.libraryOffset : state.libraryOffset
    })
  }

  return { openLibrary, selectLibraryScope, loadLibraryFavorites, loadMoreLibrary }
}
