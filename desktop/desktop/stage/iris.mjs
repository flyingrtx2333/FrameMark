// A dedicated UV0 island spans the iris on each eye. Keep this opt-in:
// an atlas, a sclera or a shared face material must never be recoloured by name.
export const irisSize = 512
export const irisDefaults = { tint: '#e8a5a0', pupil: .235, lift: .56, curve: .72, fibres: .49 }
export function validEye(f) {
  if (f.glint != null)
    return f.style === 'optics' && f.iris == null && Number.isFinite(f.glint) && f.glint >= 0 && f.glint <= 1
  const i = f.iris
  return i == null || (f.style === 'optics' && typeof i.tint === 'string' && /^#[\da-f]{6}$/i.test(i.tint) &&
    [i.pupil, i.lift, i.curve, i.fibres].every(v => Number.isFinite(v) && v >= 0 && v <= 1) &&
    i.pupil >= .1 && i.pupil <= .6)
}

const clamp = x => Math.max(0, Math.min(1, x))
function smooth(a, b, x) {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

// Both renderers use these exact bytes. Colour is sRGB, coat normals are
// linear tangent-space (+Y up). The highlights come from scene reflections.
export function irisMaps({ tint, pupil, curve, fibres }) {
  const n = irisSize
  const colour = new Uint8Array(n * n * 4), normal = new Uint8Array(colour.length)
  const rgb = [1, 3, 5].map(i => parseInt(tint.slice(i, i + 2), 16))
  for (let j = 0, p = 0; j < n; j++) {
    const y = (j + .5) * 2 / n - 1
    for (let i = 0; i < n; i++, p += 4) {
      const x = (i + .5) * 2 / n - 1, r = Math.hypot(x, y)
      const theta = Math.atan2(y, x) + .025 * Math.sin(9 * r)
      const strand = .15 * Math.sin(41 * theta + 4 * r) + .09 * Math.sin(89 * theta - 7 * r) +
        .055 * Math.cos(127 * theta + 11 * r)
      const ring = smooth(pupil - .03, pupil + .055, r) * (1 - smooth(.68, .9, r))
      // A shaded vault and a warm lower arc give the pupil depth without
      // baking a fixed white glint into the moving iris.
      const arc = Math.exp(-((r - .64) ** 2) * 72) * smooth(.12, .66, y)
      const light = .23 + .67 * smooth(-.35, .64, y) + .055 * Math.exp(-((r - pupil - .08) ** 2) * 125)
      const value = .105 + ring * (light + strand * fibres)
      for (let k = 0; k < 3; k++)
        colour[p + k] = Math.round(Math.min(255, rgb[k] * value + arc * (k === 2 ? 14 : 34) + (k === 2 ? 19 : 7)))
      // Keep the convex film independent of the painted iris and its pupil.
      const s = curve * .32 / Math.max(1, r)
      normal[p] = Math.round(127.5 * (1 + x * s))
      normal[p + 1] = Math.round(127.5 * (1 - y * s))
      normal[p + 2] = Math.round(127.5 * (1 + Math.sqrt(1 - (r * s) ** 2)))
      colour[p + 3] = normal[p + 3] = 255
    }
  }
  return { colour, normal }
}
