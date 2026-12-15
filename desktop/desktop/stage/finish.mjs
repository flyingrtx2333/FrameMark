import { environmentPresets, environmentOptics } from './environment-material.mjs'
import { irisDefaults } from './iris.mjs'

// Slots keep their original UVs, textures, animation and simulation settings.
// Presets are explicit starting points, never inferred from translated names.
export const surfacePresets = {
  paint: ['烤漆', 'optics', { roughness: 0.38, metallic: 0, coat: 0.32, coatRough: 0.19 }],
  brushed: ['拉丝金属', 'optics', { roughness: 0.31, metallic: 1, anisotropy: 0.62 }],
  glass: ['透明玻璃', 'optics', { roughness: 0.04, metallic: 0, transmission: 1, ior: 1.51 }],
  leather: ['皮革', 'optics', { roughness: 0.53, metallic: 0, coat: 0.14, coatRough: 0.38 }],
  fabric: ['斜纹布', 'cloth', { roughness: 0.76, metallic: 0 }, 0.22],
  skin: ['柔光皮肤', 'skin', { roughness: 0.51, metallic: 0, ior: 1.4 }, 0.19],
  filmSkin: ['电影皮肤', 'skin', { roughness: .5, metallic: 0, ior: 1.4, coat: .14, coatRough: .27 }, .28],
  filmHair: ['电影发束', 'hair', { roughness: .36, metallic: 0, ior: 1.46, coat: 0 }, .76],
  eye: ['湿润眼表', 'optics', { roughness: 0.26, metallic: 0, coat: 0.66, coatRough: 0.085, ior: 1.38 }],
  filmIris: ['分层虹膜 · 独立 UV', 'optics', { roughness: .54, metallic: 0, coat: .6, coatRough: .105, ior: 1.35 }],
  eyeGlint: ['独立高光贴片', 'optics', {}],
  hair: ['发丝', 'hair', { roughness: 0.4, metallic: 0 }, 0.58],
}

// label, minimum, maximum, step, initial value. Distances are in mm.
export const portraitFields = {
  skin: {
    scatter: ['散射尺度 mm', .1, 6, .05, 1.65],
    pores: ['毛孔微法线', 0, 1, .01, .18],
    warmth: ['暖调', 0, 1, .01, .25],
    specular: ['表皮反射', 0, 1, .01, .36],
    complexion: ['肤色细节', 0, 1, .05, 0],
    zones: ['曲面分区', 0, 1, .01, .68],
  },
  hair: {
    pigment: ['压低手绘亮纹', 0, 1, .05, 0],
    rounding: ['发束圆润度', 0, 1, .05, 0],
    flow: ['发束方向 °', -180, 180, 1, 90],
    strands: ['细丝', 0, 1, .01, .38],
    second: ['次高光', 0, .4, .01, .085],
    shift: ['偏移 °', -25, 25, 1, 7],
    curves: ['发丝上限', 0, 20000, 1, 0],
    lift: ['蓬松度 %', 0, 3, .05, 1.05],
    taper: ['发梢渐隐', 0, 1, .05, .8],
    fit: ['头饰压发 %', 0, 10, .1, 0],
    sway: ['发梢惯性', 0, 1, .05, .55],
  },
}
export function validPortrait(rule) {
  if (rule.portrait == null) return true
  const fields = portraitFields[rule.style]
  return !!fields && Object.entries(fields).every(([k, [, low, high]]) => {
    const v = rule.portrait[k]
    if (v === undefined && ['pigment', 'fit', 'complexion', 'rounding', 'zones', 'curves', 'lift', 'taper', 'sway'].includes(k)) return true
    return Number.isFinite(v) && v >= low && v <= high && (k !== 'curves' || Number.isInteger(v))
  })
}

export function presetFinish(key, slot, previous, maps) {
  const environment = Object.hasOwn(environmentPresets, key)
  const [, style, values, weight] = environment ? [null, 'optics'] : surfacePresets[key]
  const optics = environment ? environmentOptics(key, maps, previous) : { ...values }
  // Preserve authored packed maps. Explicit scalar edits may override them.
  if (maps?.mr) {
    delete optics.metallic
    delete optics.roughness
  }
  const result = { ...previous, slot, style, optics }
  if (style !== 'cloth') delete result.fabric
  delete result.portrait
  if (key === 'filmSkin' || key === 'filmHair')
    result.portrait = Object.fromEntries(Object.entries(portraitFields[style]).map(([k,v]) => [k, v[4]]))
  delete result.iris
  delete result.glint
  if (key === 'filmIris') result.iris = { ...irisDefaults }
  if (key === 'eyeGlint') result.glint = .16
  if (weight != null) {
    result.weight = weight
    result.simulate = style === 'cloth' && !!previous?.simulate
    result.pin = previous?.pin ?? 0.12
  } else {
    delete result.weight
    delete result.pin
    delete result.simulate
  }
  return result
}

export function inspectSurfaces(doc) {
  const slots = (doc.materials || []).map((m) => {
    const pbr = m.pbrMetallicRoughness || {}
    return { color: !!pbr.baseColorTexture, normal: !!m.normalTexture,
      mr: !!pbr.metallicRoughnessTexture, uv: true, used: false }
  })
  for (const mesh of doc.meshes || [])
    for (const p of mesh.primitives) {
      const slot = slots[p.material]
      if (!slot) continue
      slot.used = true
      if (p.attributes.TEXCOORD_0 == null) slot.uv = false
    }
  return slots
}

// Only offer unambiguous, unbound image data. A shared sampler or an
// extension may already reference an image under a different texture index.
export function spareMaps(doc) {
  const used = new Set()
  function visit(obj) {
    for (const [key, child] of Object.entries(obj)) {
      if (!child || typeof child !== 'object' || key === 'extras') continue
      if (/Texture$/.test(key)) used.add(doc.textures?.[child.index]?.source)
      else if (!Array.isArray(child)) visit(child)
    }
  }
  for (const m of doc.materials || []) visit(m)
  const found = {}
  for (const [index, image] of (doc.images || []).entries()) {
    if (used.has(index) || image.bufferView == null || !['image/png', 'image/jpeg'].includes(image.mimeType)) continue
    const name = (image.name || '').toLowerCase().replace(/\.(png|jpe?g)$/, '')
    const key = /(^|[_. -])orm$/.test(name) ? 'orm' : /(^|[_. -])(normal|normalgl|nrm)$/.test(name) ? 'normal' : null
    if (key) found[key] = key in found ? null : index
  }
  return found
}
