import { validateShotSpec } from '../../shared/schemas/validate-shot.mjs'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { clock } from './delivery.mjs'
import { handClearance, handEnvelope } from './hand-clearance.mjs'
import { surfaceSlots } from './surface-physics.mjs'
import { motionContext } from './secondary.mjs'
import { motionCache } from './motion-cache.mjs'
import { performer } from './pose.mjs'
import { directionSubjects, makeDirector } from './direction.mjs'
import { motionSet, evaluate, physics, cameraAt, rotation, terrain, scatter, fps, textureSlots } from './timeline.mjs'
import { tile, tileSize } from './material.mjs'
import { roundLocks } from './lock-surface.mjs'
import { eyeLayers } from './iris-glb.mjs'
import { characterFinishes, patchCharacter } from './character.mjs'
import { generators, fieldFrames } from './world.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { binary, binaryHeader, parseAsset } from './glb.cjs'

export { parseAsset }

// Strip textures only from the CPU evaluator. Keep the original GPU asset intact.
export async function rig(data) {
  const clone = structuredClone(data[0])
  delete clone.images
  delete clone.textures
  delete clone.materials
  for (const mesh of clone.meshes || []) for (const p of mesh.primitives) delete p.material
  const buf = binary(clone, data[1])
  return new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), '')
}
async function bakeRig(n, source, files, start, end, tick, outputFps, take, models, dynamics, total) {
  const data = parseAsset(await readFile(source)),
    [doc, bin] = data
  const gltf = await rig(data),
    library = new Map()
  for (const id of new Set(n.actions?.map((c) => c.asset).filter(Boolean)))
    library.set(id, models.get(id) ?? await rig(parseAsset(await readFile(files[id]))))
  const pose = performer(gltf, library, n, {doc}),
    tracks = []
  gltf.scene.traverse((obj) => {
    const index = gltf.parser.associations.get(obj)?.nodes
    if (index === undefined) return
    for (const [channel, field] of [
      ['translation', 'position'],
      ['rotation', 'quaternion'],
      ['scale', 'scale'],
      ['weights', 'morphTargetInfluences'],
    ]) {
      // GLTFLoader splits a mesh with multiple primitives into children.
      // glTF stores one weights channel on the original mesh node.
      const source =
        channel === 'weights' && obj.isGroup && doc.nodes[index].mesh != null
          ? obj.children.find((child) => child.isMesh && child.morphTargetInfluences)
          : obj
      if (!source?.[field]) continue
      const scratch = []
      const sample = () => source[field].toArray?.(scratch) || source[field]
      tracks.push({ index, channel, sample, original: sample().slice() })
    }
  })
  const hands = handClearance(gltf, doc, n)
  const active = n.secondary?.mix && n.secondary.chains.length
  const entry = active && await dynamics.load(n)
  const envelope = hands && active && n.secondary.version===3 && handEnvelope(i=>{
    const at=tick(Math.max(0,Math.min(i,Math.max(end,Math.ceil(total/tick(1))-1))))
    const view=dynamics.at(n.id,at)
    pose(n,at,view.take,dynamics)
    return hands(view.model.getMaxScaleOnAxis())
  },tick(1))
  const times = []
  for (let frame = start; frame <= end; frame++) {
    const angles=envelope ? envelope(frame) : undefined
    pose(n, tick(frame), take?.[frame-start], dynamics)
    if (hands) hands(dynamics.at(n.id,tick(frame)).model.getMaxScaleOnAxis(),angles)
    times.push((frame - start) / outputFps)
    for (const t of tracks) {
      const sample = t.sample()
      const stride = sample.length
      const offset = (frame - start) * stride
      // A rig can have hundreds of static descendants. Allocate a sampler
      // only after a real change, including a late start after a hold.
      if (!t.values) {
        if (!sample.some((v, i) => Math.abs(v - t.original[i]) > 1e-6)) continue
        t.values = new Float32Array((end - start + 1) * stride)
        for (let i = 0; i < offset; i += stride) t.values.set(t.original, i)
      }
      t.values.set(sample, offset)
    }
  }
  if (active) await dynamics.save(n.id, entry, pose.motion(), Math.ceil(tick(end))+1)
  const parts = [],
    anim = { name: 'FrameMark', channels: [], samplers: [] }
  const append = (values, type, count, extra = {}) => {
    const array = ArrayBuffer.isView(values) ? values : new Float32Array(values)
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength)
    const bufferView =
      doc.bufferViews.push({ buffer: 0, byteOffset: doc.buffers[0].byteLength, byteLength: bytes.length }) - 1
    parts.push(bytes)
    doc.buffers[0].byteLength += bytes.length
    return doc.accessors.push({ bufferView, type, componentType: 5126, count, ...extra }) - 1
  }
  doc.buffers[0].byteLength = bin.length
  pose.writeHands?.(append)
  const input = append(times, 'SCALAR', times.length, { min: [0], max: [times.at(-1)] })
  for (const { index, channel, values } of tracks) {
    if (!values) continue
    const node = doc.nodes[index]
    if (node.matrix) {
      const p = new Vector3(),
        q = new Quaternion(),
        s = new Vector3()
      new Matrix4().fromArray(node.matrix).decompose(p, q, s)
      Object.assign(node, { translation: p.toArray(), rotation: q.toArray(), scale: s.toArray() })
      delete node.matrix
    }
    if (start === end) {
      node[channel] = Array.from(values)
      continue
    }
    const output =
      channel === 'weights'
        ? append(values, 'SCALAR', values.length)
        : append(values, channel === 'rotation' ? 'VEC4' : 'VEC3', times.length)
    const sampler = anim.samplers.push({ input, output, interpolation: 'LINEAR' }) - 1
    anim.channels.push({ sampler, target: { node: index, path: channel } })
  }
  doc.animations = anim.channels.length ? [anim] : []
  return [doc, bin, Buffer.concat(parts)]
}

