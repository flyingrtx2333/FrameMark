// Edit time is always measured in 30 Hz ticks. Output samples use a rational
// clock so opening a legacy project does not rewrite its animation or audio.
export const rates = { 30: '30', 25: '25', 24: '24', '24000/1001': '23.976' }
export const passes = { geometry: '深度与法线', motion: '运动矢量', matte: '对象与材质遮罩', light: '光照分层' }
export const views = { AgX: 'AgX', Standard: '标准', 'Khronos PBR Neutral': 'PBR Neutral' }
export const filmFilters = { default: '标准降噪', detail: '精细分层降噪', guided: '轻量 HDR', transport: '影视分层', raw: '原始采样' }
export const usesHdr = filter => filter === 'transport' || filter === 'guided'
export function clock(rate = '30') {
  if (typeof rate !== 'string' || !Object.hasOwn(rates, rate)) throw Error('不支持的输出帧率')
  const [numerator, denominator = 1] = rate.split('/').map(Number)
  return { numerator, denominator, fps: numerator / denominator }
}
export function frameCount(segment, settings) {
  if (settings.outputRange) return settings.outputRange[1] - settings.outputRange[0]
  return settings.frame != null
    ? 1
    : Math.max(1, Math.round(Number(segment.duration_seconds || 5) * clock(settings.rate).fps))
}
export function frameSize(ratio, height) {
  const edge = Math.round((height * 16) / 9)
  return ratio === '9:16' ? [height, edge] : ratio === '1:1' ? [height, height] : [edge, height]
}
export function masterCount(segment, settings) {
  const r = settings.masterRange
  return r ? r[1] - r[0] : frameCount(segment, settings)
}
// Reserve for the uncompressed float passes, noisy beauty, compositor and PNG.
// Actual ZIP size depends on the content and may be considerably smaller.
export function estimateBytes(settings, ratio, count) {
  const [w, h] = frameSize(ratio, settings.height)
  if (settings.masterLayout === 'cinema41') {
    const keep = settings.masterRange
    const retained = keep ? keep[1] - keep[0] : count
    const filtered = { varianceGpu: 6, variance: 5, indirect: 3 }[settings.sampling] ?? 0
    const auxiliary = 47 + filtered + (settings.passes?.includes('matte') ? 16 : 0)
    return w * h * (retained * 4 * (41 + auxiliary) + count * 6)
  }
  const channels = { geometry: 4, motion: 4, matte: 16, light: 21 }
  const layers = settings.passes || []
  let floats = layers.reduce((sum, k) => sum + channels[k], 12)
  // Detail retains combined and composite RGBAs, seven guides, sky and emission.
  if (settings.filmFilter === 'detail') floats += layers.includes('light') ? 6 : 9
  if (settings.profile === 'feature' || settings.sampling === 'efficient' || settings.sampling === 'neural') floats++
  if (settings.sampling === 'neural' && !layers.includes('light')) floats += 3
  const proxy = settings.profile === 'feature' && (settings.frame != null || settings.scope === 'frame') ? 8 : 4
  return count * w * h * (proxy + 4 * floats)
}
export const frameLabel = (index) => String(index + 1).padStart(6, '0')
