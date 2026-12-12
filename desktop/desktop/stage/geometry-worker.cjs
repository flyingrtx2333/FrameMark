const { workerData, parentPort } = require('node:worker_threads')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { MeshoptSimplifier: meshopt } = require('three/addons/libs/meshopt_simplifier.module.js')
const { parseAsset, binary } = require('./glb.cjs')

const types = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }
const widths = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }
const semantics = {
  POSITION: 'position',
  NORMAL: 'normal',
  TANGENT: 'tangent',
  TEXCOORD_0: 'uv',
  TEXCOORD_1: 'uv1',
  TEXCOORD_2: 'uv2',
  TEXCOORD_3: 'uv3',
  COLOR_0: 'color',
}
const pageTriangles = 65536
const align = (size) => (size + 3) & ~3
const asBytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)

function attribute(doc, bin, id) {
  const a = doc.accessors[id],
    v = doc.bufferViews[a.bufferView]
  const Type = types[a.componentType],
    n = widths[a.type]
  const size = n * Type.BYTES_PER_ELEMENT
  const stride = v.byteStride || size,
    first = a.byteOffset || 0,
    start = v.byteOffset || 0
  if (
    a.sparse ||
    !n ||
    !Number.isSafeInteger(a.count) ||
    a.count <= 0 ||
    stride < size ||
    first < 0 ||
    start < 0 ||
    start + v.byteLength > bin.length ||
    first + (a.count - 1) * stride + size > v.byteLength
  )
    throw Error('无效顶点数据')
  const view = new Type(
    bin.buffer,
    bin.byteOffset + start + first,
    ((a.count - 1) * stride + size) / Type.BYTES_PER_ELEMENT,
  )
  if (stride === size) return view
  const result = new Type(a.count * n)
  for (let i = 0; i < a.count; i++) {
    const base = (i * stride) / Type.BYTES_PER_ELEMENT
    for (let k = 0; k < n; k++) result[i * n + k] = view[base + k]
  }
  return result
}

// Bin triangle centroids, then split occupied cells along their longest
// physical axis. Fixed runs of sorted faces can span disconnected regions.
function spatialPages(index, positions, min, max) {
  const keys = new Uint16Array(index.length / 3),
    offsets = new Uint32Array(32768)
  const factor = min.map((x, i) => (max[i] === x ? 0 : 31.999 / (3 * (max[i] - x))))
  const origin = min.map((x) => 3 * x)
  for (let i = 0; i < keys.length; i++) {
    const a = index[3 * i] * 3,
      b = index[3 * i + 1] * 3,
      c = index[3 * i + 2] * 3
    if (Math.max(a, b, c) >= positions.length) throw Error('三角形索引越界')
    let key = 0
    for (let j = 0; j < 3; j++) {
      const cell = (positions[a + j] + positions[b + j] + positions[c + j] - origin[j]) * factor[j]
      key |= Math.min(31, Math.max(0, cell | 0)) << (5 * j)
    }
    keys[i] = key
    offsets[key]++
  }
  const cells = [],
    pages = []
  for (let key = 0; key < offsets.length; key++) if (offsets[key]) cells.push(key)
  const result = new Uint32Array(keys.length)
  const coord = (key, axis) => (key >> (5 * axis)) & 31
  let cursor = 0
  function split(group) {
    let count = 0
    const lo = [31, 31, 31],
      hi = [0, 0, 0]
    for (const key of group) {
      count += offsets[key]
      for (let i = 0; i < 3; i++) {
        const v = coord(key, i)
        lo[i] = Math.min(lo[i], v)
        hi[i] = Math.max(hi[i], v)
      }
    }
    if (count > pageTriangles && group.length > 1) {
      const extent = lo.map((v, i) => (hi[i] - v) * (max[i] - min[i]))
      const axis = extent.indexOf(Math.max(...extent))
      const mid = (lo[axis] + hi[axis]) / 2
      const left = [],
        right = []
      for (const key of group) (coord(key, axis) <= mid ? left : right).push(key)
      if (left.length && right.length) {
        split(left)
        split(right)
        return
      }
    }
    const start = cursor
    for (const key of group) {
      const n = offsets[key]
      offsets[key] = cursor
      cursor += n
    }
    for (let i = start; i < cursor; i += pageTriangles)
      pages.push(result.subarray(i, Math.min(i + pageTriangles, cursor)))
  }
  split(cells)
  for (let i = 0; i < keys.length; i++) result[offsets[keys[i]]++] = i
  return pages
}

