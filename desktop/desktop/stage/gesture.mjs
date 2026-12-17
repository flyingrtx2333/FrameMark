import { Quaternion, Vector3 } from 'three'
import { armAvailable } from './direction-schema.mjs'
import { armPairs } from './rig-report.mjs'
import { rad } from './timeline.mjs'

const position = b => b.getWorldPosition(new Vector3())
const orientation = b => b.getWorldQuaternion(new Quaternion())
const clamp = value => Math.max(0, Math.min(1, value))
const axisTurn = (axis, angle) => new Quaternion().setFromAxisAngle(axis, angle)

// A thumb base sits closer to the wrist than the four knuckles. Measure the
// palm plane and convert each hinge to its own bind axes (including roll).
function digits(hand, side) {
  const roots = hand.children.filter(b => b.isBone && b.position.lengthSq() > 1e-10)
  if (roots.length !== 5) return []
  const [thumb, ...fingers] = roots.sort((a,b) => a.position.lengthSq()-b.position.lengthSq())
  fingers.sort((a,b) => a.position.distanceToSquared(thumb.position)-b.position.distanceToSquared(thumb.position))
  const across = fingers[3].position.clone().sub(fingers[0].position)
  const along = fingers[1].position.clone().lerp(fingers[2].position, .5)
  if (thumb.position.length() > .91*along.length() || across.length() < .12*along.length()) return []
  const inward = across.normalize().cross(along.normalize()).multiplyScalar(side)
  if (inward.lengthSq() < .35) return []
  const hinge = along.clone().cross(inward.normalize()).normalize()
  const opposition = thumb.position.clone().cross(along.addScaledVector(inward,.35)).normalize()
  return [...fingers, thumb].map((base, index) => {
    const joints = []
    let bone = base
    const axis = index === 4 ? opposition.clone() : hinge.clone()
    while (bone && joints.length < 3) {
      axis.applyQuaternion(bone.quaternion.clone().invert())
      joints.push({ name:bone.name, axis:axis.clone() })
      const children = bone.children.filter(b => b.isBone)
      bone = children.length === 1 ? children[0] : null
    }
    return joints
  })
}

export function armBindings(scene) {
  const bones = []
  scene.traverse(o => { if (o.isBone) bones.push(o) })
  return armPairs(bones).flatMap(({upper, hand, side}) => {
    const elbow = hand.parent
    if (!elbow?.isBone || elbow.parent !== upper) return []
    const chain = []
    upper.traverse(b => { if (b.name) chain.push(b.name) })
    const sign = side === 'left' ? 1 : -1
    return [{upper, elbow, hand, side, chain, sign, fingers:digits(hand,sign)}]
  })
}

export function gestureControls(scene) {
  return armBindings(scene).map(({side,chain,fingers})=>({side,chain,curl:!!fingers.length}))
}

// Shoulder-relative samples prevent torso turns from driving wrist drag.
export function gestureProbe(scene) {
  const arms = armBindings(scene).map(arm => {
    const basis = orientation(arm.upper.parent).invert()
    const rest = position(arm.elbow).sub(position(arm.upper)).applyQuaternion(basis).normalize()
    const span = arm.elbow.position.length()+arm.hand.position.length()
    return {...arm, rest, span, down:new Vector3(0,-1,0).applyQuaternion(basis), front:new Vector3(0,0,1).applyQuaternion(basis)}
  })
  return n => arms.flatMap(({upper,elbow,hand,chain,sign,fingers,down,front,rest,span}) => {
    if (!armAvailable(n, chain)) return []
    const basis = orientation(upper.parent).invert()
    const arm = position(elbow).sub(position(upper)).applyQuaternion(basis).normalize()
    const fore = position(hand).sub(position(elbow)).applyQuaternion(basis).normalize()
    const joint = b => ({name:b.name, local:orientation(b).invert().multiply(basis.clone().invert())})
    return [{arm, fore, down, front, rest, span, sign, fingers, upper:joint(upper), elbow:joint(elbow), hand:joint(hand)}]
  })
}

function curl(d, field, tick) {
  let value = d[field] ?? .32, previous = value
  for (const cue of d.cues || []) {
    if (cue.f >= tick) break
    if (cue[field] == null) continue
    const t = clamp((tick-cue.f)/12)
    value += (cue[field]-previous)*t*t*(3-2*t)
    previous = cue[field]
  }
  return value
}

function add(joints, joint, axis, angle) {
  if (axis.lengthSq() < 1e-8 || Math.abs(angle) < 1e-8) return
  const q = axisTurn(axis.clone().normalize().applyQuaternion(joint.local), angle)
  if (joints.has(joint.name)) joints.get(joint.name).multiply(q)
  else joints.set(joint.name,q)
}

export function gesture(d, tick, current, past, joints, offsets = new Map()) {
  const strength = d.gesture*(d.amount ?? .85)
  for (const {arm,fore,upper,elbow,hand,sign,fingers,down,front,rest,span} of current) {
    if (d.articulation) {
      // Shoulder girdle translates in chest space. Leave the bind stance
      // untouched and avoid a sudden shrug at the onset of arm elevation.
      const raised = clamp((rest.dot(down)-arm.dot(down))/.72)
      const reach = arm.dot(front)-rest.dot(front)
      const lift = raised*raised*(3-2*raised)
      const move = down.clone().multiplyScalar(-.052*lift)
      move.addScaledVector(front,.029*reach)
      offsets.set(upper.name, move.multiplyScalar(span*strength*d.articulation))
    }
    const prior = past?.find(p => p.hand.name === hand.name)?.fore ?? fore
    const elevation = clamp((.96-fore.dot(down))/.67)
    const drag = fore.clone().cross(prior)
    const travel = Math.sqrt(drag.lengthSq())
    const speed = travel*travel/(travel*travel+.012)
    const smooth = clamp((prior.dot(fore)-.65)/.31)
    const bend = fore.angleTo(arm)
    const hinge = arm.clone().cross(front).multiplyScalar(d.reverse ? -1 : 1)
    // Fold the elbow towards the front and share the opposite swing with
    // the upper arm. Fade the correction for already flexed or raised arms.
    const free = clamp((rad(72)-bend)/rad(50))*clamp((arm.dot(down)+.1)/.55)
    const flex = strength*free*rad(10+11*elevation+14*speed*smooth)*clamp(hinge.length()*3)
    add(joints,upper,hinge,-.42*flex)
    add(joints,elbow,hinge,flex)
    add(joints,elbow,drag,.33*strength*travel*smooth)
    add(joints,hand,drag,.78*strength*travel*smooth)
    const sag = fore.clone().cross(down)
    add(joints,hand,sag,strength*rad(3+11*elevation)*free*clamp(3*sag.length()))
    // Divide palm roll across forearm and wrist to keep the cuff continuous.
    const roll = sign*strength*free*rad(34*elevation)
    add(joints,elbow,fore,roll*.64)
    add(joints,hand,fore,roll*.36)
    for (const [i, chain] of fingers.entries()) {
      const amount = curl(d,sign>0?'leftCurl':'rightCurl',tick-[0,.6,1.2,1.9,.8][i])
      const angle = rad([38,47,54,62,20][i])*amount*strength
      for (const [k, finger] of chain.entries())
        joints.set(finger.name,axisTurn(finger.axis,angle*[1,.82,.46][k]))
    }
  }
}
