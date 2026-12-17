import { Matrix4, Quaternion, Vector3 } from 'three'
import { act, actorProbe, beat } from './acting.mjs'
import { gesture } from './gesture.mjs'
import { directed } from './direction-schema.mjs'
import { cameraAt, evaluate, localMatrix, rotation } from './timeline.mjs'

const vec = (v) => new Vector3(...v)
const clamp = (n, a, b) => Math.max(a, Math.min(n, b))
const identity = new Matrix4()

export function directionSubjects(shot) {
  const ids = new Set()
  for (const n of shot.nodes) {
    if (!directed(n) || n.hidden) continue
    if (n.kind === 'model') ids.add(n.id)
    const d = n.direction
    for (const id of [d.target, d.partner, ...(d.cues || []).map((c) => c.target)]) if (id) ids.add(id)
  }
  return shot.nodes.filter((n) => n.kind === 'model' && !n.hidden && ids.has(n.id))
}

function parentBasis(n, byId) {
  if (!n.parent) return identity
  const p = byId.get(n.parent)
  return p ? parentBasis(p, byId).clone().multiply(localMatrix(p)) : identity
}

function optics(n, basis) {
  const eye = vec(n.p).applyMatrix4(basis)
  const forward = (
    n.target ? vec(n.target).sub(vec(n.p)) : new Vector3(0, 0, -1).applyQuaternion(rotation(n))
  ).transformDirection(basis)
  const right = forward
    .clone()
    .cross(new Vector3(0, 1, 0).transformDirection(basis))
    .normalize()
  return { eye, forward, right, up: right.clone().cross(forward), width: (n.sensor ?? 36) / n.lens }
}

function directCamera(n, basis, actors, follow, aspect, f, since) {
  const d = n.direction,
    a = actors.get(d.target),
    b = actors.get(d.partner)
  if (!a) return
  const pair = d.mode === 'pair' && b
  const { eye, forward, up } = optics(n, basis)
  if (d.mode !== 'focus') {
    const aim = follow(d.target)
    if (pair) aim.lerp(follow(d.partner), 0.5)
    const distance = aim.distanceTo(eye)
    if (distance < 0.01 || aim.clone().sub(eye).dot(forward) <= 0) return
    // Place the eyeline above centre. Widen only as much as needed
    // for both heads, including a margin estimated from eye separation.
    if (pair) {
      const extent = a.point.distanceTo(b.point) + 2.5 * (a.span + b.span)
      n.lens = Math.max(1, Math.min(n.lens, ((n.sensor ?? 36) * distance * 0.82) / Math.max(0.001, extent)))
    }
    aim.addScaledVector(up, (-0.115 * distance * (n.sensor ?? 36)) / n.lens / aspect)
    n.target = eye
      .clone()
      .addScaledVector(forward, distance)
      .lerp(aim, d.amount ?? 1)
      .applyMatrix4(basis.clone().invert())
      .toArray()
  }
  const axis = optics(n, basis).forward
  const depth = a.point.clone().sub(eye).dot(axis)
  const other = pair && b.point.clone().sub(eye).dot(axis)
  // Equalize defocus in diopters. A rack never interpolates across a cut.
  if (depth <= 0.01) return
  n.focus = depth
  if (other > 0.01) {
    const balance = { both: 0.5, primary: 0, partner: 1 }
    let weight = 0.5
    for (const cue of d.racks || []) {
      if (cue.f > f) break
      const t = cue.f <= since ? 1 : Math.min(1, (f - cue.f) / 8)
      weight += (balance[cue.focus] - weight) * t * t * (3 - 2 * t)
    }
    n.focus = 1 / ((1 - weight) / depth + weight / other)
  }
}