function gather(attributes, vertices) {
  return attributes.map(({ key, spec, data }) => {
    const n = widths[spec.type]
    const packed = new data.constructor(vertices.length * n)
    for (let i = 0; i < vertices.length; i++) {
      const base = vertices[i] * n
      for (let j = 0; j < n; j++) packed[i * n + j] = data[base + j]
    }
    return { key, spec, data: packed }
  })
}
function bounds(pos) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pos.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      min[j] = Math.min(min[j], pos[i + j])
      max[j] = Math.max(max[j], pos[i + j])
    }
  }
  return { min, max }
}

async function build({ file, output }) {
  const [doc, bin] = parseAsset(fs.readFileSync(file))
  const primitives = doc.meshes?.flatMap((m) => m.primitives)
  const dense = (p) => doc.accessors[p.indices]?.count >= 360000
  if (
    !primitives?.some(dense) ||
    doc.animations?.length ||
    doc.skins?.length ||
    doc.extensionsUsed?.some(
      (key) => !key.startsWith('KHR_materials_') && !['KHR_texture_transform', 'KHR_lights_punctual'].includes(key),
    ) ||
    primitives.some(
      (p) =>
        p.targets ||
        p.extensions ||
        (p.mode ?? 4) !== 4 ||
        ![5121, 5123, 5125].includes(doc.accessors[p.indices]?.componentType) ||
        doc.accessors[p.attributes.POSITION]?.componentType !== 5126 ||
        !Object.hasOwn(p.attributes, 'NORMAL') ||
        Object.keys(p.attributes).some((k) => !Object.hasOwn(semantics, k)) ||
        doc.materials?.[p.material]?.alphaMode === 'BLEND',
    )
  )
    return false
  await meshopt.ready
  const proxy = { ...doc, meshes: [], accessors: [], bufferViews: [] }
  let length = 0
  const chunks = []
  const { storeLevel, finish } = levelWriter(output)
  function append(bytes) {
    const offset = length
    chunks.push(bytes)
    const padding = align(bytes.length) - bytes.length
    if (padding) chunks.push(Buffer.alloc(padding))
    length += bytes.length + padding
    return proxy.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length }) - 1
  }
  if (doc.images)
    proxy.images = doc.images.map((im) => {
      const view = doc.bufferViews[im.bufferView],
        start = view.byteOffset || 0
      return { ...im, bufferView: append(bin.subarray(start, start + view.byteLength)) }
    })
  function accessor(data, spec, key) {
    const next = {
      bufferView: append(asBytes(data)),
      type: spec.type,
      componentType: spec.componentType,
      count: data.length / widths[spec.type],
    }
    if (spec.normalized) next.normalized = true
    if (key === 'POSITION') Object.assign(next, bounds(data))
    return proxy.accessors.push(next) - 1
  }
  for (const mesh of doc.meshes) {
    const out = []
    for (const primitive of mesh.primitives) {
      const index = attribute(doc, bin, primitive.indices)
      const attrs = Object.entries(primitive.attributes).map(([key, id]) => ({
        key,
        spec: doc.accessors[id],
        data: attribute(doc, bin, id),
      }))
      const position = attrs.findIndex((a) => a.key === 'POSITION'),
        spec = attrs[position].spec
      if (spec.type !== 'VEC3' || index.length % 3 || attrs.some((a) => a.spec.count !== spec.count)) return false
      function emit(indices, attributes, page) {
        const extras = { ...primitive.extras }
        delete extras.frameMarkPage
        if (page) extras.frameMarkPage = page
        out.push({
          ...primitive,
          extras,
          indices: accessor(indices, { type: 'SCALAR', componentType: 5125 }),
          attributes: Object.fromEntries(attributes.map((a) => [a.key, accessor(a.data, a.spec, a.key)])),
        })
      }
      if (!dense(primitive)) {
        emit(new Uint32Array(index), attrs)
        continue
      }
      const pages = spatialPages(index, attrs[position].data, spec.min, spec.max)
      const remap = new Uint32Array(spec.count),
        vertices = new Uint32Array(pageTriangles * 3)
      for (const order of pages) {
        const faceCount = order.length
        const indices = new Uint32Array(faceCount * 3)
        let count = 0
        for (let i = 0; i < faceCount; i++) {
          const base = order[i] * 3
          for (let j = 0; j < 3; j++) {
            const id = index[base + j]
            if (!remap[id]) {
              vertices[count] = id
              remap[id] = ++count
            }
            indices[3 * i + j] = remap[id] - 1
          }
        }
        const fine = gather(attrs, vertices.subarray(0, count))
        for (let i = 0; i < count; i++) remap[vertices[i]] = 0
        const pos = fine[position].data
        // Keep identical boundary vertices on adjacent pages at every detail level.
        const [coarse, error] = meshopt.simplify(indices, pos, 3, Math.ceil(faceCount * 0.045) * 3, 0.012, [
          'LockBorder',
        ])
        if (!coarse.length || coarse.length > indices.length * 0.6) {
          emit(indices, fine)
          continue
        }
        emit(coarse, compact(coarse, fine, vertices), {
          ...storeLevel(indices, fine),
          ...bounds(pos),
          deviation: error * meshopt.getScale(pos, 3),
          order: fine.map((a) => semantics[a.key]),
        })
      }
    }
    proxy.meshes.push({ ...mesh, primitives: out })
  }
  if (length > bin.length * 0.85) return false
  proxy.buffers = [{ byteLength: length }]
  const glb = binary(proxy, Buffer.concat(chunks))
  return finish('proxy.glb', glb)
}

