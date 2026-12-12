// Flat clip arrays keep old drafts, retiming, selection and history compatible.
// Legacy clips without a track id belong to the first track.
export function filmTracks(film, kind) {
  const tracks = film?.[kind + 'Tracks']
  if (tracks?.length) return tracks
  return [{ id: kind + '-1', name: kind === 'audio' ? '音轨 1' : '字幕轨 1' }]
}

export function trackFor(tracks, item) {
  return tracks.find(track => track.id === item.trackId) ?? tracks[0]
}

export function mixedAudio(film) {
  const tracks = filmTracks(film, 'audio')
  return (film?.audio || []).map(item => {
    const track = trackFor(tracks, item)
    return { ...item, muted: !!(item.muted || track.muted), volume: (item.volume ?? 1) * (track.volume ?? 1) }
  })
}

export function visibleCaptions(film, cues = film?.subtitles || []) {
  const tracks = filmTracks(film, 'subtitle')
  return tracks.flatMap(track => track.hidden ? [] : cues.filter(cue => trackFor(tracks, cue) === track)
    .sort((a, b) => a.start - b.start))
}

// SRT has no track order. Split at cue boundaries so overlapping lines stack
// in the same order as the timeline, even when their start times differ.
export function stackCaptions(cues) {
  const edges = [...new Set(cues.flatMap(cue => [cue.start_ms, cue.end_ms]))].sort((a, b) => a - b)
  const result = []
  for (let i = 1; i < edges.length; i++) {
    const start = edges[i - 1]
    const active = cues.filter(cue => cue.start_ms <= start && start < cue.end_ms)
    if (active.length) result.push({ start_ms: start, end_ms: edges[i], text: active.map(cue => cue.text).join('\n') })
  }
  return result
}
