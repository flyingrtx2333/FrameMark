// Edit time is always measured in 30 Hz ticks. Output samples use a rational
// clock so opening a legacy project does not rewrite its animation or audio.
export const rates = { 30: '30', 25: '25', 24: '24', '24000/1001': '23.976' }
export const passes = { geometry: '深度与法线', motion: '运动矢量', matte: '对象与材质遮罩', light: '光照分层' }
export const views = { AgX: 'AgX', Standard: '标准', 'Khronos PBR Neutral': 'PBR Neutral' }
export function clock(rate = '30') {
  if (typeof rate !== 'string' || !Object.hasOwn(rates, rate)) throw Error('不支持的输出帧率')
  const [numerator, denominator = 1] = rate.split('/').map(Number)
  return { numerator, denominator, fps: numerator / denominator }
}
export function frameCount(segment, settings) {
  return settings.frame != null
    ? 1
    : Math.max(1, Math.round(Number(segment.duration_seconds || 5) * clock(settings.rate).fps))
}
export function frameSize(ratio, height) {
  const edge = Math.round((height * 16) / 9)
  return ratio === '9:16' ? [height, edge] : ratio === '1:1' ? [height, height] : [edge, height]
}
// Reserve for the uncompressed float passes, noisy beauty, compositor and PNG.
// Actual ZIP size depends on the content and may be considerably smaller.
export function estimateBytes(settings, ratio, count) {
  const [w, h] = frameSize(ratio, settings.height)
  const channels = { geometry: 4, motion: 4, matte: 16, light: 21 }
  const layers = settings.passes || []
  let floats = layers.reduce((sum, k) => sum + channels[k], 12)
  if (settings.sampling === 'efficient' || settings.sampling === 'neural') floats++
  if (settings.sampling === 'neural' && !layers.includes('light')) floats += 3
  return count * w * h * (4 + 4 * floats)
}
export const frameLabel = (index) => String(index + 1).padStart(6, '0')
