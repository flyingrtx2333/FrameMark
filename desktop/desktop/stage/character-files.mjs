// Only use companion images supplied in this selection. Keep the source's
// black tint and emission until the user accepts the suggested correction.
const stem = (name) =>
  String(name || '')
    .split(/[\\/]/)
    .pop()
    .normalize('NFC')
    .toLowerCase()
    .replace(/\.(png|jpe?g)$/, '')
export const isMask = (name) =>
  /[_. -](shadow|shade|highlight|highliight|shading|toon|影|陰影|高光)$/i.test(stem(name))
export async function pairCharacterImages(file, images) {
  if (!images.length) return file
  const header = new DataView(await file.slice(0, 20).arrayBuffer())
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(8, true) !== file.size)
    throw Error('GLB 文件无效')
  const end = header.getUint32(12, true) + 20
  if (end + 8 > file.size) throw Error('GLB 文件不完整')
  const doc = JSON.parse(await file.slice(20, end).text())
  if (!doc.images?.length || doc.buffers?.length !== 1 || doc.buffers[0].uri) return file
  const bin = file.slice(end + 8)
  const parts = [bin],
    mapped = new Map()
  let size = bin.size
  for (const m of doc.materials || []) {
    const p = m.pbrMetallicRoughness,
      ref = m.emissiveTexture
    if (!ref || !p || p.baseColorTexture || !p.baseColorFactor?.slice(0, 3).every((x) => x < 0.005)) continue
    const name = doc.images[doc.textures?.[ref.index]?.source]?.name || ''
    if (!isMask(name)) continue
    const base = stem(name).replace(/[_. -][^_. -]+$/, '')
    const match = images.filter((img) => stem(img.name) === base)
    if (!base || match.length !== 1) continue
    const image = match[0]
    if (!mapped.has(image)) {
      const mimeType = /\.png$/i.test(image.name) ? 'image/png' : 'image/jpeg'
      const view = doc.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: image.size }) - 1
      const source = doc.images.push({ name: image.name, mimeType, bufferView: view }) - 1
      const pad = new Uint8Array((4 - (image.size % 4)) % 4)
      size += image.size + pad.length
      parts.push(image, pad)
      mapped.set(image, source)
    }
    const index = doc.textures.push({ source: mapped.get(image), sampler: doc.textures[ref.index].sampler }) - 1
    p.baseColorTexture = { ...ref, index }
    ;(m.extras ??= {}).frameMarkCompanion = image.name
  }
  if (!mapped.size) return file
  doc.buffers[0].byteLength = size
  const json = new TextEncoder().encode(JSON.stringify(doc)),
    pad = new Uint8Array((4 - (json.length % 4)) % 4).fill(32)
  const length = json.length + pad.length
  return new File(
    [
      new Uint32Array([0x46546c67, 2, length + size + 28, length, 0x4e4f534a]),
      json,
      pad,
      new Uint32Array([size, 0x004e4942]),
      ...parts,
    ],
    file.name,
    { type: 'model/gltf-binary' },
  )
}
