import { Bone, Float32BufferAttribute, Matrix4, Quaternion, Skeleton, Uint16BufferAttribute, Vector3 } from 'three'
import { armBindings } from './gesture.mjs'

// Fit terminal segments once in bind space. Keep all original joint indices
// stable, including the indices used by the imported animation clips.
function fit(finger) {
  const { bone, points, thumb } = finger
  if (points.length < 12) return false
  const along = bone.position.clone().applyQuaternion(bone.quaternion.clone().invert()).normalize()
  points.sort((a,b) => b.dot(along)-a.dot(along))
  const count = Math.ceil(points.length*.1)
  const end = new Vector3()
  for (let i=0; i<count; i++) end.add(points[i])
  end.divideScalar(count)
  // The thumb root can be very close to the wrist. Its phalanx length
  // is bounded by the palm measured at the other knuckles.
  const palm = thumb ? finger.palm : bone.position.length()
  if (end.dot(along) < .18*palm || end.length() > 1.65*palm) return false
  finger.projection = end.clone().divideScalar(end.lengthSq())
  finger.cuts = thumb ? [.52] : [.43, .74]
  // A sculpt can already have curled fingertips. Put each hinge through
  // the measured cross-section, not the straight chord through empty air.
  finger.pivots = finger.cuts.map(cut => {
    const ring = points.filter(p => Math.abs(p.dot(finger.projection)-cut) < .095)
    if (ring.length < 6) return end.clone().multiplyScalar(cut)
    const centre = ring.reduce((v,p) => v.add(p),new Vector3()).divideScalar(ring.length)
    return centre.addScaledVector(end,cut-centre.dot(finger.projection))
  })
  const path = [new Vector3(),...finger.pivots,end]
  // Centre each blend on the plane bisecting the two phalanges. On a
  // hooked finger a straight root-to-tip projection pinches the inside
  // knuckle and can even leave the tip attached to the previous joint.
  finger.bands = []
  finger.extension = finger.pivots.map((pivot,i) => {
    const incoming = pivot.clone().sub(path[i]).normalize()
    const outgoing = path[i+2].clone().sub(pivot).normalize()
    const axis = incoming.clone().add(outgoing)
    if (axis.lengthSq() < .25) axis.copy(end)
    axis.normalize()
    const span = Math.min(pivot.distanceTo(path[i]),pivot.distanceTo(path[i+2]))
    const half = span*(.41+.12*(1-Math.max(0,incoming.dot(outgoing))))
    finger.bands.push({axis,centre:pivot.dot(axis),half:Math.max(half,1.e-8)})
    const align = incoming.clone().cross(outgoing).dot(finger.axis)
    // Strongly curled digits still need to extend. Fade out ambiguous
    // folds continuously as consecutive sections approach a right angle.
    const confidence = Math.min(1, (incoming.dot(outgoing)-.04)/.28, align/.12)
    if (thumb || confidence <= 0) return new Quaternion()
    return new Quaternion().slerp(new Quaternion().setFromUnitVectors(outgoing,incoming),confidence)
  })
  return true
}

function collect(mesh, lookup) {
  const { skinIndex, skinWeight, position } = mesh.geometry.attributes
  if (!skinIndex || !skinWeight || skinIndex.itemSize !== 4) return
  const data = new Map()
  for (let i=0; i<position.count; i++) for (let k=0; k<4; k++) {
    const id = skinIndex.getComponent(i,k)
    if (!lookup[id]) continue
    const weight = skinWeight.getComponent(i,k)
    if (!weight) continue
    if (!data.has(id)) data.set(id, mesh.skeleton.boneInverses[id].clone().multiply(mesh.bindMatrix))
    if (weight >= .4)
      lookup[id].points.push(new Vector3().fromBufferAttribute(position,i).applyMatrix4(data.get(id)))
  }
  return data.size ? {mesh,data} : null
}

// Limit each original influence to the neighbouring pair of joints.
function distribute(row, f, id, weight, point) {
  for (const [j,{axis,centre,half}] of f.bands.entries()) {
    const t = (point.dot(axis)-centre)/half
    if (t <= -1) break
    if (t < 1) {
      const u = (t+1)*.5, blend = u*u*(3-2*u)
      row.push([id,weight*(1-blend)], [f.ids[j],weight*blend])
      return
    }
    id = f.ids[j]
  }
  row.push([id,weight])
}

function split({mesh,data}, lookup, own) {
  const { skinIndex, skinWeight, position } = mesh.geometry.attributes
  const indices = new Uint16Array(position.count*4), weights = new Float32Array(indices.length)
  const p = new Vector3()
  for (let i=0; i<position.count; i++) {
    const row = []
    for (let k=0; k<4; k++) {
      const id = skinIndex.getComponent(i,k)
      const weight = skinWeight.getComponent(i,k)
      if (!weight) continue
      const f = lookup[id]
      if (!f?.cuts) { row.push([id,weight]); continue }
      p.fromBufferAttribute(position,i).applyMatrix4(data.get(id))
      distribute(row,f,id,weight,p)
    }
    if (row.length > 4) {
      row.sort((a,b) => b[1]-a[1])
      row.length = 4
    }
    const sum = row.reduce((s,r) => s+r[1],0)
    for (const [k,[id,w]] of row.entries()) {
      indices[i*4+k] = id
      weights[i*4+k] = w/sum
    }
  }
  if (own) {
    mesh.geometry = mesh.geometry.clone()
    own.push(mesh.geometry)
  }
  mesh.geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices,4))
  mesh.geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights,4))
  return {indices,weights,count:position.count}
}

