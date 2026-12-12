import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { clock } from './delivery.mjs'
import { performer } from './pose.mjs'
import { evaluate, physics, cameraAt, rotation, terrain, scatter, fps, textureSlots } from './timeline.mjs'
import { tile, tileSize } from './material.mjs'
import { generators, fieldFrames } from './world.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { binary, parseAsset } from './glb.cjs'

export { parseAsset }

// Strip textures only from the CPU evaluator. Keep the original GPU asset intact.
async function rig(data) {
  const clone = structuredClone(data[0])
  delete clone.images
  delete clone.textures
  delete clone.materials
  for (const mesh of clone.meshes || []) for (const p of mesh.primitives) delete p.material
  const buf = binary(clone, data[1])
  return new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), '')
}
async function bakeRig(n, source, files, start, end, tick, outputFps) {
  const data = parseAsset(await readFile(source)),
    [doc, bin] = data
  const gltf = await rig(data),
    library = new Map()
  for (const id of new Set(n.actions?.map((c) => c.asset).filter(Boolean)))
    library.set(id, await rig(parseAsset(await readFile(files[id]))))
  const pose = performer(gltf, library),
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
  const times = []
  for (let frame = start; frame <= end; frame++) {
    pose(n, tick(frame))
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
  const parts = [bin],
    anim = { name: 'FrameMark', channels: [], samplers: [] }
  const append = (values, type, count, extra = {}) => {
    const bytes = Buffer.from(values instanceof Float32Array ? values.buffer : new Float32Array(values).buffer)
    const bufferView =
      doc.bufferViews.push({ buffer: 0, byteOffset: doc.buffers[0].byteLength, byteLength: bytes.length }) - 1
    parts.push(bytes)
    doc.buffers[0].byteLength += bytes.length
    return doc.accessors.push({ bufferView, type, componentType: 5126, count, ...extra }) - 1
  }
  doc.buffers[0].byteLength = bin.length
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
  return binary(doc, Buffer.concat(parts))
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
) {
  const shot = structuredClone(input)
  const outputFps = clock(delivery?.rate).fps
  const tick = (i) => (delivery?.still ? i : (i * fps) / outputFps)
  const sim = physics(shot, total + 1)
  const motion = {},
    cameras = []
  const hidden = new Set(shot.nodes.filter((n) => n.hidden).map((n) => n.id))
  // Keep hidden parents and tracking targets in the evaluator. Remove only
  // their rendered geometry, so constraints remain identical to the viewport.
  for (const id of hidden) for (const n of shot.nodes) if (n.parent === id) hidden.add(n.id)
  shot.nodes = shot.nodes.map((n) => (hidden.has(n.id) && n.kind !== 'camera' ? { ...n, kind: 'group' } : n))
  // An isolated cloth preview needs the same simulation history as a take.
  const preroll =
    start === end &&
    start > 0 &&
    shot.nodes.some((n) => n.kind === 'model' && !n.color && n.finishes?.some((s) => s.style === 'cloth' && s.simulate))
  if (preroll) start = 0
  const spec = {
    shot,
    delivery,
    resolution,
    preroll,
    start: 0,
    end: end - start,
    device,
    samples,
    profile,
    motion,
    cameras,
  }
  // Local transforms of static children remain constant even with an
  // animated parent. Only tracking constraints need the full world graph.
  const changing = shot.nodes.filter(
    (n) => n.keys?.length || n.wind || n.track || n.focusTarget || n.shake || n.physics === 'dynamic',
  )
  const dynamic = new Set(changing.map((n) => n.id))
  const subsequent = changing.some((n) => n.track || n.focusTarget) ? shot : { ...shot, nodes: changing }
  for (let i = start; i <= end; i++) {
    const f = tick(i)
    cameras.push(cameraAt(shot, f))
    if (i > start && !changing.length) continue
    for (const n of evaluate(i === start ? shot : subsequent, f, sim)) {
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
    for (const k of textureSlots) if (n[k]) n[k] = asset(n[k])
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
      const animated = n.actions?.length || n.bones || n.faces || n.ik || n.drivers?.length || n.springs?.length
      delete n.bakedAnimation
      const finishes = !n.color && n.finishes?.length
      if (animated || finishes) {
        n.bakedAnimation = !!animated
        const name = 'rig-' + i + '.glb'
        let bytes = animated
          ? await bakeRig(n, files[n.asset], files, start, end, tick, outputFps)
          : await readFile(files[n.asset])
        if (finishes) {
          const [model, bin] = parseAsset(bytes)
          for (const f of n.finishes) {
            if (!model.materials?.[f.slot]) throw Error('材质槽不存在')
            model.materials[f.slot].name = 'FrameMarkSlot_' + f.slot
          }
          bytes = binary(model, bin)
        }
        await writeFile(path.join(dir, name), bytes)
        n.asset = name
      } else n.asset = asset(n.asset)
    }
  }
  await writeFile(path.join(dir, 'shot.json'), JSON.stringify(spec))
  return paths
}
