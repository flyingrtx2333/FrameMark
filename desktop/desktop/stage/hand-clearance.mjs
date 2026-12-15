import { Vector3, Quaternion } from 'three'
import { armPairs } from './rig-report.mjs'

// An outward depth map of the evaluated garment catches fingers that cross
// a broad triangle without touching any of its three vertices. Y runs down
// from the shoulder. Geometry follows the actor, never the shot camera.
const width=96, height=160
const point=new Vector3(), rotation=new Quaternion(), basis=new Quaternion()

function raster(data,indices,map) {
  for (let i=0;i<indices.length;i+=3) {
    const a=3*indices[i],b=3*indices[i+1],c=3*indices[i+2]
    const u=data[a+1], v=data[a+2]
    const bx=data[b+1], by=data[b+2], cx=data[c+1], cy=data[c+2]
    const left=Math.max(0,Math.ceil(Math.min(u,bx,cx))), right=Math.min(width-1,Math.max(u,bx,cx))
    if (left>right) continue
    const top=Math.max(0,Math.ceil(Math.min(v,by,cy))), bottom=Math.min(height-1,Math.max(v,by,cy))
    if (top>bottom) continue
    const du=bx-u,dv=by-v,eu=cx-u,ev=cy-v,det=du*ev-dv*eu
    if (Math.abs(det)<1e-8) continue
    for (let y=top;y<=bottom;y++) for (let x=left;x<=right;x++) {
      const s=((x-u)*ev-(y-v)*eu)/det, t=((y-v)*du-(x-u)*dv)/det
      if (s<0 || t<0 || s+t>1) continue
      const at=y*width+x
      map[at]=Math.max(map[at],(1-s-t)*data[a]+s*data[b]+t*data[c])
    }
  }
}

function samples(mesh, bones, garment) {
  const {geometry,skeleton}=mesh
  const {position,skinIndex,skinWeight}=geometry.attributes
  const matches=skeleton?.bones.map(b=>bones.has(b))
  const vertices=[]
  const mask=new Uint8Array(position.count)
  for (let i=0;i<position.count;i++) {
    let w=0
    if (matches && skinIndex && skinWeight) for (let k=0;k<skinWeight.itemSize;k++) {
      if (matches[skinIndex.getComponent(i,k)]) w+=skinWeight.getComponent(i,k)
    }
    if (garment ? w<.25 : w>.5) {
      mask[i]=1
      vertices.push(i)
    }
  }
  if (!vertices.length) return
  if (!garment) return {mesh,vertices}
  const indices=[], ids=geometry.index?.array, count=ids?.length ?? position.count
  for (let i=0;i+2<count;i+=3) {
    const a=ids ? ids[i] : i,b=ids ? ids[i+1] : i+1,c=ids ? ids[i+2] : i+2
    if (mask[a] && mask[b] && mask[c]) indices.push(a,b,c)
  }
  return {mesh,vertices,indices,data:new Float32Array(3*position.count)}
}

