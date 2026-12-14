import { Box3, Vector3 } from 'three'
import { clone } from 'three/addons/utils/SkeletonUtils.js'
import { performer } from './pose.mjs'
import { cameraAt, deg, evaluate, localMatrix, object3d } from './timeline.mjs'

export const lightPresets = { soft: '柔光人像', edge: '冷暖逆光', night: '夜景人像' }
export const rigScopes = { scene: '全场', subject: '仅主体', branch: '主体所在组' }
export const anchorNames = { eyes: '双眼', head: '头部', bounds: '包围盒', manual: '手动' }
export const lightSubjects = ['group', 'model', 'box', 'sphere', 'cylinder', 'torus']
const clampSpan = (v) => Math.max(0.01, Math.min(20, v))

export function landmarks(root) {
  const left = [], right = []
  let head
  root.traverse((joint) => {
    if (!joint.isBone) return
    const name = joint.name.toLowerCase().replace(/[._:\s-]/g, '')
    if (/dummy|shadow|helper|twist|forehead|補助|辅助/.test(name)) return
    if (/(?:lefteye|eyeleft|eyel|左[目眼]|[目眼]l)$/.test(name)) left.push(joint)
    if (/(?:righteye|eyeright|eyer|右[目眼]|[目眼]r)$/.test(name)) right.push(joint)
    if (/(?:head|頭|头)$/.test(name)) head = joint
  })
  return { head, a: left.length === 1 ? left[0] : null, b: right.length === 1 ? right[0] : null }
}

// Read the posed hierarchy only on placement. Store model-local points,
// never references to a live skeleton or a specific importer's joint IDs.
export function measureLightAnchor(root) {
  if (!root) return
  root.updateWorldMatrix(true, true)
  const box = new Box3().setFromObject(root)
  if (box.isEmpty()) return
  const size = box.getSize(new Vector3())
  const point = box.getCenter(new Vector3())
  let span = Math.max(size.x, size.y, size.z)
  let source = 'bounds'
  const joints = landmarks(root)
  const a = joints.a?.getWorldPosition(new Vector3())
  const b = joints.b?.getWorldPosition(new Vector3())
  if (a && b && a.distanceTo(b) > 1e-5) {
    point.lerpVectors(a, b, 0.5)
    span = Math.min(span, a.distanceTo(b) * 4)
    source = 'eyes'
  } else if (joints.head) {
    joints.head.getWorldPosition(point)
    span = Math.max(size.y * 0.17, (box.max.y - point.y) * 1.3)
    source = 'head'
  }
  return { offset: root.worldToLocal(point).toArray(), span: clampSpan(span), source }
}

// Sample a private copy once on request. The time evaluator can then seek
// any output frame in constant time without posing a second skeleton.
export function captureHeadPath(actor, models, anchor, total) {
  const gltf = models.get(actor.asset)
  if (!gltf || total < 1 || total > 10000) throw Error('无法烘焙头部轨道')
  const scene = clone(gltf.scene)
  const { a, b, head } = landmarks(scene)
  const eyes = anchor.source === 'eyes' && a && b
  if (!eyes && !head) throw Error('未找到头部或双眼骨骼')
  const pose = performer({ ...gltf, scene }, models)
  const point = new Vector3(), other = new Vector3(), origin = new Vector3(...anchor.offset)
  const path = []
  for (let f = 0; f < total; f++) {
    pose(actor, f)
    if (eyes) a.getWorldPosition(point).lerp(b.getWorldPosition(other), 0.5)
    else head.getWorldPosition(point)
    path.push(point.sub(origin).toArray())
  }
  return path
}

function worldMatrix(nodes, node) {
  const matrix = localMatrix(node)
  let depth = 0
  while (node.parent) {
    node = nodes.get(node.parent)
    if (!node || ++depth > 64) throw Error('灯组对象层级无效')
    matrix.premultiply(localMatrix(node))
  }
  return matrix
}

