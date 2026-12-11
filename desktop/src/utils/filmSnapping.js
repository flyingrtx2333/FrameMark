// Use a screen-space threshold so zooming does not change the feel of snapping.
export function filmSnapPoints({ clips = [], audio = [], subtitles = [], markers = [], position, duration }, excluded = new Set()) {
  const points = [{ time: 0 }, { time: duration }]
  const add = (kind, id, times) => {
    if (!excluded.has(`${kind}:${id}`)) points.push(...times.map(time => ({ time, kind, id })))
  }
  for (const clip of clips) add('video', clip.id, [clip.start, clip.start + clip.duration])
  for (const item of audio) add('audio', item.id, [item.offset, item.offset + item.end - item.start])
  for (const item of subtitles) add('subtitle', item.id, [item.start, item.end])
  for (const item of markers) add('marker', item.id, [item.time])
  if (Number.isFinite(position)) points.push({ time: position, kind: 'playhead' })
  return points.filter(point => Number.isFinite(point.time) && point.time >= 0)
}

export function snapFilmDelta(delta, edges, points, pixelsPerSecond, minimum, maximum, fps = 30) {
  const clamp = value => Math.max(minimum, Math.min(maximum, value))
  const raw = clamp(delta)
  let result = { delta: clamp(Math.round(raw * fps) / fps), target: null }
  let distance = 8 / pixelsPerSecond
  for (const edge of edges) {
    for (const point of points) {
      const candidate = point.time - edge
      const error = Math.abs(candidate - raw)
      if (candidate >= minimum && candidate <= maximum && error <= distance) {
        distance = error
        result = { delta: candidate, target: point.time }
      }
    }
  }
  return result
}
