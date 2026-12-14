import { hasGrade, readGrade } from './film-grade.mjs'
// Post controls are per clip. Positions are fractions of the displayed frame after mirroring.
// Keys use original media seconds, so trimming, splitting and retiming keep the same focus.
export const postPresets = [
  { id:'portrait', label:'柔光人像', values:{ temperature:.18, contrast:.2, bloom:.36, blur:.37, shade:.32, radius:.38 } },
  { id:'night', label:'冷夜', values:{ temperature:-.4, contrast:.52, bloom:.39, shade:.36 } },
  { id:'water', label:'水下光影', values:{ temperature:-.46, contrast:.28, bloom:.62, shade:.23, blur:.22, radius:.64, ripples:.65, protect:.65 } },
]
export const postControls = [
  ['temperature','冷暖',-1], ['contrast','反差',-1], ['bloom','高光柔化',0],
  ['ripples','水光',0], ['shade','压暗周边',0], ['blur','周边虚化',0], ['radius','清晰范围',.08], ['protect','焦点保护',0],
]
const clamp = (n, min=0, max=1) => Math.min(max, Math.max(min, n))
export const maxFocusPoints = 48
export function readPost(value) {
  if (!value || typeof value !== 'object') return null
  const controls = {}
  for (const [key,,min] of postControls) {
    controls[key] = Number.isFinite(value[key]) ? clamp(value[key], min) : key === 'radius' ? .38 : 0
  }
  const points = new Map()
  if (Array.isArray(value.points)) {
    for (const p of value.points.slice(0,maxFocusPoints)) {
      if (![p?.t,p?.x,p?.y].every(Number.isFinite) || p.t < 0 || p.t > 86400) continue
      points.set(p.t, { t:p.t, x:clamp(p.x), y:clamp(p.y) })
    }
  }
  return {...controls, ...(value.grade && {grade:readGrade(value.grade)}), points:[...points.values()].sort((a,b) => a.t-b.t)}
}
export function activePost(post) {
  return !!post && (hasGrade(post.grade) || postControls.some(([key]) => key !== 'radius' && key !== 'protect' && post[key]))
}
const smooth = t => t*t*(3-2*t)
export function focusAt(points, seconds) {
  if (!points?.length) return {x:.5,y:.5}
  const i = points.findIndex(p => p.t >= seconds)
  if (i < 0) return points.at(-1)
  if (!i) return points[0]
  const a = points[i-1], b = points[i]
  const f = smooth((seconds-a.t)/(b.t-a.t))
  return { x:a.x+(b.x-a.x)*f, y:a.y+(b.y-a.y)*f }
}

// Curve coefficients in display RGB. Hold black and white, shift midtones, soften the shoulder.
export function postCurves({contrast,temperature,ripples=0}) {
  const shifts = temperature < 0 ? [.87,.1,-.22] : [.38,.07,-.49]
  return shifts.map(channel => {
    // Give refracted light headroom above the original midtones before
    // the moving matte attenuates them. Black and white stay anchored.
    const tint = temperature*channel + ripples*.24
    const slope = contrast*1.35
    const table = Array.from({length:65},(_,i) => {
      const x = i/64
      return clamp(x+x*(1-x)*(slope*(x-.5)+tint)).toFixed(5)
    })
    return { table:table.join(' '), lut:`val+val*(1-val/255)*((val/255-0.5)*(${slope})+(${tint}))` }
  })
}
export const bloomThreshold = .58
export const bloomGain = .65
export const postBlur = (post,shortSide) => post.blur*shortSide*.012
export const bloomBlur = shortSide => shortSide*.026

// A small, soft matte is enough for both defocus and relighting at any export resolution.
export function maskSize(w,h) {
  const scale = 192/Math.max(w,h)
  return {width:Math.max(2,Math.round(w*scale)),height:Math.max(2,Math.round(h*scale))}
}
export function focusRadius(post,w,h) { return post.radius*Math.min(w,h) }
// A protected subject keeps a wider sharp core. The outer feather still fades to zero.
const focusCore = post => .32 + .28*post.protect
const focusEdge = (distance,core) => smooth(clamp((distance-core)/(1-core)))
export const focusStops = post => Array.from({length:17},(_,i) => [i/16,1-focusEdge(i/16,focusCore(post))])

// Each sample uses source time, never wall time or a random seed. Bright bands narrow
// where the two refracted waves meet. The broad vertical falloff gives the surface more light.
export function postMattes(post, w, h, seconds, focusMask, lightMask) {
  const focus = focusAt(post.points,seconds)
  const r = focusRadius(post,w,h)
  const core = focusCore(post)
  const phase = seconds*1.55
  const {sin,cos} = Math
  for (let j=0,i=0;j<h;j++) {
    const v = (j+.5)/h
    const dy = (j+.5-h*focus.y)/r
    const bend = .19*v + .043*sin(v*5+phase*.53)
    const sway = sin(v*11-phase*.7)
    for (let k=0;k<w;k++,i++) {
      const dx = (k+.5-w*focus.x)/r
      const edge = focusEdge(Math.sqrt(dx*dx+dy*dy),core)
      if (focusMask) focusMask[i] = Math.round(255*edge)
      if (!lightMask) continue
      let illumination = 1-edge*post.shade*.46
      if (post.ripples) {
        const u = (k+.5)/w + bend
        const a = sin(u*13+phase+sway*.47)
        const b = cos(u*22-phase*.7+v*6+a*1.4)
        const c = sin(u*37+phase*1.2+v*15+b*1.6)
        const ridge = (a+.65*b+.28*c)
        const glitter = 1/(1+ridge*ridge*17)
        illumination *= 1-post.ripples*(.18*v+.11*(1-a)+.06*(1-b)-.19*glitter)
      }
      lightMask[i] = Math.round(255*(1-(1-clamp(illumination))*(1-post.protect*(1-edge))))
    }
  }
}
