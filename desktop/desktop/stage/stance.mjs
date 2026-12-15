import { Quaternion, Vector3 } from 'three'
import { jointKey } from './rig-report.mjs'

// Absolute editor ticks. A second transfer can start before the first finishes.
function balance(d, frame) {
  let previous = d.support ?? .5, weight = previous, dip = 0
  for (const cue of d.cues || []) {
    if (cue.f >= frame) break
    if (cue.support == null) continue
    const t = Math.min(1, (frame-cue.f)/17)
    const delta = cue.support-previous
    weight += delta*t*t*t*(10+t*(6*t-15))
    dip += Math.abs(delta)*16*t*t*(1-t)*(1-t)
    previous = cue.support
  }
  return { load: weight-.5, dip: Math.min(1, dip) }
}

const position = bone => bone.getWorldPosition(new Vector3())
const orientation = bone => bone.getWorldQuaternion(new Quaternion())
const perpendicular = (v, axis) => v.addScaledVector(axis, -v.dot(axis))

function swing(joint, tip, goal) {
  const pivot = position(joint)
  const local = orientation(joint).invert()
  const from = position(tip).sub(pivot).applyQuaternion(local).normalize()
  const to = goal.clone().sub(pivot).applyQuaternion(local).normalize()
  joint.quaternion.multiply(new Quaternion().setFromUnitVectors(from, to)).normalize()
}

// Intersect the two reach spheres, keeping the clip's knee bend plane.
function plant({ thigh, knee, foot, target, rotation, upper, lower }, front) {
  const a = position(thigh)
  const axis = target.clone().sub(a)
  const distance = Math.max(1e-8, axis.length())
  axis.normalize()
  const pole = perpendicular(position(knee).sub(a), position(foot).sub(a).normalize())
  if (pole.length() < .001*upper) pole.copy(front)
  perpendicular(pole, axis).normalize()
  const along = (upper*upper-lower*lower+distance*distance)/(2*distance)
  const height = Math.sqrt(Math.max(0, upper*upper-along*along))
  swing(thigh, knee, a.addScaledVector(axis, along).addScaledVector(pole, height))
  swing(knee, foot, target)
  foot.quaternion.copy(orientation(knee).invert()).multiply(rotation)
}

// Bind once before the mixer starts. The model and its parent may be animated
// or instanced in the stage, so never save an absolute scene-space anchor.
export function bindStance(names) {
  const bones = [...names.values()].filter(b => b.isBone)
  const index = new Map(bones.map(b => [jointKey(b), b]))
  const left = index.get('leftfoot') || index.get('footl') || index.get('左足首')
  const right = index.get('rightfoot') || index.get('footr') || index.get('右足首')
  const hips = left?.parent?.parent?.parent
  if (!hips?.isBone || !hips.parent || hips !== right?.parent?.parent?.parent) return null
  const base = hips.parent
  const legs = [left, right].map(foot => ({
    foot, knee: foot.parent, thigh: foot.parent.parent,
    anchor: base.worldToLocal(position(foot)),
    facing: orientation(base).invert().multiply(orientation(foot)),
  }))
  const chain = new Set(legs.flatMap(l => [l.foot, l.knee, l.thigh]))
  if (chain.size !== 6 || [...chain].some(j => !j.isBone)) return null
  const centre = legs[0].anchor.clone().lerp(legs[1].anchor, .5)
  const up = hips.position.clone().sub(centre)
  const reach = up.length()
  const side = perpendicular(legs[0].anchor.clone().sub(legs[1].anchor), up.normalize())
  const span = Math.min(side.length(), .18*reach)
  if (span < 1e-6) return null
  const forward = side.normalize().clone().cross(up)
  const spine = index.get('spine') || index.get('上半身')
  return (node, tick) => {
    for (const track of node.ik || []) {
      for (let j = names.get(track.tip); j; j = j.parent) if (chain.has(j)) return
    }
    // The analytic solve assumes similarity transforms and a standing
    // pose. Skip a sheared rig or a travelling clip before touching it.
    const scale = base.getWorldScale(new Vector3())
    if (scale.x <= 0 || Math.abs(scale.y-scale.x)+Math.abs(scale.z-scale.x) > 1e-5*scale.x) return
    const offset = hips.position.clone().sub(centre)
    if (offset.dot(up) < .5*reach || perpendicular(offset, up).length() > .35*reach) return
    const { load, dip } = balance(node.direction, tick)
    const tilt = new Quaternion().setFromAxisAngle(forward, .075*load)
    hips.position.addScaledVector(side, .86*span*load).addScaledVector(up, -.012*reach*dip)
    hips.quaternion.premultiply(tilt)
    if (spine?.parent === hips) {
      const basis = hips.quaternion
      spine.quaternion.premultiply(basis.clone().invert().multiply(tilt.invert()).multiply(basis))
    }
    const basis = orientation(base)
    const vertical = up.clone().applyQuaternion(basis)
    let drop = 0
    for (const leg of legs) {
      leg.target = base.localToWorld(leg.anchor.clone())
      leg.rotation = leg.facing.clone().premultiply(basis)
      const a = position(leg.thigh), b = position(leg.knee)
      leg.upper = a.distanceTo(b)
      leg.lower = b.distanceTo(position(leg.foot))
      const delta = a.sub(leg.target)
      const height = delta.dot(vertical)
      const radius = (leg.upper+leg.lower)*.9998
      const limit = Math.sqrt(Math.max(0, radius*radius-perpendicular(delta, vertical).lengthSq()))
      drop = Math.max(drop, height-limit)
    }
    if (drop) hips.position.copy(base.worldToLocal(position(hips).addScaledVector(vertical, -drop)))
    const front = forward.clone().applyQuaternion(basis)
    for (const leg of legs) plant(leg, front)
  }
}
