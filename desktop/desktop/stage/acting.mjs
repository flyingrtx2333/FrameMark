import { Euler, Quaternion, Vector3 } from 'three'
import { clone } from 'three/addons/utils/SkeletonUtils.js'
import { landmarks, measureLightAnchor } from './lighting.mjs'
import { gestureProbe } from './gesture.mjs'
import { performer } from './pose.mjs'
import { jointKey } from './rig-report.mjs'
import { rad } from './timeline.mjs'

const shapes = {
  blink: ['まばたき', 'blink', 'eyesclosed', '眨眼'],
  smile: ['にこり', 'smile', '微笑', 'にやり'],
  surprise: ['びっくり', 'surprised', 'surprise', '瞳小', '惊讶'],
  doubt: ['困る', 'sad', '困惑', 'じと目'],
  squint: ['じと目', 'squint', '笑い'],
  a: ['あ', 'aa', 'a', 'viseme_aa', 'jawopen'],
  i: ['い', 'ih', 'i', 'viseme_i'],
  u: ['う', 'ou', 'u', 'viseme_u'],
  e: ['え', 'ee', 'e', 'viseme_e'],
  o: ['お', 'oh', 'o', 'viseme_o'],
}
const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi))
function ease(x) {
  const t = clamp(x, 0, 1)
  return t * t * (3 - 2 * t)
}
const vowels = ['a', 'i', 'u', 'e', 'o']

// Detached rig, in model coordinates. Do not mutate loaded clips or share
// a skeleton with the viewport. Track axes relative to the imported bind pose.
export function actorProbe(gltf, models, withGestures = false) {
  const scene = clone(gltf.scene)
  const { head, a, b } = landmarks(scene)
  const centre = !head && !(a && b) ? measureLightAnchor(scene)?.offset : undefined
  const torso = []
  for (let j = head?.parent; j?.isBone; j = j.parent) {
    if (!['neck', '首', 'chest', 'upperchest', 'spine2', '上半身2'].includes(jointKey(j))) break
    torso.unshift(j)
  }
  const joints = [head, a, b, ...torso].filter(Boolean)
  const rest = new Map(joints.map((j) => [j, j.getWorldQuaternion(new Quaternion()).invert()]))
  const morphs = new Map(),
    meshes = []
  scene.traverse((o) => {
    if (!o.morphTargetDictionary) return
    meshes.push(o)
    for (const k of Object.keys(o.morphTargetDictionary)) morphs.set(k.toLowerCase(), k)
  })
  const bindings = {}
  for (const [role, names] of Object.entries(shapes)) bindings[role] = morphs.get(names.find((k) => morphs.has(k)))
  const bilateral = {}
  for (const [key, prefix] of [
    ['blink', 'eyeblink'],
    ['smile', 'mouthsmile'],
    ['squint', 'eyesquint'],
  ]) {
    const sides = ['left', 'right'].map((s) => morphs.get(prefix + s))
    if (!bindings[key] && sides.every(Boolean)) bilateral[key] = sides
  }
  const arms = withGestures && gestureProbe(scene)
  const solve = performer({ ...gltf, scene }, models)
  return (actor, tick, matrix) => {
    solve(actor, tick)
    const joint = (j) => {
      if (!j) return
      const q = j.getWorldQuaternion(new Quaternion())
      return { name: j.name, point: j.getWorldPosition(new Vector3()), q, facing: q.clone().multiply(rest.get(j)) }
    }
    const eyes = a && b ? [joint(a), joint(b)] : []
    const skull = joint(head)
    const origin = eyes.length
      ? eyes[0].point.clone().lerp(eyes[1].point, 0.5)
      : skull?.point.clone() || new Vector3(...(centre || [0, 0, 0])).applyMatrix4(scene.matrix)
    const point = origin.clone().applyMatrix4(matrix)
    const span = eyes.length ? point.distanceTo(eyes[0].point.clone().applyMatrix4(matrix)) * 2 : 0
    let speech = 0
    for (const v of vowels)
      for (const mesh of meshes) {
        const i = mesh.morphTargetDictionary[bindings[v]]
        if (i != null) speech = Math.max(speech, mesh.morphTargetInfluences[i])
      }
    return { bindings, bilateral, skull, arms: arms ? arms(actor) : undefined, torso: actor.direction?.torso ? torso.map(joint) : [], eyes, origin, point, span, speech, matrix, facing: skull?.facing }
  }
}

// Cues are snapshots. Looking changes first, then the skull follows.
// The previous target is sampled at the same instant, including a moving partner.
export function beat(d, tick, delay = 0, duration = 4, legacy = false) {
  const t = tick - delay,
    cues = d.cues ?? []
  const i = cues.findLastIndex((c) => c.f <= t)
  if (i < 0) return [[d, 1]]
  // Integrate the smooth response over each cue's interval. A new
  // destination starts at zero weight even during a previous transition.
  const result = []
  let used = 0
  for (let j = i; j >= 0; j--) {
    const u = ease((t - cues[j].f) / duration)
    result.push([cues[j], u - used])
    if (legacy || j === 0 || u === 1) {
      if (legacy || u < 1) result.push([cues[j - 1] || d, 1 - u])
      break
    }
    used = u
  }
  return result.reverse()
}

