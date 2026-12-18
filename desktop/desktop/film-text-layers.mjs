// Text layers and the legacy single text line are burned with libass, the
// same renderer as styled subtitle tracks, at absolute timeline seconds.
const FONTS = new Set(['sans', 'serif', 'mono'])
const MAX_LAYERS = 200
const FACES = {
  darwin: {
    sans: { face: 'Hiragino Sans GB', scale: 1.13 },
    serif: { face: 'Songti SC', scale: 1 },
    mono: { face: 'Menlo', scale: 1.17 },
  },
  win32: {
    sans: { face: 'Microsoft YaHei', scale: 1 },
    serif: { face: 'SimSun', scale: 1 },
    mono: { face: 'Consolas', scale: 1 },
  },
  default: {
    sans: { face: 'Noto Sans CJK SC', scale: 1 },
    serif: { face: 'Noto Serif CJK SC', scale: 1 },
    mono: { face: 'DejaVu Sans Mono', scale: 1 },
  },
}
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const pad2 = value => String(value).padStart(2, '0')

function finite(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function hexColor(value, fallback) {
  if (typeof value !== 'string') return fallback
  const text = value.trim()
  if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase()
  if (/^#[0-9a-f]{3}$/i.test(text)) return '#' + [...text.slice(1)].map(char => char + char).join('').toLowerCase()
  return fallback
}

export function normalizeTextLayers(raw) {
  if (!Array.isArray(raw)) return []
  if (raw.length > MAX_LAYERS) throw new Error(`文字图层最多 ${MAX_LAYERS} 个`)
  const layers = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const text = String(item.text ?? '').replace(/\r\n?/g, '\n').slice(0, 2000)
    if (!text.trim()) continue
    const start = finite(item.start, NaN), end = finite(item.end, NaN)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= Math.max(0, start)) continue
    layers.push({
      text,
      start: Math.max(0, start),
      end,
      x: clamp(finite(item.x, 50), -500, 500),
      y: clamp(finite(item.y, 80), -500, 500),
      fontSize: clamp(finite(item.fontSize, 48), 8, 400),
      color: hexColor(item.color, '#ffffff'),
      stroke: hexColor(item.stroke, '#000000'),
      strokeWidth: clamp(finite(item.strokeWidth, 0), 0, 24),
      font: FONTS.has(item.font) ? item.font : 'sans',
      opacity: clamp(finite(item.opacity, 1), 0, 1),
      glow: item.glow === true,
      gradient: hexColor(item.gradient, null),
      background: hexColor(item.background, null),
    })
  }
  return layers
}

function faceFor(font) {
  const faces = FACES[process.platform] || FACES.default
  return faces[FONTS.has(font) ? font : 'sans']
}

function stamp(seconds) {
  const cs = Math.max(0, Math.round(seconds * 100))
  return `${Math.floor(cs / 360000)}:${pad2(Math.floor(cs / 6000) % 60)}:${pad2(Math.floor(cs / 100) % 60)}.${pad2(cs % 100)}`
}

