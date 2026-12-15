import { Matrix4, Quaternion, Vector3 } from 'three'
import { evaluate, fps, localMatrix } from './timeline.mjs'
import { followMotion } from './follow-motion.mjs'

// One absolute clock for the viewport and offline bake, including parent motion.
export function windAt(field, frame) {
  if (!field) return new Vector3()
  const phase = 2 * Math.PI * field.frequency * (frame / fps + field.phase)
  return new Vector3(...field.velocity).multiplyScalar(1 + field.gust * Math.sin(phase))
}

export function motionContext(shot, sim, director) {
  const samples = new Map()
  // Static props can dominate a set. Only evaluate motion dependencies unless
  // the director also needs cameras, lights and other actors.
  const selected = new Map()
  const byId = new Map(shot.nodes.map(n=>[n.id,n]))
  function include(n) {
    if (!n || selected.has(n.id)) return
    selected.set(n.id,n)
    for (const id of [n.parent,n.track,n.focusTarget]) include(byId.get(id))
  }
  for (const n of shot.nodes) if (n.secondary || n.surfacePhysics?.handLimit) include(n)
  const source = director ? shot : {...shot,nodes:[...selected.values()]}
  return {
    at(id, frame) {
      if (!samples.has(frame)) {
        const nodes = evaluate(source, frame, sim)
        const actors = director?.(nodes, frame)?.actors
        if (samples.size >= 4) samples.delete(samples.keys().next().value)
        samples.set(frame, { nodes:new Map(nodes.map(n=>[n.id,n])), actors, wind:windAt(shot.windField, frame) })
      }
      const {nodes, actors, wind} = samples.get(frame)
      const n = nodes.get(id), model = new Matrix4()
      let depth=0
      for (let p=n; p; p=nodes.get(p.parent)) {
        if (++depth>65) throw Error('骨链父级无效')
        const local = localMatrix(p)
        if (p.wind) for (let i=0; i<3; i++) local.elements[12+i] += p.wind[i]*frame/fps
        model.premultiply(local)
      }
      return { n, model, wind, field:shot.windField, take:actors?.get(id)?.performance }
    },
  }
}

// Packed local rotation + tip displacement + per-tick velocity. In v2 the
// velocity excludes the kinematic fraction of the authored animation.
// Keeping the last two in model space permits a cut to a repositioned actor.
export const stride = 10
const v = () => new Vector3()

function bind(names, binding) {
  const used = new Set()
  function bone(name) {
    const joint = names.get(name)
    if (!joint?.isBone) throw Error('角色物理找不到骨骼 ' + name)
    return joint
  }
  const chains = binding.chains.map(rule => {
    const joints = rule.bones.map(bone)
    const chain = []
    for (const [i, joint] of joints.entries()) {
      if (used.has(joint) || (i && joint.parent !== joints[i-1])) throw Error('骨链重复或断开 ' + joint.name)
      used.add(joint)
      const next = joints[i+1] || joint.children.find(b=>b.isBone && b.position.lengthSq()>1e-10)
      const tip = next ? next.position.clone() :
        joint.position.clone().applyQuaternion(joint.quaternion.clone().invert()).divide(joint.scale).multiplyScalar(.65)
      if (!(tip.lengthSq()>1e-12)) throw Error('骨段长度为零 ' + joint.name)
      chain.push({joint, rule, tip, next, base:i ? chain[i-1].pos : v(), origin:v(), goal:v(), pos:v(),
        previous:v(), previousBase:v(), velocity:v(), travel:v(), matrix:new Matrix4()})
    }
    const length=chain.reduce((sum,l)=>sum+l.tip.length(),0)
    let distance=0
    for (const l of chain) {
      distance+=l.tip.length()
      l.depth=distance/length
    }
    return chain
  })
  const bodies = binding.colliders.map(c=>({a:bone(c.a), b:bone(c.b), r:c.radius, start:v(), end:v()}))
  for (const joint of [...chains.map(c=>c[0].joint.parent), ...bodies.flatMap(c=>[c.a,c.b])]) {
    for (let b=joint; b; b=b.parent) if (used.has(b)) throw Error('碰撞体或另一条骨链依赖动态骨 ' + b.name)
  }
  return { chains, bodies }
}

