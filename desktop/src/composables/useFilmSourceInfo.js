import { shallowRef, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { onBattery, previewHidden } from './previewVisibility.js'

// Coalesce simultaneous requests. The desktop cache validates the file version
// on each lookup, which a renderer cache keyed only by URL cannot do.
const pending = new Map()
const queue = []
let active = 0
function pump() {
  while (!previewHidden.value && active < (onBattery.value ? 1 : 2) && queue.length) {
    const { url, resolve, reject, users } = queue.shift()
    if (!users.size) {
      pending.delete(url)
      resolve(null)
      continue
    }
    active++
    storyApi.videoInfo(url).finally(() => {
      pending.delete(url)
      active--
      pump()
    }).then(resolve, reject)
  }
}
watch([previewHidden, onBattery], pump)

export function probeFilmSource(url, cleanup) {
  let entry = pending.get(url)
  if (!entry) {
    const users = new Set()
    const promise = new Promise((resolve, reject) => queue.push({url, resolve, reject, users}))
    entry = {users, promise}
    pending.set(url, entry)
  }
  const user = Symbol()
  entry.users.add(user)
  cleanup?.(() => entry.users.delete(user))
  pump()
  return entry.promise
}

export function useFilmSourceInfo(getUrl) {
  const info = shallowRef(null)
  const failed = shallowRef(false)
  watch(getUrl, async (url, _, onCleanup) => {
    let current = true
    let release
    onCleanup(() => { current = false; release?.() })
    info.value = null
    failed.value = false
    if (!url) return
    try {
      const result = await probeFilmSource(url, callback => { release = callback })
      if (current) info.value = result
    } catch {
      if (current) failed.value = true
    }
  }, { immediate:true })
  return { info, failed }
}
