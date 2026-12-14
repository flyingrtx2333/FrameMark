// Blender reports elapsed time inside each render operation. Use those
// timestamps, not arrival times on the SSH stream (which may be buffered).
const seconds = (clock) => clock.split(':').reduce((total, n) => total * 60 + Number(n), 0)
const rounded = (n) => Math.round(n * 1000) / 1000
function median(values) {
  values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return rounded(values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2)
}

function cyclesProfile() {
  let current
  const frames = []
  function line(row) {
    const mark = /^Fra:(\d+)\s.*?\| Time:([\d:.]+)\s.*\| (Sample 0\/\d+|Finished|Compositing)$/.exec(row)
    if (mark) {
      const [, frame, clock, stage] = mark
      const t = seconds(clock)
      if (stage.startsWith('Sample')) {
        // A repeated start can be a tile or another view. Don't report it
        // as a whole-frame timing.
        current = { frame, start: t, multiple: current?.frame === frame }
      } else if (current?.frame === frame) {
        if (stage === 'Finished') current.end = t
        else current.compositor ??= t
      }
      return
    }
    if (!current || !row.startsWith('Time:')) return
    const { start, end, compositor, multiple } = current
    current = undefined
    const summary = /^Time:\s+([\d:.]+)\s+\(Saving:\s*([\d:.]+)\)/.exec(row)
    if (!summary || multiple) return
    const total = seconds(summary[1]), saving = seconds(summary[2])
    if (!(0 <= start && start <= end && end <= compositor && compositor + saving <= total + .02)) return
    frames.push({
      syncSeconds: start,
      samplingSeconds: end - start,
      // Includes node denoising, glow and the lobe EXR file output.
      compositorSeconds: Math.max(0, total - saving - compositor),
      saveSeconds: saving,
      totalSeconds: total,
    })
  }
  function summary() {
    if (!frames.length) return
    // Include actual guide renders, exclude cache hits. Report the cold
    // first frame separately when there are warm renders to measure.
    const warm = frames.length > 1 ? frames.slice(1) : frames
    return {
      count: frames.length,
      firstSeconds: frames[0].totalSeconds,
      ...Object.fromEntries(Object.keys(frames[0]).map(k => [k, median(warm.map(f => f[k]))])),
    }
  }
  return { line, summary }
}
module.exports = { cyclesProfile }
