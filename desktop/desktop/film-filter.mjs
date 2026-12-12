// RGB channel weights are shared by the sRGB preview and planar RGB export.
export const filmFilters = [
  { id: 'golden-glow', label: '暖黄柔光', rgb: [[1.08, .075, 0], [.04, 1, 0], [0, .025, .79]], bloom: .13 },
  { id: 'cool', label: '冷青', rgb: [[.88, .025, 0], [0, 1, .025], [0, .035, 1.06]] },
  { id: 'mono', label: '黑白', rgb: Array(3).fill([.2126, .7152, .0722]) },
]

export function readFilmFilter(value) {
  const preset = filmFilters.find(item => item.id === value?.id)
  if (!preset) return null
  const strength = Number.isFinite(value.strength) ? Math.max(0, Math.min(1, value.strength)) : 1
  const fadeEnd = Number.isFinite(value.fadeEnd) && value.fadeEnd > 0 ? value.fadeEnd : null
  return { preset, strength, fadeEnd }
}

// Store the endpoint in source seconds so trims, splits and speed changes follow the picture.
const fadeSeconds = 1
export function filterStrengthAt(filter, sourceTime) {
  if (!filter?.fadeEnd) return filter?.strength || 0
  return filter.strength * Math.min(1, Math.max(0, (filter.fadeEnd - sourceTime) / fadeSeconds))
}

export function filmFilterGraph(value, width, start, speed) {
  const filter = readFilmFilter(value)
  if (!filter?.strength || (filter.fadeEnd && filter.fadeEnd <= start)) return []
  const { preset, strength, fadeEnd } = filter
  const channels = ['r', 'g', 'b']
  const mix = preset.rgb.flatMap((row, to) => row.map((coefficient, from) =>
    channels[to] + channels[from] + '=' + coefficient)).join(':')
  let graph = 'format=gbrp,split[original][input];[input]colorchannelmixer=' + mix
  if (preset.bloom) {
    graph += `,split[sharp][light];[light]gblur=sigma=${width * .008}[halo];[sharp][halo]blend=all_mode=screen:all_opacity=${preset.bloom}`
  }
  const blend = fadeEnd
    ? `all_expr='B+(A-B)*${strength}*clip((${fadeEnd}-(${start}+T*${speed}))/${fadeSeconds},0,1)'`
    : `all_mode=normal:all_opacity=${strength}`
  return [graph + '[graded];[graded][original]blend=' + blend, 'format=yuv420p']
}
