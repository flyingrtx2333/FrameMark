// @ts-check
/** @import * as W from './types' */
import { computed } from 'vue'
import { favoriteIds } from '@/composables/assetFavorites.js'
import { useAssetPages } from '../assets/useAssetPages.js'

/** @param {W.Session} session */
export function useAssetLibrary({state,context}) {
  /** @type {Record<string,'character'|'scene'|'frame'|'all'>} */
  const categories = {character:'character',scene:'scene',storyboard:'frame',all:'all'}
  const pages = useAssetPages(()=>{
    const {libraryScope:scope,libraryCategory:kind} = state
    if (state.modal !== 'library' || scope === 'mine' || kind === 'prop') return null
    return {
      category:categories[kind], keyword:state.librarySearch.trim(),
      projectId:scope === 'project' ? context.episode().project.id : undefined,
      favorites:scope === 'favorites' ? favoriteIds('character','scene','frame') : undefined,
    }
  })
  /** @returns {W.LibraryAsset[]} */
  function owned() {
    const episode = context.episode()
    if (!episode || state.modal !== 'library' || state.libraryScope === 'favorites') return []
    const query = state.librarySearch.trim().toLocaleLowerCase('zh-CN')
    return [
      ...episode.cast.filter(item=>item.face_url).map(item=>({
        id:item.id, favorite_id:item.character_id, category:'character',sourceCategory:'project-character',
        media_type:'image',url:item.face_url,title:item.extracted_name,project_title:episode.project.title,owned:true,
      })),
      ...(state.data.props || []).filter(item=>item.mediaId && item.url).map(item=>({
        ...item,title:item.name,category:'prop',sourceCategory:'media',sourceId:item.mediaId,
        media_type:'image',project_title:episode.project.title,owned:true,
      })),
    ].filter(item=>(state.libraryCategory === 'all' || item.category === state.libraryCategory)
      && (!query || item.title?.toLocaleLowerCase('zh-CN').includes(query)))
  }
  const library = computed(()=>{
    const local = owned()
    const media = new Set(local.map(item=>item.sourceId).filter(Boolean))
    const remote = pages.items.value.filter(item=>!media.has(item.id)).map(item=>
      item.category === 'frame' ? {...item,category:'storyboard'} : item)
    return [...local,...remote]
  })
  function openLibrary() {
    state.modal = 'library'
    state.menu = ''
    state.libraryFocus = null
  }
  /** @param {string} scope */
  function selectLibraryScope(scope) {
    state.libraryFocus = null
    state.libraryScope = scope
  }
  return {openLibrary, selectLibraryScope, library, libraryLoading:pages.loading, libraryError:pages.error,
    libraryMore:pages.more, loadMoreLibrary:pages.next, loadLibraryFavorites:pages.refresh}
}
