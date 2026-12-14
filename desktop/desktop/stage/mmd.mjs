// Convert only the model and files explicitly selected in the import dialog.
// Paths in the MMD document are keys into this collection, never disk paths.
import { Parser } from 'mmd-parser'

const encode = new TextEncoder()
const clamp = (x) => Math.max(0, Math.min(1, x))
const scale = (values) => values.map((v) => v * 0.08)
const canonical = (name) => name.normalize('NFC').replaceAll('\\', '/').toLowerCase()
const pathOf = (f) => canonical(f.webkitRelativePath || f.name)

function resolveFile(model, selected, texture) {
  const path = pathOf(model).split('/').slice(0, -1)
  const relative = canonical(texture)
  if (/^(?:\/|[a-z]:)/.test(relative)) return
  for (const part of relative.split('/')) {
    if (part === '..') {
      if (path.length <= 1) return
      path.pop()
    } else if (part && part !== '.') path.push(part)
  }
  const key = path.join('/')
  const exact = selected.filter((f) => pathOf(f) === key)
  if (exact.length === 1) return exact[0]
  if (!model.webkitRelativePath) {
    const flat = selected.filter((f) => canonical(f.name) === path.at(-1))
    if (flat.length === 1) return flat[0]
  }
}

// Classic PMD often stores its painted eyes in a Windows bitmap. Decode
// in the import worker, then embed standard PNG data for both consumers.
async function bitmapPng(image, bytes) {
  if (bytes.length < 54 || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = header.getInt32(18, true)
  const height = Math.abs(header.getInt32(22, true))
  if (header.getUint32(14, true) < 40 || width < 1 || !height || width * height > 4096 ** 2) return
  const bitmap = await createImageBitmap(image, { colorSpaceConversion: 'none' }).catch(() => null)
  if (!bitmap) return
  try {
    if (bitmap.width !== width || bitmap.height !== height) return
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d', { alpha: header.getUint16(28, true) === 32 })
    if (!context) return
    context.drawImage(bitmap, 0, 0)
    return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  } finally {
    bitmap.close()
  }
}

const u32 = (n) => new Uint32Array([n])
export async function convertMmd(file, selected) {
  if (file.size > 128 * 1024 ** 2) throw Error('MMD 模型超过 128 MB')
  const pmx = /\.pmx$/i.test(file.name),
    bytes = await file.arrayBuffer()
  const parser = new Parser()
  const m = pmx ? parser.parsePmx(bytes, true) : parser.parsePmd(bytes, true)
  const { vertices, bones, materials, faces } = m
  if (!vertices.length || !bones.length || bones.length > 65535 || !faces.length) throw Error('MMD 网格或骨骼无效')
  const info = { format: pmx ? 'PMX' : 'PMD', version: 1, textures: [], missing: [], losses: [] }
  const doc = {
    asset: { version: '2.0', generator: 'FrameMark', extras: { mmd: info } },
    scene: 0,
    scenes: [{ nodes: [] }],
    buffers: [{ byteLength: 0 }],
    bufferViews: [],
    accessors: [],
    materials: [],
    images: [],
    textures: [],
    nodes: [],
    meshes: [],
    skins: [],
  }
  const parts = []
  function view(data) {
    const padding = (4 - (data.byteLength % 4)) % 4
    const byteOffset = doc.buffers[0].byteLength
    doc.buffers[0].byteLength += data.byteLength + padding
    if (doc.buffers[0].byteLength > 768 * 1024 ** 2) throw Error('MMD 转换数据过大')
    parts.push(data, new Uint8Array(padding))
    return doc.bufferViews.push({ buffer: 0, byteOffset, byteLength: data.byteLength }) - 1
  }
  function accessor(data, type, bounds = false) {
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type]
    const componentType = data instanceof Uint16Array ? 5123 : data instanceof Uint32Array ? 5125 : 5126
    const a = { componentType, type, count: data.length / size, bufferView: view(data) }
    if (!Number.isInteger(a.count) || !data.every(Number.isFinite)) throw Error('MMD 顶点无效')
    if (bounds) {
      a.min = Array(size).fill(Infinity)
      a.max = Array(size).fill(-Infinity)
      data.forEach((x, i) => {
        const j = i % size
        a.min[j] = Math.min(a.min[j], x)
        a.max[j] = Math.max(a.max[j], x)
      })
    }
    return doc.accessors.push(a) - 1
  }
  const names = new Set()
  doc.nodes = bones.map((b, i) => {
    let name = b.name || 'Bone_' + i
    while (names.has(name)) name += '_' + i
    names.add(name)
    const parent = bones[b.parentIndex]
    const translation = scale(b.position.map((x, j) => x - (parent?.position[j] || 0)))
    return { name, translation }
  })
  const roots = doc.scenes[0].nodes
  for (const [i, b] of bones.entries()) {
    if (b.parentIndex < 0) roots.push(i)
    else {
      if (!bones[b.parentIndex]) throw Error('骨骼父级不存在')
      ;(doc.nodes[b.parentIndex].children ??= []).push(i)
    }
  }
  const visit = [...roots]
  for (const i of visit) visit.push(...(doc.nodes[i].children || []))
  if (visit.length !== bones.length) throw Error('骨骼包含循环父级')
  const bind = new Float32Array(
    bones.flatMap((b) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...scale(b.position).map((x) => -x), 1]),
  )
  doc.skins.push({ joints: bones.map((_, i) => i), inverseBindMatrices: accessor(bind, 'MAT4') })
  roots.push(doc.nodes.push({ mesh: 0, skin: 0, name: 'MMD' }) - 1)
  const joints = new Uint16Array(vertices.length * 4),
    weights = new Float32Array(joints.length)
  for (const [i, v] of vertices.entries()) {
    let sum = 0
    v.skinIndices.forEach((id, j) => {
      if (j >= 4 || !bones[id]) return
      joints[4 * i + j] = id
      sum += weights[4 * i + j] = clamp(v.skinWeights[j] ?? 0)
    })
    if (!sum) weights[4 * i] = 1
    else for (let j = 0; j < 4; j++) weights[4 * i + j] /= sum
  }
  const attributes = {
    POSITION: accessor(new Float32Array(vertices.flatMap((v) => scale(v.position))), 'VEC3', true),
    NORMAL: accessor(new Float32Array(vertices.flatMap((v) => v.normal)), 'VEC3'),
    TEXCOORD_0: accessor(new Float32Array(vertices.flatMap((v) => v.uv)), 'VEC2'),
    JOINTS_0: accessor(joints, 'VEC4'),
    WEIGHTS_0: accessor(weights, 'VEC4'),
  }
  const targets = [],
    targetNames = []
  for (const morph of m.morphs) {
    if (pmx ? morph.type !== 1 : morph.type === 0) continue
    const delta = new Float32Array(3 * vertices.length)
    for (const e of morph.elements) {
      const id = pmx ? e.index : m.morphs[0].elements[e.index]?.index
      if (!vertices[id]) throw Error('MMD 表情引用了不存在的顶点')
      delta.set(scale(e.position), id * 3)
    }
    let name = morph.name || 'Morph_' + targets.length
    while (targetNames.includes(name)) name += '_' + targets.length
    targetNames.push(name)
    targets.push({ POSITION: accessor(delta, 'VEC3', true) })
  }
  const mesh = { name: file.name, primitives: [] }
  if (targets.length) Object.assign(mesh, { weights: targets.map(() => 0), extras: { targetNames } })
  doc.meshes.push(mesh)
  const textures = new Map()
  async function loadTexture(path) {
    const image = resolveFile(file, selected, path)
    if (!image || image.size > 128 * 1024 ** 2) return
    if (textures.has(image)) return textures.get(image)
    let data = new Uint8Array(await image.arrayBuffer())
    if (data[0] === 66 && data[1] === 77) {
      data = await bitmapPng(image, data)
      if (!data) return
    }
    const mimeType =
      data[0] === 137 && data[1] === 80 ? 'image/png' : data[0] === 255 && data[1] === 216 ? 'image/jpeg' : ''
    if (!mimeType) return
    const source = doc.images.push({ name: path, mimeType, bufferView: view(data) }) - 1
    const entry = {
      index: doc.textures.push({ source }) - 1,
      alpha: mimeType === 'image/png' && [4, 6].includes(data[25]),
    }
    textures.set(image, entry)
    return entry
  }
  let first = 0
  for (const [i, mat] of materials.entries()) {
    const path = pmx ? m.textures[mat.textureIndex] : mat.fileName.split('*').find((n) => !/\.(spa|sph)$/i.test(n))
    const pbr = { baseColorFactor: mat.diffuse.map(clamp), metallicFactor: 0, roughnessFactor: 0.64 }
    const material = {
      name: mat.name || mat.englishName || '材质 ' + (i + 1),
      doubleSided: !pmx || !!(mat.flag & 1),
      pbrMetallicRoughness: pbr,
      extras: { mmdAmbient: mat.ambient.map(clamp) },
    }
    if (path) {
      const image = await loadTexture(path)
      info.textures.push({ slot: i, path })
      if (image) {
        pbr.baseColorTexture = { index: image.index }
        if (image.alpha) material.alphaMode = 'MASK'
      } else if (!info.missing.includes(path)) info.missing.push(path)
    }
    if (mat.diffuse[3] < 1) material.alphaMode = 'BLEND'
    doc.materials.push(material)
    if (!mat.faceCount) continue
    const indices = faces.slice(first, (first += mat.faceCount)).flatMap((f) => f.indices)
    if (indices.length !== mat.faceCount * 3 || indices.some((x) => !vertices[x])) throw Error('MMD 面索引无效')
    const typed = vertices.length > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)
    mesh.primitives.push({
      attributes,
      material: i,
      indices: accessor(typed, 'SCALAR'),
      ...(targets.length ? { targets } : {}),
    })
  }
  if (first !== faces.length) throw Error('MMD 材质分组不完整')
  if (materials.some((t) => t.toonIndex >= 0)) info.losses.push('Toon 渐变')
  if (materials.some((t) => (pmx ? t.envFlag : /\.(spa|sph)/i.test(t.fileName)))) info.losses.push('球面贴图')
  if (materials.some((t) => (pmx ? t.flag & 16 : t.edgeFlag))) info.losses.push('描边')
  if (pmx && m.morphs.some((t) => t.type !== 1)) info.losses.push('非顶点变形')
  if (vertices.some((v) => v.type === 3 || v.type === 4)) info.losses.push('特殊蒙皮转线性')
  if (m.rigidBodies?.length || m.iks?.length || bones.some((b) => b.ik)) info.losses.push('物理与 IK')
  if (!doc.images.length) {
    delete doc.images
    delete doc.textures
  }
  const json = encode.encode(JSON.stringify(doc))
  const pad = new Uint8Array((4 - (json.length % 4)) % 4).fill(32)
  const length = json.length + pad.length,
    bin = doc.buffers[0].byteLength
  const header = new Uint32Array([0x46546c67, 2, length + bin + 28, length, 0x4e4f534a])
  return new File(
    [header, json, pad, u32(bin), u32(0x004e4942), ...parts],
    file.name.replace(/\.(pmx|pmd)$/i, '.glb'),
    { type: 'model/gltf-binary' },
  )
}
