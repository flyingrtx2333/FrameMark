import { activePost, readPost } from '../../desktop/film-post.mjs'
import { filmTracks, trackFor } from '../../desktop/film-tracks.mjs'

export const filmSpeedPresets = [.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4]

export function filmPostClipIds(clips) {
  return new Set(clips.filter(clip => activePost(readPost(clip.look?.post))).map(clip => clip.id))
}

export function filmSourceDuration(segment) {
  return Number(segment.video?.actual_duration_seconds || segment.video?.duration_seconds || segment.duration_seconds || 5)
}

export function initialFilmClips(segments, sourceDuration = filmSourceDuration) {
  return segments.map(segment => ({
    id: segment.id,
    segmentId: segment.id,
    kind: 'video',
    start: 0,
    end: sourceDuration(segment),
    speed: 1,
    volume: 1,
    muted: false,
    ...(!segment.video?.output_url ? { planned: true } : {}),
  }))
}

// Remember known shots so deliberately removed clips stay removed on reopening.
export function storyboardFilmClips(segments, film, sourceDuration = filmSourceDuration) {
  const initial = initialFilmClips(segments, sourceDuration)
  if (!film?.clips) return initial
  const clips = film.clips.map(clip => ({ ...clip }))
  const known = new Set(film.storyboardIds || [])
  for (const [index, clip] of initial.entries()) {
    if (!clip.planned || known.has(clip.segmentId) || clips.some(item => item.segmentId === clip.segmentId)) continue
    const following = new Set(initial.slice(index + 1).map(item => item.segmentId))
    const before = clips.findIndex(item => following.has(item.segmentId))
    clips.splice(before < 0 ? clips.length : before, 0, clip)
  }
  return clips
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
  { type: 'whip', label: '甩镜', icon: 'whip' },
  { type: 'dip-black', label: '淡黑', icon: 'dipBlack' },
  { type: 'flash', label: '柔和闪白', icon: 'sparkles', duration: .4 },
  { type: 'glow-flash', label: '柔光闪白', icon: 'sun', duration: .4 },
  { type: 'zoom', label: '推近', icon: 'zoomIn' },
  { type: 'blur', label: '泪眼虚化', icon: 'defocus', duration: .6 },
  { type: 'dissolve', label: '叠化', icon: 'dissolve', duration: .8 },
  { type: 'match-cut', label: '匹配硬切', icon: 'matchCut', duration: 0 },
]
export const filmTransitionInfo = effect => filmTransitions.find(item => item.type === (effect?.type || 'whip'))

export function filmTransitionFrame(cut, time) {
  if (!cut || cut.half < .05) return null
  const weight = 1 - Math.abs(time - cut.time) / cut.half
  if (weight <= 0) return null
  const entering = time >= cut.time
  const strength = weight ** 2
  switch (cut.effect.type || 'whip') {
    case 'match-cut': return null
    case 'dissolve': return { dissolve: (time - cut.time + cut.half) / (2 * cut.half) }
    case 'dip-black': return { veil: '#000', opacity: weight }
    case 'flash': return { veil: '#fff', opacity: weight }
    case 'glow-flash': return { veil: '#fff', opacity: weight, blur: .012 * strength }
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

// Edge extension keeps clip, lyric and marker times fixed during a centered dissolve.
export function filmDissolveLayer(cut, time, source) {
  if (cut?.effect?.type !== 'dissolve' || !cut.half) return null
  const progress = (time - cut.time + cut.half) / (2 * cut.half)
  return [cut.left, cut.right].map((clip, index) => ({
    kind: clip.kind || 'video', url: source(clip)?.url, look: clip.look, mirrorX: clip.mirrorX === true,
    time: index ? (clip.trimStart ?? clip.start ?? 0) : Math.max(clip.trimStart ?? clip.start ?? 0, clip.end - (clip.speed || 1) / 30),
    opacity: progress <= 0 || progress >= 1 ? 0 : index ? (progress < .5 ? progress : 0) : (progress >= .5 ? 1 - progress : 0),
  }))
}

// Pack overlapping clips into another row while preserving their positions on the shared ruler.
function layout(items, start, length) {
  const ends = []
  const bars = items.map(item => ({ item, start: start(item), length: length(item) }))
    .filter(bar => bar.start >= 0 && bar.length > 0)
    .sort((left, right) => left.start - right.start)
    .map(bar => {
      const lane = ends.findIndex(end => end <= bar.start + .0001)
      const row = lane < 0 ? ends.length : lane
      ends[row] = bar.start + bar.length
      return { ...bar, row }
    })
  return { bars, rows: Math.max(1, ends.length) }
}
export function timelineRows(film, audio, subtitles) {
  return ['audio', 'subtitle'].flatMap(kind => {
    const isAudio = kind === 'audio'
    const definitions = filmTracks(film, kind)
    const items = isAudio ? audio : subtitles
    return definitions.map(track => {
      const members = items.filter(item => trackFor(definitions, item) === track)
      return {
        ...track, kind, disabled: isAudio ? track.muted : track.hidden,
        add: isAudio ? '导入音频' : '添加字幕片段',
        layout: layout(members, item => isAudio ? item.offset : item.start, item => item.end - item.start),
      }
    })
  })
}
