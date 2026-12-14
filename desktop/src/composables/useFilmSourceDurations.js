import { reactive, watch } from 'vue'
import { previewHidden } from './previewVisibility.js'
import { filmSourceDuration } from '@/utils/filmTimeline.js'

export function useFilmSourceDurations(sources, episodeId) {
  const durations = reactive(new Map())

  const dimensions = reactive(new Map())
  watch(episodeId, () => {
    durations.clear()
    dimensions.clear()
  }, {flush:'sync'})

  function recordDuration(url, seconds, width, height) {
    if (url && width && height) dimensions.set(url, { width, height })
    if (url && Number.isFinite(seconds) && seconds > 0) durations.set(url, seconds)
  }

  function sourceDuration(segment) {
    return durations.get(segment.video?.output_url)
      ?? filmSourceDuration(segment)
  }

  // Read one file header at a time while the short film page is open.
  watch(() => previewHidden.value ? [] : sources(), (urls, _, onCleanup) => {
    const pending = [...new Set(urls)].filter(url => !durations.has(url))
    if (!pending.length) return
    const media = document.createElement('video')
    media.preload = 'metadata'
    let index = 0
    let timer

    function readNext() {
      clearTimeout(timer)
      while (index < pending.length && durations.has(pending[index])) index++
      if (index === pending.length) {
        media.removeAttribute('src')
        media.load()
        return
      }
      media.src = pending[index++]
      timer = setTimeout(readNext, 8000)
    }

    media.onloadedmetadata = () => {
      if (media.currentSrc !== media.src) return
      recordDuration(pending[index - 1], media.duration, media.videoWidth, media.videoHeight)
      readNext()
    }
    media.onerror = readNext
    onCleanup(() => {
      clearTimeout(timer)
      media.onloadedmetadata = media.onerror = null
      media.removeAttribute('src')
      media.load()
    })
    readNext()
  }, { immediate: true })

  const hasSourceDuration = segment => durations.has(segment.video?.output_url)
  return { sourceDuration, recordDuration, hasSourceDuration, dimensions }
}
