import { Quaternion, Vector3 } from 'three'

// These are joint naming conventions, never material-name overrides. Only
// connected bones with measured skin influence can enter an automatic binding.
function family(name) {
  const key = name.toLowerCase()
  if (/hair|bang|fringe|braid|ponytail|curl|wave|tress|髪|发束|头发|刘海|辫/.test(key)) return 'hair'
  if (/skirt|pleat|^hem|dress|cape|coat_tail|袖|裙|披风|スカート/.test(key)) return 'cloth'
  if (/ribbon|tassel|bowtail|scarf|丝带|流苏|围巾|リボン/.test(key)) return 'trim'
}

export const chainLabels = { hair:'发束', cloth:'衣摆', trim:'饰带' }
export function chainDefaults(kind, bones, height = 1.65) {
  const [radius, stiffness, damping, gravity, drag] = {
    hair:[.009, .27, .23, 1.5, .85],
    cloth:[.014, .38, .32, 2.5, .55],
    trim:[.005, .18, .20, 2, 1.1],
  }[kind]
  return { kind, bones, layer:0, radius:Math.min(.25, Math.max(.001, radius * height / 1.65)),
    stiffness, damping, gravity, drag }
}

export function motionDefaults(chains=[], colliders=[]) {
  return { version:2, mix:.7, iterations:5, selfCollision:true, chains, colliders }
}

export const jointKey = joint => joint.name.toLowerCase().replace(/[. _:\-]/g,'').replace(/^mixamorig/, '')
export function armPairs(bones) {
  const index=new Map(bones.map(b=>[jointKey(b),b]))
  const pairs=[]
  for (const [s,side] of [['left','左'],['right','右']]) {
    const upper=[s+'arm',s+'upperarm','upperarm'+s[0],side+'腕'].map(k=>index.get(k)).find(Boolean)
    const hand=[s+'hand','hand'+s[0],s+'wrist',side+'手首'].map(k=>index.get(k)).find(Boolean)
    if (upper?.parent && hand) pairs.push({upper,hand,side:s})
  }
  return pairs
}

function capsules(bones, height, chains) {
  const originals = new Map(bones.map(b=>[b.name,b]))
  const anchors=chains.filter(c=>c.kind==='cloth').map(c=>({
    point:originals.get(c.bones[0]).getWorldPosition(new Vector3()), radius:c.radius,
  }))
  const index = new Map(bones.map(b => [jointKey(b), b]))
  const out = []
  function add(from, to, ratio) {
    const a = from.map(k=>index.get(k)).find(Boolean)
    const b = to.map(k=>index.get(k)).find(Boolean)
    if (!a || !b) return
    const origin=a.getWorldPosition(new Vector3()), line=b.getWorldPosition(new Vector3()).sub(origin)
    let radius=height*ratio
    // The waist pins cannot move. Fit the default shell to the measured ring
    // of attachment points, leaving room for panel thickness at the seam.
    for (const anchor of anchors) {
      const to=anchor.point.clone().sub(origin)
      const t=Math.max(0,Math.min(1,to.dot(line)/(line.lengthSq()||1)))
      const clearance=to.addScaledVector(line,-t).length()-anchor.radius-height*.002
      radius=Math.min(radius,Math.max(height*ratio*.35,clearance))
    }
    out.push({ a:a.name, b:b.name, radius:Math.min(1,Math.max(.003,radius)) })
  }
  add(['head','頭','头'],['head','頭','头'],.059)
  add(['hips','pelvis','下半身'],['chest','spine2','上半身2','上半身'],.083)
  add(['chest','spine2','上半身2','上半身'],['neck','首'],.058)
  for (const [s,side] of [['left','左'],['right','右']]) {
    const arm=[s+'arm',s+'upperarm','upperarm'+s[0],side+'腕']
    add(['neck','首'],arm,.043)
    add(arm,[s+'forearm','lowerarm'+s[0],side+'ひじ'],.032)
    add([s+'upleg',s+'thigh','thigh'+s[0],side+'足'],[s+'leg',s+'shin','calf'+s[0],side+'ひざ'],.044)
  }
  return out
}

function uvCoverage(geometry) {
  const uv = geometry.getAttribute('uv')
  if (!uv) return 0
  const ids = geometry.index?.array
  const count = ids ? ids.length : uv.count
  let valid=0
  for (let i=0; i+2<count; i+=3) {
    const a=ids ? ids[i] : i, b=ids ? ids[i+1] : i+1, c=ids ? ids[i+2] : i+2
    const x=uv.getX(a), y=uv.getY(a)
    if (Math.abs((uv.getX(b)-x)*(uv.getY(c)-y)-(uv.getX(c)-x)*(uv.getY(b)-y)) > 1e-12) valid++
  }
  return valid
}

