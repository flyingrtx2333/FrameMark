import { Matrix4, Quaternion, Vector3 } from 'three'
import { at, rotation, fps } from './timeline.mjs'

// Simulate only explicitly bound strands. Solve in the model parent's
// coordinates so the editor camera and GLB baking produce the same result.
export function springSolver(root, names, settings) {
  const links = new Map()
  for (const rule of settings) {
    let joint = names.get(rule.bone)
    for (let i = 0; joint && i < rule.length; i++) {
      const child = joint.children.find((o) => o.isBone && o.position.lengthSq() > 1e-10)
      const tip = child?.position.clone() || new Vector3(0, 0.14, 0)
      links.set(joint, { joint, tip, rule })
      joint = child
    }
  }
  const chain = []
  root.traverse((o) => {
    if (links.has(o)) chain.push(links.get(o))
  })
  const history = []
  const model = new Matrix4(),
    point = new Vector3(),
    angle = new Quaternion(),
    scale = new Vector3()
  const parent = new Matrix4(),
    local = new Matrix4(),
    inverse = new Matrix4()
  const base = new Vector3(),
    target = new Vector3(),
    current = new Vector3(),
    delta = new Vector3(),
    tip = new Vector3()
  function solve(n, f) {
    const pose = at(n, f)
    model.compose(point.fromArray(pose.p), rotation(pose), scale.fromArray(pose.s))
    const saved = new Float64Array(chain.length * 4)
    for (const [i, link] of chain.entries()) {
      const { joint, rule } = link
      parent.identity()
      for (let o = joint.parent; o && o !== root.parent; o = o.parent) {
        o.updateMatrix()
        parent.premultiply(o.matrix)
      }
      parent.premultiply(model)
      joint.updateMatrix()
      local.multiplyMatrices(parent, joint.matrix)
      base.setFromMatrixPosition(local)
      target.copy(link.tip).applyMatrix4(local)
      const length = target.distanceTo(base)
      if (!link.tail) {
        link.tail = target.clone()
        link.last = target.clone()
      }
      delta.subVectors(link.tail, link.last).multiplyScalar(1 - rule.damping)
      current.copy(link.tail).add(delta).lerp(target, rule.stiffness)
      current.y -= rule.gravity / (fps * fps)
      current.x += (rule.wind * (0.55 + 0.45 * Math.sin(f * 0.16 + i * 0.8))) / (fps * fps)
      current.sub(base).normalize().multiplyScalar(length).add(base)
      link.last.copy(link.tail)
      link.tail.copy(current)
      inverse.copy(parent).invert()
      current.applyMatrix4(inverse).sub(joint.position).normalize()
      tip.copy(link.tip).multiply(joint.scale).applyQuaternion(joint.quaternion).normalize()
      joint.quaternion.premultiply(angle.setFromUnitVectors(tip, current))
      joint.quaternion.toArray(saved, i * 4)
    }
    history.push(saved)
  }
  return (n, frame, sample) => {
    while (history.length <= Math.ceil(frame)) {
      sample(n, history.length)
      solve(n, history.length)
    }
    sample(n, frame)
    for (const [i, { joint }] of chain.entries()) {
      const a = Math.floor(frame)
      joint.quaternion.fromArray(history[a], i * 4)
      if (frame !== a) joint.quaternion.slerp(angle.fromArray(history[a + 1], i * 4), frame - a)
    }
  }
}