// An incident-light estimate, not a readback of rendered pixels. Modulate
// existing lights only. Retain their colour, receiver masks and animated power.
function lampStops(n, basis, actor, centre, sources, byId) {
  const d = n.direction
  const normal = new Vector3(0, 0, actor.reverse ? -1 : 1)
    .applyQuaternion(actor.facing ?? new Quaternion())
    .transformDirection(actor.matrix)
  const light = vec(n.p).applyMatrix4(basis).sub(centre).normalize()
  const cosine = normal.dot(light)
  let incident = 0
  for (const s of sources) {
    if (
      s.id === n.id ||
      directed(s) ||
      s.hidden ||
      (s.lightMode && s.lightMode !== 'full') ||
      !s.power ||
      (s.receiver && (s.receiver === d.target) === !!s.excludeReceiver)
    )
      continue
    const origin = parentBasis(s, byId)
    const v = vec(s.p).applyMatrix4(origin).sub(centre)
    const distance2 = Math.max(0.04, v.lengthSq())
    v.normalize()
    const angle = s.target ? vec(s.target).sub(vec(s.p)).transformDirection(origin) : null
    const facing = angle && s.kind === 'area' ? Math.max(0, -angle.dot(v)) : 1
    incident += (s.power * facing * Math.max(0, normal.dot(v))) / (distance2 + (s.size || 0) ** 2)
  }
  const exposed = incident / (incident + 16)
  return d.role === 'rim'
    ? 0.35 * (1 - Math.abs(cosine))
    : d.role === 'fill'
      ? 0.55 - 0.95 * exposed
      : 0.38 - 0.5 * cosine - 0.4 * exposed
}

function directLamp(n, basis, centre, ev) {
  if (!n.power) return
  const d = n.direction
  const amount = d.amount ?? 0.75
  n.power *= 2 ** (amount * ev)
  const aim = centre.clone().applyMatrix4(basis.clone().invert())
  n.target = n.target ? vec(n.target).lerp(aim, amount).toArray() : aim.toArray()
}

function project(camera, basis, actors, aspect) {
  const { eye, forward, right, up, width } = optics(camera, basis)
  const faces = []
  for (const a of actors.values()) {
    if (!a.span) continue
    const v = a.point.clone().sub(eye),
      z = v.dot(forward)
    if (z <= 0.01) continue
    const x = 0.5 + v.dot(right) / (width * z),
      y = 0.5 - (v.dot(up) * aspect) / (width * z)
    const r = Math.min(0.24, (1.35 * a.span) / (z * width))
    // Coordinates are normalized, top-left origin. Include the mouth below.
    if (x + r < 0 || x - r > 1 || y + r * aspect * 1.6 < 0 || y - r * aspect > 1) continue
    faces.push([x, y, r])
  }
  return faces
}

