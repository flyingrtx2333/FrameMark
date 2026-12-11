export const filmSpeedPresets = [.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4]

export function filmSourceDuration(segment) {
  return Number(segment.video?.actual_duration_seconds || segment.video?.duration_seconds || segment.duration_seconds || 5)
}

export function initialFilmClips(segments, sourceDuration = filmSourceDuration) {
  return segments.filter(segment => segment.video?.output_url).map(segment => ({
    id: segment.id,
    segmentId: segment.id,
    kind: 'video',
    start: 0,
    end: sourceDuration(segment),
    speed: 1,
    volume: 1,
    muted: false,
  }))
}

export function filmClipDuration(clip) {
  return Math.max(.04, (Number(clip.end) - Number(clip.start)) / Number(clip.speed || 1))
}

export function isMissingShotFilmClip(clip, shotIds) {
  return (clip.kind || 'video') === 'video' && Boolean(clip.segmentId)
    && !clip.mediaId && !clip.exportId && !shotIds.has(clip.segmentId)
}

// Reordering the visible clips must leave the hidden clip slots in the draft.
export function reorderFilmClipSlots(clips, order) {
  const moved = new Set(order)
  const byId = new Map(clips.map(clip => [clip.id, clip]))
  let next = 0
  return clips.map(clip => moved.has(clip.id) ? byId.get(order[next++]) : clip)
}

export function retainFilmTransitions(transitions, allClips, includedIds) {
  const allIds = new Set(allClips.map(clip => clip.id))
  const active = new Set(includedIds)
  const next = new Map(includedIds.slice(0, -1).map((id, i) => [id, includedIds[i + 1]]))
  return transitions.filter(({ fromClipId, toClipId }) => allIds.has(fromClipId) && allIds.has(toClipId)
    && (!active.has(fromClipId) || !active.has(toClipId) || next.get(fromClipId) === toClipId))
}

export function filmSpeed(value, fallback) {
  return Number.isFinite(value) ? Math.max(.25, Math.min(4, Math.round(value * 100) / 100)) : fallback
}

export function retimeFilmSubtitles(cues, clipStart, oldDuration, newDuration, followSpeed = true) {
  if (!followSpeed || !cues?.length || oldDuration === newDuration) return cues
  const clipEnd = clipStart + oldDuration
  const delta = newDuration - oldDuration
  const scale = newDuration / oldDuration
  function retime(time) {
    if (time <= clipStart) return time
    if (time >= clipEnd) return time + delta
    return clipStart + (time - clipStart) * scale
  }
  return cues.map(cue => cue.end <= clipStart ? cue
    : { ...cue, start: retime(cue.start), end: retime(cue.end) })
}

export const filmTransitions = [
  { type: 'whip', label: '甩镜', icon: '⇆' },
  { type: 'dip-black', label: '淡黑', icon: '◐' },
  { type: 'flash', label: '白闪', icon: '✦' },
  { type: 'zoom', label: '推近', icon: '⊕' },
  { type: 'blur', label: '柔焦', icon: '◌' },
]
export const filmTransitionInfo = effect => filmTransitions.find(item => item.type === (effect?.type || 'whip'))

export function filmTransitionFrame(cut, time) {
  if (!cut || cut.half < .05) return null
  const weight = 1 - Math.abs(time - cut.time) / cut.half
  if (weight <= 0) return null
  const entering = time >= cut.time
  const strength = weight ** 2
  switch (cut.effect.type || 'whip') {
    case 'dip-black': return { veil: '#000', opacity: weight }
    case 'flash': return { veil: '#fff', opacity: weight }
    case 'zoom': return { scale: 1 + (entering ? .38 : .65) * strength }
    case 'blur': return { blur: .025 * strength }
    default: {
      const direction = (cut.effect.direction === 'left' ? -1 : 1) * (entering ? -1 : 1)
      return { shift: direction * .10 * strength, scale: 1 + .28 * strength, blur: strength > .1 ? .014 * strength : 0 }
    }
  }
}

export function syncFilmWhipSound(element, cut, time, playing, force = false) {
  if (!element || element.readyState < 1) return
  const effect = cut?.effect
  if (!playing || !effect || !(effect.sound ?? (!effect.type || effect.type === 'whip'))) { element.pause(); return }
  const rate = element.duration / (2 * cut.half)
  const target = (time - (cut.time - cut.half)) * rate
  element.playbackRate = rate
  element.preservesPitch = false
  element.volume = .55
  if (force || element.paused || Math.abs(element.currentTime - target) > .08) element.currentTime = target
  if (element.paused) element.play().catch(() => {})
}