function bgr(hex) {
  return `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase()
}

function alphaHex(opacity) {
  return Math.round(clamp(1 - opacity, 0, 1) * 255).toString(16).padStart(2, '0').toUpperCase()
}

function mixHex(left, right) {
  const channel = offset => Math.round((parseInt(left.slice(offset, offset + 2), 16) + parseInt(right.slice(offset, offset + 2), 16)) / 2)
  return '#' + [1, 3, 5].map(index => channel(index).toString(16).padStart(2, '0')).join('')
}

function escapeAss(text) {
  return text
    .replace(/\\/g, '\\\u200b')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\n/g, '\\N')
}

// CSS: bold text centred on (x%, y%), stroke centred on the glyph edge,
// optional glow, vertical gradient and padded background box.
function layerEvents(item, { width, height }) {
  const factor = height / 720
  const { face, scale } = faceFor(item.font)
  const fontSize = Math.max(6, Math.round(item.fontSize * factor * scale))
  const x = Math.round(width * item.x / 100), y = Math.round(height * item.y / 100)
  const alpha = item.opacity >= 1 ? '' : `\\alpha&H${alphaHex(item.opacity)}&`
  // libass has no gradient fill; keep the midpoint of the two preview colours.
  const fill = item.gradient ? mixHex(item.color, item.gradient) : item.color
  const base = `\\an5\\pos(${x},${y})\\q2\\fn${face}\\fs${fontSize}\\b1`
  const text = escapeAss(item.text)
  const events = []
  if (item.background) {
    const padding = Math.max(2, Math.round(5 * factor))
    events.push({ layer: 10, start: item.start, end: item.end, style: 'Box', text,
      tags: `${base}${alpha}\\1a&HFF&\\3c${bgr(item.background)}\\bord${padding}\\shad0` })
  }
  if (item.glow) {
    const spread = Math.max(2, Math.round(fontSize * 0.18))
    const blur = Math.max(1, Math.round(fontSize * 0.16))
    events.push({ layer: 11, start: item.start, end: item.end, style: 'Text', text,
      tags: `${base}\\1c${bgr(fill)}\\3c${bgr(item.color)}\\bord${spread}\\blur${blur}\\shad0\\alpha&H${alphaHex(item.opacity * 0.62)}&` })
  }
  const stroke = item.strokeWidth > 0
    ? `\\3c${bgr(item.stroke)}\\bord${Math.round(item.strokeWidth * factor * 10) / 10}`
    : '\\bord0'
  events.push({ layer: 12, start: item.start, end: item.end, style: 'Text', text,
    tags: `${base}\\1c${bgr(fill)}${stroke}\\shad0${alpha}` })
  return events
}

function legacyEvents(text, { width, height, duration }) {
  const { face, scale } = faceFor('sans')
  const fontSize = Math.max(8, Math.round(18 * height / 720 * scale))
  const x = Math.round(width / 2), y = Math.round(height * 0.92 - fontSize * 0.18)
  const blur = Math.max(1, Math.round(fontSize * 0.12))
  const content = escapeAss(text)
  return [
    { layer: 0, start: 0, end: duration, style: 'Text', text: content,
      tags: `\\an2\\pos(${x},${y + Math.max(1, Math.round(fontSize * 0.06))})\\q2\\fn${face}\\fs${fontSize}\\b0\\1c&H000000&\\blur${blur}\\alpha&H40&` },
    { layer: 1, start: 0, end: duration, style: 'Text', text: content,
      tags: `\\an2\\pos(${x},${y})\\q2\\fn${face}\\fs${fontSize}\\b0\\1c&HFFFFFF&` },
  ]
}

function textScript({ width, height, events }) {
  const rows = [...events].sort((a, b) => a.layer - b.layer || a.start - b.start)
  const lines = rows.map(event =>
    `Dialogue: ${event.layer},${stamp(event.start)},${stamp(event.end)},${event.style},,0,0,0,,{${event.tags}}${event.text}`)
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes
WrapStyle: 2
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Text,Arial,48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
Style: Box,Arial,48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,3,0,0,5,0,0,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`
}

export function filmTextPlan(film, { width, height, duration }) {
  const layers = normalizeTextLayers(film?.texts)
  const legacy = typeof film?.text === 'string' ? film.text.replace(/\r\n?/g, '\n').slice(0, 2000) : ''
  const events = []
  if (legacy.trim()) events.push(...legacyEvents(legacy, { width, height, duration }))
  for (const item of layers) {
    const start = Math.max(0, item.start), end = Math.min(item.end, duration)
    if (end <= start) continue
    events.push(...layerEvents({ ...item, start, end }, { width, height }))
  }
  if (!events.length) return null
  return {
    count: layers.length + (legacy.trim() ? 1 : 0),
    scriptFor(start, end) {
      const active = events.filter(event => event.start < end && event.end > start)
      if (!active.length) return null
      return { file: 'texts.ass', filter: 'subtitles=filename=texts.ass', text: textScript({ width, height, events: active }) }
    },
  }
}

// Merge styled captions and text layers into one burn pass per clip.
export function combineOverlays(captionFor, textPlan) {
  if (!captionFor && !textPlan) return undefined
  return (start, end) => {
    const caption = captionFor?.(start, end), texts = textPlan?.scriptFor(start, end)
    if (!caption && !texts) return null
    return {
      filters: [...(caption ? [caption.filter] : []), ...(texts ? [texts.filter] : [])],
      files: [
        ...(caption ? [{ name: caption.file, text: caption.text }] : []),
        ...(texts ? [{ name: texts.file, text: texts.text }] : []),
      ],
    }
  }
}
