import { onScopeDispose, shallowRef, watch } from 'vue'

// A visible window can lose focus while the user watches a preview on another screen.
export const previewHidden = shallowRef(document.hidden)

function syncVisibility() {
  previewHidden.value = document.hidden
  if (!document.hidden) return
  // Native previews in the history, cover and reference dialogs have no timeline.
  for (const video of document.querySelectorAll('video[controls]')) {
    if (!video.paused && video !== document.pictureInPictureElement) video.pause()
  }
}

document.addEventListener('visibilitychange', syncVisibility)
if (import.meta.hot) import.meta.hot.dispose(() => document.removeEventListener('visibilitychange', syncVisibility))

// Only UI refreshes use this timer. Generation and export jobs run independently.
export function useVisiblePoll(refresh, interval) {
  let timer, queued = false, disposed = false
  function stop() {
    window.clearTimeout(timer)
    queued = false
  }
  function schedule(delay = interval) {
    if (disposed) return
    stop()
    queued = true
    if (previewHidden.value) return
    timer = window.setTimeout(() => {
      queued = false
      refresh()
    }, delay)
  }
  watch(previewHidden, hidden => {
    if (hidden) window.clearTimeout(timer)
    else if (queued) schedule(0)
  }, { flush: 'sync' })
  onScopeDispose(() => {
    disposed = true
    stop()
  })
  return { schedule, stop }
}
