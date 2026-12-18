// Clip transform and keyframes for the film export. The editor preview and
// export share transformAt(), so keyframe timing matches the picture exactly.
const NUMERIC = ['scale', 'x', 'y', 'rotation', 'opacity']
const DEFAULTS = { scale: 100, x: 0, y: 0, rotation: 0, opacity: 100 }
const LIMITS = { scale: [1, 400], x: [-1000, 1000], y: [-1000, 1000], rotation: [-36000, 36000], opacity: [0, 100] }
const BLENDS = new Set(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten'])
// Over the export's black canvas these CSS blend modes resolve to black.
const BLACK_BLENDS = new Set(['multiply', 'overlay', 'darken'])
const MAX_POINTS = 200
const MAX_CANVAS = 16384
const MAX_PIXELS = 64 * 1024 * 1024

const clamp = (value, [min, max]) => Math.min(max, Math.max(min, value))

export function transformAt(transform = {}, time = 0) {
  const result = { scale: 100, x: 0, y: 0, rotation: 0, opacity: 100, blend: 'normal', ...transform }
  for (const [key, values] of Object.entries(transform.keyframes || {})) {
    const points = [...values].sort((a, b) => a.time - b.time)
    if (!points.length) continue
    if (time <= points[0].time) result[key] = points[0].value
    else {
      const right = points.findIndex(point => point.time > time)
      if (right < 0) result[key] = points.at(-1).value
      else {
        const a = points[right - 1], b = points[right]
        result[key] = a.value + (b.value - a.value) * (time - a.time) / (b.time - a.time)
      }
    }
  }
  return result
}

function number(value) {
  if (!Number.isFinite(value) || Math.abs(value) < 1e-6) return '0'
  const fixed = value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
  return fixed === '-0' ? '0' : fixed
}

function cleanPoints(list, key) {
  if (!Array.isArray(list)) return []
  const points = []
  for (const point of list.slice(0, 2000)) {
    const time = Number(point?.time), value = Number(point?.value)
    if (!Number.isFinite(time) || !Number.isFinite(value)) continue
    points.push({ time: Math.max(0, time), value: clamp(value, LIMITS[key]) })
  }
  points.sort((a, b) => a.time - b.time)
  const unique = []
  for (const point of points) {
    if (unique.length && point.time <= unique.at(-1).time) unique[unique.length - 1] = point
    else unique.push(point)
  }
  if (unique.length > MAX_POINTS) {
    const step = (unique.length - 1) / (MAX_POINTS - 1)
    return Array.from({ length: MAX_POINTS }, (_, index) => unique[Math.round(index * step)])
  }
  return unique
}

export function normalizeTransform(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const transform = { blend: BLENDS.has(raw.blend) ? raw.blend : 'normal', keyframes: {} }
  for (const key of NUMERIC) {
    const value = Number(raw[key])
    transform[key] = Number.isFinite(value) ? clamp(value, LIMITS[key]) : DEFAULTS[key]
    const points = cleanPoints(raw.keyframes?.[key], key)
    if (points.length) transform.keyframes[key] = points
  }
  return transform
}

function isIdentity(transform) {
  if (transform.blend !== 'normal') return false
  return NUMERIC.every(key => {
    const points = transform.keyframes[key]
    return points ? points.every(point => point.value === DEFAULTS[key]) : transform[key] === DEFAULTS[key]
  })
}

export function hasTransform(raw) {
  const transform = normalizeTransform(raw)
  return Boolean(transform && !isIdentity(transform))
}

function curve(transform, key) {
  const points = transform.keyframes[key]
  if (!points?.length) return { value: transform[key], expr: number(transform[key]), animated: false }
  const first = points[0]
  if (!points.some(point => point.value !== first.value)) return { value: first.value, expr: number(first.value), animated: false }
  let expr = number(points.at(-1).value)
  for (let index = points.length - 1; index > 0; index--) {
    const a = points[index - 1], b = points[index]
    const slope = (b.value - a.value) / (b.time - a.time)
    const sign = slope < 0 ? '-' : '+'
    const value = `${number(a.value)}${sign}${number(Math.abs(slope))}*(t-${number(a.time)})`
    expr = `if(lt(t,${number(b.time)}),${value},${expr})`
  }
  return { value: first.value, expr: `if(lt(t,${number(first.time)}),${number(first.value)},${expr})`, animated: true }
}

function canvasBounds(transform, { width, height, length }) {
  const critical = new Set([0, length])
  for (const key of ['scale', 'rotation']) {
    for (const point of transform.keyframes[key] || []) {
      if (point.time >= 0 && point.time <= length) critical.add(point.time)
    }
  }
  const times = [...critical].sort((a, b) => a - b)
  let maxWidth = 0, maxHeight = 0, maxScale = 0
  const measure = time => {
    const { scale, rotation } = transformAt(transform, time)
    const factor = scale / 100, radians = rotation * Math.PI / 180
    const cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians))
    maxWidth = Math.max(maxWidth, (width * cos + height * sin) * factor)
    maxHeight = Math.max(maxHeight, (width * sin + height * cos) * factor)
    maxScale = Math.max(maxScale, factor)
  }
  for (let index = 0; index < times.length; index++) {
    measure(times[index])
    if (index + 1 >= times.length) continue
    const from = times[index], to = times[index + 1]
    for (let step = 1; step < 24; step++) measure(from + (to - from) * step / 24)
  }
  return { maxWidth, maxHeight, maxScale }
}

