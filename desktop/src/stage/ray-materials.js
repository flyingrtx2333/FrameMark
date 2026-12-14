import * as T from 'three'

// Layout shared with native/stage/scene.hpp. Samplers retain independent
// transforms and wrap modes even when several slots use the same pixels.
const materialWords = 24,
  samplerWords = 12
const wrap = (mode) => (mode === T.RepeatWrapping ? 1 : mode === T.MirroredRepeatWrapping ? 2 : 0)
const slots = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'clearcoatMap',
  'clearcoatRoughnessMap',
  'alphaMap',
]
const aligned = (n) => 4 * Math.ceil(n / 4)

function imageSize(image, limit) {
  const gain = Math.min(1, limit / Math.max(image.width, image.height))
  image.w = Math.max(1, Math.round(image.width * gain))
  image.h = Math.max(1, Math.round(image.height * gain))
  if (image.hdr) {
    image.levels = 0
    return (image.w * image.h + image.h) * 4
  }
  image.levels = Math.min(8, Math.floor(Math.log2(Math.max(image.w, image.h))) + 1)
  let words = 0
  for (let l = 0; l < image.levels; l++) words += aligned(Math.max(1, image.w >> l) * Math.max(1, image.h >> l))
  return words
}

// Each row stores a conditional CDF in the spare component of the HDR
// pixels. A second CDF after the image chooses latitude by solid angle.
// Keeping the distribution at image resolution preserves sub-degree lights.
function environmentPixels(image, data) {
  const { w, h, at, source, width, height } = image
  const pixels = source.data
  const channels = pixels.length / (width * height)
  const half = pixels instanceof Uint16Array
  const rows = at + w * h * 4
  let mass = 0
  for (let y = 0; y < h; y++) {
    const fromY = Math.floor((y * height) / h),
      toY = Math.floor(((y + 1) * height) / h)
    const v = image.flip ? y : h - 1 - y
    const a = ((2 * Math.PI) / w) * (Math.cos((Math.PI * v) / h) - Math.cos((Math.PI * (v + 1)) / h))
    let row = 0
    for (let x = 0; x < w; x++) {
      const fromX = Math.floor((x * width) / w),
        toX = Math.floor(((x + 1) * width) / w)
      const out = at + (v * w + x) * 4
      const area = (toX - fromX) * (toY - fromY)
      for (let sy = fromY; sy < toY; sy++)
        for (let sx = fromX; sx < toX; sx++) {
          const p = (sy * width + sx) * channels
          for (let k = 0; k < 3; k++) {
            const f = half ? T.DataUtils.fromHalfFloat(pixels[p + k]) : pixels[p + k]
            data[out + k] += Number.isFinite(f) ? Math.min(65504, Math.max(0, f)) / area : 0
          }
        }
      const energy = data[out] * 0.2126 + data[out + 1] * 0.7152 + data[out + 2] * 0.0722
      row += energy
      data[out + 3] = row
    }
    data[rows + 4 * v] = row
    data[rows + 4 * v + 1] = a
    mass += row * a
  }
  // A small uniform component keeps the PDF positive next to bright texels
  // whose bilinear filtering extends beyond their original cells.
  const gain = mass > 1e-8 ? 0.98 / mass : 0
  const floor = (gain ? 0.02 : 1) / (4 * Math.PI)
  let cumulative = 0
  for (let y = 0; y < h; y++) {
    const offset = rows + y * 4
    const total = gain * data[offset] + w * floor
    cumulative += total * data[offset + 1]
    data[offset] = y === h - 1 ? 1 : Math.min(1, cumulative)
    data[offset + 1] = gain
    data[offset + 2] = floor
    for (let x = 0; x < w; x++) {
      const p = at + (y * w + x) * 4 + 3
      data[p] = (gain * data[p] + (x + 1) * floor) / total
    }
  }
}

function texturePixels(image, data) {
  const { w, h, width, height, source } = image
  const dest = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  let offset = image.at * 4
  let canvas, ctx
  if (!source.data) {
    canvas = new OffscreenCanvas(w, h)
    ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, w, h)
  }
  let previous = source.data,
    sw = width,
    sh = height
  for (let l = 0; l < image.levels; l++) {
    const tw = Math.max(1, w >> l),
      th = Math.max(1, h >> l)
    const out = dest.subarray(offset, offset + tw * th * 4)
    if (ctx && l === 0) out.set(ctx.getImageData(0, 0, w, h).data)
    else if (sw === tw && sh === th && previous.length === out.length) out.set(previous)
    else {
      const channels = previous.length / (sw * sh)
      for (let y = 0; y < th; y++)
        for (let x = 0; x < tw; x++) {
          const x0 = Math.floor((x * sw) / tw),
            y0 = Math.floor((y * sh) / th)
          const x1 = Math.min(sw - 1, Math.floor(((x + 0.75) * sw) / tw)),
            y1 = Math.min(sh - 1, Math.floor(((y + 0.75) * sh) / th))
          const a = (y0 * sw + x0) * channels,
            b = (y0 * sw + x1) * channels,
            c = (y1 * sw + x0) * channels,
            d = (y1 * sw + x1) * channels
          for (let k = 0; k < 4; k++)
            out[(y * tw + x) * 4 + k] =
              k >= channels
                ? k === 3
                  ? 255
                  : 0
                : Math.round((previous[a + k] + previous[b + k] + previous[c + k] + previous[d + k]) * 0.25)
        }
    }
    previous = out
    sw = tw
    sh = th
    offset += aligned(tw * th) * 4
  }
}

