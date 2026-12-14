import { onScopeDispose, shallowRef, watch } from 'vue'

// A visible window can lose focus while the user watches a preview on another screen.
export const onBattery = shallowRef(false)
export const lowBattery = shallowRef(false)
let battery, disposed = false
function refreshBattery() {
  lowBattery.value = !!(onBattery.value && battery && !battery.charging && battery.level <= .2)
}
watch(onBattery, refreshBattery)
navigator.getBattery?.().then(value => {
  if (disposed) return
  battery = value
  battery.addEventListener('levelchange',refreshBattery)
  battery.addEventListener('chargingchange',refreshBattery)
  refreshBattery()
}).catch(() => {})
if (import.meta.hot) import.meta.hot.dispose(() => {
  disposed = true
  battery?.removeEventListener('levelchange',refreshBattery)
  battery?.removeEventListener('chargingchange',refreshBattery)
})
function syncPower(event) { onBattery.value = event.detail === true }
window.addEventListener('framemark-power', syncPower)
if (import.meta.hot) import.meta.hot.dispose(() => window.removeEventListener('framemark-power', syncPower))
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
  function schedule(delay = onBattery.value ? interval * 2 : interval) {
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
