import { onBeforeUnmount, ref } from 'vue'
import { snapFilmDelta } from '@/utils/filmSnapping.js'

const itemSelector = '[data-film-kind][data-film-id]'
const itemKey = element => `${element.dataset.filmKind}:${element.dataset.filmId}`
const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value))

export function selectedFilmItems(clips, audio, subtitles, isSelected) {
  const pick = (kind, items) => items.filter(item => isSelected(kind, item.id)).map(item => item.id)
  const ids = { video: pick('video', clips), audio: pick('audio', audio), subtitle: pick('subtitle', subtitles) }
  const kinds = Object.keys(ids).filter(key => ids[key].length)
  const kind = kinds.length > 1 ? 'mixed' : kinds[0] || ''
  const count = ids.video.length + ids.audio.length + ids.subtitle.length
  const action = { video: '删除片段', audio: '删除音频', subtitle: '删除字幕' }[kind] || '删除所选'
  return { ids, kind, label: count > 1 ? `${action}（${count}）` : action }
}

export function useFilmTimelineSelection({ track, canMove, planMove, drop }) {
  const selection = ref(new Set())
  const boxMode = ref(false)
  const marquee = ref(null)
  const dragPlan = ref(null)
  let gesture, frame, skipClick = false

  function isSelected(kind, id) {
    return selection.value.has(`${kind}:${id}`)
  }
  function point(x, y, bounds) {
    const surface = track.value
    return {
      x: clamp(x - bounds.left + surface.scrollLeft, 0, surface.scrollWidth),
      y: clamp(y - bounds.top, 0, surface.clientHeight),
    }
  }
  function update() {
    const surface = track.value
    const bounds = surface.getBoundingClientRect()
    const { x, y, start, mode, previous } = gesture
    const end = point(x, y, bounds)
    if (mode === 'move') {
      dragPlan.value = planMove(selection.value, end.x - start.x, gesture.alt)
      return
    }

    const left = Math.min(start.x, end.x)
    const right = Math.max(start.x, end.x)
    const top = Math.min(start.y, end.y)
    const bottom = Math.max(start.y, end.y)
    marquee.value = { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` }
    const chosen = new Set(gesture.additive ? previous : [])
    // Keep items already swept into the box when auto-scrolling to the right.
    gesture.minScroll = Math.min(gesture.minScroll, surface.scrollLeft)
    for (const element of surface.querySelectorAll(itemSelector)) {
      const rect = element.getBoundingClientRect()
      const rail = element.closest('.film-detail-track')?.firstElementChild
      const railWidth = rail?.getBoundingClientRect().width ?? 0
      const itemLeft = Math.max(rect.left - bounds.left + surface.scrollLeft, gesture.minScroll + railWidth)
      const itemRight = rect.right - bounds.left + surface.scrollLeft
      const itemTop = rect.top - bounds.top
      if (itemLeft < Math.min(itemRight, right) && itemRight > left && itemTop < bottom && itemTop + rect.height > top) {
        chosen.add(itemKey(element))
      }
    }
    selection.value = chosen
  }
  function updateFrame() {
    const surface = track.value
    const { left, right } = surface.getBoundingClientRect()
    const edge = 28
    if (gesture.x < left + edge) surface.scrollLeft -= Math.min(24, (left + edge - gesture.x) * .4)
    else if (gesture.x > right - edge) surface.scrollLeft += Math.min(24, (gesture.x - right + edge) * .4)
    update()
    frame = requestAnimationFrame(updateFrame)
  }
  function move(event) {
    if (event.pointerId !== gesture?.pointerId) return
    gesture.x = event.clientX
    gesture.y = event.clientY
    gesture.alt = event.altKey
    if (!gesture.active) {
      if (Math.hypot(gesture.x - gesture.downX, gesture.y - gesture.downY) < 4) return
      gesture.active = true
      if (gesture.mode === 'move' && gesture.key && !gesture.previous.has(gesture.key)) {
        selection.value = new Set([gesture.key])
      }
      if (gesture.mode === 'box') track.value.focus({ preventScroll: true })
      track.value.setPointerCapture(event.pointerId)
      updateFrame()
    } else {
      update()
    }
  }
  function stop() {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', finish)
    gesture = null
    marquee.value = null
    dragPlan.value = null
  }
  function finish(event) {
    if (event.pointerId !== gesture?.pointerId) return
    const { active, previous } = gesture
    const released = event.type === 'pointerup'
    if (active && released) {
      gesture.x = event.clientX
      gesture.y = event.clientY
      gesture.alt = event.altKey
      update()
    }
    const plan = dragPlan.value
    stop()
    if (!released) selection.value = previous
    if (active) {
      skipClick = true
      if (released && plan) void drop(plan)
    }
  }
  function start(event) {
    if (!event.isPrimary || event.button !== 0 || gesture) return
    skipClick = false
    if (event.target.closest('.film-timeline-ruler, .film-track-label, .film-inline-cuts, [data-film-trim], [data-film-markers]')) return
    const item = event.target.closest(itemSelector)
    const key = item && itemKey(item)
    const chosen = key && selection.value.has(key)
    const additive = event.shiftKey || event.metaKey || event.ctrlKey
    const mode = !key || event.shiftKey || boxMode.value ? 'box' : 'move'
    if (mode === 'move' && !canMove(chosen ? selection.value : new Set([key]))) return
    const start = point(event.clientX, event.clientY, track.value.getBoundingClientRect())
    gesture = {
      pointerId: event.pointerId, mode, key, start, active: false,
      previous: selection.value, additive, minScroll: track.value.scrollLeft,
      alt: event.altKey,
      downX: event.clientX, downY: event.clientY, x: event.clientX, y: event.clientY,
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }
  function click(event) {
    if (skipClick && event.detail) {
      skipClick = false
      event.stopPropagation()
      return
    }
    if (event.target.closest('.film-timeline-ruler, .film-track-label, .film-inline-cuts, [data-film-trim], [data-film-markers]')) return
    const item = event.target.closest(itemSelector)
    if (!item) {
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey) selection.value = new Set()
      return
    }
    const key = itemKey(item)
    if (event.shiftKey || event.metaKey || event.ctrlKey || boxMode.value) {
      const chosen = new Set(selection.value)
      if (chosen.has(key)) chosen.delete(key)
      else chosen.add(key)
      selection.value = chosen
      event.stopPropagation()
    } else {
      selection.value = new Set([key])
    }
  }

  onBeforeUnmount(stop)
  return { selection, boxMode, marquee, dragPlan, isSelected, start, finish, click }
}

export function planFilmTimelineMove({ clips, audio, subtitles, selection, delta, duration, fps, snapPoints = [], pixelsPerSecond = 14 }) {
  const selected = (kind, item) => selection.has(`${kind}:${item.id}`)
  const pickedClips = clips.filter(item => selected('video', item))
  const pickedAudio = audio.filter(item => selected('audio', item))
  const pickedSubtitles = subtitles.filter(item => selected('subtitle', item))
  const timedItems = [
    ...pickedAudio.map(item => ({ start: item.offset, end: item.offset + item.end - item.start })),
    ...pickedSubtitles,
  ]
  const minimum = Math.min(0, -Math.min(...timedItems.map(item => item.start)))
  const maximum = Math.max(0, duration - Math.max(...timedItems.map(item => item.end)))
  let snapTarget = null
  if (!pickedClips.length) {
    const result = snapFilmDelta(delta, timedItems.flatMap(item => [item.start, item.end]), snapPoints, pixelsPerSecond, minimum, maximum, fps)
    delta = result.delta
    snapTarget = result.target
  } else delta = Math.round(delta * fps) / fps
  if (Math.abs(delta) < .001) return null

  let order
  if (pickedClips.length) {
    const remaining = clips.filter(item => !selected('video', item))
    const anchor = pickedClips[0].start
    let bestError = Math.abs(delta), offset = 0, snapped = 0
    for (let index = 0; index <= remaining.length; index++) {
      const distance = offset - anchor
      const error = Math.abs(delta - distance)
      if (distance >= minimum - .00001 && distance <= maximum + .00001 && error < bestError) {
        snapped = distance
        order = [...remaining.slice(0, index), ...pickedClips, ...remaining.slice(index)].map(item => item.id)
        bestError = error
      }
      offset += remaining[index]?.duration || 0
    }
    if (!order || order.every((id, index) => id === clips[index].id)) return null
    delta = snapped
  } else {
    delta = clamp(delta, minimum, maximum)
    if (Math.abs(delta) < .001) return null
  }
  return { delta, order, audio: pickedAudio, subtitles: pickedSubtitles, snapTarget }
}
