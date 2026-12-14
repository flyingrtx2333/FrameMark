// One curved split per selected triangle, baked before strand anchors are sampled.
// Do not edit shared accessors: face and hair frequently share a vertex buffer.
const types = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array,
  5125: Uint32Array, 5126: Float32Array }
const sizes = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }

export function roundLocks(doc, finishes, bin, tail) {
  const weights = new Map(finishes.filter(f => f.style === 'hair' && f.portrait?.rounding)
    .map(f => [f.slot, f.portrait.rounding]))
  if (!weights.size) return tail
  const parts = [tail]
  let end = bin.length + tail.length
  function source(id) {
    const a = doc.accessors[id], view = doc.bufferViews[a.bufferView]
    const Type = types[a.componentType], width = sizes[a.type]
    if (!view || !width || !Type || a.sparse || view.extensions?.EXT_meshopt_compression)
      throw Error('发束细分需要未压缩、非稀疏的顶点属性')
    const stride = view.byteStride ? view.byteStride / Type.BYTES_PER_ELEMENT : width
    const start = (view.byteOffset || 0) + (a.byteOffset || 0)
    const length = (a.count - 1) * stride + width
    if (!Number.isInteger(stride) || stride < width || start < 0 ||
        start + length * Type.BYTES_PER_ELEMENT > bin.length) throw Error('发束顶点数据越界')
    const data = new Type(bin.buffer, bin.byteOffset + start, length)
    return i => data.subarray(i * stride, i * stride + width)
  }
  function append(data, { type, componentType, normalized }, bounds) {
    const bytes = Buffer.from(data.buffer)
    if (end + bytes.length - bin.length > 256 * 1024 * 1024) throw Error('发束细分数据过大')
    const bufferView = doc.bufferViews.push({ buffer: 0, byteOffset: end, byteLength: bytes.length }) - 1
    const padding = Buffer.alloc((-bytes.length) & 3)
    parts.push(bytes, padding)
    end += bytes.length + padding.length
    const width = sizes[type]
    const a = { type, componentType, normalized, count: data.length / width, bufferView }
    if (bounds) {
      a.min = Array(width).fill(Infinity)
      a.max = Array(width).fill(-Infinity)
      for (let i = 0; i < data.length; i++) {
        const j = i % width
        a.min[j] = Math.min(a.min[j], data[i])
        a.max[j] = Math.max(a.max[j], data[i])
      }
    }
    return doc.accessors.push(a) - 1
  }

  for (const p of (doc.meshes ?? []).flatMap(mesh => mesh.primitives)) {
    const strength = weights.get(p.material)
    if (!strength) continue
    const attr = p.attributes
    const count = doc.accessors[p.indices ?? attr.POSITION].count
    if (doc.accessors[attr.POSITION].componentType !== 5126 || (attr.JOINTS_0 == null) !== (attr.WEIGHTS_0 == null))
      throw Error('发束细分需要浮点位置和完整的蒙皮属性')
    if ((p.mode ?? 4) !== 4 || count % 3 || count > 900000 || attr.NORMAL == null ||
        attr.JOINTS_1 != null || attr.WEIGHTS_1 != null || doc.accessors[attr.NORMAL].componentType !== 5126)
      throw Error('发束细分需要带浮点法线、每点至多四个骨骼权重的三角网格（不超过 30 万面）')
    const pos = source(attr.POSITION), norm = source(attr.NORMAL)
    const indices = p.indices == null ? null : source(p.indices)
    const vertices = [], lookup = new Map(), normals = new Map()
    const faces = new Uint32Array(count * 4)
    const stride = doc.accessors[attr.POSITION].count
    function vertex(a, b = a) {
      if (a >= stride || b >= stride) throw Error('发束顶点索引越界')
      if (b < a) return vertex(b, a)
      const key = a * stride + b
      if (!lookup.has(key)) {
        lookup.set(key, vertices.length)
        vertices.push([a, b])
        if (a === b) {
          // Weld only the displacement field, so UV splits cannot open a crack.
          const id = pos(a).join(',')
          const n = normals.get(id) ?? [0, 0, 0]
          norm(a).forEach((v, i) => n[i] += v)
          normals.set(id, n)
        }
      }
      return lookup.get(key)
    }
    const index = i => indices ? indices(i)[0] : i
    for (let i = 0; i < count; i += 3) {
      const a = index(i), b = index(i+1), c = index(i+2)
      const d = vertex(a, b), e = vertex(b, c), f = vertex(c, a)
      faces.set([vertex(a), d, f, d, vertex(b), e, f, e, vertex(c), d, e, f], i * 4)
    }
    for (const n of normals.values()) {
      const len = Math.max(1e-6, Math.hypot(...n))
      for (let i = 0; i < 3; i++) n[i] /= len
    }
    // Cubic PN edge at t=1/2. Limit overshoot on thin folded cards.
    function bend(a, b, out) {
      const A = normals.get(a.join(',')), B = normals.get(b.join(','))
      const edge = [b[0]-a[0], b[1]-a[1], b[2]-a[2]]
      const dot = n => edge[0]*n[0] + edge[1]*n[1] + edge[2]*n[2]
      const u = dot(A), v = dot(B)
      const offset = A.map((x, i) => v * B[i] - u * x)
      const factor = strength * Math.min(.125, .055 * Math.hypot(...edge) / (Math.hypot(...offset) || 1))
      for (let i = 0; i < 3; i++) out[i] += factor * offset[i]
    }
    if (attr.JOINTS_0 != null) {
      const joints = source(attr.JOINTS_0), values = source(attr.WEIGHTS_0)
      const ids = new Uint16Array(vertices.length * 4), skin = new Float32Array(ids.length)
      vertices.forEach(([a, b], i) => {
        const total = new Map()
        for (const k of [a, b]) {
          const w = values(k)
          joints(k).forEach((id,j) => total.set(id, (total.get(id) || 0) + w[j]))
        }
        const top = [...total].sort((a,b) => b[1]-a[1]).slice(0, 4)
        const sum = top.reduce((s,t) => s + t[1], 0) || 1
        top.forEach(([id, w], j) => {
          ids[i*4+j] = id
          skin[i*4+j] = w / sum
        })
      })
      attr.JOINTS_0 = append(ids, { type: 'VEC4', componentType: 5123 })
      attr.WEIGHTS_0 = append(skin, { type: 'VEC4', componentType: 5126 })
    }
    const zeros = new Map()
    for (const group of [attr, ...(p.targets ?? [])]) for (const [key,id] of Object.entries(group)) {
      if (key === 'JOINTS_0' || key === 'WEIGHTS_0') continue
      const a = doc.accessors[id], read = source(id), width = sizes[a.type]
      const Type = types[a.componentType]
      const data = new Type(width * vertices.length)
      vertices.forEach(([l, r], i) => {
        const x = read(l), y = read(r), out = data.subarray(i*width, (i+1)*width)
        for (let k = 0; k < width; k++) {
          const mid = (x[k] + y[k]) * .5
          out[k] = a.componentType === 5126 ? mid : Math.round(mid)
        }
        if (group !== attr || l === r) return
        if (key === 'POSITION') bend(x, y, out)
        if (key === 'NORMAL' || key === 'TANGENT') {
          const d = Math.hypot(out[0], out[1], out[2])
          for (let k = 0; k < 3; k++) out[k] = d > 1e-6 ? out[k] / d : x[k]
          if (width === 4) out[3] = x[3]
        }
      })
      const zero = group !== attr && !data.some(Boolean)
      group[key] = zero && zeros.has(key) ? zeros.get(key) : append(data, a, key === 'POSITION')
      if (zero) zeros.set(key, group[key])
    }
    p.indices = append(faces, { componentType: 5125, type: 'SCALAR' })
  }
  doc.buffers[0].byteLength = end
  return Buffer.concat(parts)
}