function compact(level, attrs, vertices) {
  const [mapping, n] = meshopt.compactMesh(level)
  for (let i = 0; i < mapping.length; i++) if (mapping[i] < n) vertices[mapping[i]] = i
  return gather(attrs, vertices.subarray(0, n))
}

function levelWriter(output) {
  const hashes = []
  let pageBytes = 0
  function storeLevel(indices, attributes) {
    const arrays = [indices, ...attributes.map((a) => a.data)]
    const bytes = Buffer.alloc(arrays.reduce((sum, a) => sum + align(a.byteLength), 0))
    let offset = 0
    for (const a of arrays) {
      asBytes(a).copy(bytes, offset)
      offset += align(a.byteLength)
    }
    const id = hashes.length
    const hash = createHash('sha256').update(bytes).digest('hex')
    hashes.push(hash)
    pageBytes += bytes.length
    fs.writeFileSync(path.join(output, id + '.bin'), bytes)
    const positions = attributes.find((a) => a.key === 'POSITION')
    return { id, vertices: positions.data.length / 3, indices: indices.length, bytes: bytes.length, hash }
  }
  function finish(name, data) {
    if (!hashes.length) return false
    fs.writeFileSync(path.join(output, name), data)
    return { size: pageBytes + data.length, proxySize: data.length, hashes }
  }
  return { storeLevel, finish }
}

// Derive the intermediate level after first display. Read one compact
// original page at a time, keeping both errors relative to the source.
async function intermediate({ source, output }) {
  const [doc] = parseAsset(fs.readFileSync(source))
  const { storeLevel, finish } = levelWriter(output)
  const levels = []
  const vertices = new Uint32Array(pageTriangles * 3)
  await meshopt.ready
  for (const mesh of doc.meshes)
    for (const p of mesh.primitives) {
      const page = p.extras?.frameMarkPage
      if (!page) continue
      const bytes = fs.readFileSync(path.join(path.dirname(source), page.id + '.bin'))
      if (createHash('sha256').update(bytes).digest('hex') !== page.hash) throw Error('原始分块校验失败')
      const indices = new Uint32Array(bytes.buffer, bytes.byteOffset, page.indices)
      let offset = bytes.byteOffset + indices.byteLength
      const attrs = Object.entries(p.attributes).map(([key, id]) => {
        const spec = doc.accessors[id]
        const data = new types[spec.componentType](bytes.buffer, offset, page.vertices * widths[spec.type])
        offset += align(data.byteLength)
        return { key, spec, data }
      })
      const pos = attrs.find((a) => a.key === 'POSITION').data
      const [medium, error] = meshopt.simplify(indices, pos, 3, Math.ceil((indices.length * 0.22) / 3) * 3, 0.003, [
        'LockBorder',
      ])
      const deviation = error * meshopt.getScale(pos, 3)
      if (
        medium.length > doc.accessors[p.indices].count * 1.25 &&
        medium.length < indices.length * 0.7 &&
        deviation < page.deviation
      )
        levels[page.id] = { ...storeLevel(medium, compact(medium, attrs, vertices)), deviation }
    }
  return finish('levels.json', Buffer.from(JSON.stringify(levels)))
}
const job = workerData.source ? intermediate : build
job(workerData).then((result) => parentPort.postMessage(result))