// A bounded cache of absolute samples. The target is always the authored
// skeleton, so mutual gaze is deterministic regardless of node order.
export function makeDirector(shot, models, simulation, aspect, revision = 2) {
  if (!shot.nodes.some(directed)) return
  const legacy = revision === 1
  const subjects = directionSubjects(shot)
  const probes = new Map()
  for (const n of subjects) {
    const source = models.get(n.asset)
    if (source) probes.set(n.id, actorProbe(source, models, directed(n) && n.direction.gesture > 0))
  }
  const byId = new Map(shot.nodes.map((n) => [n.id, n]))
  const required = new Set()
  function include(id) {
    const n = byId.get(id)
    if (n && !required.has(id)) {
      required.add(id)
      include(n.parent)
      include(n.track)
      include(n.focusTarget)
    }
  }
  for (const n of subjects) {
    include(n.id)
    include(n.direction?.target)
    for (const c of n.direction?.cues || []) include(c.target)
  }
  const lights = shot.nodes.filter((n) => !n.hidden && ['point', 'area'].includes(n.kind))
  const adaptive = legacy ? [] : lights.filter(directed)
  const anchors = new Set(required)
  if (adaptive.length) for (const lamp of lights) include(lamp.id)
  const subset = { nodes: shot.nodes.filter((n) => required.has(n.id)), cuts: shot.cuts }
  const cache = new Map()
  function raw(f) {
    if (cache.has(f)) return cache.get(f)
    const nodes = new Map(evaluate(subset, f, simulation).map((n) => [n.id, n]))
    const poses = new Map()
    for (const n of nodes.values()) {
      if (!anchors.has(n.id)) continue
      const matrix = parentBasis(n, nodes).clone().multiply(localMatrix(n))
      const a = probes.get(n.id)?.(n, f, matrix) ?? {
        matrix,
        point: new Vector3().setFromMatrixPosition(matrix),
        speech: 0,
      }
      if (directed(n) && n.kind === 'model') {
        a.reverse = n.direction.reverse
        let speech = 0
        for (const [cue, w] of beat(n.direction, f, 0, 2, legacy))
          if (cue.vowel) speech = legacy ? Math.max(speech, w) : speech + w
        a.speech = Math.max(a.speech, speech * (n.direction.amount ?? 0.85))
      }
      poses.set(n.id, a)
    }
    cache.set(f, { poses, nodes })
    if (cache.size > 18) cache.delete(cache.keys().next().value)
    return cache.get(f)
  }
  const finished = new Map()
  function posed(f, since) {
    if (finished.has(f)) return finished.get(f)
    const { poses: authored, nodes } = raw(f),
      actors = new Map()
    for (const n of subjects) {
      const a = authored.get(n.id)
      if (!a || !probes.has(n.id)) continue
      const pose = directed(n)
        ? act(n, f, authored, n.direction.listen ? raw(Math.max(since, f - 4)).poses : authored, a, legacy)
        : a
      if (a.arms?.length && pose.performance) {
        const earlier = raw(Math.max(since, f-3)).poses.get(n.id)
        pose.performance.offsets = new Map()
        gesture(n.direction, f, a.arms, earlier?.arms, pose.performance.joints, pose.performance.offsets)
      }
      actors.set(n.id, pose)
    }
    const stops = new Map()
    if (adaptive.length) {
      const sources = lights.map((n) => nodes.get(n.id))
      for (const lamp of adaptive) {
        const actor = actors.get(lamp.direction.target)
        if (!actor) continue
        const sample = nodes.get(lamp.id)
        stops.set(lamp.id, lampStops(sample, parentBasis(sample, nodes), actor, actor.point, sources, nodes))
      }
    }
    finished.set(f, { actors, stops })
    if (finished.size > 10) finished.delete(finished.keys().next().value)
    return finished.get(f)
  }
  return (nodes, f) => {
    const since = (shot.cuts || []).reduce((t, c) => (c.f <= f ? Math.max(t, c.f) : t), 0)
    const { actors, stops } = posed(f, since)
    const current = new Map(nodes.map((n) => [n.id, n]))
    const sources = legacy && lights.map((n) => current.get(n.id) || n)
    const prior = (offset) => posed(Math.max(since, f - offset), since)
    const follow = (id, damping = 0.5) => {
      const point = actors.get(id).point.clone()
      if (!damping) return point
      for (const offset of [1, 2, 3]) point.lerp(prior(offset).actors.get(id).point, damping * 0.28)
      return point
    }
    for (const n of nodes) {
      const d = n.direction
      if (!directed(n)) continue
      const basis = parentBasis(n, current)
      if (n.kind === 'camera') directCamera(n, basis, actors, (id) => follow(id, d.damping), aspect, f, since)
      if (n.kind === 'area' && actors.has(d.target) && (legacy || stops.has(n.id))) {
        const centre = follow(d.target)
        // Filter the automatic gain in stops. Keep authored power and
        // blackouts on their exact timeline, with no history before a cut.
        const ev = legacy
          ? lampStops(n, basis, actors.get(d.target), centre, sources, current)
          : (3 * stops.get(n.id) + 2 * prior(1).stops.get(n.id) + prior(2).stops.get(n.id)) / 6
        directLamp(n, basis, centre, ev)
      }
    }
    const camera = current.get(cameraAt(shot, f))
    const faces = camera ? project(camera, parentBasis(camera, current), actors, aspect) : []
    return { actors, faces }
  }
}