function steer(point, facing, target, amount, yaw, pitch, reverse) {
  const v = target.clone().sub(point).applyQuaternion(facing.clone().invert())
  if (reverse) v.negate()
  if (v.lengthSq() < 1e-9) return new Quaternion()
  // Fade rather than flipping the eyes when the partner passes behind.
  v.normalize()
  const gain = amount * ease((v.z + 0.95) / 0.6)
  const turn = clamp(Math.atan2(v.x, v.z), -rad(yaw), rad(yaw)) * gain
  const nod = clamp(-Math.asin(clamp(v.y, -1, 1)), -rad(pitch), rad(pitch)) * gain
  return new Quaternion()
    .setFromEuler(new Euler(nod, turn, 0, 'YXZ'))
    .premultiply(facing)
    .multiply(facing.clone().invert())
}

export function act(n, tick, raw, before, actor, legacy = false) {
  const d = n.direction,
    amount = d.amount ?? 0.85
  const { skull, eyes, origin, matrix, bindings } = actor
  const joints = new Map(),
    faces = new Map()
  const inverse = matrix.clone().invert()
  const add = (joint, delta, q = joint.q) => {
    joints.set(joint.name, q.clone().invert().multiply(delta).multiply(q))
  }
  const turn = (point, facing, gain, delay, duration, yaw, pitch) => {
    const q = new Quaternion()
    for (const [cue, w] of beat(d, tick, delay, duration, legacy)) {
      const aim = raw.get(cue.target)
      if (!aim || !w) continue
      const target = aim.point.clone().applyMatrix4(inverse)
      const delta = steer(
        point,
        facing,
        target,
        amount * gain,
        yaw,
        pitch,
        d.reverse,
      )
      q.multiply(new Quaternion().slerp(delta, w))
    }
    return q
  }
  // Compose turns around each actual pivot, then aim the child from its
  // updated pose. A single model-space transform also drives focus and lights.
  const net = new Quaternion(), offset = new Vector3()
  const move = (p) => p.clone().applyQuaternion(net).add(offset)
  function apply(joint, delta) {
    add(joint, delta, joint.q.clone().premultiply(net))
    const pivot = move(joint.point)
    offset.sub(pivot).applyQuaternion(delta).add(pivot)
    net.premultiply(delta)
  }
  if (skull && actor.torso?.length && d.torso) {
    const body = turn(origin, skull.facing, d.torso, 6, 12, 38, 15)
    const share = new Quaternion().slerp(body, 1 / actor.torso.length)
    for (const joint of actor.torso) apply(joint, share)
  }
  const rotation = skull
    ? turn(move(origin), skull.facing.clone().premultiply(net), d.head ?? .42, 3, 7, 55, 30)
    : new Quaternion()
  const names = (shape) => actor.bilateral[shape] || [bindings[shape]]
  const respond = (shape, value) => {
    for (const name of names(shape))
      if (name && value > 0) faces.set(name, Math.min(1, (faces.get(name) || 0) + value * amount))
  }
  for (const [cue, w] of beat(d, tick, 0, 5, legacy)) {
    respond(cue.mood, w * 0.68)
    const speaker = before.get(cue.target)
    if (d.listen && speaker && w) {
      const pulse = speaker.speech * (1 - actor.speech) * w
      respond('smile', 0.25 * pulse)
      rotation.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), rad(2) * pulse * amount))
    }
  }
  for (const [cue, w] of beat(d, tick, 0, 2, legacy)) respond(cue.vowel, w * 0.82)
  // Authored blink tracks take precedence. Stable phase per performer,
  // independent of evaluation order, frame range and output rate.
  if (d.blink && !names('blink').some((name) => Object.hasOwn(n.faces || {}, name))) {
    const phase = [...n.id].reduce((a, c) => (a * 31 + c.codePointAt(0)) % 109, 0)
    const cycle = Math.floor((tick + phase) / 109)
    const t = ((tick + phase) % 109) - ((phase * 17 + cycle * 23 + 11) % 37)
    respond('blink', ease(t / 2) * ease((6 - t) / 3))
  }
  if (skull) apply(skull, rotation)
  for (const eye of eyes) {
    const facing = eye.facing.clone().premultiply(net)
    add(eye, turn(move(eye.point), facing, d.eyes ?? 1, 0, 3, 24, 16), eye.q.clone().premultiply(net))
  }
  const facing = (skull?.facing.clone() || new Quaternion()).premultiply(net)
  return { ...actor, point: move(origin).applyMatrix4(matrix), facing, performance: { joints, faces } }
}