// The atlas follows the static geometry in a full upload. Its offsets never
// change on a refit, a light-only update, or a subsequent camera sample.
export function rayMaterials(
  parts,
  entries,
  { environment, originalMap, quality = 'balanced' } = {},
  geometryWords,
  budget,
) {
  const materials = new Map(),
    samplers = new Map(),
    images = new Map()
  let hasMask = false,
    secondary = false
  function register(texture, hdr = false) {
    if (!texture?.image?.width || !texture.image.height) return 0
    if (samplers.has(texture)) return samplers.get(texture).id
    const source = texture.image
    if (!images.has(source))
      images.set(source, { source, width: source.width, height: source.height, flip: texture.flipY, hdr })
    const id = samplers.size + 1
    if (texture.matrixAutoUpdate) texture.updateMatrix()
    samplers.set(texture, { id, image: images.get(source) })
    secondary ||= texture.channel > 0
    return id
  }
  const env = register(environment, true)
  for (const { material: m } of parts) {
    if (materials.has(m)) continue
    const ids = slots.map((k) => register(k === 'map' ? originalMap?.(m) || m.map : m[k]))
    const record = ids.some(Boolean) || m.isMeshPhysicalMaterial
    if (!record) continue
    hasMask ||= m.alphaTest > 0
    materials.set(m, { id: materials.size + 1, ids })
  }
  if (!materials.size && !env) return null
  const header = 4 + materials.size * materialWords + samplers.size * samplerWords
  let prefix = header
  if (secondary)
    for (const m of entries) {
      const { uv1, uv2 } = m.geo.attributes
      if (!uv1 && !uv2) continue
      m.secondary = prefix / 4
      prefix += m.vertices * 4
    }
  let limit = quality === 'high' ? 2048 : quality === 'draft' ? 512 : 1024
  const maxWords = Math.min(budget, ((quality === 'high' ? 84 : quality === 'draft' ? 20 : 56) * 1024 * 1024) / 4)
  let words
  do {
    words = prefix
    for (const im of images.values()) {
      im.at = words
      words += imageSize(im, im.hdr ? Math.max(256, Math.min(2048, limit * 2)) : limit)
    }
    if (words <= maxWords) break
    limit = Math.floor(limit * 0.75)
  } while (limit >= 32)
  if (words > maxWords || samplers.size > 16384 || materials.size > 16384)
    throw Object.assign(Error('光追贴图超出预算'), { code: 'RT_BUDGET' })
  // Reserve the geometry prefix here to avoid copying a second atlas (up
  // to 84 MiB) or converting packed RGBA bit patterns through JS numbers.
  const packet = new Float32Array(geometryWords + words)
  const data = packet.subarray(geometryWords)
  data.set([materials.size, samplers.size, env, Number(hasMask)])
  for (const [m, { id, ids }] of materials) {
    const f0 = (((m.ior ?? 1.5) - 1) / ((m.ior ?? 1.5) + 1)) ** 2 * (m.specularIntensity ?? 1)
    const spec = m.specularColor ?? new T.Color(1, 1, 1)
    const sheen = m.sheenColor ?? new T.Color(0, 0, 0)
    data.set(
      [
        ...ids.slice(0, 6),
        m.aoMapIntensity,
        m.alphaTest,
        m.normalScale.x,
        m.normalScale.y,
        m.clearcoat || 0,
        m.clearcoatRoughness || 0,
        spec.r * f0,
        spec.g * f0,
        spec.b * f0,
        m.sheenRoughness ?? 1,
        sheen.r * (m.sheen || 0),
        sheen.g * (m.sheen || 0),
        sheen.b * (m.sheen || 0),
        m.anisotropy || 0,
        ...ids.slice(6),
        m.anisotropyRotation || 0,
      ],
      4 + (id - 1) * materialWords,
    )
  }
  for (const [texture, { id, image }] of samplers) {
    const e = texture.matrix.elements
    const flags =
      wrap(texture.wrapS) +
      4 * wrap(texture.wrapT) +
      (texture.flipY ? 16 : 0) +
      (texture.colorSpace === T.SRGBColorSpace ? 32 : 0)
    data.set(
      [
        image.at / 4,
        image.w,
        image.h,
        image.levels,
        e[0],
        e[3],
        e[6],
        flags,
        e[1],
        e[4],
        e[7],
        Math.min(2, texture.channel || 0),
      ],
      4 + materials.size * materialWords + (id - 1) * samplerWords,
    )
  }
  if (secondary)
    for (const m of entries)
      if (m.secondary) {
        const { uv, uv1, uv2 } = m.geo.attributes
        for (let i = 0; i < m.vertices; i++) {
          const a = uv1 || uv,
            b = uv2 || uv
          const at = m.secondary * 4 + i * 4
          if (a) {
            data[at] = a.getX(i)
            data[at + 1] = a.getY(i)
          }
          if (b) {
            data[at + 2] = b.getX(i)
            data[at + 3] = b.getY(i)
          }
        }
      }
  for (const image of images.values()) {
    if (image.hdr) environmentPixels(image, data)
    else texturePixels(image, data)
  }
  return { packet, count: images.size - Number(!!env), env: !!env, id: (material) => materials.get(material)?.id || 0 }
}