function armSolver(upper,hand,skin,cloth,limit) {
  const arm=new Set(), palm=new Set()
  upper.traverse(b=>arm.add(b))
  hand.traverse(b=>palm.add(b))
  const panels=cloth.map(obj=>samples(obj,arm,true)).filter(Boolean)
  const fingers=skin.map(obj=>samples(obj,palm,false)).filter(Boolean)
  if (!panels.length || !fingers.length) return
  const map=new Float32Array(width*height)
  const points=new Float32Array(3*fingers.reduce((sum,s)=>sum+s.vertices.length,0))
  const pivot=new Vector3(), out=new Vector3(), axis=new Vector3(), wrist=new Vector3()
  return (gap,planned)=>{
    pivot.setFromMatrixPosition(upper.matrixWorld)
    wrist.setFromMatrixPosition(hand.matrixWorld).sub(pivot)
    out.setFromMatrixPosition(upper.parent.matrixWorld).sub(pivot).negate()
    out.y=0
    out.normalize()
    const length=wrist.length()
    // Protect gestures across the torso and raised arms. This pass targets
    // relaxed hands alongside a skirt, loose coat, or similar silhouette.
    if (out.lengthSq()<.5 || length<1e-6 || wrist.dot(out)<0 || -wrist.y<.56*length) return 0
    axis.set(-out.z,0,out.x)
    function apply(angle) {
      if (angle>0) {
        upper.parent.getWorldQuaternion(basis).invert()
        axis.applyQuaternion(basis)
        upper.quaternion.premultiply(rotation.setFromAxisAngle(axis,angle)).normalize()
      }
      return angle
    }
    if (planned!=null) return apply(Math.min(limit,planned*Math.PI/180))
    const step=length/144, z0=wrist.dot(axis), y0=.38*length
    map.fill(-Infinity)
    for (const {mesh,vertices,indices,data} of panels) {
      for (const i of vertices) {
        mesh.getVertexPosition(i,point).applyMatrix4(mesh.matrixWorld).sub(pivot)
        data[3*i]=point.dot(out)
        data[3*i+1]=(point.dot(axis)-z0)/step+width/2
        data[3*i+2]=(-point.y-y0)/step
      }
      raster(data,indices,map)
    }
    let p=0
    for (const {mesh,vertices} of fingers) for (const i of vertices) {
      mesh.getVertexPosition(i,point).applyMatrix4(mesh.matrixWorld).sub(pivot)
      points[p++]=point.dot(out)
      points[p++]=-point.y
      points[p++]=(point.dot(axis)-z0)/step+width/2
    }
    // Use the smallest bounded shoulder rotation that clears the palm and
    // fingers together. Recheck at the new height after every rotation.
    let angle=0
    for (let pass=0;pass<6;pass++) {
      const sin=Math.sin(angle), cos=Math.cos(angle)
      let advance=0
      for (let j=0;j<p;j+=3) {
        const x=points[j]*cos+points[j+1]*sin, y=points[j+1]*cos-points[j]*sin
        const u=Math.floor(points[j+2]),v=Math.floor((y-y0)/step)
        if (u<0 || v<0 || u>=width-1 || v>=height-1) continue
        const k=v*width+u
        const envelope=Math.max(map[k],map[k+1],map[k+width],map[k+width+1])
        advance=Math.max(advance,(envelope+gap+step-x)/y)
      }
      if (advance<.0001) break
      angle=Math.min(limit,angle+advance)
      if (angle===limit) break
    }
    return apply(angle)
  }
}

export function handClearance(gltf, doc, node) {
  const config=node.surfacePhysics
  if (!config?.handLimit) return
  const skin=[],cloth=[],bones=[]
  gltf.scene.traverse(o=>{
    if (o.isBone) bones.push(o)
    if (!o.isMesh) return
    const ref=gltf.parser.associations.get(o)
    const slot=doc.meshes?.[ref?.meshes]?.primitives?.[ref?.primitives ?? 0]?.material
    if (config.skin.includes(slot)) skin.push(o)
    if (config.cloth.includes(slot)) cloth.push(o)
  })
  const pairs=armPairs(bones).filter(({upper,hand})=>{
    const subtree=new Set()
    upper.traverse(b=>subtree.add(b.name))
    return subtree.has(hand.name)
  })
  if (!pairs.length) throw Error('手部避让未识别到上臂与手骨')
  const free=pairs.filter(({upper})=>!node.ik?.some(track=>upper.getObjectByName(track.tip)))
  if (!free.length) return
  const arms=free.map(({upper,hand})=>armSolver(upper,hand,skin,cloth,config.handLimit*Math.PI/180)).filter(Boolean)
  if (!arms.length) throw Error('手部避让需要选择手部蒙皮与衣料槽')
  return (scale,planned)=>{
    gltf.scene.updateMatrixWorld(true)
    const gap=config.gap*.001/Math.max(1e-6,scale)
    return arms.map((solve,i)=>solve(gap,planned?.[i])*180/Math.PI)
  }
}

// A centred average alone could take the palm through the dress. Dilate
// the required angle first, so every term is at least the current clearance.
export function handEnvelope(sample,step) {
  const radius=Math.max(1,Math.round(2.5/step))
  const cache=new Map()
  return frame=>{
    const rows=[]
    for (let i=frame-2*radius;i<=frame+2*radius;i++) {
      if (!cache.has(i)) cache.set(i,sample(i))
      rows.push(cache.get(i))
    }
    cache.delete(frame-2*radius)
    return rows[0].map((_,arm)=>{
      let sum=0
      for (let i=0;i<=2*radius;i++) {
        let maximum=0
        for (let j=0;j<=2*radius;j++) maximum=Math.max(maximum,rows[i+j][arm])
        sum+=maximum*(radius+1-Math.abs(i-radius))
      }
      return sum/(radius+1)**2
    })
  }
}