// Store a point in the receiver's coordinate system, never in camera or
// world space. The renderer resolves its actual height on the surface.
export function captureSupportPin(shot, id, frame, simulation) {
  const nodes = new Map(evaluate(shot, frame, simulation).map(n => [n.id, n]))
  const actor = nodes.get(id)
  const target = nodes.get(actor?.support?.target)
  if (!target || !actor.support.anchor) throw Error('请选择承托面和主体锚点')
  return new Vector3(...actor.support.anchor).applyMatrix4(worldMatrix(nodes, actor))
    .applyMatrix4(worldMatrix(nodes, target).invert()).toArray()
}

export function createLightRig(shot, id, frame, options = {}, simulation) {
  const { preset = 'soft', follow = false, side = 'auto', offset = [0, 0, 0], source = 'manual' } = options
  const { stops = 0, fillStops = 0, scope = 'scene', bounce = false } = options
  const { softEyes = false } = options
  if (!Object.hasOwn(rigScopes, scope) || typeof bounce !== 'boolean' || typeof softEyes !== 'boolean') throw Error('灯组范围无效')
  if (![stops, fillStops].every(v => Number.isFinite(v) && Math.abs(v) <= 4)) throw Error('灯光调整范围为 ±4 EV')
  const nodes = new Map(evaluate(shot, frame, simulation).map((n) => [n.id, n]))
  const actor = nodes.get(id)
  const camera = nodes.get(cameraAt(shot, frame))
  if (!actor || !lightSubjects.includes(actor.kind) || actor.lightRig || !camera) throw Error('请选择布光对象和机位')
  const world = worldMatrix(nodes, actor)
  const span = options.span ?? clampSpan(world.getMaxScaleOnAxis())
  if (!Object.hasOwn(lightPresets, preset) || !Object.hasOwn(anchorNames, source) ||
      !['auto', 'left', 'right'].includes(side) || typeof follow !== 'boolean' ||
      !Array.isArray(offset) || offset.length !== 3 || !offset.every(Number.isFinite) ||
      !Number.isFinite(span) || span !== clampSpan(span)) throw Error('灯组参数无效')
  const center = new Vector3(...offset).applyMatrix4(world)
  const front = new Vector3().setFromMatrixPosition(worldMatrix(nodes, camera)).sub(center)
  front.y = 0
  if (front.lengthSq() < 1e-8) front.z = 1
  front.normalize()
  const right = new Vector3(front.z, 0, -front.x)
  let sign = side === 'right' ? 1 : -1
  if (side === 'auto') {
    let strongest = 0
    for (const sun of nodes.values()) {
      if (sun.kind !== 'sun' || sun.hidden || !sun.target || !(sun.power > strongest)) continue
      const direction = new Vector3(...sun.p).sub(new Vector3(...sun.target))
      if (sun.parent) direction.transformDirection(worldMatrix(nodes, nodes.get(sun.parent)))
      if (Math.abs(direction.normalize().dot(right)) < 0.1) continue
      sign = direction.dot(right) > 0 ? 1 : -1
      strongest = sun.power
    }
  }
  const group = {
    ...object3d('group'), name: lightPresets[preset] + ' · ' + actor.name,
    p: center.toArray(), r: [0, deg(Math.atan2(front.x, front.z)), 0],
    track: id, follow, offset: offset.slice(),
    lightRig: { preset, span, source, origin: center.toArray() },
  }
  const edge = preset === 'edge'
  // Scale emitter area and flux together. The angular size and irradiance
  // on a face stay constant when the same rig is placed on a miniature.
  function panel(name, x, y, z, w, h, watts, color, spread, extras) {
    return {
      ...object3d('area'), name, parent: group.id, p: [sign * x * span, y * span, z * span],
      size: w * span, areaHeight: h * span, power: watts * span * span, color, spread, ...extras,
    }
  }
  // Preserve the scene's practicals. The narrow blue strip is reflected
  // by glossy surfaces while the broader fill shapes the shadow side.
  const parts = preset === 'night' ? [
    group,
    panel('暖侧主光', 2.8, 1.25, 2.6, 2.1, 2.7, 68, '#ffbf9f', 112),
    panel('冷色环境光', -2.5, 0.1, 2.5, 2.4, 2.8, 32, '#69aaff', 120),
    panel('月色轮廓', -2.2, 1.6, -2.45, 0.8, 2.35, 47, '#70c9ff', 97),
    panel('窗光倒影', -1.8, 1.7, 2.8, 2.1, 0.22, 7, '#89ceff', 95, { lightMode: 'reflection' }),
    panel('眼神光', 0.63, 0.55, 3.1, 0.43, 0.43, 9, '#fff2dd', 90, { lightMode: 'reflection', roundLight: true }),
    panel('负补光板', -1.62, 0, -0.15, 1.08, 2.2, 0, '#000000', 180, { lightMode: 'flag' }),
  ] : [
    group,
    panel('柔光主灯', edge ? 3.05 : 2, edge ? 2.5 : 1.65, edge ? 0.85 : 2.5, edge ? 1.32 : 2.6, 2.4,
      edge ? 123 : 126, edge ? '#ffdab3' : '#ffebd6', 100),
    panel('环境反射', -1.6, 0.8, 2.2, edge ? 1.35 : 2.4, 2.9, edge ? 19 : 32, '#bfdcff', 125),
    panel('轮廓灯', -1.8, 1.55, -2.1, 0.75, 2.6, edge ? 102 : 62, edge ? '#85d5ff' : '#d1e8ff', 85),
    panel('眼神光', 0.58, 0.68, 2.9, 0.58, 0.58, 11, '#fff7ed', 85, { lightMode: 'reflection', roundLight: true }),
    panel('负补光板', -1.25, 0, 0.1, edge ? 1.65 : 1.1, 2.2, 0, '#000000', 180, { lightMode: 'flag' }),
  ]
  parts[2].fillLight = true
  const eye = parts.at(-2)
  eye.eyeLight = true
  if (softEyes) {
    // A larger source spreads the reflection across more sensor pixels.
    eye.size *= 1.6
    eye.areaHeight *= 1.6
    eye.p[1] *= .62
    eye.power *= 1.12
  }
  if (scope !== 'scene') {
    group.lightRig.scope = scope
    // A black card blocks rays globally. It cannot be light-linked.
    parts.pop()
  }
  if (bounce) {
    parts.push(panel('下方柔补', 0.18, -0.78, 2.7, 2.3, 0.91, 11, '#ffead9', 92,
      { indirectOnly: true, bounceLight: true }))
  }
  adjustLightRig(group, parts, { stops, fillStops })
  return parts
}

// Store effective lamp values. No extra multiplier is needed in either
// renderer. A locked panel and its animated power curve stay untouched.
export function adjustLightRig(group, nodes, { stops = 0, fillStops = 0, span = group.lightRig.span }) {
  if (group.locked || ![stops, fillStops].every(v => Number.isFinite(v) && Math.abs(v) <= 4) ||
      !Number.isFinite(span) || span !== clampSpan(span)) throw Error('无法调整灯组')
  const ratio = span / group.lightRig.span
  for (const lamp of nodes) {
    if (lamp.parent !== group.id || lamp.kind !== 'area' || lamp.locked) continue
    const power = ratio ** 2 * 2 ** (stops + (lamp.fillLight ? fillStops : 0))
    for (const key of [lamp, ...(lamp.keys || [])]) {
      if (ratio !== 1) {
        for (const prop of ['p', 'target']) if (key[prop]) key[prop] = key[prop].map(v => v * ratio)
        for (const prop of ['size', 'areaHeight']) if (key[prop] != null) key[prop] *= ratio
      }
      if (key.power != null && lamp.lightMode !== 'flag') key.power *= power
    }
  }
  group.lightRig.span = span
}
