// Editable durations are in timeline seconds. Keep the exact source out-point
// when the user enters the rounded maximum shown by the two-decimal field.
export function filmDurationLimit(clip) {
  if (!clip.videoUrl || !(clip.limit > 0)) return 900
  return Math.min(900, (clip.limit - (clip.trimStart || 0)) / (clip.speed || 1))
}

export function filmDurationEdit(clip, value) {
  const limit = filmDurationLimit(clip)
  const requested = Math.max(.04, Number(value) || clip.duration)
  const seconds = requested >= Math.round(limit * 100) / 100 ? limit : requested
  const end = (clip.trimStart || 0) + seconds * (clip.speed || 1)
  return { seconds, end: clip.videoUrl && clip.limit > 0 ? Math.min(end, clip.limit) : end }
}

// Delta is measured on the timeline; in/out points are measured in the source.
export function filmClipTrim(clip, edge, delta, sourceDuration, fps = 30, quantize = true) {
  const speed = Number(clip.speed) || 1
  const limit = Number(sourceDuration)
  const minimum = Math.min(limit, Math.max(.04, Math.max(.04, 1 / fps) * speed))
  const start = Math.max(0, Math.min(Number(clip.trimStart) || 0, limit - minimum))
  const end = Math.max(start + minimum, Math.min(Number(clip.end), limit))
  const change = (quantize ? Math.round(delta * fps) / fps : delta) * speed
  return {
    id: clip.id,
    start: edge === 'start' ? Math.max(0, Math.min(end - minimum, start + change)) : start,
    end: edge === 'end' ? Math.max(start + minimum, Math.min(limit, end + change)) : end,
  }
}