export function articulate(gltf, n, {doc,own} = {}) {
  if (!n?.direction?.articulation || !n.direction.gesture || n.direction.enabled === false) return
  const { scene, parser } = gltf
  const candidates = new Map()
  for (const {hand,fingers} of armBindings(scene)) {
    if (!fingers.length) continue
    const sizes = fingers.slice(0,4).map(([joint]) => hand.getObjectByName(joint.name).position.length())
    sizes.sort((a,b) => a-b)
    const palm = (sizes[1]+sizes[2])*.5
    for (const [i,chain] of fingers.entries()) {
      const bone = hand.children.find(b => b.name === chain[0].name)
      if (bone && !bone.children.some(b => b.isBone)) candidates.set(bone,{bone,palm,thumb:i===4,axis:chain[0].axis,points:[]})
    }
  }
  if (!candidates.size) return
  const meshes = []
  scene.traverse(m => {
    if (m.isSkinnedMesh && m.skeleton.bones.some(b => candidates.has(b))) meshes.push(m)
  })
  if (!meshes.length) return
  const source = meshes[0].skeleton
  if (source.bones.length+candidates.size*2 > 65536) return
  // SkeletonUtils gives each cloned mesh its own skeleton object.
  if (meshes.some(m => m.skeleton.bones.length !== source.bones.length ||
    m.skeleton.bones.some((b,i) => b !== source.bones[i] ||
      !m.skeleton.boneInverses[i].equals(source.boneInverses[i])))) return
  const lookup = source.bones.map(b => candidates.get(b))
  const parts = meshes.map(m => collect(m,lookup)).filter(Boolean)
  const fingers = lookup.filter(f => f && fit(f))
  if (!fingers.length) return
  const bones = source.bones.slice(), inverses = source.boneInverses.slice()
  const ref = obj => parser.associations.get(obj)
  let skin
  if (doc) {
    const node = m => ref(m)?.nodes ?? ref(m.parent)?.nodes
    skin = doc.skins[doc.nodes[node(meshes[0])]?.skin]
    if (!skin || skin.joints.length !== bones.length || meshes.some(m => doc.skins[doc.nodes[node(m)]?.skin] !== skin)) return
    for (const {mesh} of parts) {
      const idx = ref(mesh)?.meshes
      if (idx == null || doc.nodes.filter(n => n.mesh === idx).length !== 1) return
      if (!doc.meshes[idx].primitives[ref(mesh).primitives]) return
    }
  }
  for (const f of fingers) {
    let parent = f.bone, last = new Vector3()
    f.ids = []
    for (const pivot of f.pivots) {
      const bone = new Bone()
      bone.name = f.bone.name+'_FMJoint'+bones.length
      bone.position.copy(pivot).sub(last)
      parent.add(bone)
      const shift = pivot.clone().negate()
      inverses.push(new Matrix4().makeTranslation(shift).multiply(inverses[source.bones.indexOf(f.bone)]))
      f.ids.push(bones.push(bone)-1)
      if (doc) {
        const nodes = doc.nodes.push({name:bone.name,translation:bone.position.toArray()})-1
        const parentNode = doc.nodes[ref(parent).nodes]
        parentNode.children ??= []
        parentNode.children.push(nodes)
        parser.associations.set(bone,{nodes})
        skin.joints.push(nodes)
      }
      parent = bone
      last = pivot
    }
  }
  const updates = parts.map(part => ({mesh:part.mesh,...split(part,lookup,doc ? null : own ?? [])}))
  const skeleton = new Skeleton(bones,inverses)
  for (const m of meshes) m.skeleton = skeleton
  const identity = new Quaternion(), delta = new Quaternion()
  return {
    apply(joints,d) {
      const amount = d.articulation, release = .84*amount*d.gesture*(d.amount ?? .85)
      for (const f of fingers) {
        const q = joints.get(f.bone.name)
        if (!q) continue
        // Subtract only the procedural root rotation, preserving the clip.
        f.bone.quaternion.multiply(delta.identity().slerp(q,.36*amount).invert())
        for (const [i,id] of f.ids.entries()) {
          const rotation = bones[id].quaternion
          rotation.slerpQuaternions(identity,q,amount*(f.thumb ? .75 : i ? .48 : .89))
          rotation.multiply(delta.identity().slerp(f.extension[i],release))
        }
      }
    },
    write(append) {
      const matrices = new Float32Array(bones.length*16)
      inverses.forEach((m,i) => m.toArray(matrices,16*i))
      skin.inverseBindMatrices = append(matrices,'MAT4',bones.length)
      for (const {mesh,indices,weights,count} of updates) {
        const {meshes,primitives} = ref(mesh)
        const attrs = doc.meshes[meshes].primitives[primitives].attributes
        attrs.JOINTS_0 = append(indices,'VEC4',count,{componentType:5123})
        attrs.WEIGHTS_0 = append(weights,'VEC4',count)
      }
    },
  }
}
