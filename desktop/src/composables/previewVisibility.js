import { shallowRef } from 'vue'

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
