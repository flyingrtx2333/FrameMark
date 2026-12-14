// Metres, Y up, degrees in XYZ order. A shot occupies [0, frameCount).
import { Euler, Matrix4, Quaternion, Vector3, MathUtils } from 'three'
import { generators } from './world.mjs'
import { remapDirection } from './direction-schema.mjs'
import { World, Body, Plane, Box, Sphere, Vec3 } from 'cannon-es'

export const kinds = {
  camera: '摄影机',
  group: '组',
  model: '模型',
  box: '立方体',
  sphere: '球体',
  plane: '地面',
  cylinder: '圆柱',
  torus: '圆环',
  terrain: '地形',
  forest: '树林',
  city: '街区',
  water: '水面',
  rain: '降雨',
  snow: '降雪',
  sun: '平行光',
  point: '点光',
  spot: '聚光',
  area: '面光',
  particles: '粒子',
  smoke: '烟雾',
}
export const fps = 30
export const textureSlots = ['map', 'normal', 'roughMap', 'metalMap', 'occlusionMap', 'emissionMap',
  'microNormal', 'heightMap', 'coatRoughMap', 'absorptionMap', 'contactMap', 'scratchMap']
export const renderProfiles = {
  draft: { name: '草稿', samples: 4 },
  standard: { name: '标准', samples: 12 },
  cinema: { name: '电影', samples: 64 },
  feature: { name: '电影精制', samples: 192 },
}
export const opticalControls = {
  camera: {
    bladeAngle: ['叶片角度 °', -180, 180, 1, 0],
    bokehRatio: ['光斑变形比', 0.25, 4, 0.05, 1],
  },
  area: {
    areaHeight: ['高度 m', 0.0001, 100, 0.01],
    spread: ['扩散角 ° · 离线', 1, 180, 1, 180],
  },
  spot: {
    spotRadius: ['光源半径 m', 0, 100, 0.01, 0],
    penumbra: ['边缘柔化', 0, 1, 0.01, 0.15],
  },
}
export const frames = (shot) => Math.max(1, Math.round(Number(shot.duration_seconds || 5) * fps))
export const rad = MathUtils.degToRad
export const deg = MathUtils.radToDeg
export function object3d(kind, id = crypto.randomUUID()) {
  const node = { id, kind, name: kinds[kind], p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], keys: [] }
  if (kind === 'camera') return { ...node, p: [4, 2.4, 6], target: [0, 1, 0], lens: 40, aperture: 0, focus: 6 }
  if (['sun', 'point', 'area', 'spot'].includes(kind))
    return {
      ...node,
      p: [3, 6, 4],
      target: [0, 0, 0],
      power: kind === 'sun' ? 3 : 220,
      color: '#ffe6c7',
      ...(kind === 'spot' ? { angle: 45 } : { size: 1 }),
    }
  if (kind === 'group' || kind === 'model') return node
  return {
    ...node,
    color: '#a7b1bc',
    metal: 0,
    rough: 0.55,
    glow: 0,
    opacity: 1,
    ...(Object.hasOwn(generators, kind)
      ? structuredClone(generators[kind])
      : kind === 'plane'
        ? { s: [20, 1, 20] }
        : kind === 'particles' || kind === 'smoke'
          ? { s: [6, 3, 6], count: 100, wind: [0.6, 0.2, 0], size: 0.02, opacity: kind === 'smoke' ? 0.08 : 1 }
          : { p: [0, 0.5, 0] }),
  }
}
export const blankShot = () => ({
  camera: 'cam',
  sky: '#76879c',
  ambient: 0.45,
  fog: 0,
  exposure: 0,
  nodes: [object3d('camera', 'cam'), object3d('sun', 'sun'), object3d('plane', 'floor')],
  cuts: [],
})
export function upsertKey(node, frame, patch, ease = 'smooth') {
  node.keys ||= []
  const key = node.keys.find((k) => k.f === frame)
  if (key) Object.assign(key, patch, { ease })
  else node.keys.push({ f: frame, ease, ...patch })
  node.keys.sort((a, b) => a.f - b.f)
}
const mix = (a, b, t) => (Array.isArray(a) ? a.map((n, i) => mix(n, b[i], t)) : a + (b - a) * t)
// Invert the time component of the cubic before sampling its value.
export const defaultCurve = [0.33, 0, 0.67, 1]
function easing(key, t) {
  if (t <= 0 || t >= 1) return t
  if (key.ease === 'hold') return 0
  if (key.ease === 'linear') return t
  if (key.ease !== 'bezier') return t * t * (3 - 2 * t)
  const [x1, y1, x2, y2] = key.curve || defaultCurve
  const cubic = (u, a, b) => 3 * u * (1 - u) * ((1 - u) * a + u * b) + u * u * u
  let lo = 0,
    hi = 1
  for (let i = 0; i < 16; i++) {
    const u = (lo + hi) / 2
    if (cubic(u, x1, x2) < t) lo = u
    else hi = u
  }
  return cubic((lo + hi) / 2, y1, y2)
}
export function at(node, f) {
  if (!node.keys?.length) return node
  const out = { ...node }
  // Dense face captures have one scalar channel. Find adjacent samples
  // without filtering thousands of keys on every seek.
  if (node.value != null && node.keys[0].value != null && node.keys.at(-1).value != null) {
    let low = 0,
      high = node.keys.length - 1
    while (low < high) {
      const middle = (low + high) >>> 1
      if (node.keys[middle].f < f) low = middle + 1
      else high = middle
    }
    const a = node.keys[Math.max(0, low - 1)],
      b = node.keys[low]
    if (a.value != null && b.value != null) {
      const u = a === b ? 1 : easing(a, Math.min(1, (f - a.f) / (b.f - a.f)))
      out.value = mix(a.value, b.value, u)
      return out
    }
  }
  const fields = new Set(node.keys.flatMap((k) => Object.keys(k)))
  fields.delete('f')
  fields.delete('ease')
  fields.delete('curve')
  for (const prop of fields) {
    const track = node.keys.filter((k) => k[prop] !== undefined)
    const b = track.find((k) => k.f >= f) || track.at(-1)
    const a = track.findLast((k) => k.f < f) || b
    const t = b === a ? 1 : (f - a.f) / (b.f - a.f)
    const u = easing(a, t)
    out[prop] = mix(a[prop], b[prop], u)
  }
  return out
}
export function cameraAt(shot, f) {
  return shot.cuts?.filter((c) => c.f <= f).sort((a, b) => b.f - a.f)[0]?.id || shot.camera
}
export function rotation(n) {
  return new Quaternion().setFromEuler(new Euler(...n.r.map(rad)))
}
function sampleNode(n, f, sim) {
  const v = { ...at(n, f) }
  const a = Math.floor(f)
  const first = sim?.[a]?.[n.id],
    next = sim?.[a + 1]?.[n.id]
  if (!first) return v
  if (!next || f === a) return Object.assign(v, first)
  v.p = mix(first.p, next.p, f - a)
  const q = rotation(first).slerp(rotation(next), f - a)
  v.r = new Euler().setFromQuaternion(q).toArray().slice(0, 3).map(deg)
  return v
}
export function localMatrix(n) {
  return new Matrix4().compose(new Vector3(...n.p), rotation(n), new Vector3(...n.s))
}

