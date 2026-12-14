// Scene v2 adapter for offline comparison. Never silently drop an unsupported
// surface or simulate equivalence for a material which required conversion.
import { createHash } from 'node:crypto'
import { dirname, join, basename } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { Color, Matrix4, Quaternion, Vector3, Matrix3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { parseAsset, binary } from '../../desktop/stage/glb.cjs'
import { clock } from '../../desktop/stage/delivery.mjs'
import { pose } from './layout.mjs'

const vector = (a) => new Vector3(...a)
const light = new Set(['area', 'sun', 'point'])
const shape = { box: 'Cube', cylinder: 'Cylinder', sphere: 'Sphere', plane: 'Plane' }

async function meshBuffers(bytes) {
  const [doc, bin] = parseAsset(bytes)
  if (doc.skins?.length || doc.animations?.length) throw Error('对照仅支持静态 GLB 网格')
  delete doc.images
  delete doc.materials
  delete doc.textures
  for (const mesh of doc.meshes) for (const part of mesh.primitives) delete part.material
  const data = binary(doc, bin)
  const { scene } = await new GLTFLoader().parseAsync(
    data.buffer.slice(data.byteOffset, data.byteOffset + data.length),
    '',
  )
  scene.updateMatrixWorld(true)
  const parts = []
  scene.traverse((o) => {
    if (!o.isMesh) return
    const g = o.geometry
    if (!g.attributes.normal) g.computeVertexNormals()
    const { position, normal, uv } = g.attributes
    const normalTransform = new Matrix3().getNormalMatrix(o.matrixWorld)
    const p = new Vector3(),
      n = new Vector3()
    const size = g.index?.count ?? position.count
    const values = new Float32Array(size * 8)
    for (let i = 0; i < size; i++) {
      const index = g.index?.getX(i) ?? i
      p.fromBufferAttribute(position, index).applyMatrix4(o.matrixWorld)
      n.fromBufferAttribute(normal, index).applyNormalMatrix(normalTransform)
      values.set(
        [-p.z * 100, p.x * 100, p.y * 100, -n.z, n.x, n.y, uv?.getX(index) ?? 0, uv?.getY(index) ?? 0],
        i * 8,
      )
    }
    parts.push(Buffer.from(values.buffer))
  })
  if (!parts.length) throw Error('对照网格为空')
  return Buffer.concat(parts)
}

function precipitation(batch) {
  const floats = []
  for (const [x, y, z, w, h, d, angle] of batch.instances) {
    const c = Math.cos(angle),
      s = Math.sin(angle)
    const points = batch.vertices.map(
      ([a, v, b]) => new Vector3(x + a * w * c + b * d * s, y + v * h, z - a * w * s + b * d * c),
    )
    for (const indices of batch.triangles) {
      const [a, b, e] = indices.map((i) => points[i])
      const n = b.clone().sub(a).cross(e.clone().sub(a)).normalize()
      for (const p of [a, b, e]) floats.push(-p.z * 100, p.x * 100, p.y * 100, -n.z, n.x, n.y, 0, 0)
    }
  }
  return Buffer.from(new Float32Array(floats).buffer)
}

export async function layoutFromExchange(file, range) {
  const spec = JSON.parse(await readFile(file, 'utf8'))
  if (
    spec.sceneVersion !== 2 ||
    spec.space.units !== 'm' ||
    spec.space.up !== 'Y' ||
    spec.space.handedness !== 'right'
  )
    throw Error('需要帧章第二版场景')
  const { motion, cameras, shot } = spec
  const time = clock(spec.time.rate)
  const span = range ? range.split(':').map(Number) : [0, cameras.length]
  const [start, end] = span
  if (span.length !== 2 || !span.every(Number.isInteger) || start < 0 || end <= start || end > cameras.length)
    throw Error('对照帧区间无效')
  const nodes = new Map(shot.nodes.map((n) => [n.id, n]))
  const layout = {
    exchange: 2,
    rate: [time.numerator, time.denominator],
    resolution: spec.resolution,
    range: span,
    frames: [],
    cuts: [],
    materials: [],
    objects: [],
    differences: [],
    dependencies: {},
    source: spec.delivery?.fingerprint,
  }
  const inputs = new Map()
  const materialCache = new Map()
  // Checked, relative dependencies only. Output names never use user input.
  async function input(name, model = false) {
    if (inputs.has(name)) return inputs.get(name).file
    const ref = spec.dependencies[name]
    if (!ref?.sha256 || !name || basename(name) !== name || name.includes('\\')) throw Error('缺少资产指纹')
    const bytes = await readFile(join(dirname(file), name))
    if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256) throw Error('资产校验失败')
    const dest = 'Input' + inputs.size + (model ? '.bin' : '.jpg')
    inputs.set(name, { file: dest, data: model ? await meshBuffers(bytes) : bytes })
    layout.dependencies[dest] = ref
    return dest
  }
  const state = (id, index) => motion[id][index] ?? motion[id][0]
  const transform = (id, index) => {
    const a = state(id, index)
    const local = new Matrix4().compose(vector(a.p), new Quaternion(...a.q), vector(a.s))
    const parent = nodes.get(id).parent
    return parent ? local.premultiply(transform(parent, index)) : local
  }
  for (let i = start; i < end; i++) {
    const id = cameras[i],
      cam = nodes.get(id),
      a = state(id, i)
    const cut = layout.cuts.at(-1)?.id !== id
    if (cut) layout.cuts.push({ id, name: cam.name, start: i - start })
    layout.cuts.at(-1).end = i - start + 1
    const sensor = cam.sensor || 36
    layout.frames.push({
      tick: spec.time.first + i * spec.time.ticksPerFrame,
      source: i,
      pose: pose(transform(id, i), cut ? null : layout.frames.at(-1).pose),
      focus: a.focus * 100,
      aperture: a.aperture,
      lens: a.lens,
      sensor,
      fov: (360 * Math.atan(sensor / (2 * a.lens))) / Math.PI,
    })
  }
  const objects = []
  for (const n of nodes.values()) {
    if (['group', 'camera'].includes(n.kind)) continue
    if (n.kind === 'smoke') {
      layout.differences.push(n.name + ' · 程序化体积未转换')
      continue
    }
    if (n.kind === 'rain' || n.kind === 'snow') {
      for (const [i, batch] of n.field.batches.entries()) {
        const file = 'Input' + inputs.size + '.bin'
        inputs.set(n.id + '-' + i, { file, data: precipitation(batch) })
        objects.push([n, file, batch.motion])
      }
      layout.differences.push(n.name + ' · 透明度与粒子阴影近似')
    } else objects.push([n, n.kind === 'model' ? await input(n.asset, true) : undefined])
  }
  for (const [n, mesh, offsets] of objects) {
    const item = { id: n.id, name: n.name, kind: n.kind, poses: [] }
    for (let i = start; i < end; i++) {
      const matrix = transform(n.id, i)
      if (offsets) matrix.multiply(new Matrix4().makeTranslation(...(offsets[i] ?? offsets[0])))
      const next = pose(matrix, item.poses.at(-1))
      if (item.poses.length === 1 && item.poses[0].every((v, j) => v === next[j])) continue
      while (item.poses.length < i - start) item.poses.push(item.poses[0])
      item.poses.push(next)
    }
    const color = new Color(n.color)
    if (light.has(n.kind)) {
      Object.assign(item, {
        color: color.toArray(),
        power: n.power,
        width: n.size * 100,
        height: (n.areaHeight ?? n.size) * 100,
        indirectOnly: n.indirectOnly,
      })
    } else {
      if (!mesh && !Object.hasOwn(shape, n.kind)) throw Error('对照不支持此对象 · ' + n.name)
      if (!n.color || n.finishes?.length) throw Error('请先映射导入的材质槽 · ' + n.name)
      const surface = {
        base: color.toArray(),
        rough: n.rough ?? 0.55,
        metal: n.metal || 0,
        emission: color.multiplyScalar(n.glow || 0).toArray(),
        optics: n.optics,
        opacity: n.opacity,
        repeat: n.repeat,
        maps: {},
      }
      for (const k of ['map', 'normal', 'roughMap', 'metalMap', 'coatRoughMap'])
        if (n[k]) surface.maps[k] = await input(n[k])
      if (n.optics?.outsideIOR > 1 || n.contactMap)
        layout.differences.push(n.name + ' · 未转换外部介质与接触遮罩')
      if (n.optics?.absorptionDistance) layout.differences.push(n.name + ' · 体积吸收用标定距离处的透射色近似')
      if (n.displacement || n.heightMap || n.scratchMap || n.scratches)
        layout.differences.push(n.name + ' · 未转换微位移与程序化划痕')
      const key = JSON.stringify(surface)
      if (!materialCache.has(key)) materialCache.set(key, layout.materials.push(surface) - 1)
      Object.assign(item, { mesh, shape: shape[n.kind], material: materialCache.get(key) })
    }
    layout.objects.push(item)
  }
  layout.differences.push('灯光与发光材质沿用场景相对强度，需测光校准', '折射、景深和散景模型不同', '后期辉光与环境照明未转换')
  Object.defineProperty(layout, 'inputs', { value: inputs })
  return layout
}

export async function writeAssets(target, layout) {
  await mkdir(join(target, 'Inputs'))
  for (const { file, data } of layout.inputs.values()) await writeFile(join(target, 'Inputs', file), data)
  await writeFile(join(target, 'differences.json'), JSON.stringify(layout.differences, null, 2))
}