// Sew neighbouring garment panels at equal depths. Only nearby roots with
// the same skeletal parent and garment layer can share a seam.
function seamsFor(chains) {
  const seams = []
  for (const a of chains) {
    if (a[0].rule.kind !== 'cloth') continue
    const near = chains.filter(b=>a!==b && b[0].rule.kind==='cloth' && b[0].rule.layer===a[0].rule.layer &&
      b[0].joint.parent===a[0].joint.parent).map(b=>[b,b[0].joint.position.distanceTo(a[0].joint.position)])
      .sort((p,q)=>p[1]-q[1]).slice(0,2)
    for (const [b,d] of near) {
      if (chains.indexOf(a)>=chains.indexOf(b) || d>Math.min(a[0].tip.length(),b[0].tip.length())*1.4) continue
      for (let j=0; j<Math.min(a.length,b.length); j++) seams.push([a[j],b[j]])
    }
  }
  return seams
}

function constraints(links, bodies, binding) {
  const axis=v(), delta=v(), closest=v(), shaft=v()
  const slip=v(), normal=v()
  const inertial=binding.version>=2
  const clamp=x=>Math.max(0,Math.min(1,x))
  function push(link, a, b, radius, other) {
    // Segment/segment proximity catches a long strand crossing a shoulder
    // even when neither of its endpoints touches the body.
    const p=link.pos, root=link.base
    if (Math.max(p.x,root.x)<Math.min(a.x,b.x)-radius || Math.min(p.x,root.x)>Math.max(a.x,b.x)+radius ||
        Math.max(p.y,root.y)<Math.min(a.y,b.y)-radius || Math.min(p.y,root.y)>Math.max(a.y,b.y)+radius ||
        Math.max(p.z,root.z)<Math.min(a.z,b.z)-radius || Math.min(p.z,root.z)>Math.max(a.z,b.z)+radius) return
    axis.subVectors(b,a)
    shaft.subVectors(p,root)
    delta.subVectors(root,a)
    const u=shaft.lengthSq(), w=axis.lengthSq(), cross=shaft.dot(axis)
    if (u<1e-14) return
    const along=delta.dot(shaft), across=delta.dot(axis), det=u*w-cross*cross
    let s=det>1e-16 ? clamp((cross*across-w*along)/det) : 1
    let t=w ? clamp((across+cross*s)/w) : 0
    s=clamp((cross*t-along)/u)
    // A fixed root cannot be pushed out of its own scalp.
    if (inertial && link.pinned && !other) {
      // A fitted waist/scalp can start inside a coarse capsule. Test the
      // remaining shaft instead of levering the whole panel off its anchor.
      s=Math.max(s,Math.min(.35,radius/Math.sqrt(u)))
      t=w ? clamp((across+cross*s)/w) : 0
    } else if (s<.04) {
      s=1
      t=w ? clamp((across+cross)/w) : 0
    }
    closest.copy(a).addScaledVector(axis,t)
    delta.copy(root).addScaledVector(shaft,s).sub(closest)
    const d=delta.length()
    if (d>=radius) return
    if (d<1e-9) {
      delta.subVectors(link.previous,root).addScaledVector(shaft,-1)
      if (delta.lengthSq()<1e-12) delta.crossVectors(shaft,axis)
      if (delta.lengthSq()<1e-12) delta.set(1,0,0)
    }
    const outer = other && link.rule.layer !== other.rule.layer
    const share = !other ? 1 : outer ? (link.rule.layer>other.rule.layer ? .9 : .1) : .5
    // Transfer the correction through the lever arm near pinned roots.
    // Bound the resulting point travel, not the pre-projection multiplier.
    const weight=s*s*share+t*t*(1-share)
    const cap=radius/Math.max(.02,s*share,t*(1-share))
    delta.setLength(Math.min(cap,(radius-d)/Math.max(.0016,weight)))
    if (inertial && outer && link.rule.kind==='cloth' && other.rule.kind==='cloth') {
      // Resist tangential slip at the closest points, not at the tips.
      // The current separation is purely normal, so the opposite slip is
      // the tangent of the previous separation. Coulomb friction caps it.
      const friction=Math.sqrt((link.rule.friction ?? .3)*(other.rule.friction ?? .3))
      normal.copy(delta).normalize()
      slip.lerpVectors(link.previousBase,link.previous,s)
      closest.lerpVectors(other.previousBase,other.previous,t)
      slip.sub(closest).projectOnPlane(normal).multiplyScalar(1/Math.max(.0016,weight))
      delta.add(slip.clampLength(0,friction*delta.length()))
    }
    p.addScaledVector(delta,share*s)
    if (other) other.pos.addScaledVector(delta,-(1-share)*t)
  }
  return (seams,scale)=>{
    for (let pass=0; pass<binding.iterations; pass++) {
      for (const [a,b] of seams) {
        if (inertial) {
          // Resist folding through the neighbouring panel, while allowing
          // a common swing and preserving authored changes to the silhouette.
          delta.subVectors(a.pos,b.pos).sub(a.goal).add(b.goal)
          a.pos.addScaledVector(delta,-.06)
          b.pos.addScaledVector(delta,.06)
        }
        delta.subVectors(a.pos,b.pos)
        const length=delta.length()
        if (length<1e-9) continue
        const correction=.2*(1-a.goal.distanceTo(b.goal)/length)
        a.pos.addScaledVector(delta,-correction)
        b.pos.addScaledVector(delta,correction)
      }
      for (const a of links) {
        if (binding.selfCollision) for (const b of links) {
          if (a.rule===b.rule) continue
          if (inertial && a.index>b.index) continue
          push(a,b.base,b.pos,a.radius+b.radius,b)
        }
        for (const b of bodies) push(a,b.start,b.end,a.radius+b.r*scale)
      }
      for (const l of links) {
        delta.subVectors(l.pos,l.base)
        if (delta.lengthSq()<1e-12) delta.subVectors(l.goal,l.origin)
        l.pos.copy(l.base).add(delta.setLength(l.length))
      }
    }
  }
}