export function inspectRig(gltf, doc=gltf.parser.json) {
  const joints=[], weighted=new Set(), slots=new Map()
  gltf.scene.updateMatrixWorld(true)
  const point=new Vector3()
  let low=Infinity, high=-Infinity, loose=0
  gltf.scene.traverse(obj=>{
    if (obj.isBone && obj.name) {
      joints.push(obj)
      const y=obj.getWorldPosition(point).y
      low=Math.min(low,y)
      high=Math.max(high,y)
    }
    if (!obj.isMesh) return
    const link = gltf.parser.associations.get(obj)
    const slot=doc.meshes?.[link?.meshes]?.primitives?.[link?.primitives ?? 0]?.material
    const geometry=obj.geometry, {skinWeight,skinIndex}=geometry.attributes
    if (slot == null && !skinWeight) return
    const row=slots.get(slot) || {slot, name:doc.materials?.[slot]?.name || obj.name,
      vertices:0, triangles:0, validUV:0, hair:0, cloth:0, trim:0}
    slots.set(slot,row)
    row.vertices+=geometry.attributes.position.count
    row.triangles+=Math.floor((geometry.index?.count ?? geometry.attributes.position.count)/3)
    row.validUV+=uvCoverage(geometry)
    if (!skinIndex || !skinWeight || !obj.skeleton) return
    const kinds=obj.skeleton.bones.map(j=>family(j.name))
    for (let i=0;i<skinWeight.count;i++) {
      let sum=0
      for (let c=0;c<skinWeight.itemSize;c++) {
        const w=skinWeight.getComponent(i,c)
        if (!(w>1e-5)) continue
        const index=skinIndex.getComponent(i,c), joint=obj.skeleton.bones[index]
        if (!joint) continue
        sum+=w
        weighted.add(joint)
        if (kinds[index]) row[kinds[index]]+=w
      }
      if (sum<.01) loose++
    }
  })
  const height=high>low ? high-low : 1.65
  const relevant = b => weighted.has(b) && family(b.name)
  const chains=[], claimed=new Set(), skipped=[]
  for (const bone of joints) {
    const kind=relevant(bone)
    if (!kind || claimed.has(bone)) continue
    // Dynamic roots may only be parented to the authored skeleton.
    let ancestor=bone.parent
    while (ancestor && !claimed.has(ancestor)) ancestor=ancestor.parent
    if (ancestor) {
      skipped.push(bone.name)
      continue
    }
    let current=bone
    const names=[], path=[]
    while (current && names.length<16) {
      names.push(current.name)
      path.push(current)
      const children=current.children.filter(j=>j.isBone && relevant(j)===kind && j.position.lengthSq()>1e-10)
      if (children.length!==1) break
      current=children[0]
    }
    if (names.length<2 || chains.length>=64 || claimed.size+names.length>192) {
      skipped.push(bone.name)
      continue
    }
    for (const joint of path) claimed.add(joint)
    chains.push(chainDefaults(kind,names,height))
  }
  const surfaces=[]
  for (const row of slots.values()) {
    const kind=Object.keys(chainLabels).sort((a,b)=>row[b]-row[a])[0]
    if (!row[kind] || row.slot == null || !row.triangles) continue
    surfaces.push({slot:row.slot, name:row.name, kind,
      influence:Math.round(100*row[kind]/row.vertices), uv:row.validUV, triangles:row.triangles})
  }
  // Ignore constant export tracks and quaternion sign flips. Cubic tracks
  // interleave in/out tangents with the value at each key.
  const rotations=new Set([...claimed].map(j=>j.name+'.quaternion'))
  const first=new Quaternion(), keyframe=new Quaternion()
  const keyedClips=(gltf.animations || []).filter(clip=>clip.tracks.some(track=>{
    if (!rotations.has(track.name) || track.times.length<2) return false
    const stride=track.getValueSize(), start=stride===12 ? 4 : 0
    first.fromArray(track.values,start).normalize()
    for (let i=start+stride;i<track.values.length;i+=stride)
      if (first.angleTo(keyframe.fromArray(track.values,i).normalize())>.001) return true
    return false
  })).map(clip=>clip.name)
  return {arms:armPairs(joints).map(p=>p.hand.name),bones:joints.length, weighted:weighted.size, loose, height, skipped, surfaces, keyedClips,
    children:Object.fromEntries(joints.map(j=>[j.name,j.children.filter(c=>c.isBone && c.position.lengthSq()>1e-10).map(c=>c.name)])),
    binding:motionDefaults(chains,capsules(joints,height,chains))}
}
