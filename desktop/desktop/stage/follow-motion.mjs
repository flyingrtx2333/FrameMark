import { Vector3 } from 'three'
import { fps } from './timeline.mjs'

// The clip already supplies the large movements. Integrate the difference
// between simulated and keyed shaft vectors, in metres per simulation tick.
export function followMotion(links, mix) {
  const shaft=new Vector3(), jump=new Vector3(), air=new Vector3(), correction=new Vector3()
  for (const l of links) {
    l.lastShaft=new Vector3()
    l.residual=new Vector3()
    l.prediction=new Vector3()
    l.constrained=new Vector3()
  }

  function predict(l, wind, field, frame) {
    const {depth, rule, length, residual, prediction}=l
    const cloth=rule.kind==='cloth'
    shaft.subVectors(l.goal,l.origin)
    // Both endpoints of the preceding pose are available even after a
    // cache hit. A rigid translation of a parent isn't a local bend.
    residual.subVectors(l.previous,l.previousBase).sub(l.lastShaft)
    const flex=depth*depth*(3-2*depth)
    const exposure=(.14+.86*flex)*(cloth ? .62 : 1)
    const damping=Math.min(.98,.52+.89*rule.damping)
    const speed=Math.min(40,(8+22*rule.stiffness)*(1.4-.48*depth)*Math.sqrt(.42/Math.max(.18,l.span)))
    const decay=Math.exp(-speed*damping/fps)
    const spring=1+decay*decay-2*decay*Math.cos(speed*Math.sqrt(1-damping*damping)/fps)
    const time=frame/fps
    const ramp=Math.min(1,time/(.18+.24*depth))
    const phase=field ? 2*Math.PI*field.frequency*(time+field.phase-depth*l.span*.42) : 0
    const ripple=1+(field?.gust || 0)*.32*Math.sin(2*phase-5*l.goal.x+3*l.goal.z)
    air.copy(wind).multiplyScalar(Math.min(6,wind.length())*rule.drag*ripple)
    air.y-=rule.gravity
    // Saturate the equilibrium bend, never the incoming velocity. Clipping
    // a predicted position creates a visible stop at the crest of a gust.
    const reach=length*(.035+.17*flex)
    air.projectOnPlane(shaft).multiplyScalar(exposure*ramp*ramp*(3-2*ramp)/(speed*speed))
    air.multiplyScalar(spring*reach/Math.hypot(reach,air.length(),1e-12))
    // A passing wave reaches the free end later. Keep acceleration
    // transverse and let the parent carry the bulk of a uniform travel.
    jump.subVectors(shaft,l.lastShaft).lerp(l.travel,.34).clampLength(0,.28*length)
    air.addScaledVector(jump,-(1-decay*decay)*1.3*exposure)
    prediction.copy(residual).multiplyScalar(1-spring).addScaledVector(l.velocity,decay*decay)
    prediction.addScaledVector(air,mix).projectOnPlane(shaft)
    prediction.add(shaft).setLength(length)
    l.pos.copy(l.base).add(prediction)
  }

  function resolve(l) {
    // Only slew-limit the contact correction. Filtering the whole world
    // transform would delay a keyed turn and let the root slide on the scalp.
    shaft.subVectors(l.goal,l.origin)
    correction.subVectors(l.constrained,l.prediction)
    const limit=l.length*(.002+.006*l.depth)*mix
    correction.multiplyScalar(limit/Math.hypot(limit,correction.length(),1e-12))
    correction.add(l.prediction).sub(shaft).projectOnPlane(shaft)
    const span=l.length*mix*(.08+.24*l.depth)
    correction.clampLength(0,span).add(shaft).setLength(l.length)
    l.pos.copy(l.base).add(correction)
    l.velocity.copy(correction).sub(shaft).sub(l.residual).clampLength(0,.08*l.length)
  }
  return {predict,finish() {
    // Snapshot every projected shaft before changing any parent endpoint.
    for (const l of links) l.constrained.subVectors(l.pos,l.base)
    for (const l of links) resolve(l)
  }}
}
