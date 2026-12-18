// @ts-check
import { nextTick, watch } from 'vue'

/**
 * Clip audio segments to a scoped scene window and shift them onto the scoped clock.
 * @param {any[]} items
 * @param {number} offset full-timeline start of the scene
 * @param {number} duration scoped scene duration
 */
export function scopeAudioItems(items, offset, duration) {
  if (!offset) return items
  return items.flatMap(item => {
    const length = item.end - item.start
    const from = Math.max(item.offset, offset)
    const to = Math.min(item.offset + length, offset + duration)
    if (to <= from) return []
    const trim = from - item.offset
    return [{ ...item, offset: from - offset, start: item.start + trim, end: item.start + trim + (to - from) }]
  })
}

/**
 * Clip subtitle cues to a scoped scene window and shift them onto the scoped clock.
 * @param {any[]} cues
 * @param {number} offset full-timeline start of the scene
 * @param {number} duration scoped scene duration
 */
export function scopeSubtitleCues(cues, offset, duration) {
  if (!offset) return cues
  return cues.flatMap(cue => {
    const from = Math.max(cue.start, offset)
    const to = Math.min(cue.end, offset + duration)
    return to > from ? [{ ...cue, start: from - offset, end: to - offset }] : []
  })
}

/** @param {number} available @param {number} duration */
export function fitScopeZoom(available, duration) {
  return Math.max(50, Math.min(400, Math.round(available / Math.max(1, duration) / 14 * 10) * 10))
}

/**
 * Scale the timeline so a filtered scene fills the track, restoring the previous zoom afterwards.
 * @param {{scoped: import('vue').ComputedRef<boolean>, duration: import('vue').ComputedRef<number>, zoom: import('vue').Ref<number>, track: import('vue').Ref<HTMLElement | null>}} deps
 */
export function useScopedTimelineZoom({ scoped, duration, zoom, track }) {
  let zoomBeforeScope = 100
  async function fit() {
    await nextTick()
    const element = track.value
    if (!element) return
    const origin = parseFloat(getComputedStyle(element).getPropertyValue('--timeline-origin')) || 0
    const available = Math.max(160, element.clientWidth - origin - 24)
    zoom.value = fitScopeZoom(available, duration.value)
    element.scrollLeft = 0
  }
  watch([scoped, duration], ([active], previous = []) => {
    if (active) {
      if (!previous[0]) zoomBeforeScope = zoom.value
      void fit()
    } else if (previous[0]) {
      zoom.value = zoomBeforeScope
    }
  }, { immediate: true, flush: 'post' })
}
