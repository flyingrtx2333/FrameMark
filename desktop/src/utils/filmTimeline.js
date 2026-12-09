export const filmSpeedPresets = [.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4]

export function initialFilmClips(segments) {
  return segments.filter(segment => segment.video?.output_url).map(segment => ({
    id: segment.id,
    segmentId: segment.id,
    kind: 'video',
    start: 0,
    end: Number(segment.video.duration_seconds || segment.duration_seconds || 5),
    speed: 1,
    volume: 1,
    muted: false,
  }))
}

export function filmClipDuration(clip) {
  return Math.max(.04, (Number(clip.end) - Number(clip.start)) / Number(clip.speed || 1))
}

export function filmSpeed(value, fallback) {
  return Number.isFinite(value) ? Math.max(.25, Math.min(4, Math.round(value * 100) / 100)) : fallback
}

export function filmWhipFrame(cut, time) {
  if (!cut || Math.abs(cut.time - time) >= cut.half || cut.half < .05) return { strength: 0, direction: 0 }
  return {
    strength: (1 - Math.abs(time - cut.time) / cut.half) ** 2,
    direction: (cut.effect.direction === 'left' ? -1 : 1) * (time < cut.time ? 1 : -1),
  }
}

export function syncFilmWhipSound(element, cut, time, playing, force = false) {
  if (!element || element.readyState < 1) return
  if (!playing || !cut?.effect.sound) { element.pause(); return }
  const rate = element.duration / (2 * cut.half)
  const target = (time - (cut.time - cut.half)) * rate
  element.playbackRate = rate
  element.preservesPitch = false
  element.volume = .55
  if (force || element.paused || Math.abs(element.currentTime - target) > .08) element.currentTime = target
  if (element.paused) element.play().catch(() => {})
}
