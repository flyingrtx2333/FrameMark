export const zones = { subject: '主体', prop: '道具', foreground: '前景', background: '背景' }
export const looks = {
  neutral: ['平衡', [0, 0], [0, 0], [0, 0], [0, 0]],
  cinema: ['电影层次', [0.25, 0.1], [-0.25, 0], [-0.65, -0.4], [-1, -0.5]],
  night: ['夜景聚焦', [0.15, 0], [-0.5, -0.1], [-1, -0.35], [-1.6, -0.75]],
  soft: ['柔和亮调', [0.3, 0.1], [0.1, -0.1], [-0.2, -0.25], [-0.35, -0.25]],
}
export function zoneMix(preset) {
  const [, ...pairs] = looks[preset]
  return { enabled: true, ...Object.fromEntries(Object.keys(zones).map((key, i) => [key, [...pairs[i]]])) }
}

function validPairs(pairs) {
  return pairs && typeof pairs === 'object' && !Array.isArray(pairs) &&
    Object.entries(pairs).every(([key, pair]) => Object.hasOwn(zones, key) &&
      Array.isArray(pair) && pair.length === 2 && pair.every(v => Number.isFinite(v) && Math.abs(v) <= 4))
}

export function validZones(shot) {
  if (shot.lightMix !== undefined) {
    if (!shot.lightMix || typeof shot.lightMix.enabled !== 'boolean') return false
    const { enabled, ...pairs } = shot.lightMix
    if (!validPairs(pairs)) return false
  }
  return shot.nodes.every(n => n &&
    (n.zoneOverride === undefined || (n.kind === 'area' && validPairs(n.zoneOverride))) &&
    (n.lightZone === undefined || (!n.lightRig && !n.air &&
      ['model','box','sphere','plane','torus','cylinder','group'].includes(n.kind) &&
      typeof n.lightZone === 'string' && (n.lightZone === 'neutral' || Object.hasOwn(zones, n.lightZone)))) &&
    (n.bypassZones === undefined || (n.kind === 'area' && typeof n.bypassZones === 'boolean')))
}
