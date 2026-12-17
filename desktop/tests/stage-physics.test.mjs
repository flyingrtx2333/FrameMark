import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handClearance, handEnvelope } from '../desktop/stage/hand-clearance.mjs'
import { Bone, BufferGeometry, Float32BufferAttribute, Group, Line3, Mesh, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from 'three'
import { gestureProbe, gesture } from '../desktop/stage/gesture.mjs'
import { validDirection } from '../desktop/stage/direction-schema.mjs'
import { performer } from '../desktop/stage/pose.mjs'
import { motionContext } from '../desktop/stage/secondary.mjs'
import { chainDefaults, motionDefaults } from '../desktop/stage/rig-report.mjs'
import { validPhysics } from '../desktop/stage/physics-schema.mjs'
import { motionCache } from '../desktop/stage/motion-cache.mjs'
import { object3d } from '../desktop/stage/timeline.mjs'

function fixture() {
  const scene=new Group()
  const joint=(parent,name,x,y)=>{
    const b=new Bone()
    b.name=name
    b.position.set(x,y,0)
    parent.add(b)
    return b
  }
  const root=joint(scene,'HairRoot',0,1)
  const tip=joint(root,'HairTip',0,-.3)
  const body=joint(scene,'Shoulder',.025,.85)
  const n=object3d('model','actor')
  n.asset='actor'
  n.secondary=motionDefaults([chainDefaults('hair',[root.name,tip.name])])
  const shot={nodes:[n],windField:{velocity:[4,0,0],gust:.4,frequency:.7,phase:0}}
  return {n, shot, root, tip, body, pose:performer({scene,animations:[]})}
}

test('capsule deflects mid-strand, absolute seeks are stable, mix zero restores the authored chain',()=>{
  const {n,shot,root,tip,body,pose}=fixture()
  n.secondary.colliders=[{a:body.name,b:body.name,radius:.04}]
  const context=motionContext(shot)
  pose(n,0,null,context)
  const shaft=new Line3(root.position,tip.getWorldPosition(new Vector3()))
  const contact=shaft.closestPointToPoint(body.position,true,new Vector3())
  assert.ok(contact.distanceTo(body.position)>.048)
  pose(n,18.75,null,context)
  const q=root.quaternion.clone()
  pose(n,3,null,context)
  pose(n,18.75,null,context)
  assert.deepEqual(root.quaternion.toArray(),q.toArray())
  n.secondary.mix=0
  pose(n,18.75,null,context)
  assert.equal(root.quaternion.w,1)
})

test('cut carries wind displacement and velocity to a repositioned rig, rejects malformed or ambiguous bindings',()=>{
  const {n,shot,pose,root}=fixture()
  pose(n,20,null,motionContext(shot))
  const q=root.quaternion.clone()
  assert.ok(Math.abs(q.z)>.001)
  n.secondary.entry=pose.capture(20)
  n.p=[4,0,-3]
  assert.ok(validPhysics(shot))
  pose(n,0,null,motionContext(shot))
  assert.ok(root.quaternion.angleTo(q)<1e-5)
  n.springs=[{bone:'HairRoot'}]
  assert.equal(validPhysics(shot),false)
  delete n.springs
  n.secondary.entry.state.pop()
  assert.equal(validPhysics(shot),false)
})

test('an abrupt stop produces a damped return and mix changes amplitude without erasing the tail',()=>{
  function afterStop(mix,version) {
    const {n,shot,pose}=fixture()
    delete shot.windField
    n.keys=[{f:0,p:[0,0,0],ease:'linear'},{f:6,p:[.12,0,0]}]
    Object.assign(n.secondary,{mix,version})
    n.secondary.chains[0].gravity=0
    pose(n,66,null,motionContext(shot))
    return Array.from({length:61},(_,i)=>pose.capture(6+i).state[6])
  }
  const full=afterStop(1,2), half=afterStop(.5,2), classic=afterStop(.5,1)
  assert.ok(full[0]<-.01 && Math.max(...full)>.005)
  assert.ok(Math.abs(full.at(-1))<.001)
  assert.ok(Math.abs(half[0])>Math.abs(classic[0])*2)
  assert.ok(Math.abs(full[0]/half[0]-2)<.15)
  assert.ok(Math.abs(full.indexOf(Math.max(...full))-half.indexOf(Math.max(...half)))<=1)
})

test('keyed motion keeps the first pose and resumes the same relative bend from cache',()=>{
  const {n,shot,root,tip,pose}=fixture()
  n.secondary.version=3
  n.bones={HairRoot:{r:[0,0,0],keys:[{f:0,r:[0,0,10]},{f:14,r:[0,0,-15]}]}}
  assert.ok(validPhysics(shot))
  pose(n,0)
  const initial=root.quaternion.clone()
  const context=motionContext(shot)
  pose(n,0,null,context)
  assert.ok(root.quaternion.angleTo(initial)<1e-6)
  pose(n,18.75,null,context)
  const end=tip.quaternion.clone(), history=pose.motion().history
  const prefix=Float32Array.from(history.slice(0,8).flatMap(row=>Array.from(row)))
  pose(n,18.75,null,{...motionContext(shot),cache:new Map([[n.id,prefix]])})
  assert.equal(pose.motion().reused,8)
  assert.deepEqual(pose.motion().history,history)
  pose(n,18.75)
  assert.ok(tip.quaternion.angleTo(end)>.001)
})

test('arm clearance starts before contact, preserves the peak and agrees on a partial bake',()=>{
  const plan=()=>handEnvelope(i=>[i===6 ? 5 : 0,0],1.25)
  const sample=plan()
  const angles=Array.from({length:13},(_,i)=>sample(i))
  assert.deepEqual(angles[6],[5,0])
  assert.ok(angles[4][0]>0 && angles[4][0]<5)
  assert.deepEqual(angles[4],angles[8])
  assert.deepEqual(plan()(8),angles[8])
  assert.deepEqual(angles[12],[0,0])
})

test('inter-layer friction reduces lateral cloth slip during contact',()=>{
  function separation(friction) {
    const scene=new Group(), n=object3d('model','actor')
    const panels=[0,1].map(layer=>{
      const top=new Bone(), hem=new Bone()
      top.name='Top'+layer
      hem.name='Hem'+layer
      top.position.z=.045*layer
      hem.position.y=-.3
      scene.add(top)
      top.add(hem)
      return {...chainDefaults('cloth',[top.name,hem.name]),layer,friction,radius:.02,gravity:0}
    })
    n.secondary={...motionDefaults(panels),mix:.25}
    n.bones={Top1:{r:[0,0,0],keys:[{f:0,r:[0,0,0]},{f:1,r:[6,0,4]}]}}
    const pose=performer({scene,animations:[]})
    pose(n,1,null,motionContext({nodes:[n]}))
    const point=layer=>scene.getObjectByName('Hem'+layer).getWorldPosition(new Vector3())
    return point(1).sub(point(0))
  }
  const smooth=separation(0), rough=separation(.6)
  assert.ok(rough.length()>=.04 && smooth.length()>=.04)
  assert.ok(Math.abs(rough.x)<Math.abs(smooth.x)*.85)
})

test('partial motion cache extends a verified prefix and invalidates on wind or asset changes',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'fm-motion-'))
  try {
    const {n,shot,pose}=fixture()
    n.keys=[{f:0,p:[0,0,0]},{f:14,p:[.4,0,0]}]
    const run=async (tick,hash='a')=>{
      const stats={}
      const cache=motionCache(shot,{hashes:{actor:hash}},{directory,stats,version:'1'})
      const entry=await cache.load(n)
      pose(n,tick,null,{...motionContext(shot),...cache})
      await cache.save(n.id,entry,pose.motion(),tick+1)
      return stats
    }
    await run(6)
    assert.deepEqual(await run(14),{secondaryCachedTicks:7,secondarySolvedTicks:8})
    const state=pose.capture(14)
    assert.equal((await run(14,'b')).secondaryCachedTicks,0)
    assert.deepEqual(pose.capture(14),state)
    shot.windField.velocity[0]=-3
    assert.equal((await run(14)).secondaryCachedTicks,0)
    assert.notDeepEqual(pose.capture(14),state)
  } finally {
    rmSync(directory,{recursive:true,force:true})
  }
})

