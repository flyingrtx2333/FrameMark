import { Quaternion, Vector3, Euler, AnimationMixer, LoopOnce } from 'three'
import { secondarySolver } from './secondary.mjs'
import { springSolver } from './dynamics.mjs'
import { articulate } from './articulation.mjs'
import { bindStance } from './stance.mjs'
import { at, rad, fps } from './timeline.mjs'

// Sample absolute time so seeking and scrubbing give the same pose as playback.
export function performer(gltf, library = new Map(), node, options) {
  const hands = articulate(gltf, node, options)
  const root = gltf.scene,
    names = new Map(),
    rest = [],
    mixer = new AnimationMixer(root)
  const v = new Vector3(),
    end = new Vector3(),
    goal = new Vector3(),
    delta = new Quaternion(),
    basis = new Quaternion()
  root.traverse((o) => {
    if (o.name) names.set(o.name, o)
    rest.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone(), o.morphTargetInfluences?.slice()])
  })
  const actions = new Map()
  function clipFor(c) {
    if (actions.has(c)) return actions.get(c)
    const source = c.asset ? library.get(c.asset) : gltf
    let clip = source?.animations.find((a) => a.name === c.clip)
    if (!clip) return
    if (c.asset || c.map) {
      clip = clip.clone()
      clip.tracks = clip.tracks.filter((t) => {
        const [name, channel] = t.name.split('.')
        const target = names.get(c.map?.[name] || name)
        if (!target) return false
        t.name = target.name + '.' + channel
        const from = source.scene.getObjectByName(name)
        if (from && channel === 'quaternion') {
          const q = new Quaternion()
          const correction = target.quaternion.clone().multiply(from.quaternion.clone().invert())
          for (let i = 0; i < t.values.length; i += 4)
            q.fromArray(t.values, i).premultiply(correction).toArray(t.values, i)
        } else if (from && channel === 'position') {
          const ratio = target.position.length() / (from.position.length() || 1)
          for (let i = 0; i < t.values.length; i += 3)
            v.fromArray(t.values, i).sub(from.position).multiplyScalar(ratio).add(target.position).toArray(t.values, i)
        }
        return true
      })
    }
    const a = mixer.clipAction(clip.clone())
    actions.set(c, a)
    return a
  }
  let stance
  function sample(n, frame) {
    mixer.stopAllAction()
    for (const [o, p, q, s, weights] of rest) {
      o.position.copy(p)
      o.quaternion.copy(q)
      o.scale.copy(s)
      if (weights) o.morphTargetInfluences.splice(0, weights.length, ...weights)
    }
    const plant = n.direction?.plant && n.direction.enabled !== false
    if (plant && stance === undefined) stance = bindStance(names)
    for (const c of n.actions || []) {
      const t = frame - (c.start || 0),
        left = (c.end ?? Infinity) - frame
      if (t < 0 || left < 0) continue
      const a = clipFor(c)
      if (!a) continue
      a.reset()
      if (!c.loop) {
        a.setLoop(LoopOnce, 1)
        a.clampWhenFinished = true
      }
      a.setEffectiveWeight(Math.min(1, c.fade ? t / c.fade : 1, c.out ? left / c.out : 1))
      // update(0) evaluates absolute poses without advancing the mixer, so
      // Three never wraps an action across loops when seeking or baking.
      const time = (t / fps) * (c.speed || 1) + (c.offset || 0)
      const duration = a.getClip().duration
      a.time =
        c.loop && duration > 0 ? ((time % duration) + duration) % duration : Math.min(duration, Math.max(0, time))
      a.play()
    }
    mixer.update(0)
    for (const [name, track] of Object.entries(n.bones || {})) {
      const o = names.get(name)
      if (o) o.quaternion.multiply(delta.setFromEuler(new Euler(...at(track, frame).r.map(rad))))
    }
    for (const [name, track] of Object.entries(n.faces || {})) {
      for (const [o] of rest)
        if (o.morphTargetDictionary?.[name] !== undefined)
          o.morphTargetInfluences[o.morphTargetDictionary[name]] = at(track, frame).value
    }
    if (plant) stance?.(n, frame)
    // Targets are in the model's local coordinates. Limit reach to the selected chain.
    for (const track of n.ik || []) {
      const tip = names.get(track.tip)
      if (!tip) continue
      goal.fromArray(at(track, frame).p)
      root.localToWorld(goal)
      if (track.gaze) {
        tip.lookAt(goal)
        continue
      }
      for (let pass = 0; pass < 10; pass++) {
        let joint = tip.parent
        for (let j = 0; j < (track.chain || 2) && joint && joint !== root; j++, joint = joint.parent) {
          joint.getWorldPosition(v)
          tip.getWorldPosition(end).sub(v)
          if (end.lengthSq() < 1e-8) continue
          joint.getWorldQuaternion(basis).invert()
          delta.setFromUnitVectors(
            end.normalize().applyQuaternion(basis),
            v.subVectors(goal, v).normalize().applyQuaternion(basis),
          )
          joint.quaternion.multiply(delta)
        }
      }
    }
  }
  const original = new Map(rest.map(([o, , q]) => [o, q]))
  let springs, solver, lastContext
  function authored(n, frame, performance) {
    if (n.springs?.length) {
      springs ??= springSolver(root, names, n.springs)
      springs(n, frame, sample)
    } else sample(n, frame)
    // The same optional additive take is sampled in the editor and in GLB.
    if (performance) {
      for (const [name, offset] of performance.offsets ?? []) names.get(name)?.position.add(offset)
      for (const [name, rotation] of performance.joints) names.get(name)?.quaternion.multiply(rotation)
      if (n.direction?.articulation) hands?.apply(performance.joints, n.direction)
      for (const [o] of rest) {
        if (!o.morphTargetInfluences) continue
        for (const [name, weight] of performance.faces) {
          const index = o.morphTargetDictionary?.[name]
          if (index != null) o.morphTargetInfluences[index] = Math.max(o.morphTargetInfluences[index], weight)
        }
      }
    }
  }
  function pose(n, frame, performance, context) {
    if (context && n.secondary?.mix && n.secondary.chains.length) {
      if (lastContext !== context) {
        // Reset to bind pose before measuring terminal segments on a re-sync.
        for (const [o,p,q,s] of rest) {
          o.position.copy(p)
          o.quaternion.copy(q)
          o.scale.copy(s)
        }
        solver = secondarySolver(root, names, n.secondary, context, n.id, authored)
        lastContext = context
      }
      solver.apply(n, frame, performance)
    } else authored(n, frame, performance)
    // Corrective shapes use the joint rotation after IK and secondary motion.
    for (const driver of n.drivers || []) {
      const joint = names.get(driver.bone)
      if (!joint) continue
      const t = Math.min(1, joint.quaternion.angleTo(original.get(joint)) / rad(driver.angle))
      const value = t * t * (3 - 2 * t) * driver.weight
      for (const [o] of rest) {
        const index = o.morphTargetDictionary?.[driver.shape]
        if (index != null) o.morphTargetInfluences[index] = Math.min(1, o.morphTargetInfluences[index] + value)
      }
    }
  }
  pose.writeHands = hands?.write
  pose.capture = frame => solver?.capture(frame)
  pose.motion = () => solver
  return pose
}