// Pole placement for a damped spring at the shared 30 Hz simulation clock.
// Mix scales the excitation, never the restoring force or the stored energy.
function response(link, length) {
  const {kind,stiffness,damping}=link.rule
  const size=Math.sqrt(.45/Math.max(.12,length))
  const omega=Math.min(42,(4+22*stiffness)*size*(1.7-.85*link.depth))
  const ratio=Math.min(1,.12+1.13*damping+(kind==='cloth' ? .08 : 0))
  const decay=Math.exp(-ratio*omega/fps)
  const angle=omega*Math.sqrt(1-ratio*ratio)/fps
  link.spring=1+decay*decay-2*decay*Math.cos(angle)
  link.decay=decay*decay
  link.force=link.spring/(omega*omega)
}

function advance(link, wind, field, frame, mix, delta) {
  const {goal,travel,velocity,pos,rule,depth}=link
  const {x,y,z}=goal
  // A travelling gust keeps adjacent panels coherent. No noise in still air.
  const phase=field ? 2*Math.PI*field.frequency*(frame/fps+field.phase) : 0
  const gust=field?.gust || 0
  const ripple=1+gust*(.42*Math.sin(2.3*phase-7*x+3*y+5*z)+.23*Math.sin(4.1*phase-12*z-5*y))
  const pressure=Math.min(7,wind.length())*rule.drag*ripple*(.18+.82*depth*depth)
  // Advect the kinematic fraction of the target motion exactly once.
  pos.addScaledVector(travel,1-mix).lerp(goal,link.spring)
  pos.addScaledVector(velocity,link.decay).addScaledVector(wind,pressure*mix*link.force)
  pos.y-=rule.gravity*link.force*mix
  // Bound displacement relative to the authored tip, including teleports.
  delta.subVectors(pos,goal).clampLength(0,link.length*.68)
  pos.copy(goal).add(delta)
}

