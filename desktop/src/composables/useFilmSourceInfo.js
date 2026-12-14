import { shallowRef, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { previewHidden } from './previewVisibility.js'

// Coalesce simultaneous requests. The desktop cache validates the file version
// on each lookup, which a renderer cache keyed only by URL cannot do.
const pending = new Map()
const queue = []
let active = 0
function pump() {
  while (!previewHidden.value && active < 2 && queue.length) {
    active++
    const { url, resolve, reject } = queue.shift()
    storyApi.videoInfo(url).finally(() => {
      pending.delete(url)
      active--
      pump()
    }).then(resolve, reject)
  }
}
watch(previewHidden, hidden => { if (!hidden) pump() })

export function probeFilmSource(url) {
  if (!pending.has(url)) {
    pending.set(url, new Promise((resolve, reject) => queue.push({ url, resolve, reject })))
    pump()
  }
  return pending.get(url)
}

export function useFilmSourceInfo(getUrl) {
  const info = shallowRef(null)
  const failed = shallowRef(false)
  watch(getUrl, async (url, _, onCleanup) => {
    let current = true
    onCleanup(() => { current = false })
    info.value = null
    failed.value = false
    if (!url) return
    try {
      const result = await probeFilmSource(url)
      if (current) info.value = result
    } catch {
      if (current) failed.value = true
    }
  }, { immediate:true })
  return { info, failed }
}