// Evaluate just the animated nodes and the complete ancestry of their
// targets. Sync and interactive edits still refresh the full scene.
export function motionSet({ nodes, cuts }, records) {
  const dynamic = new Set()
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const animated = new Set()
  const directed = nodes.some(n => n.direction)
  function include(id) {
    const n = byId.get(id)
    if (!n || animated.has(id)) return
    animated.add(id)
    include(n.parent)
    include(n.track)
    include(n.focusTarget)
  }
  for (const n of nodes) {
    if (directed && ['camera', 'area', 'point'].includes(n.kind)) include(n.id)
    if (
      n.keys?.length ||
      n.physics === 'dynamic' ||
      n.shake ||
      n.wind ||
      (n.track && (!n.lightRig || n.follow)) ||
      n.direction ||
      n.focusTarget ||
      records?.get(n.id)?.pose
    ) {
      dynamic.add(n.id)
      include(n.id)
    }
  }
  return { nodes: nodes.filter((n) => animated.has(n.id)), cuts, dynamic }
}

// Symmetric filter on the subject chain only. No playback history, so
// scrubbing, single-frame repairs and full renders agree at fractional ticks.
function lightAnchor(n, sources, cuts, f, sim) {
  const chain = []
  for (let obj = sources.get(n.track); obj; obj = sources.get(obj.parent)) {
    if (chain.length > 64) throw Error('灯组跟随层级无效')
    chain.push(obj)
  }
  const path = n.lightRig.path
  const sample = (t) => {
    const point = new Vector3(...n.offset)
    if (path?.length) {
      const i = Math.min(path.length - 1, Math.floor(t))
      const u = path[i + 1] && !cuts?.some((cut) => cut.f === i + 1) ? t - i : 0
      point.add(new Vector3(...(u ? mix(path[i], path[i + 1], u) : path[i])))
    }
    for (const obj of chain) point.applyMatrix4(localMatrix(sampleNode(obj, t, sim)))
    return point
  }
  const point = sample(f)
  if (!path && !chain.some((o) => o.keys?.length || o.physics === 'dynamic')) return point
  let weight = 6
  point.multiplyScalar(weight)
  for (const d of [1, 2]) {
    if (f < d || cuts?.some((cut) => cut.f > f - d && cut.f <= f + d)) break
    const w = d === 1 ? 4 : 1
    point.addScaledVector(sample(f - d), w).addScaledVector(sample(f + d), w)
    weight += 2 * w
  }
  return point.divideScalar(weight)
}
export function evaluate(shot, f, sim) {
  const nodes = shot.nodes.map((n) => sampleNode(n, f, sim))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  let sources
  const world = (n) => {
    const local = localMatrix(n)
    return n.parent && byId.has(n.parent) ? world(byId.get(n.parent)).multiply(local) : local
  }
  for (const n of nodes) {
    if (n.kind === 'camera' && n.shake) {
      n.p = n.p.map((v, i) => v + n.shake * (Math.sin(f * 0.33 + 2 * i) * 0.012 + Math.sin(f * 0.093 + i) * 0.028))
    }
    const subject = byId.get(n.track)
    if (!subject) continue
    if (n.lightRig) {
      if (!n.follow) continue
      sources ??= new Map(shot.nodes.map((o) => [o.id, o]))
      const delta = lightAnchor(n, sources, shot.cuts, f, sim).sub(new Vector3(...n.lightRig.origin))
      const parent = byId.get(n.parent)
      if (parent) delta.applyMatrix4(world(parent).invert().setPosition(0, 0, 0))
      n.p = delta.add(new Vector3(...n.p)).toArray()
      continue
    }
    const target = new Vector3(...(n.offset || [0, 0, 0])).applyMatrix4(world(subject))
    const parent = byId.get(n.parent)
    if (parent) target.applyMatrix4(world(parent).invert())
    if (n.follow)
      n.p = target
        .clone()
        .add(new Vector3(...n.p))
        .toArray()
    n.target = target.toArray()
    if (!n.manualFocus) n.focus = target.distanceTo(new Vector3(...n.p))
  }
  // Resolve focus after camera movement. The focal plane is perpendicular
  // to the optical axis, even when the subject is away from frame centre.
  for (const n of nodes) {
    if (n.kind !== 'camera' || !n.focusTarget) continue
    const subject = byId.get(n.focusTarget)
    if (!subject) continue
    const point = new Vector3(...(n.focusOffset || [0, 0, 0])).applyMatrix4(world(subject))
    const eye = new Vector3(...n.p)
    const axis = n.target
      ? new Vector3(...n.target).sub(eye).normalize()
      : new Vector3(0, 0, -1).applyQuaternion(rotation(n))
    const parent = byId.get(n.parent)
    if (parent) {
      const basis = world(parent)
      eye.applyMatrix4(basis)
      axis.transformDirection(basis)
    }
    n.focus = Math.max(0.01, point.sub(eye).dot(axis))
  }
  return nodes
}
export function physics(shot, total) {
  if (!shot.nodes.some((n) => n.physics === 'dynamic')) return
  const world = new World({ gravity: new Vec3(0, -9.81, 0) })
  const bodies = []
  for (const n of shot.nodes) {
    if ((!n.physics && n.kind !== 'plane') || n.parent) continue
    const shape =
      n.kind === 'plane'
        ? new Plane()
        : n.kind === 'sphere'
          ? new Sphere(n.s[0] / 2)
          : new Box(new Vec3(...n.s.map((v) => v / 2)))
    const body = new Body({ mass: n.physics === 'dynamic' ? 1 : 0, shape, position: new Vec3(...n.p) })
    body.quaternion.set(...rotation(n).toArray())
    if (n.kind === 'plane') body.quaternion.setFromEuler(-Math.PI / 2, 0, 0)
    world.addBody(body)
    if (body.mass) bodies.push([n.id, body])
  }
  return Array.from({ length: total }, () => {
    const frame = {}
    for (const [id, b] of bodies)
      frame[id] = {
        p: b.position.toArray(),
        r: new Euler()
          .setFromQuaternion(new Quaternion(...b.quaternion.toArray()))
          .toArray()
          .slice(0, 3)
          .map(deg),
      }
    world.step(1 / 60)
    world.step(1 / 60)
    return frame
  })
}
// Same vertices and particle paths in preview and Cycles.
export function terrain(steps = 48) {
  const positions = [],
    indices = []
  for (let y = 0; y <= steps; y++)
    for (let x = 0; x <= steps; x++) {
      const dx = x / steps - 0.5,
        dz = y / steps - 0.5
      positions.push([
        dx,
        0.45 * Math.sin(dx * 14 + dz * 6) * Math.cos(dz * 10) + 0.15 * Math.sin(dz * 30 + dx * 18),
        dz,
      ])
      const i = y * (steps + 1) + x
      if (x < steps && y < steps) indices.push([i, i + steps + 1, i + 1], [i + 1, i + steps + 1, i + steps + 2])
    }
  return { positions, indices }
}
export function scatter(count, seed = 1) {
  let x = seed
  const rand = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296
  return Array.from({ length: count }, () => [rand() - 0.5, rand() - 0.5, rand() - 0.5])
}

