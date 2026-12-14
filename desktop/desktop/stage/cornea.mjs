// Create a non-destructive GLB variant for skinned, separately bound irises.
// Eye whites often share the material and UV atlas with both irises.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { Vector3 } from 'three'
import { binary, parseAsset } from './glb.cjs'
import { irisSize } from './iris.mjs'
import { irisPng } from './iris-glb.mjs'

const point = (attr, i) => new Vector3().fromBufferAttribute(attr, i)
const eyeJoint =
  /(?:^|[_. -])(?:eye[_. -]?[lr]|[lr][_. -]?eye|left[_. -]?eye|right[_. -]?eye|[左右]目|目[_. -]?[LR]|[左右]眼)$/i
const steps = 56,
  rings = 12

function writer(doc, bin) {
  const parts = [bin],
    zero = new Map()
  let offset = bin.length
  function view(bytes) {
    const index = doc.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength }) - 1
    const pad = Buffer.alloc((4 - (bytes.byteLength % 4)) % 4)
    parts.push(bytes, pad)
    offset += bytes.byteLength + pad.length
    return index
  }
  function attr(values, size, integer = false, bounds = false) {
    const array = integer ? new Uint16Array(values) : new Float32Array(values)
    const meta = {
      bufferView: view(Buffer.from(array.buffer)),
      type: ['', 'SCALAR', 'VEC2', 'VEC3', 'VEC4'][size],
      count: values.length / size,
      componentType: integer ? 5123 : 5126,
    }
    if (bounds) {
      meta.min = Array(size).fill(Infinity)
      meta.max = Array(size).fill(-Infinity)
      array.forEach((v, i) => {
        const k = i % size
        meta.min[k] = Math.min(meta.min[k], v)
        meta.max[k] = Math.max(meta.max[k], v)
      })
    }
    return doc.accessors.push(meta) - 1
  }
  return {
    view,
    attr,
    empty(count) {
      if (!zero.has(count))
        zero.set(
          count,
          doc.accessors.push({ type: 'VEC3', componentType: 5126, count, min: [0, 0, 0], max: [0, 0, 0] }) -
            1,
        )
      return zero.get(count)
    },
    finish() {
      doc.buffers[0].byteLength = offset
      return binary(doc, Buffer.concat(parts))
    },
  }
}

// Fit an ellipse in the local eye plane. The binding, scale and animated
// displacements come from the source, never from a character-specific rig.
function fit(ids, pos, uv, normal) {
  const extremes = (get) => {
    const sorted = [...ids].sort((a, b) => get(a) - get(b))
    return [point(pos, sorted[0]), point(pos, sorted.at(-1))]
  }
  const [top, bottom] = extremes((i) => uv.getY(i))
  // Mirrored front/back UVs can map both U extrema to the same position.
  const across = top.clone().sub(bottom).cross(point(normal, ids[0])).normalize()
  const [left, right] = extremes((i) => point(pos, i).dot(across))
  const center = left.clone().add(right).add(top).add(bottom).multiplyScalar(0.25)
  const up = top.clone().sub(bottom).multiplyScalar(0.5)
  const rightward = right.clone().sub(left).multiplyScalar(0.5)
  const front = rightward.clone().cross(up).normalize()
  if (front.dot(point(normal, ids[0])) < 0) {
    front.negate()
    rightward.negate()
  }
  const radius = Math.min(up.length(), rightward.length())
  if (!radius || front.lengthSq() < 0.9 || Math.max(up.length(), rightward.length()) > radius * 2)
    throw Error('虹膜边界不规则')
  return { center, up, rightward, front, radius }
}