test('offline hand guard clears a broad panel with no vertices near the finger and leaves IK alone',()=>{
  const scene=new Group(), arm=new Bone(), hand=new Bone()
  arm.name='LeftArm'
  hand.name='LeftHand'
  arm.position.set(.18,1.3,0)
  hand.position.set(.02,-.5,0)
  scene.add(arm)
  arm.add(hand)
  const geometry=new BufferGeometry()
  geometry.setAttribute('position',new Float32BufferAttribute([.2,.8,0],3))
  geometry.setAttribute('skinIndex',new Uint16BufferAttribute([1,0,0,0],4))
  geometry.setAttribute('skinWeight',new Float32BufferAttribute([1,0,0,0],4))
  const skin=new SkinnedMesh(geometry), cloth=new Mesh(new BufferGeometry())
  cloth.geometry.setAttribute('position',new Float32BufferAttribute([.26,.4,-.3,.26,.4,.3,.26,1.1,0],3))
  scene.add(skin,cloth)
  scene.updateMatrixWorld(true)
  skin.bind(new Skeleton([arm,hand]))
  const gltf={scene,parser:{associations:new Map([[skin,{meshes:0}],[cloth,{meshes:1}]])}}
  const doc={meshes:[0,1].map(material=>({primitives:[{material}]}))}
  const n={surfacePhysics:{skin:[0],cloth:[1],gap:1,handLimit:12}}
  const solve=handClearance(gltf,doc,n)
  const [degrees]=solve(1)
  scene.updateMatrixWorld(true)
  assert.ok(degrees>0 && degrees<=12)
  assert.ok(skin.getVertexPosition(0,new Vector3()).x>.261)
  n.ik=[{tip:hand.name}]
  assert.equal(handClearance(gltf,doc,n),undefined)
})

