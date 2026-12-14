import { crc32, deflateSync } from 'node:zlib'
import { irisSize, irisMaps } from './iris.mjs'

function uint(value) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(value)
  return bytes
}
function chunk(name, data) {
  const bytes = Buffer.concat([Buffer.from(name), data])
  return Buffer.concat([uint(data.length), bytes, uint(crc32(bytes))])
}
export function irisPng(pixels) {
  const size = irisSize, row = size * 4
  const data = Buffer.alloc((row + 1) * size)
  for (let y = 0; y < size; y++)
    data.set(pixels.subarray(y * row, (y + 1) * row), y * (row + 1) + 1)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([uint(size), uint(size), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(data, { level: 2 })), chunk('IEND', Buffer.alloc(0)),
  ])
}

// Append the maps to the animation delta. Leave the source binary and all
// vertex, joint, morph and UV accessors unchanged.
export function eyeLayers(doc, finishes, offset, tail) {
  const layers = finishes.filter(f => f.iris || f.glint != null)
  if (!layers.length) return tail
  const parts = [tail], textures = new Map()
  let end = offset + tail.length
  function append(pixels) {
    const bytes = irisPng(pixels)
    const bufferView = doc.bufferViews.push({ buffer: 0, byteOffset: end, byteLength: bytes.length }) - 1
    const pad = Buffer.alloc((4 - bytes.length % 4) % 4)
    parts.push(bytes, pad)
    end += bytes.length + pad.length
    const source = (doc.images ??= []).push({ bufferView, mimeType: 'image/png' }) - 1
    return { index: (doc.textures ??= []).push({ source }) - 1 }
  }
  for (const f of layers) {
    const m = doc.materials[f.slot]
    if (f.glint != null) {
      const pbr = (m.pbrMetallicRoughness ??= {})
      const colour = (pbr.baseColorFactor ??= [1, 1, 1, 1])
      colour[3] *= f.glint
      m.alphaMode = 'BLEND'
      if (!f.glint) m.emissiveFactor = [0, 0, 0]
      continue
    }
    const key = JSON.stringify(f.iris)
    if (!textures.has(key)) {
      const { colour, normal } = irisMaps(f.iris)
      textures.set(key, [append(colour), append(normal)])
    }
    const [base, film] = textures.get(key)
    const pbr = (m.pbrMetallicRoughness ??= {})
    pbr.baseColorTexture = base
    pbr.baseColorFactor = [1, 1, 1, pbr.baseColorFactor?.[3] ?? 1]
    m.emissiveTexture = base
    m.emissiveFactor = Array(3).fill(f.iris.lift)
    const ext = (m.extensions ??= {})
    delete ext.KHR_materials_unlit
    delete ext.KHR_materials_emissive_strength
    ext.KHR_materials_clearcoat = { clearcoatFactor: f.optics?.coat ?? 1,
      clearcoatRoughnessFactor: f.optics?.coatRough ?? .09, clearcoatNormalTexture: film }
    if (!(doc.extensionsUsed ??= []).includes('KHR_materials_clearcoat'))
      doc.extensionsUsed.push('KHR_materials_clearcoat')
  }
  doc.buffers[0].byteLength = end
  return Buffer.concat(parts)
}
