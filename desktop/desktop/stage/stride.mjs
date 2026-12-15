// Offline retargeting helpers. All positions use metres and Y up. Bake results to ordinary stage keys.
import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three'
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js'

const up = new Vector3(0, 1, 0)

export function strideCapture(text, { heading, scale, joints }) {
  const { skeleton, clip } = new BVHLoader().parse(text)
  const root = skeleton.bones[0]
  const entries = Object.entries(joints).map(([key, name]) => [key, skeleton.getBoneByName(name)])
  if (!root || entries.some(([, bone]) => !bone)) throw Error('缺少动捕骨骼')
  if (!(scale > 0) || !Number.isFinite(heading)) throw Error('动捕比例或朝向无效')
  const mixer = new AnimationMixer(root)
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()
  return seconds => {
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > clip.duration + 1e-4) throw Error('采样超出动作范围')
    action.paused = false
    mixer.setTime(Math.min(seconds, clip.duration))
    root.updateMatrixWorld()
    const sample = {}
    for (const [key, bone] of entries)
      sample[key] = bone.getWorldPosition(new Vector3()).multiplyScalar(scale).applyAxisAngle(up, -heading)
    return sample
  }
}

// Blend into a world-space contact, independent of camera, stride length and turning speed.
export function plantedFoot(position, rotation, swing, anchor, weight) {
  const local = anchor.clone().sub(position).applyQuaternion(rotation.clone().invert())
  return swing.clone().lerp(local, Math.min(1, Math.max(0, weight)))
}

// Joint deltas in rest-model axes. Convert each delta to its own bind basis before writing keys.
export function solveStride(hip, knee, ankle, target, pole, footRotation) {
  const thigh = knee.clone().sub(hip), shin = ankle.clone().sub(knee)
  const a = thigh.length(), b = shin.length()
  const axis = target.clone().sub(hip)
  if (Math.min(a, b, axis.length()) < 1e-6) throw Error('腿部骨骼长度或目标无效')
  const d = Math.min(a + b - 1e-6, Math.max(Math.abs(a - b) + 1e-6, axis.length()))
  axis.normalize()
  const front = pole.clone().addScaledVector(axis, -pole.dot(axis))
  if (front.lengthSq() < 1e-10) throw Error('膝盖朝向与腿轴平行')
  const along = (a * a + d * d - b * b) / (2 * d)
  const upper = axis.clone().multiplyScalar(along)
    .addScaledVector(front.normalize(), Math.sqrt(Math.max(0, a * a - along * along)))
  const lower = axis.clone().multiplyScalar(d).sub(upper)
  const hipQ = new Quaternion().setFromUnitVectors(thigh.normalize(), upper.normalize())
  const shinQ = new Quaternion().setFromUnitVectors(shin.normalize(), lower.normalize())
  return {
    hip: hipQ,
    knee: hipQ.clone().invert().multiply(shinQ),
    ankle: shinQ.clone().invert().multiply(footRotation),
    error: Math.abs(target.distanceTo(hip) - d)
  }
}

// Filter the swing, keeping the handle exactly on the animated grip, even during a stop.
export function carriedProp(grips, rotations, handle, fps, { frequency = 2.5, damping = 0.8 } = {}) {
  if (grips.length !== rotations.length || !(fps > 0 && damping >= 0 && frequency > 0))
    throw Error('提物轨道或参数无效')
  const q = rotations[0]?.clone(), velocity = new Vector3()
  const w = 2 * Math.PI * frequency, steps = Math.ceil(w * (1 + damping) * 4 / fps)
  const dt = 1 / (steps * fps)
  return grips.map((grip, i) => {
    for (let j = 0; j < steps; j++) {
      const delta = rotations[i].clone().multiply(q.clone().invert())
      const axis = new Vector3(delta.x, delta.y, delta.z)
      const angle = 2 * Math.atan2(axis.length(), Math.abs(delta.w)) * (delta.w < 0 ? -1 : 1)
      velocity.multiplyScalar(1 - 2 * damping * w * dt).addScaledVector(axis.normalize(), angle * w * w * dt)
      q.premultiply(new Quaternion().setFromAxisAngle(velocity.clone().normalize(), velocity.length() * dt)).normalize()
    }
    return { p: grip.clone().sub(handle.clone().applyQuaternion(q)), q: q.clone() }
  })
}
