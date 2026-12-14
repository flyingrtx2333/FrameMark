import { computed, onScopeDispose, ref, shallowReactive, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { previewHidden, onBattery, lowBattery } from './previewVisibility.js'

export function useFilmProxy(current, next, active, playing, episodeId) {
  const enabled = ref(false)
  const sources = shallowReactive(new Map())
  const pending = shallowReactive(new Map())
  const selected = ref('')
  const url = clip => clip?.source?.stage_master ? '' : clip?.videoUrl || ''
  const currentUrl = computed(() => url(current.value))
  const nextUrl = computed(() => url(next.value))
  const visible = computed(() => active() && enabled.value && !previewHidden.value)
  function retain(wanted) {
    for (const [source,controller] of pending) {
      if (wanted.includes(source)) continue
      pending.delete(source)
      controller.abort()
    }
  }
  onScopeDispose(() => retain([]))
  watch(episodeId, () => {
    retain([])
    sources.clear()
    enabled.value = false
    selected.value = ''
  })
  watch([visible, currentUrl, nextUrl, onBattery, lowBattery, playing], ([show, first, second, battery, low, running], _, cleanup) => {
    const wanted = !show || low ? [] : battery || running ? [first] : [first, second]
    retain(wanted)
    if (!wanted.length) return
    const timer = setTimeout(() => {
      for (const source of wanted) {
        if (!source || sources.has(source) || pending.has(source)) continue
        const controller = new AbortController()
        pending.set(source,controller)
        storyApi.previewProxy(source,controller.signal).then(result => {
          if (!controller.signal.aborted) sources.set(source,result.url || source)
        }).catch(() => {
          // Fall back to the original. Allow a new attempt on the next visit.
        }).finally(() => {
          if (pending.get(source) === controller) pending.delete(source)
        })
      }
    }, 250)
    cleanup(() => clearTimeout(timer))
  }, {immediate:true})
  // Keep the decoder stable through playback. Switch on pause or at a cut.
  const candidate = computed(() => enabled.value && active() && sources.get(currentUrl.value))
  watch([currentUrl, () => current.value?.id, candidate, playing], ([source,id,proxy,running], old) => {
    if (running && source === old[0] && id === old[1]) return
    selected.value = proxy || source
  }, {immediate:true, flush:'pre'})
  function fallback() {
    if (selected.value && selected.value !== currentUrl.value) {
      sources.set(currentUrl.value,currentUrl.value)
      selected.value = currentUrl.value
    }
  }
  const status = computed(() => {
    if (!enabled.value) return '代理预览'
    if (pending.has(currentUrl.value)) return '代理准备中'
    if (selected.value !== currentUrl.value) return '代理 720P'
    if (lowBattery.value && !candidate.value) return '低电量 · 原片'
    return candidate.value && candidate.value !== currentUrl.value ? '代理已就绪' : '代理开启 · 原片'
  })
  return { enabled, selected, status, fallback,
    upcoming: computed(() => enabled.value && active() && sources.get(nextUrl.value)) }
}