function surface(write, axes, source, joint, shapeKeys, material, spec, shell) {
  const { center, rightward, up, front, radius } = axes
  const positions = [],
    normals = [],
    tex = [],
    indices = [],
    joints = [],
    weights = []
  const deltas = shapeKeys.map(() => [])
  const sag = shell ? spec.bulge : -spec.depth
  const base = shell ? 0.018 : -0.008
  function vertex(x, y, back = false) {
    const z = back ? -spec.depth - 0.075 : base + sag * (1 - x * x - y * y)
    const planar = center.clone().addScaledVector(rightward, x).addScaledVector(up, y)
    const xyz = planar.clone().addScaledVector(front, radius * z)
    positions.push(...xyz.toArray())
    const normal = back
      ? front.clone().negate()
      : rightward
          .clone()
          .addScaledVector(front, -2 * radius * sag * x)
          .cross(up.clone().addScaledVector(front, -2 * radius * sag * y))
          .normalize()
    normals.push(...normal.toArray())
    tex.push(0.5 + 0.45 * x, 0.5 - 0.45 * y)
    joints.push(joint, 0, 0, 0)
    weights.push(1, 0, 0, 0)
    // Interpolate displacements in the rest pose, keeping the two layers
    // together under the same facial blend shapes.
    if (!shapeKeys.some(Boolean)) return
    const nearest = source
      .map((v) => ({ v, d: planar.distanceToSquared(v.p) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 4)
    const w = nearest.map(({ d }) => 1 / Math.max(d, 1e-16))
    const sum = w.reduce((a, b) => a + b, 0)
    shapeKeys.forEach((key, k) => {
      if (!key) return
      const delta = new Vector3()
      nearest.forEach(({ v }, i) => delta.addScaledVector(v.delta[k], w[i] / sum))
      deltas[k].push(...delta.toArray())
    })
  }
  vertex(0, 0)
  for (let ring = 1; ring <= rings; ring++) {
    const start = 1 + (ring - 1) * steps
    for (let i = 0; i < steps; i++) {
      const angle = (2 * Math.PI * i) / steps
      vertex((ring / rings) * Math.cos(angle), (ring / rings) * Math.sin(angle))
      const a = start + i,
        b = start + ((i + 1) % steps)
      if (ring === 1) indices.push(0, a, b)
      else indices.push(a - steps, a, b, a - steps, b, b - steps)
    }
  }
  if (shell) {
    const first = positions.length / 3
    for (let i = 0; i < steps; i++) {
      const angle = (2 * Math.PI * i) / steps
      vertex(Math.cos(angle), Math.sin(angle), true)
      const a = first + i,
        b = first + ((i + 1) % steps)
      indices.push(a - steps, a, b, a - steps, b, b - steps, first + steps, b, a)
    }
    vertex(0, 0, true)
  }
  const n = positions.length / 3
  const attr = write.attr
  const part = {
    material,
    indices: attr(indices, 1, true),
    attributes: {
      POSITION: attr(positions, 3, false, true),
      NORMAL: attr(normals, 3),
      TEXCOORD_0: attr(tex, 2),
      JOINTS_0: attr(joints, 4, true),
      WEIGHTS_0: attr(weights, 4),
    },
  }
  if (shapeKeys.length) {
    const zero = write.empty(n)
    part.targets = deltas.map((d) => ({ POSITION: d.length ? attr(d, 3, false, true) : zero }))
  }
  return part
}

// Vary the fibre phase and length along the radius. Only pigment goes
// into this map. All catchlights are traced on the outer interface.
function pigment({ tint, pupil }) {
  const pixels = new Uint8Array(irisSize * irisSize * 4)
  const rgb = [1, 3, 5].map((i) => parseInt(tint.slice(i, i + 2), 16))
  const smooth = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)
  }
  for (let j = 0, p = 0; j < irisSize; j++)
    for (let i = 0; i < irisSize; i++, p += 4) {
      const x = ((i + 0.5) / irisSize) * 2 - 1,
        y = ((j + 0.5) / irisSize) * 2 - 1
      const r = Math.hypot(x, y),
        a = Math.atan2(y, x)
      const wave = Math.sin(7 * a + 3 * r) + 0.6 * Math.cos(17 * a - 13 * r) + 0.4 * Math.cos(23 * a + 7 * r)
      const t = a + 0.011 * wave + 0.013 * Math.cos(16 * r + wave)
      const fibres =
        (Math.sin(89 * t + 2 * r) + 0.65 * Math.sin(149 * t - 7 * r) + 0.6 * Math.sin(47 * t + wave)) * 0.038
      const collar = Math.exp(-((r - pupil - 0.064 - 0.017 * wave) ** 2) * 420)
      const ring = smooth(pupil - 0.024, pupil + 0.045, r) * (1 - smooth(0.635, 0.92, r))
      const arc = Math.exp(-((r - 0.62) ** 2) * 55) * smooth(0.08, 0.57, y)
      const value =
        0.09 + ring * (0.24 + 0.58 * smooth(-0.36, 0.61, y) + 0.075 * collar + 0.035 * wave + fibres)
      for (let k = 0; k < 3; k++)
        pixels[p + k] = Math.max(
          0,
          Math.min(255, Math.round(rgb[k] * value + arc * (k === 0 ? 34 : 26) + (k === 2 ? 15 : 6))),
        )
      pixels[p + 3] = 255
    }
  return pixels
}