// Extract a self-contained subtree. Keep local animation and internal constraints.
export function subtree(nodes, id) {
  const selected = new Set([id])
  for (const parent of selected) {
    for (const n of nodes) if (n.parent === parent) selected.add(n.id)
  }
  return nodes
    .filter((n) => selected.has(n.id))
    .map((n) => {
      const copy = JSON.parse(JSON.stringify(n))
      remapDirection(copy, key => selected.has(key) ? key : undefined)
      if (n.id === id) delete copy.parent
      if (!selected.has(copy.track)) {
        delete copy.track
        delete copy.follow
        if (copy.lightRig) delete copy.lightRig.path
      }
      if (!selected.has(copy.focusTarget)) delete copy.focusTarget
      if (!selected.has(copy.receiver)) {
        delete copy.receiver
        delete copy.excludeReceiver
      }
      if (copy.support && !selected.has(copy.support.target)) delete copy.support
      return copy
    })
}

export function instantiate(nodes) {
  const ids = new Map(nodes.map((n) => [n.id, crypto.randomUUID()]))
  return nodes.map((item) => {
    const n = JSON.parse(JSON.stringify(item))
    n.id = ids.get(n.id)
    remapDirection(n, id => ids.get(id))
    if (n.parent) n.parent = ids.get(n.parent)
    if (n.track) n.track = ids.get(n.track)
    if (n.focusTarget) n.focusTarget = ids.get(n.focusTarget)
    if (n.receiver) n.receiver = ids.get(n.receiver)
    if (n.support) n.support.target = ids.get(n.support.target)
    return n
  })
}
