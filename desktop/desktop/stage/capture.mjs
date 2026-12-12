// Blendshape capture CSV. Column headers match imported GLB morph names.
// A "time" or "seconds" column overrides the selected capture rate.
export function faceCapture(text, names, start, end, rate) {
  const lines = text.trim().split('\n')
  const fields = (line) => line.split(',').map((s) => s.trim().replaceAll('"', ''))
  const norm = (s) => s.toLowerCase().replaceAll('_', '').replaceAll('-', '').replaceAll(' ', '')
  const headers = fields(lines.shift()).map(norm)
  const time = headers.findIndex((h) => h === 'time' || h === 'seconds')
  const tracks = names
    .map((name) => ({ name, column: headers.indexOf(norm(name)), keys: [] }))
    .filter((t) => t.column >= 0)
  if (!tracks.length) throw Error('没有匹配的表情通道')
  if (!Number.isFinite(rate) || rate < 1 || rate > 240) throw Error('采集帧率无效')
  let previous = -1,
    base
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue
    const row = fields(line)
    const seconds = time < 0 ? i / rate : Number(row[time])
    if (!Number.isFinite(seconds) || seconds < previous) throw Error('表情时间无效')
    previous = seconds
    base ??= seconds
    const f = start + Math.round((seconds - base) * 30)
    if (f >= end) break
    for (const t of tracks) {
      const v = Number(row[t.column])
      if (!row[t.column] || !Number.isFinite(v)) throw Error('表情数据无效 · 第' + (i + 2) + '行')
      const key = { f, value: Math.min(1, Math.max(0, v)), ease: 'linear' }
      if (t.keys.at(-1)?.f === f) t.keys.pop()
      t.keys.push(key)
    }
  }
  if (!tracks[0].keys.length) throw Error('表情数据为空')
  return tracks
}
