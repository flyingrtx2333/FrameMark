// @ts-check
/** @import {AssetQuery, AssetCursor, LibraryAsset} from '../../../shared/types/workbench' */
import { computed, shallowRef, ref, watch } from 'vue'
import { storyApi } from '@/api/story.js'

/** @param {()=>AssetQuery|null} query */
export function useAssetPages(query) {
  /** @type {import('vue').ShallowRef<LibraryAsset[]>} */
  const items = shallowRef([])
  /** @type {import('vue').ShallowRef<AssetCursor|null>} */
  const cursor = shallowRef(null)
  const loading = ref(false), error = ref('')
  const active = computed(query)
  const more = computed(()=>Boolean(cursor.value))
  let request = 0

  async function load(reset = true) {
    const params = active.value
    if (!reset && (loading.value || !cursor.value)) return
    const token = ++request
    if (reset) {
      items.value = []
      cursor.value = null
    }
    error.value = ''
    loading.value = Boolean(params)
    if (!params) return
    try {
      const page = await storyApi.assetPage({...params,limit:48,cursor:cursor.value ?? undefined})
      if (token !== request || params !== active.value) return
      items.value = items.value.concat(page.items)
      cursor.value = page.nextCursor
    } catch (reason) {
      if (token === request) error.value = reason.message || '素材加载失败'
    } finally {
      if (token === request) loading.value = false
    }
  }
  watch(active,(params,previous,cleanup)=>{
    const delayed = params && previous && params.keyword !== previous.keyword
    const timer = delayed ? window.setTimeout(()=>load(),160) : null
    cleanup(()=>{ request++; if (timer !== null) window.clearTimeout(timer) })
    if (!delayed) void load()
  },{immediate:true})
  return {items,loading,error,more,refresh:()=>load(),next:()=>load(false)}
}