test('standing transfer pins both ankles through seeks and releases for an authored leg target',()=>{
  const scene=new Group()
  const bone=(parent,name,x,y,z=0)=>{
    const b=new Bone()
    b.name=name
    b.position.set(x,y,z)
    parent.add(b)
    return b
  }
  const hips=bone(scene,'Hips',0,1)
  const feet=['Left','Right'].map((side,i)=>{
    const thigh=bone(hips,side+'UpLeg',i ? -.06 : .06,0)
    return bone(bone(thigh,side+'Leg',0,-.44,.04),side+'Foot',0,-.44,-.04)
  })
  scene.rotation.y=.7
  scene.scale.setScalar(1.4)
  const pose=performer({scene,animations:[]})
  const n={direction:{plant:true,cues:[{f:3,support:1},{f:12,support:.1}]},bones:{Hips:{r:[0,18,0]}}}
  const anchors=feet.map(b=>b.getWorldPosition(new Vector3()))
  for(const tick of [30,11.5,0,11.5]){
    pose(n,tick)
    assert.ok(tick===0 ? hips.position.x===0 : tick===30 ? hips.position.x<0 : hips.position.x>0)
    for (const [i,foot] of feet.entries()) {
      assert.ok(foot.getWorldPosition(new Vector3()).distanceTo(anchors[i])<1e-6)
      assert.ok(foot.getWorldQuaternion(hips.quaternion.clone()).angleTo(scene.quaternion)<1e-6)
    }
  }
  pose({...n,ik:[{tip:'LeftFoot',p:[.1,.25,.2]}]},30)
  assert.equal(hips.position.x,0)
  assert.ok(feet[0].getWorldPosition(new Vector3()).distanceTo(anchors[0])>.05)
})