export function secondarySolver(root, names, binding, context, id, authored) {
  const {chains,bodies}=bind(names,binding)
  const links=chains.flat(), labels=links.map(l=>l.joint.name)
  const inertial=binding.version===2
  const follow=binding.version===3 && followMotion(links,binding.mix)
  for (const [i,link] of links.entries()) link.index=i
  const width=links.length*stride, history=[]
  const solve=constraints(links,bodies,binding)
  const matrix=new Matrix4(), inverse=new Matrix4(), linear=new Matrix4(), local=new Matrix4()
  const from=v(), to=v(), delta=new Quaternion(), q=new Quaternion()
  const seams=seamsFor(chains)
  let live=false
  function basis(joint,model) {
    matrix.identity()
    for (let obj=joint; obj && obj!==root.parent; obj=obj.parent) {
      obj.updateMatrix()
      matrix.premultiply(obj.matrix)
    }
    return matrix.premultiply(model)
  }
  function prepare(frame) {
    const {n,model,wind,field,take}=context.at(id,frame)
    authored(n,frame,take)
    const scale=model.getMaxScaleOnAxis()
    linear.copy(model).setPosition(0,0,0)
    local.copy(linear).invert()
    for (const b of bodies) {
      b.start.setFromMatrixPosition(basis(b.a,model))
      b.end.setFromMatrixPosition(basis(b.b,model))
    }
    for (const chain of chains) {
      let length=0
      for (const l of chain) {
        l.previousBase.copy(l.base)
        if (follow) l.lastShaft.subVectors(l.goal,l.origin)
        if (l.next) l.tip.copy(l.next.position)
        l.matrix.copy(basis(l.joint,model))
        l.origin.setFromMatrixPosition(l.matrix)
        l.travel.copy(l.goal)
        l.goal.copy(l.tip).applyMatrix4(l.matrix)
        l.travel.subVectors(l.goal,l.travel)
        l.length=l.goal.distanceTo(l.origin)
        length+=l.length
        l.radius=l.rule.radius*scale
      }
      chain[0].base.copy(chain[0].origin)
      chain[0].pinned=true
      if (inertial) for (const l of chain) response(l,length)
      if (follow) for (const l of chain) l.span=length
    }
    return {model,wind,field,scale}
  }
  function restore(row, offset) {
    for (const [i,l] of links.entries()) {
      l.pos.fromArray(row,i*offset+offset-6).applyMatrix4(linear).add(l.goal)
      l.velocity.fromArray(row,i*offset+offset-3).applyMatrix4(linear)
    }
  }
  function step(frame) {
    if (!live && frame) {
      // Resume exactly at the last cached tick, even on a partial request.
      prepare(frame-1)
      restore(history[frame-1],stride)
    }
    const {model,wind,field,scale}=prepare(frame)
    const entry=binding.entry
    if (!frame && entry && labels.every((name,i)=>entry.bones[i]===name)) restore(entry.state,6)
    else if (!frame) for (const l of links) l.pos.copy(l.goal)
    live=true
    const row=new Float32Array(width)
    for (const l of links) {
      l.previous.copy(l.pos)
      if (!frame) l.previousBase.copy(l.base)
    }
    for (const l of links) {
      const {damping,stiffness,gravity,drag}=l.rule
      if (frame && follow) follow.predict(l,wind,field,frame)
      else if (frame && inertial) advance(l,wind,field,frame,binding.mix,to)
      else if (frame) {
        l.pos.addScaledVector(l.velocity,1-damping).addScaledVector(wind,drag/(fps*fps))
        l.pos.y-=gravity/(fps*fps)
        l.pos.lerp(l.goal,stiffness)
        // Bound inertia after teleports. Blend toward the authored animation
        // before collision projection so low strengths still respect bodies.
        to.subVectors(l.pos,l.goal).clampLength(0,l.length*.85)
        l.pos.copy(l.goal).addScaledVector(to,binding.mix)
      }
    }
    if (!follow || frame) solve(seams,scale)
    if (follow && frame) follow.finish()
    for (const [i,l] of links.entries()) {
      const {joint}=l
      inverse.copy(basis(joint.parent,model)).invert()
      from.copy(l.tip).multiply(joint.scale).applyQuaternion(joint.quaternion).normalize()
      to.subVectors(l.pos,l.base).transformDirection(inverse)
      if (to.lengthSq()) joint.quaternion.premultiply(delta.setFromUnitVectors(from,to)).normalize()
      joint.quaternion.toArray(row,i*stride)
      to.subVectors(l.pos,l.goal).applyMatrix4(local).toArray(row,i*stride+4)
      if (frame && !follow) l.velocity.subVectors(l.pos,l.previous)
      if (frame && inertial) {
        l.velocity.addScaledVector(l.travel,binding.mix-1).clampLength(0,l.length*.32)
      }
      to.copy(l.velocity).applyMatrix4(local).toArray(row,i*stride+7)
    }
    // Quantize both fresh and resumed integration at exactly the same boundary.
    restore(row,stride)
    history.push(row)
  }
  const cached=context.cache?.get(id)
  if (cached && cached.length%width===0) for (let i=0;i<cached.length;i+=width) history.push(cached.subarray(i,i+width))
  const reused=history.length
  return {
    history, reused,
    apply(n,frame,take) {
      const a=Math.floor(frame), b=Math.ceil(frame)
      while (history.length<=b) step(history.length)
      authored(n,frame,take)
      for (const [i,l] of links.entries()) {
        const rotation=l.joint.quaternion.fromArray(history[a],i*stride).normalize()
        if (a!==b) rotation.slerp(q.fromArray(history[b],i*stride).normalize(),frame-a)
      }
    },
    capture(frame) {
      const row=history[Math.floor(frame)]
      if (!row) return
      return {bones:labels.slice(), state:links.flatMap((_,i)=>Array.from(row.subarray(i*stride+4,(i+1)*stride)))}
    },
  }
}