function opacityCommands(transform, { fps, length }) {
  const lines = []
  const frames = Math.ceil(length * fps) + 2
  for (let frame = 0; frame < frames; frame++) {
    const time = frame / fps
    const value = clamp(transformAt(transform, time).opacity / 100, 0, 1)
    const stamp = number(Math.floor(time * 1e6) / 1e6)
    lines.push(`${stamp} opacity aa ${value.toFixed(5)};`)
  }
  return lines.join('\n') + '\n'
}

function positionExpr(base, curveValue, span) {
  const moving = typeof base === 'string' || curveValue.animated
  if (!moving) return String(Math.round(base + curveValue.value * span / 100))
  const offset = curveValue.animated ? `(${curveValue.expr})*${span}/100` : number(curveValue.value * span / 100)
  return `'floor((${base})+${offset}+0.5)'`
}

// Returns a filter graph fragment that ends with a normal WxH yuv420p stream,
// so look filters, transitions, trims and captions can stay chained after it.
export function transformStage(raw, { width, height, fps, length, file = 'transform.cmd' }) {
  const transform = normalizeTransform(raw)
  if (!transform || isIdentity(transform)) return null
  const black = { graph: 'drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill', files: [], animated: false, canvas: null }
  if (BLACK_BLENDS.has(transform.blend)) return black
  const curves = Object.fromEntries(NUMERIC.map(key => [key, curve(transform, key)]))
  if (!curves.opacity.animated && curves.opacity.value <= 0) return black
  const rotates = curves.rotation.animated || curves.rotation.value !== 0
  const bounds = canvasBounds(transform, { width, height, length })
  if (width * bounds.maxScale > MAX_CANVAS || height * bounds.maxScale > MAX_CANVAS) {
    throw new Error('片段变换幅度过大，请降低缩放比例后再导出')
  }
  let canvasWidth = 0, canvasHeight = 0
  if (rotates) {
    canvasWidth = Math.ceil(bounds.maxWidth) + 2
    canvasHeight = Math.ceil(bounds.maxHeight) + 2
    if (canvasWidth > MAX_CANVAS || canvasHeight > MAX_CANVAS || canvasWidth * canvasHeight > MAX_PIXELS) {
      throw new Error('片段旋转或缩放幅度过大，请减小后导出')
    }
  }
  const chain = []
  let layerWidth = 0, layerHeight = 0
  if (curves.scale.animated) {
    chain.push(`scale=w='trunc(${width}*(${curves.scale.expr})/200)*2':h='trunc(${height}*(${curves.scale.expr})/200)*2':eval=frame`)
  } else {
    layerWidth = Math.max(2, Math.round(width * curves.scale.value / 100 / 2) * 2)
    layerHeight = Math.max(2, Math.round(height * curves.scale.value / 100 / 2) * 2)
    if (layerWidth !== width || layerHeight !== height) chain.push(`scale=${layerWidth}:${layerHeight}`)
  }
  const files = []
  if (rotates) {
    const angle = curves.rotation.animated ? `'(${curves.rotation.expr})*PI/180'` : number(curves.rotation.value * Math.PI / 180)
    chain.push('format=rgba', `rotate=a=${angle}:ow=${canvasWidth}:oh=${canvasHeight}:c=black@0`)
  } else {
    chain.push('format=rgba')
  }
  if (curves.opacity.animated) {
    files.push({ name: file, text: opacityCommands(transform, { fps, length }) })
    chain.push(`sendcmd=f=${file}`, 'colorchannelmixer@opacity=aa=1')
  } else if (curves.opacity.value < 100) {
    chain.push(`colorchannelmixer=aa=${number(curves.opacity.value / 100)}`)
  }
  const baseX = rotates ? (width - canvasWidth) / 2
    : curves.scale.animated ? `(${width}-overlay_w)/2` : (width - layerWidth) / 2
  const baseY = rotates ? (height - canvasHeight) / 2
    : curves.scale.animated ? `(${height}-overlay_h)/2` : (height - layerHeight) / 2
  const xExpr = positionExpr(baseX, curves.x, width)
  const yExpr = positionExpr(baseY, curves.y, height)
  const duration = number(length + 1 / fps + 0.001)
  const background = `color=c=black:s=${width}x${height}:r=${fps}:d=${duration}[xformbg]`
  const overlay = `[xformbg][xformfg]overlay=x=${xExpr}:y=${yExpr}:format=auto,format=yuv420p`
  return {
    graph: `${chain.join(',')}[xformfg];${background};${overlay}`,
    files,
    animated: NUMERIC.some(key => curves[key].animated),
    canvas: rotates ? { width: canvasWidth, height: canvasHeight } : null,
  }
}