export async function bake(
  input,
  files,
  dir,
  total,
  start,
  end,
  resolution,
  device,
  samples,
  profile = 'standard',
  delivery,
  directionRevision,
  cacheOptions,
) {
  const shot = structuredClone(input)
  for (const n of shot.nodes) {
    if (n.direction?.enabled === false) delete n.direction
    if (n.color) delete n.surfacePhysics
  }
  for (const n of shot.nodes)
    if (n.kind === 'model' && n.characterLook && !n.color) n.finishes = characterFinishes(n)
  // Resolve preset bindings from the current shot, including after a
  // duplicate or rebind. An unbound isolated rig must never light the set.
  const actors = new Map(shot.nodes.map(n => [n.id, n]))
  for (const lamp of shot.nodes) {
    if (lamp.kind !== 'area') continue
    const rig = actors.get(lamp.parent)
    const scope = rig?.lightRig?.scope
    if (!scope || scope === 'scene') continue
    if (lamp.lightMode === 'flag') {
      lamp.hidden = true
      continue
    }
    if (lamp.receiver) continue
    const actor = actors.get(rig.track)
    if (!actor) lamp.hidden = true
    else {
      const parent = actors.get(actor.parent)
      lamp.receiver = scope === 'branch' && parent?.kind === 'group' && !parent.lightRig &&
        !lamp.eyeLight && !lamp.bounceLight ? parent.id : actor.id
    }
  }
  const outputFps = clock(delivery?.rate).fps
  const tick = (i) => (delivery?.still ? i : (i * fps) / outputFps)
  const sim = physics(shot, total + 1)
  const motion = {},
    cameras = []
  const hidden = new Set(shot.nodes.filter((n) => n.hidden).map((n) => n.id))
  // Keep hidden parents and tracking targets in the evaluator. Remove only
  // their rendered geometry, so constraints remain identical to the viewport.
  for (const id of hidden) for (const n of shot.nodes) if (n.parent === id) hidden.add(n.id)
  shot.nodes = shot.nodes.map((n) => {
    if (hidden.has(n.id) && n.kind !== 'camera') return { ...n, kind: 'group', support: undefined, air: undefined, secondary: undefined, surfacePhysics: undefined }
    if (n.support && hidden.has(n.support.target)) return { ...n, support: undefined }
    return n
  })
  // Simulated garments must see the same rig history on a range or a still.
  const lead = start > 0 && shot.nodes.some(n => n.kind === 'model' && !n.color &&
    (n.surfacePhysics?.drape || n.surfacePhysics?.lockDynamics || n.surfacePhysics?.fibreDynamics || n.finishes?.some(s => s.style === 'cloth' && s.simulate)))
  const preroll = lead && start === end && delivery?.still !== false && !delivery?.outputRange
  // A still with an open shutter needs the same neighbouring poses as its
  // counterpart in the take, including skinned meshes and moving cameras.
  const still = start === end && delivery?.still && shot.blur
  const requested = start
  if (still) {
    start = Math.max(0, start - 1)
    end = Math.min(total - 1, end + 1)
  }
  if (lead) start = 0
  const spec = {
    sceneVersion: 2,
    space: { units: 'm', up: 'Y', handedness: 'right', rotation: 'xyzw', lens: 'mm', color: 'sRGB' },
    time: { ticksPerSecond: fps, rate: delivery?.rate ?? '30', first: start, last: end, ticksPerFrame: tick(1) },
    dependencies: {},
    shot,
    delivery,
    resolution,
    preroll,
    clothLead: lead && !preroll ? requested : undefined,
    stillFrame: still || preroll ? requested - start : undefined,
    start: 0,
    end: end - start,
    device,
    samples,
    profile,
    motion,
    cameras,
  }
  const subsequent = motionSet(shot)
  const { dynamic } = subsequent
  const models = new Map(), takes = new Map()
  for (const n of directionSubjects(shot)) {
    for (const id of [n.asset, ...(n.actions || []).map(c => c.asset).filter(Boolean)])
      if (!models.has(id)) models.set(id, await rig(parseAsset(await readFile(files[id]))))
    if (n.direction) takes.set(n.id, [])
  }
  const direct = makeDirector(shot, models, sim, resolution[0]/resolution[1], directionRevision)
  const dynamics = shot.nodes.some(n=>n.secondary?.chains.length || n.surfacePhysics?.handLimit) && {
    ...motionContext(structuredClone(shot), sim, direct),
    ...motionCache(shot, delivery, cacheOptions, resolution[0]/resolution[1], directionRevision),
  }
  for (let i = start; i <= end; i++) {
    const f = tick(i)
    cameras.push(cameraAt(shot, f))
    if (i > start && !dynamic.size) continue
    const nodes = evaluate(i === start ? shot : subsequent, f, sim)
    if (direct) {
      const { actors, faces } = direct(nodes,f)
      for (const [id,take] of takes) take.push(actors.get(id)?.performance)
      if (delivery?.sampling === 'varianceGpu') (spec.faceRegions ??= []).push(faces)
    }
    for (const n of nodes) {
      if (i > start && !dynamic.has(n.id)) continue
      const q = n.target
        ? new Quaternion().setFromRotationMatrix(
            new Matrix4().lookAt(new Vector3(...n.p), new Vector3(...n.target), new Vector3(0, 1, 0)),
          )
        : rotation(n)
      const { s, lens, focus, glow, power, aperture, metal, rough, opacity, size, angle } = n
      const p = n.wind ? n.p.map((v, i) => v + (n.wind[i] * f) / fps) : n.p
      ;(motion[n.id] ??= []).push({
        p,
        s,
        q: q.toArray(),
        lens,
        focus,
        glow,
        power,
        aperture,
        metal,
        rough,
        opacity,
        size,
        angle,
      })
    }
  }
  const paths = new Map()
  const tiles = new Map()
  const dressed = new Map()
  const asset = (id) => {
    const file = files[id]
    if (!file) throw Error('三维素材已丢失')
    paths.set(path.basename(file), file)
    return path.basename(file)
  }
  if (shot.environment) shot.environment = asset(shot.environment)
  for (const [i, n] of shot.nodes.entries()) {
    const poses = motion[n.id]
    const first = JSON.stringify(poses[0])
    if (poses.every((p) => JSON.stringify(p) === first)) poses.length = 1
    if (n.kind === 'terrain' && n.relief == null) n.field = { ground: terrain(), batches: [] }
    else if (Object.hasOwn(generators, n.kind)) n.field = fieldFrames(n, start, end, tick)
    if (n.kind === 'group') continue
    if (n.scatterAsset) n.scatterAsset = asset(n.scatterAsset)
    if (n.kind === 'particles') n.points = scatter(n.count, n.seed)
    for (const source of [n, ...(n.finishes ?? [])])
      for (const k of textureSlots) if (source[k]) source[k] = asset(source[k])
    delete n.tileId
    if (n.layers?.length) {
      const key = JSON.stringify(n.layers)
      if (!tiles.has(key)) {
        const pixels = Buffer.from(tile(n.layers)).toString('base64')
        tiles.set(key, (spec.tiles ??= []).push({ size: tileSize, pixels }) - 1)
      }
      n.tileId = tiles.get(key)
    }
    if (n.kind === 'model') {
      const animated = n.direction || n.actions?.length || n.bones || n.faces || n.ik || n.drivers?.length || n.springs?.length || n.secondary?.chains.length || n.surfacePhysics?.handLimit
      delete n.bakedAnimation
      const finishes = !n.color && n.finishes?.length
      if (animated || finishes || n.surfacePhysics) {
        n.bakedAnimation = !!animated
        // Static material variants can share a renamed GLB and a rigid
        // prototype. Simulated cloth and animated rigs need their own data.
        const variant = !animated && !n.surfacePhysics && !n.finishes.some((s) => s.simulate) && JSON.stringify([n.asset, n.finishes, n.characterLook])
        if (variant && dressed.has(variant)) {
          n.asset = dressed.get(variant)
          continue
        }
        const name = 'rig-' + i + '.glb'
        const [model, bin, samples = Buffer.alloc(0)] = animated
          ? await bakeRig(n, files[n.asset], files, start, end, tick, outputFps, takes.get(n.id), models, dynamics,total)
          : parseAsset(await readFile(files[n.asset]))
        if (finishes && n.characterLook) patchCharacter(model, n.characterLook)
        if (n.surfacePhysics) {
          for (const slot of surfaceSlots(n.surfacePhysics)) {
            if (!model.materials?.[slot]) throw Error('表面物理引用了无效材质槽')
            model.materials[slot].name = 'FrameMarkSlot_' + slot
          }
        }
        if (finishes) {
          for (const f of n.finishes) {
            if (!model.materials?.[f.slot]) throw Error('材质槽不存在')
            const dome = delivery?.sampling === 'eyes' && model.asset.extras?.frameMarkEyes?.glass === f.slot
            model.materials[f.slot].name = 'FrameMarkSlot_' + f.slot + (dome ? '.OpticalDome' : '')
          }
        }
        const layers = finishes ? eyeLayers(model, n.finishes, bin.length, samples) : samples
        const tail = finishes ? roundLocks(model, n.finishes, bin, layers) : layers
        // The source BIN is unchanged even when the pose, morphs and slot
        // names differ. Send only the updated header and appended samples.
        const header = binaryHeader(model, bin.length + tail.length)
        if (delivery?.linkRigs && bin.length >= 1024 * 1024) {
          const patch = deflateSync(Buffer.concat([header, tail]), { level: 2 })
          const sha256 = createHash('sha256').update(header).update(bin).update(tail).digest('hex')
          ;(spec.rigSources ??= {})[name] = {
            source: asset(n.asset), header: header.length, bytes: bin.length, sha256,
          }
          await writeFile(path.join(dir, name + '.delta'), patch)
        } else await writeFile(path.join(dir, name), Buffer.concat([header, bin, tail]))
        if (variant) dressed.set(variant, name)
        n.asset = name
      } else n.asset = asset(n.asset)
    }
  }
  for (const [name, location] of paths) {
    const ref = Object.keys(files).find((k) => files[k] === location)
    spec.dependencies[name] = { id: ref, sha256: delivery?.hashes?.[ref] }
  }
  const { errors } = validateShotSpec(spec)
  if (errors.length) throw Error('三维场景数据无效 · ' + errors.slice(0, 3).join(' · '))
  await writeFile(path.join(dir, 'shot.json'), JSON.stringify(spec))
  return paths
}