test('gesture uses local motion, protects tracked arms and curls the fingers in sequence',()=>{
  const scene=new Group()
  const joint=(parent,name,x,y)=>{
    const bone=new Bone()
    bone.name=name
    bone.position.set(x,y,0)
    parent.add(bone)
    return bone
  }
  const arm=joint(scene,'LeftArm',.1,0)
  const elbow=joint(arm,'LeftForeArm',.03,-.22)
  const hand=joint(elbow,'LeftHand',.08,-.24)
  const thumb=joint(hand,'thumb',-.012,-.016)
  for (let i=0;i<4;i++) joint(hand,'digit'+i,(i-1.5)*.012,-.08)
  const sample=gestureProbe(scene)
  const d={gesture:1,leftCurl:0,cues:[{f:2,leftCurl:.8}]}
  const n={kind:'model',direction:d}
  assert.ok(validDirection(n,new Map()))
  assert.ok(!validDirection({...n,direction:{...d,cues:[{f:2,leftCurl:2}]}},new Map()))
  const prior=sample(n)
  const at=t=>{
    const deltas=new Map()
    gesture(d,t,sample(n),prior,deltas)
    return deltas
  }
  const neutral=at(0)
  scene.rotation.y=1
  const opening=at(3)
  assert.ok(opening.get('digit0').angleTo(neutral.get('digit0'))>0)
  assert.ok(opening.get('digit3').angleTo(neutral.get('digit3'))<1e-6)
  assert.ok(opening.get('LeftHand').angleTo(neutral.get('LeftHand'))<1e-6)
  elbow.rotation.z=.3
  assert.ok(at(8).get('LeftHand').angleTo(neutral.get('LeftHand'))>.01)
  assert.deepEqual(sample({...n,ik:[{tip:'LeftHand'}]}),[])
  assert.deepEqual(sample({...n,bones:{digit2:{}}}),[])

  // A terminal digit can gain two joints without changing its rest skin.
  const finger=hand.getObjectByName('digit0')
  const geo=new BufferGeometry(), xyz=[], indices=[], weights=[]
  scene.updateMatrixWorld(true)
  // A short wrist-to-thumb offset must not disqualify its distal joint.
  for (const [id,bone] of [finger,thumb].entries()) for (let i=0;i<40;i++) {
    xyz.push(...scene.worldToLocal(bone.localToWorld(new Vector3(0,-i*.001,0))).toArray())
    indices.push(id,0,0,0)
    weights.push(1,0,0,0)
  }
  geo.setAttribute('position',new Float32BufferAttribute(xyz,3))
  geo.setAttribute('skinIndex',new Uint16BufferAttribute(indices,4))
  geo.setAttribute('skinWeight',new Float32BufferAttribute(weights,4))
  const mesh=new SkinnedMesh(geo)
  scene.add(mesh)
  scene.updateMatrixWorld(true)
  mesh.bind(new Skeleton([finger,thumb]))
  const asset={scene,animations:[]}
  assert.equal(performer(asset,undefined,n,{own:[]}).writeHands,undefined)
  d.articulation=1
  const pose=performer(asset,undefined,n,{own:[]})
  assert.equal(mesh.skeleton.bones.length,5)
  assert.equal(geo.attributes.skinIndex.getX(39),0)
  assert.equal(mesh.geometry.attributes.skinIndex.getX(39),3)
  assert.equal(mesh.geometry.attributes.skinIndex.getX(79),4)
  scene.updateMatrixWorld(true)
  const end=()=>mesh.getVertexPosition(39,new Vector3())
  const rest=end()
  assert.ok(rest.distanceTo(new Vector3().fromArray(xyz,39*3))<1e-6)
  const offsets=new Map(), joints=new Map()
  arm.rotation.z=1
  gesture(d,17,sample(n),prior,joints,offsets)
  assert.ok(offsets.get(arm.name).y>0)
  pose(n,17,{joints,offsets,faces:new Map()})
  scene.updateMatrixWorld(true)
  assert.ok(mesh.skeleton.bones[2].quaternion.w<.999)
  pose(n,0)
  scene.updateMatrixWorld(true)
  assert.ok(end().distanceTo(rest)<1e-6)
})
