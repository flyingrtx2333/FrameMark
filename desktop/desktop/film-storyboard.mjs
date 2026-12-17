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
