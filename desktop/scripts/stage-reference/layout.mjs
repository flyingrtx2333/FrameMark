import { Color, Matrix4, Vector3, MathUtils } from 'three'
import { cameraAt, evaluate, physics, rotation, fps, textureSlots } from '../../desktop/stage/timeline.mjs'
import { clock } from '../../desktop/stage/delivery.mjs'

const vec = (values) => new Vector3(...values)
const up = new Vector3(0, 1, 0)
const axis = (v) => new Vector3(-v.z, v.x, v.y)
const degrees = MathUtils.radToDeg
const shapes = { box: 'Cube', sphere: 'Sphere', cylinder: 'Cylinder', plane: 'Plane' }

// RH Y-up metres to LH Z-up centimetres. UE's transform channels are
// translation XYZ, roll/pitch/yaw, then scale XYZ. Preserve roll on cuts.
export function pose(world, previous) {
  const p = new Vector3().setFromMatrixPosition(world)
  const right = new Vector3(),
    vertical = new Vector3(),
    back = new Vector3()
  world.extractBasis(right, vertical, back)
  const scale = [back.length(), right.length(), vertical.length()]
  const forward = axis(back.negate().normalize())
  const side = axis(right.normalize())
  const top = axis(vertical.normalize())
  if (Math.max(Math.abs(forward.dot(side)), Math.abs(forward.dot(top)), Math.abs(top.dot(side))) > 1e-5)
    throw Error('对照工程不支持剪切变换')
  const xy = Math.hypot(forward.x, forward.y)
  const roll = xy < 1e-7 ? 0 : degrees(Math.atan2(-side.z, top.z))
  const yaw = degrees(xy < 1e-7 ? Math.atan2(-side.x, side.y) : Math.atan2(forward.y, forward.x))
  const angles = [roll, degrees(Math.atan2(forward.z, xy)), yaw]
  if (previous) for (let i = 0; i < 3; i++) angles[i] += 360 * Math.round((previous[3 + i] - angles[i]) / 360)
  return [...axis(p).multiplyScalar(100).toArray(), ...angles, ...scale]
}

export function nativeLayout(shot, duration, rate = '30', resolution = [1920, 1080]) {
  const hierarchy = new Map(shot.nodes.map((n) => [n.id, n]))
  if (shot.nodes.some((n) => typeof n.id !== 'string' || !n.id)) throw Error('缺少对象编号')
  if (hierarchy.size !== shot.nodes.length) throw Error('重复的对象编号')
  const checked = new Set()
  for (const node of shot.nodes) {
    const path = new Set()
    for (let n = node; n && !checked.has(n.id); n = hierarchy.get(n.parent)) {
      if (path.has(n.id) || (n.parent && !hierarchy.has(n.parent))) throw Error('对象层级无效')
      path.add(n.id)
      if (!n.parent) break
    }
    for (const id of path) checked.add(id)
  }
  const time = clock(rate)
  const count = Math.max(1, Math.round(duration * time.fps))
  const objects = new Map(),
    materials = [],
    frames = [],
    cuts = []
  const materialIds = new Map()
  const sim = physics(shot, Math.round(duration * fps))
  for (let f = 0; f < count; f++) {
    const t = (f * fps) / time.fps
    const nodes = evaluate(shot, t, sim)
    const lookup = new Map(nodes.map((n) => [n.id, n]))
    const transforms = new Map()
    function transform(n) {
      if (transforms.has(n.id)) return transforms.get(n.id)
      const m = new Matrix4()
      if (n.target) m.lookAt(vec(n.p), vec(n.target), up)
      else m.makeRotationFromQuaternion(rotation(n))
      m.scale(vec(n.s)).setPosition(vec(n.p))
      if (n.parent) m.premultiply(transform(lookup.get(n.parent)))
      transforms.set(n.id, m)
      return m
    }
    const camera = lookup.get(cameraAt(shot, t))
    if (!camera || camera.kind !== 'camera') throw Error('缺少机位')
    const newCut = cuts.at(-1)?.id !== camera.id
    if (newCut) cuts.push({ id: camera.id, name: camera.name, start: f })
    cuts.at(-1).end = f + 1
    frames.push({
      tick: t,
      pose: pose(transform(camera), newCut ? null : frames.at(-1).pose),
      fov: degrees(2 * Math.atan((camera.sensor || 36) / (2 * camera.lens))),
    })
    for (const n of nodes) {
      if (n.kind === 'camera' || n.kind === 'group') continue
      let visible = true
      for (let parent = n; parent; parent = lookup.get(parent.parent)) if (parent.hidden) visible = false
      if (!visible) continue
      let o = objects.get(n.id)
      if (!o) {
        if (n.kind !== 'sun' && !Object.hasOwn(shapes, n.kind)) throw Error('对照工程不支持此对象 · ' + n.name)
        if (
          textureSlots.some((k) => n[k]) ||
          Object.keys(n.optics || {}).length ||
          n.layers?.length ||
          n.opacity < 1 ||
          n.wind ||
          n.skin ||
          n.keys?.some((key) => ['opacity', 'color', 'glow', 'metal', 'rough', 'power'].some((k) => k in key))
        )
          throw Error('对照工程仅支持恒定、不透明的基础材质和灯光 · ' + n.name)
        const color = new Color(n.color)
        o = { name: n.name, id: n.id, kind: n.kind, poses: [] }
        if (n.kind === 'sun') Object.assign(o, { color: color.toArray(), power: n.power })
        else {
          const m = {
            base: color.toArray(),
            rough: n.rough ?? 0.55,
            metal: n.metal || 0,
            emission: color.multiplyScalar(n.glow || 0).toArray(),
          }
          const key = JSON.stringify(m)
          if (!materialIds.has(key)) materialIds.set(key, materials.push(m) - 1)
          Object.assign(o, { shape: shapes[n.kind], material: materialIds.get(key) })
        }
        objects.set(n.id, o)
      }
      const p = pose(transform(n), o.poses.at(-1))
      if (o.poses.length === 1 && o.poses[0].every((v, i) => v === p[i])) continue
      while (o.poses.length < f) o.poses.push(o.poses[0])
      o.poses.push(p)
    }
  }
  return {
    rate: [time.numerator, time.denominator],
    resolution,
    frames,
    cuts,
    materials,
    objects: [...objects.values()],
  }
}