export const corneaDefaults = {
  tint: '#e8aaa1',
  pupil: 0.245,
  bulge: 0.22,
  depth: 0.085,
  lift: 0.48,
  roughness: 0.055,
}
export async function corneaVariant(bytes, options) {
  const { slot, glintSlot } = options
  const spec = { ...corneaDefaults, ...options }
  const [doc, bin] = parseAsset(bytes)
  if (
    !Number.isInteger(slot) ||
    !doc.materials?.[slot] ||
    doc.asset.extras?.frameMarkEyes ||
    (glintSlot != null && (!Number.isInteger(glintSlot) || !doc.materials[glintSlot] || slot === glintSlot))
  )
    throw Error('请选择原始虹膜材质槽')
  if (
    typeof spec.tint !== 'string' ||
    !/^#[a-f0-9]{6}$/i.test(spec.tint) ||
    ![
      ['pupil', 0.1, 0.5],
      ['bulge', 0.08, 0.36],
      ['depth', 0.01, 0.2],
      ['roughness', 0.015, 0.3],
      ['lift', 0, 1],
    ].every(([k, a, b]) => Number.isFinite(spec[k]) && spec[k] >= a && spec[k] <= b)
  )
    throw Error('眼部参数无效')
  // Read packed, sparse and interleaved GLB accessors without loading images.
  const minimal = binary(
    {
      asset: { version: '2.0' },
      buffers: doc.buffers,
      bufferViews: doc.bufferViews,
      accessors: doc.accessors,
      scenes: [{ nodes: [] }],
      nodes: [],
    },
    bin,
  )
  const { parser } = await new GLTFLoader().parseAsync(
    minimal.buffer.slice(minimal.byteOffset, minimal.byteOffset + minimal.length),
    '',
  )
  const get = (i) => parser.getDependency('accessor', i)
  const write = writer(doc, bin)
  const image = irisPng(pigment(spec))
  const source = (doc.images ??= []).push({ bufferView: write.view(image), mimeType: 'image/png' }) - 1
  const index = (doc.textures ??= []).push({ source }) - 1
  const iris =
    doc.materials.push({
      name: 'FrameMark · Pigment',
      doubleSided: true,
      pbrMetallicRoughness: { baseColorTexture: { index }, roughnessFactor: 0.68, metallicFactor: 0 },
      emissiveTexture: { index },
      emissiveFactor: Array(3).fill(spec.lift),
      extensions: { KHR_materials_ior: { ior: 1.05 } },
    }) - 1
  const glass =
    doc.materials.push({
      name: 'FrameMark · Optical dome',
      doubleSided: true,
      pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: spec.roughness },
      extensions: {
        KHR_materials_transmission: { transmissionFactor: 1 },
        KHR_materials_ior: { ior: 1.376 },
        KHR_materials_volume: { thicknessFactor: 1 },
      },
    }) - 1
  for (const key of Object.keys(doc.materials[glass].extensions))
    if (!(doc.extensionsUsed ??= []).includes(key)) doc.extensionsUsed.push(key)
  const found = new Set()
  for (const [mi, mesh] of doc.meshes.entries()) {
    if (!mesh.primitives.some((p) => p.material === slot)) continue
    const node = doc.nodes.find((n) => n.mesh === mi && n.skin != null)
    const skin = doc.skins?.[node?.skin]
    if (!skin) continue
    const replacement = []
    for (const p of mesh.primitives) {
      const a = p.attributes
      if (
        p.material !== slot ||
        [a.JOINTS_0, a.WEIGHTS_0, a.TEXCOORD_0, a.NORMAL, p.indices].includes(undefined) ||
        (p.mode ?? 4) !== 4
      ) {
        replacement.push(p)
        continue
      }
      const [pos, uv, normal, joints, weights, idx] = await Promise.all(
        [a.POSITION, a.TEXCOORD_0, a.NORMAL, a.JOINTS_0, a.WEIGHTS_0, p.indices].map(get),
      )
      if (idx.count % 3 || idx.count > 3000000 || (p.targets?.length ?? 0) > 256)
        throw Error('眼部网格数据异常')
      const groups = new Map(),
        retained = []
      const rigid = (i) => (weights.getX(i) > 0.999 ? joints.getX(i) : -1)
      for (let k = 0; k < idx.count; k += 3) {
        const tri = [idx.getX(k), idx.getX(k + 1), idx.getX(k + 2)]
        const joint = rigid(tri[0])
        if (
          !eyeJoint.test(doc.nodes[skin.joints[joint]]?.name || '') ||
          !tri.every((i) => rigid(i) === joint)
        ) {
          retained.push(...tri)
          continue
        }
        if (!groups.has(joint)) groups.set(joint, new Set())
        for (const i of tri) groups.get(joint).add(i)
      }
      if (!groups.size) {
        replacement.push(p)
        continue
      }
      if (retained.length) {
        if (retained.some((i) => i > 65535)) throw Error('眼白网格索引超限')
        replacement.push({ ...p, indices: write.attr(retained, 1, true) })
      }
      for (const [joint, set] of groups) {
        const ids = [...set]
        if (ids.length > 4096) throw Error('虹膜网格过于复杂')
        const us = ids.map((i) => uv.getX(i)),
          vs = ids.map((i) => uv.getY(i))
        // A tiny atlas swatch on a separate eye-bound primitive is a painted
        // highlight. Never discard the head-bound sclera from the same slot.
        if (Math.max(...us) - Math.min(...us) < 0.025 && Math.max(...vs) - Math.min(...vs) < 0.025) continue
        const bone = skin.joints[joint]
        if (found.has(bone)) throw Error('同一眼骨存在多组虹膜')
        if (found.size >= 2) throw Error('匹配到多组眼骨')
        found.add(bone)
        const axes = fit(ids, pos, uv, normal)
        const shapes = await Promise.all(
          (p.targets || []).map(async (t) => {
            if (t.POSITION == null) return null
            const delta = await get(t.POSITION)
            return ids.some((i) => point(delta, i).lengthSq() > 1e-16) ? delta : null
          }),
        )
        const samples = ids.map((i) => ({ p: point(pos, i), delta: shapes.map((d) => d && point(d, i)) }))
        for (const layer of [iris, glass])
          replacement.push(surface(write, axes, samples, joint, shapes, layer, spec, layer === glass))
      }
    }
    if (!replacement.length) {
      // Keep animation targets and node indices intact for a glint-only mesh.
      for (const p of mesh.primitives) p.indices = write.attr([0, 0, 0], 1, true)
    } else mesh.primitives = replacement
  }
  if (found.size !== 2) throw Error('未找到独立绑定左右眼骨的双侧虹膜')
  if (glintSlot != null)
    for (const mesh of doc.meshes)
      for (const p of mesh.primitives)
        if (p.material === glintSlot) p.indices = write.attr([0, 0, 0], 1, true)
  ;(doc.asset.extras ??= {}).frameMarkEyes = { slot, glintSlot, iris, glass, version: 1 }
  return write.finish()
}
