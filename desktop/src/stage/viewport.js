import { selectionBounds } from './selectionBounds.js'
import { prepareAreaLights, stageLoaders } from './loaders.js'
import * as T from 'three'
import { irisMaps, irisSize } from '../../desktop/stage/iris.mjs'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { clone } from 'three/addons/utils/SkeletonUtils.js'
import { captureHeadPath, createLightRig, measureLightAnchor } from '../../desktop/stage/lighting.mjs'
import {
  at,
  evaluate,
  motionSet,
  cameraAt,
  physics,
  scatter,
  deg,
  rad,
  rotation,
  textureSlots,
} from '../../desktop/stage/timeline.mjs'
import { tile, tileSize } from '../../desktop/stage/material.mjs'
import { inspectSurfaces, spareMaps } from '../../desktop/stage/finish.mjs'
import { characterFinishes, characterReport, activeSlot } from '../../desktop/stage/character.mjs'
import { buildField } from './field.js'
import { instancePages } from './pages.js'
import { generators, fieldKey } from '../../desktop/stage/world.mjs'
import { motionContext } from '../../desktop/stage/secondary.mjs'
import { gestureControls } from '../../desktop/stage/gesture.mjs'
import { performer } from '../../desktop/stage/pose.mjs'
import { makeDirector, directionSubjects } from '../../desktop/stage/direction.mjs'
import { lensPreview } from './lens.js'
import { planarPreview } from './planar.js'
import { sunBounce } from './bounce.js'
import { nativeLighting } from './native.js'
import { detailLevels } from './detail.js'
import { geometryStream, loadModel } from './geometry.js'
import { virtualTextures } from './virtual-texture.js'

const vec = (xyz) => new T.Vector3(...xyz)
const geometric = {
  box: () => new T.BoxGeometry(),
  sphere: () => new T.SphereGeometry(0.5, 40, 24),
  plane: () => new T.PlaneGeometry().rotateX(-Math.PI / 2),
  cylinder: () => new T.CylinderGeometry(0.5, 0.5, 1, 64),
  torus: () => new T.TorusGeometry(0.42, 0.08, 16, 80).rotateX(-Math.PI / 2),
  particles: (n) => new T.BufferGeometry().setFromPoints(scatter(n.count, n.seed).map(vec)),
  smoke: () => new T.BoxGeometry(),
}
const solids = new Set(['box', 'sphere', 'cylinder', 'torus', 'plane'])
// Only rigid, opaque, untextured primitives can share this material. Any
// animated material stays independently editable, as do transparent sort keys.
function solidKey(n) {
  if (
    !solids.has(n.kind) ||
    n.opacity < 1 ||
    n.skin ||
    n.optics?.transmission ||
    n.layers?.length ||
    textureSlots.some((k) => n[k])
  )
    return
  if (n.keys?.some((key) => ['opacity', 'color', 'glow', 'rough', 'metal'].some((k) => key[k] != null))) return
  return JSON.stringify([n.kind, n.color, n.glow || 0, n.rough ?? 0.55, n.metal || 0, n.optics])
}

function applyEyeLayers(mat, finish, own) {
  if (finish.glint != null) {
    mat.opacity *= finish.glint
    mat.transparent = true
    mat.depthWrite = false
    mat.alphaTest = 0
    mat.visible = mat.opacity > 0
  }
  if (!finish.iris) return
  const { colour, normal } = irisMaps(finish.iris)
  const texture = (bytes, space) => {
    const map = new T.DataTexture(bytes, irisSize, irisSize)
    map.colorSpace = space
    map.magFilter = T.LinearFilter
    map.minFilter = T.LinearMipmapLinearFilter
    map.generateMipmaps = map.needsUpdate = true
    own.push(map)
    return map
  }
  mat.map = mat.emissiveMap = texture(colour, T.SRGBColorSpace)
  mat.color.setScalar(1)
  mat.emissive.setScalar(finish.iris.lift)
  mat.emissiveIntensity = 1
  mat.clearcoatNormalMap = texture(normal, T.NoColorSpace)
  mat.clearcoatNormalScale.set(1, 1)
  mat.clearcoat = 1
  mat.clearcoatRoughness = .09
  mat.clearcoatMap = mat.clearcoatRoughnessMap = null
}

function applyOptics(mat, options) {
  if (!options) return
  for (const [key, property, map] of [
    ['roughness', 'roughness', 'roughnessMap'],
    ['metallic', 'metalness', 'metalnessMap'],
    ['coat', 'clearcoat', 'clearcoatMap'],
    ['coatRough', 'clearcoatRoughness', 'clearcoatRoughnessMap'],
    ['transmission', 'transmission', 'transmissionMap'],
    ['anisotropy', 'anisotropy', 'anisotropyMap'],
    ['ior', 'ior'],
  ]) {
    if (options[key] == null) continue
    mat[property] = options[key]
    if (map) mat[map] = null
  }
  if (options.anisoAngle != null) mat.anisotropyRotation = rad(options.anisoAngle)
  // Screen-space refraction uses a proxy thickness. Cycles traces the
  // actual distance between entry and exit surfaces for the final frame.
  if (options.transmission && !mat.thickness) mat.thickness = 1
  if (options.absorptionDistance != null) {
    mat.attenuationDistance = options.absorptionDistance || Infinity
    mat.attenuationColor.set(options.absorptionColor || '#ffffff')
  }
}

function disposeTree(tree) {
  tree.traverse((o) => {
    o.geometry?.dispose()
    for (const m of [o.material].flat().filter(Boolean)) {
      for (const tex of Object.values(m).filter((x) => x?.isTexture)) {
        tex.dispose()
        tex.image?.close?.()
      }
      m.dispose()
    }
    o.shadow?.dispose()
    o.skeleton?.dispose()
  })
}
const lensFov = (lens, ratio, sensor = 36) => deg(2 * Math.atan(sensor / (2 * lens * ratio)))
const look = (o, n) => {
  o.position.fromArray(n.p)
  if (n.target) o.quaternion.setFromRotationMatrix(new T.Matrix4().lookAt(o.position, vec(n.target), o.up))
  else o.quaternion.copy(rotation(n))
  o.scale.fromArray(n.s)
}
// Only a change to the object's construction needs a new GPU resource or
// mixer. Transforms, lighting, camera and material values are sampled in seek.
function shapeKey(n, models, textures) {
  return JSON.stringify([
    n.kind,
    fieldKey(n),
    n.scatterAsset,
    models.has(n.scatterAsset),
    n.asset,
    !!n.color,
    textureSlots.map((k) => (n[k] && textures.has(n[k]) ? n[k] : null)),
    models.has(n.asset),
    n.actions?.map((c) => models.has(c.asset)),
    n.layers,
    n.repeat,
    n.normalStrength,
    n.scratches,
    n.displacement,
    n.finishes?.map((s) => textureSlots.map((k) => !!s[k] && textures.has(s[k]))),
    n.skin, n.optics, n.finishes, n.characterLook,
    n.count, n.seed, n.actions,
    !!(n.direction || n.ik || n.bones || n.faces || n.drivers?.length || n.secondary),
    n.springs?.length ? [n.springs, n.keys, n.bones, n.ik, n.p, n.r, n.s] : null,
  ])
}
// The sun's position sets its direction. Centre the orthographic shadow
// projection on the filmed area, even when the set is far from the origin.
function fitSun(light, camera, n) {
  const shadow = light.shadow
  const map = shadow.camera
  const distance = n.target ? vec(n.target).distanceTo(vec(n.p)) : n.focus
  const span = T.MathUtils.clamp(distance * Math.max(0.8, (n.sensor || 36) / n.lens), 2, 1500)
  const center = camera
    .getWorldDirection(new T.Vector3())
    .multiplyScalar(distance * 0.8)
    .add(camera.getWorldPosition(new T.Vector3()))
  light.getWorldPosition(map.position)
  map.lookAt(light.target.getWorldPosition(new T.Vector3()))
  map.updateMatrixWorld()
  center.applyMatrix4(map.matrixWorldInverse)
  const texel = (2 * span) / shadow.mapSize.x
  const x = Math.round(center.x / texel) * texel
  const y = Math.round(center.y / texel) * texel
  Object.assign(map, {
    left: x - span,
    right: x + span,
    top: y + span,
    bottom: y - span,
    near: -center.z - Math.max(50, span * 3),
    far: -center.z + span * 2,
  })
  shadow.normalBias = texel * 0.8
  map.updateProjectionMatrix()
}
export function viewport(canvas, events) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false })
  renderer.shadowMap.enabled = true
  renderer.shadowMap.autoUpdate = false
  renderer.info.autoReset = false
  renderer.shadowMap.type = T.PCFShadowMap
  renderer.toneMapping = T.AgXToneMapping
  renderer.autoClear = false
  const lens = lensPreview(renderer)
  const planar = planarPreview(renderer)
  const bounce = sunBounce(renderer)
  const levels = detailLevels(invalidateDetail)
  const geometry = geometryStream(renderer, invalidate, events.issue)
  const virtual = virtualTextures(renderer, invalidate)
  const native = nativeLighting(renderer, invalidate, events.issue, geometry, virtual.originalMap)
  const pages = instancePages()
  const scene = new T.Scene(),
    editor = new T.PerspectiveCamera(45, 1, 0.012, 20000)
  const grid = new T.GridHelper(100, 100, 0x889bab, 0x6c7582)
  grid.material.transparent = true
  grid.material.opacity = 0.36
  grid.position.y = 0.005
  const tools = new T.Group(),
    updateBounds = selectionBounds(tools)
  const sunFill = new T.HemisphereLight(0xffffff, 0x70604b, 1)
  const ortho = new T.OrthographicCamera(-5, 5, 5, -5, 0.01, 20000)
  scene.add(tools, sunFill)
  const orbit = new OrbitControls(editor, canvas),
    control = new TransformControls(editor, canvas)
  editor.position.set(4, 3, 6)
  orbit.target.set(0, 1, 0)
  orbit.update()
  tools.add(grid, control.getHelper())
  let dirty = true,
    dead = false,
    loading,
    epoch = 0,
    shot,
    sim,
    frame = 0,
    total = 1,
    ratio = 16 / 9,
    primary,
    mode = 'perspective',
    snap = false
  let models = new Map(),
    records = new Map(),
    textures = new Map(),
    picked = [],
    viewCam = editor,
    pathLine
  let drag = false,
    down,
    quality = 'balanced',
    gizmo = 'translate',
    showGrid = true,
    nativePreview = false,
    hasTransmission = false,
    shapesMove = false,
    lampsMove = false,
    movingRoots = new Set(),
    wasPlaying = false,
    preview = true
  let skeleton,
    showBones = false,
    pinIndex = -1,
    pin
  const batches = []
  const solidGeometry = new Map()
  let instancesDirty = false,
    movingInstances = false,
    motion, direct, directedActors, dynamics
  function clearBatches() {
    geometry.clear()
    for (const { instanced, parts } of batches) {
      for (const part of parts) part.layers.set(0)
      instanced.removeFromParent()
      instanced.dispose()
    }
    batches.length = 0
  }
  // Keep independent scene nodes for transforms, bounds and picking. Draw repeated
  // rigid meshes with one GPU submission per geometry and material pair.
  function batchStaticMeshes() {
    const groups = new Map()
    const previews = new Map()
    for (const { o, modelRoot, pose, groupKey, n } of records.values()) {
      if (groupKey) {
        if (!groups.has(groupKey)) groups.set(groupKey, [])
        groups.get(groupKey).push(o)
        continue
      }
      if (!modelRoot || pose) continue
      modelRoot.traverseVisible((mesh) => {
        if (geometry.track(mesh)) {
          if (n.color || n.finishes?.length || n.characterLook) return
          const layout = Object.entries(mesh.geometry.attributes).map(([key, a]) => [
            key, a.itemSize, a.normalized, a.array.constructor.name,
          ])
          const key = mesh.material.uuid + JSON.stringify(layout)
          if (!previews.has(key)) previews.set(key, [])
          previews.get(key).push(mesh)
          return
        }
        if (
          !mesh.isMesh ||
          mesh.isSkinnedMesh ||
          mesh.isInstancedMesh ||
          mesh.morphTargetInfluences ||
          Array.isArray(mesh.material) ||
          mesh.material.transparent ||
          mesh.material.transmission > 0
        )
          return
        const key = mesh.geometry.uuid + mesh.material.uuid
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(mesh)
      })
    }
    // Batch the small preview geometries once per material. High detail
    // replaces individual instances without reserving full-size GPU slots.
    for (const [key, parts] of [...groups, ...previews]) {
      const preview = previews.has(key)
      if (parts.length < (preview ? 8 : 2)) continue
      const source = parts[0]
      const geo = source.geometry
      const vertices = geo.attributes.position.count
      const indices = geo.index?.count ?? vertices
      let instanced, detail
      // Dense sets need per-instance rejection, including a separate
      // frustum for the light. Keep small sets on the compact instanced path.
      if (preview) {
        const unique = [...new Set(parts.map((part) => part.geometry))]
        instanced = new T.BatchedMesh(
          parts.length,
          unique.reduce((sum, g) => sum + g.attributes.position.count, 0),
          unique.reduce((sum, g) => sum + g.index.count, 0),
          source.material,
        )
        instanced.sortObjects = false
        const ids = new Map(unique.map((g) => [g, instanced.addGeometry(g)]))
        for (const part of parts) instanced.addInstance(ids.get(part.geometry))
      } else if (indices * parts.length >= 300000) {
        if (parts.length >= 4) detail = levels.prepare(geo)
        const extra = (n) => (detail ? Math.floor(n / 3) : 0)
        instanced = new T.BatchedMesh(
          parts.length,
          vertices + extra(vertices),
          indices + extra(indices),
          source.material,
        )
        instanced.sortObjects = false
        const id = instanced.addGeometry(geo)
        for (let i = 0; i < parts.length; i++) instanced.addInstance(id)
      } else {
        instanced = new T.InstancedMesh(geo, source.material, parts.length)
        instanced.instanceMatrix.setUsage(T.DynamicDrawUsage)
      }
      instanced.castShadow = source.castShadow
      instanced.receiveShadow = source.receiveShadow
      instanced.frustumCulled = false
      for (const part of parts) part.layers.set(31)
      batches.push({ instanced, parts, detail, preview })
      scene.add(instanced)
    }
  }
  function updateInstances() {
    if (!instancesDirty || !batches.length) return
    instancesDirty = false
    scene.updateMatrixWorld()
    for (const { instanced, parts, preview } of batches) {
      let count = 0
      for (const [i, part] of parts.entries()) {
        let parent = part
        while (parent && parent.visible) parent = parent.parent
        if (instanced.isBatchedMesh) {
          const batched = !preview || (geometry.isPreview(part) && part.matrixWorld.determinant() > 0)
          if (preview) part.layers.set(batched ? 31 : 0)
          instanced.setVisibleAt(i, !parent && batched)
          if (!parent && batched) instanced.setMatrixAt(i, part.matrixWorld)
        } else if (!parent) instanced.setMatrixAt(count++, part.matrixWorld)
      }
      if (instanced.isInstancedMesh) {
        instanced.count = count
        instanced.instanceMatrix.needsUpdate = true
      }
    }
  }
  const raster = new T.TextureLoader(),
    { hdr, loader } = stageLoaders(raster)
  function invalidate() {
    dirty = true
  }
  function invalidateScene() {
    native.reset()
    virtual.reset()
    invalidateDetail()
  }
  // Only the raster batches exchange their geometry IDs when an LOD
  // arrives. The ray scene reads the source meshes, including off-screen
  // reflectors, so rebuilding it here can abort a full scene upload.
  function invalidateDetail() {
    geometry.occlusion.reset()
    lens.temporal.reset()
    instancesDirty = true
    renderer.shadowMap.needsUpdate = true
    invalidate()
  }
  const resize = new ResizeObserver(invalidate)
  resize.observe(canvas)
  orbit.addEventListener('change', invalidate)
  control.addEventListener('change', invalidate)
  control.addEventListener('objectChange', invalidateScene)
  control.addEventListener('dragging-changed', ({ value }) => {
    orbit.enabled = !value && mode !== 'camera'
    drag = value
    if (value) down = null
  })
  control.addEventListener('mouseUp', () => {
    const o = control.object
    if (!o) return
    if (o === pin) {
      events.movePin(pinIndex, pin.position.toArray())
      return
    }
    const patch = {}
    if (gizmo === 'translate') {
      patch.p = o.position.toArray()
      if (primary?.lightRig && primary.follow) {
        const base = at(shot.nodes.find((n) => n.id === primary.id), frame).p
        patch.p = patch.p.map((v, i) => v - primary.p[i] + base[i])
      }
    }
    if (gizmo === 'scale') patch.s = o.scale.toArray().map((n) => Math.max(0.0001, n))
    if (gizmo === 'rotate') {
      if (primary?.target)
        patch.target = new T.Vector3(0, 0, -Math.max(0.1, vec(primary.target).distanceTo(o.position)))
          .applyQuaternion(o.quaternion)
          .add(o.position)
          .toArray()
      else patch.r = o.rotation.toArray().slice(0, 3).map(deg)
    }
    events.move(patch)
  })
  const onDown = (e) => {
    if (!control.axis && e.button === 0) down = [e.clientX, e.clientY]
  }
  const onUp = async (e) => {
    if (!down || drag || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return
    down = null
    const r = canvas.getBoundingClientRect()
    const ray = new T.Raycaster()
    ray.layers.enable(31)
    let x = (e.clientX - r.x) / r.width,
      y = (e.clientY - r.y) / r.height
    if (mode === 'camera') {
      const w = Math.min(r.width, r.height * ratio),
        h = w / ratio
      x = ((x - 0.5) * r.width) / w + 0.5
      y = ((y - 0.5) * r.height) / h + 0.5
    }
    ray.setFromCamera({ x: x * 2 - 1, y: 1 - y * 2 }, viewCam)
    const generation = epoch
    const hits = await geometry.intersections(
      ray,
      [...records.values()].map((rec) => rec.o),
    )
    if (dead || generation !== epoch || !hits) return
    for (const hit of hits) {
      let o = hit.object,
        visible = true,
        id
      while (o) {
        visible = visible && o.visible
        if (!id) id = o.userData.stageId
        o = o.parent
      }
      const rec = records.get(id)
      if (visible && rec && !rec.n.locked && !(mode === 'camera' && rec.marker)) {
        events.select(id, e.shiftKey || e.metaKey || e.ctrlKey)
        return
      }
    }
    events.select(null)
  }
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointerup', onUp)
  // Reuse a small, separate target. Capturing never changes the live shot camera.
  let thumbRenderer
  async function thumbnail(asset) {
    const model = asset.type === 'model'
    const existing = (model ? models : textures).get(asset.id)
    const item = existing || (await (model ? loadModel(asset, loader) : hdr.loadAsync(asset.url)))
    const previewScene = new T.Scene()
    try {
      if (dead) return
      if (!thumbRenderer) {
        thumbRenderer = new T.WebGLRenderer({ antialias: true })
        thumbRenderer.setSize(224, 140)
        thumbRenderer.toneMapping = T.AgXToneMapping
      }
      const camera = new T.PerspectiveCamera(34, 1.6, 0.0001, 1e6)
      if (model) {
        const object = item.scene
        const box = new T.Box3().setFromObject(object)
        if (box.isEmpty()) return
        const center = box.getCenter(new T.Vector3())
        const size = box.getSize(new T.Vector3())
        camera.position
          .set(0.66, 0.46, 1)
          .normalize()
          .multiplyScalar(Math.max(size.y, size.x * 0.72, size.z * 0.72) * 2.24)
          .add(center)
        camera.lookAt(center)
        const sun = new T.DirectionalLight(0xffe9d2, 4)
        sun.position.set(2, 4, 3)
        const rim = new T.DirectionalLight(0xcce1ff, 5)
        rim.position.set(-2, 2, -4)
        previewScene.background = new T.Color(0x252c37)
        previewScene.add(object, sun, rim, new T.HemisphereLight(0xe7f2ff, 0xbfaa9c, 2.5))
      } else {
        item.mapping = T.EquirectangularReflectionMapping
        previewScene.background = item
        camera.fov = 78
        camera.updateProjectionMatrix()
      }
      thumbRenderer.render(previewScene, camera)
      return thumbRenderer.domElement.toDataURL('image/webp', 0.88)
    } finally {
      if (model) item.scene.removeFromParent()
      if (!existing) {
        if (model) disposeTree(item.scene)
        else item.dispose()
      }
    }
  }
  function clearRig() {
    for (const helper of [pin, skeleton]) {
      if (!helper) continue
      helper.removeFromParent()
      disposeTree(helper)
    }
    pin = skeleton = null
  }
  function detachSelection() {
    control.detach()
    clearRig()
    if (pathLine) {
      pathLine.removeFromParent()
      disposeTree(pathLine)
      pathLine = null
    }
  }
  function release({ o, lightTarget, own }) {
    o.removeFromParent()
    lightTarget?.removeFromParent()
    own.forEach((v) => v.dispose())
    o.traverse((v) => {
      v.skeleton?.dispose()
      v.shadow?.dispose()
    })
  }
  function fit(id) {
    const o = records.get(id)?.o
    if (!o) return
    const box = new T.Box3().setFromObject(o),
      center = box.getCenter(new T.Vector3())
    if (box.isEmpty()) o.getWorldPosition(center)
    const distance = Math.max(0.45, box.getSize(new T.Vector3()).length() * 1.1)
    editor.position.sub(orbit.target).normalize().multiplyScalar(distance).add(center)
    orbit.target.copy(center)
    orbit.update()
    invalidate()
  }
  function align() {
    const cam = records.get(cameraAt(shot, frame))
    if (!cam) return
    const n = cam.n
    cam.o.getWorldPosition(editor.position)
    editor.fov = lensFov(n.lens, ratio, n.sensor)
    orbit.target.copy(
      cam.o
        .getWorldDirection(new T.Vector3())
        .multiplyScalar(n.target ? vec(n.target).distanceTo(vec(n.p)) : n.focus)
        .add(editor.position),
    )
    orbit.update()
    invalidate()
  }
  function select(ids) {
    picked = ids
    const rec = records.get(ids.at(-1))
    primary = rec?.n
    detachSelection()
    events.focus?.(primary?.focus)
    if (rec?.n.kind === 'model' && mode !== 'camera') {
      if (showBones) {
        skeleton = new T.SkeletonHelper(rec.o)
        skeleton.material.depthTest = false
        skeleton.renderOrder = 100
        tools.add(skeleton)
      }
      const target = rec.n.ik?.[pinIndex]
      if (target && !rec.n.locked) {
        pin = new T.Mesh(
          new T.OctahedronGeometry(0.065),
          new T.MeshBasicMaterial({ color: 0xffb04a, depthTest: false, wireframe: true }),
        )
        pin.renderOrder = 110
        pin.position.fromArray(at(target, frame).p)
        rec.o.add(pin)
      }
    }
    control.setMode(pin ? 'translate' : gizmo)
    if (!rec || rec.n.locked || mode === 'camera') control.detach()
    else control.attach(pin || rec.o)
    if (primary?.keys?.filter((k) => k.p).length > 1) {
      const pts = Array.from({ length: 80 }, (_, i) => {
        const n = evaluate(shot, Math.round(((total - 1) * i) / 79), sim).find((v) => v.id === primary.id)
        const point = vec(n.p)
        if (n.parent) records.get(n.parent)?.o.localToWorld(point)
        return point
      })
      pathLine = new T.Line(new T.BufferGeometry().setFromPoints(pts), new T.LineBasicMaterial({ color: 0xffc357 }))
      tools.add(pathLine)
    }
    invalidate()
  }
  function configure(opts) {
    showBones = opts.bones
    pinIndex = opts.pin
    mode = opts.mode
    quality = opts.quality
    gizmo = opts.gizmo
    showGrid = opts.grid
    preview = opts.preview
    nativePreview = opts.native
    snap = opts.snap
    orbit.enabled = mode !== 'camera' && !drag
    orbit.enableRotate = mode === 'perspective'
    if (orbit.object !== (orbit.enableRotate ? editor : ortho)) orbit.object = orbit.enableRotate ? editor : ortho
    if (['front', 'side', 'top'].includes(mode)) {
      ortho.position
        .copy(orbit.target)
        .add(vec(mode === 'front' ? [0, 0, 1500] : mode === 'side' ? [1500, 0, 0] : [0, 1500, 0.0001]))
      ortho.lookAt(orbit.target)
      control.camera = ortho
    } else control.camera = editor
    control.setMode(gizmo)
    control.setSpace(opts.local ? 'local' : 'world')
    control.setTranslationSnap(snap ? 0.25 : null)
    control.setRotationSnap(snap ? Math.PI / 12 : null)
    control.setScaleSnap(snap ? 0.1 : null)
    grid.visible = showGrid
    renderer.shadowMap.enabled = quality !== 'draft'
    renderer.shadowMap.needsUpdate = true
    select(picked)
    invalidate()
  }
  function surface(n, own) {
    const Shader = n.skin || n.optics ? T.MeshPhysicalMaterial : T.MeshStandardMaterial
    const mat = new Shader({
      color: n.color,
      metalness: n.metal || 0,
      roughness: n.rough ?? 0.55,
      emissive: n.color,
      emissiveIntensity: n.glow || 0,
      transparent: n.opacity < 1,
      opacity: n.opacity ?? 1,
      side: T.DoubleSide,
    })
    if (mat.isMeshPhysicalMaterial) mat.clearcoatRoughness = 0.1
    applyOptics(mat, n.optics)
    applyMaps(mat, n, own)
    if (n.skin) {
      mat.sheen = n.skin
      mat.sheenColor.set(n.color)
    }
    return mat
  }
  function applyMaps(mat, n, own) {
    const channel = {
      map: 'map',
      normal: 'normalMap',
      microNormal: 'normalMap',
      roughMap: 'roughnessMap',
      metalMap: 'metalnessMap',
      occlusionMap: 'aoMap',
      emissionMap: 'emissiveMap',
      coatRoughMap: 'clearcoatRoughnessMap',
      heightMap: 'bumpMap',
      scratchMap: n.heightMap ? null : 'bumpMap',
    }
    for (const key of textureSlots) {
      if (!channel[key]) continue
      let texture
      if (key === 'map' && n.layers?.length) {
        texture = new T.DataTexture(tile(n.layers), tileSize, tileSize)
        texture.magFilter = T.LinearFilter
        texture.minFilter = T.LinearMipmapLinearFilter
        texture.generateMipmaps = true
      } else if (n[key]) texture = textures.get(n[key])?.clone()
      if (!texture) continue
      if (n.slot != null) texture.flipY = false
      texture.colorSpace = key === 'map' || key === 'emissionMap' ? T.SRGBColorSpace : T.NoColorSpace
      texture.wrapS = texture.wrapT = T.RepeatWrapping
      texture.repeat.setScalar(n.repeat ?? 1)
      texture.needsUpdate = true
      if (key === 'microNormal' && mat.normalMap) {
        // Sample in UV0 independently of an imported normal's KHR_texture_transform.
        mat.stageMicro = { texture, repeat: n.repeat ?? 1, strength: n.microStrength ?? 0.3 }
        mat.defines.STAGE_MICRO = 1
      } else mat[channel[key]] = texture
      if (n.replaceMaps) {
        if (key === 'roughMap') mat.roughness = 1
        if (key === 'metalMap') mat.metalness = 1
        if (key === 'coatRoughMap') mat.clearcoatRoughness = 1
      }
      if (key === 'scratchMap') mat.bumpScale = -(n.scratches ?? 0.15) * 0.000029
      if (key === 'heightMap') mat.bumpScale = n.displacement ?? .0001
      if (key === 'normal') mat.normalScale?.setScalar(n.normalStrength ?? 1)
      if (key === 'microNormal' && !mat.stageMicro) mat.normalScale.setScalar(n.microStrength ?? 0.3)
      own.push(texture)
    }
  }
  const fogHeight = { value: 0 }
  // Use view-space vertex positions after skinning and instancing. Keep the
  // original Three fog for existing shots and share one uniform across meshes.
  function atmosphericFog(shader, target) {
    if (this.stageMicro) {
      const { texture, repeat, strength } = this.stageMicro
      shader.uniforms.stageMicroMap = { value: texture }
      shader.uniforms.stageMicroScale = { value: new T.Vector2(repeat, strength) }
      shader.vertexShader = 'varying vec2 stageMicroUv;\n' + shader.vertexShader.replace(
        '#include <uv_vertex>', '#include <uv_vertex>\nstageMicroUv = uv;')
      const normals = T.ShaderChunk.normal_fragment_maps.replace('mapN.xy *= normalScale;',
        'mapN.xy += (texture2D(stageMicroMap, stageMicroUv * stageMicroScale.x).xy * 2.0 - 1.0) * stageMicroScale.y;\nmapN.xy *= normalScale;')
      shader.fragmentShader = 'uniform sampler2D stageMicroMap; uniform vec2 stageMicroScale; varying vec2 stageMicroUv;\n' +
        shader.fragmentShader.replace('#include <normal_fragment_maps>', normals)
    }
    bounce.patch(shader)
    native.patch(shader)
    if (target === renderer) virtual.patch(this, shader)
    shader.uniforms.stageFogHeight = fogHeight
    shader.vertexShader =
      'varying float stageAltitude;\n' +
      shader.vertexShader.replace(
        '#include <fog_vertex>',
        `#include <fog_vertex>
       stageAltitude = cameraPosition.y + (vec4(mvPosition.xyz, 0.) * viewMatrix).y;`,
      )
    shader.fragmentShader =
      'varying float stageAltitude; uniform float stageFogHeight;\n' +
      shader.fragmentShader.replace(
        '#include <fog_fragment>',
        `
        #if defined(USE_FOG) && defined(FOG_EXP2)
          float weight = .16 + .84 * clamp(1. - stageAltitude / max(stageFogHeight, .0001), 0., 1.);
          float depth = fogDensity * vFogDepth;
          float air = stageFogHeight > 0. ? (1. - exp(-depth)) * weight : 1. - exp(-depth * depth);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, air);
        #else
          #include <fog_fragment>
        #endif`,
      )
  }
  function make(n) {
    let o, marker, pose, lightTarget, material, modelRoot
    const own = []
    if (n.kind === 'camera') o = new T.PerspectiveCamera(45, ratio, 0.01, 20000)
    else if (n.kind === 'sun') o = new T.DirectionalLight()
    else if (n.kind === 'point') o = new T.PointLight()
    else if (n.kind === 'area') o = new T.RectAreaLight()
    else if (n.kind === 'spot') o = new T.SpotLight()
    else if (n.kind === 'model' && models.has(n.asset)) {
      const gltf = models.get(n.asset)
      o = new T.Group()
      const root = clone(gltf.scene)
      modelRoot = root
      o.add(root)
      if (n.color) {
        material = surface(n, own)
        own.push(material)
      }
      const localMaterials = new Map()
      const finishes = n.characterLook ? characterFinishes(n) : n.finishes
      root.traverse((v) => {
        if (v.isMesh) {
          v.castShadow = v.receiveShadow = true
          if (material) v.material = material
          else if (finishes?.length) {
            const source = v.material
            const slot = gltf.parser.associations.get(source)?.materials
            const finish = finishes.find((s) => s.slot === slot)
            const look = n.characterLook?.slots[slot]
            if ((source.isMeshStandardMaterial || (source.isMeshBasicMaterial && (finish?.iris || (look && activeSlot(look))))) &&
                finish && finish.style !== 'collision') {
              if (!localMaterials.has(source)) {
                const mat = source.isMeshPhysicalMaterial ? source.clone() : new T.MeshPhysicalMaterial()
                if (source.isMeshBasicMaterial) {
                  mat.color.copy(source.color)
                  for (const k of ['map','alphaMap','side','alphaTest','transparent','opacity','depthWrite','vertexColors'])
                    mat[k] = source[k]
                } else if (!source.isMeshPhysicalMaterial) {
                  const defines = mat.defines
                  T.MeshStandardMaterial.prototype.copy.call(mat, source)
                  mat.defines = defines
                }
                if (look && activeSlot(look)) {
                  if (look.emission) {
                    if (mat.emissiveMap && Math.max(...mat.color.toArray()) < .005) {
                      mat.map ??= mat.emissiveMap
                      mat.color.setScalar(1)
                    }
                    mat.emissiveIntensity = 0
                    mat.emissiveMap = null
                  }
                  if (look.flipY && mat.normalMap) mat.normalScale.y *= -1
                  if (look.role === 'eye' && look.iris && mat.map && (!mat.emissiveIntensity || !mat.emissive.getHex())) {
                    mat.emissiveMap = mat.map
                    mat.emissive.setScalar(look.iris)
                    mat.emissiveIntensity = 1
                  }
                  if (look.alpha !== 'source') {
                    mat.transparent = look.alpha === 'BLEND'
                    mat.alphaTest = look.alpha === 'MASK' ? .5 : 0
                    mat.depthWrite = !mat.transparent
                    if (look.alpha === 'OPAQUE') mat.opacity = 1
                  }
                }
                if (finish.style === 'hair') {
                  mat.anisotropy = finish.weight
                  mat.anisotropyRotation = Math.PI / 2
                } else if (finish.style !== 'optics') {
                  if (finish.style === 'skin' && finish.portrait) {
                    const { warmth, specular } = finish.portrait
                    mat.color.multiply(new T.Color(1 + .07 * warmth, 1 - .18 * warmth, 1 - .23 * warmth))
                    mat.specularIntensity = Math.min(1, 2 * specular)
                  }
                  mat.sheen = finish.weight
                  mat.sheenColor.copy(mat.color)
                  mat.sheenRoughness = finish.style === 'skin' ? 0.48 : 0.8
                }
                applyEyeLayers(mat, finish, own)
                applyOptics(mat, finish.optics)
                if (finish.style === 'hair' && finish.portrait) mat.anisotropyRotation = rad(finish.portrait.flow)
                applyMaps(mat, finish, own)
                own.push(mat)
                localMaterials.set(source, mat)
              }
              v.material = localMaterials.get(source)
            }
          }
          v.material.onBeforeCompile = atmosphericFog
        }
        if (v.isLight) v.visible = false
      })
      if (n.direction || n.actions?.length || n.ik || n.bones || n.faces || n.drivers?.length || n.springs?.length || n.secondary?.chains.length)
        pose = performer({ ...gltf, scene: root }, models)
    } else if (Object.hasOwn(generators, n.kind)) {
      material = surface(n, own)
      material.onBeforeCompile = atmosphericFog
      own.push(material)
      const field = buildField(n, material, own, atmosphericFog, models.get(n.scatterAsset)?.scene, pages)
      o = field.root
      pose = field.animate
    } else if (geometric[n.kind]) {
      const shared = solids.has(n.kind)
      const geo = solidGeometry.get(n.kind) || geometric[n.kind](n)
      if (shared) solidGeometry.set(n.kind, geo)
      else own.push(geo)
      material =
        n.kind === 'particles'
          ? new T.PointsMaterial({ size: n.size * 2, color: n.color, transparent: true, opacity: n.opacity })
          : surface(n, own)
      o = n.kind === 'particles' ? new T.Points(geo, material) : new T.Mesh(geo, material)
      material.onBeforeCompile = atmosphericFog
      o.castShadow = n.kind !== 'plane' && n.kind !== 'smoke'
      o.receiveShadow = true
      own.push(material)
    } else o = new T.Group()
    if (o.isLight || o.isCamera) {
      const geo = o.isCamera ? new T.ConeGeometry(0.21, 0.34, 4).rotateX(Math.PI / 2) : new T.OctahedronGeometry(0.16)
      const paint = new T.MeshBasicMaterial({ color: o.isCamera ? 0x60d5ff : 0xffcc63, wireframe: true })
      own.push(geo, paint)
      marker = new T.Mesh(geo, paint)
      o.add(marker)
      if (o.target) {
        lightTarget = o.target
        scene.add(lightTarget)
      }
      if (o.isDirectionalLight) {
        o.castShadow = true
        o.shadow.mapSize.set(2048, 2048)
      }
    }
    o.userData.stageId = n.id
    const reflector = n.id === shot.mirror && (n.kind === 'water' || n.kind === 'plane')
    if (reflector) planar.attach(material, atmosphericFog)
    records.set(n.id, {
      o, n, own,
      marker,
      pose,
      lightTarget,
      material,
      modelRoot,
      surface: reflector ? (o.isMesh ? o : o.children[0]) : null,
      groupKey: reflector ? undefined : solidKey(n),
      shape: shapeKey(n, models, textures),
    })
    scene.add(o)
  }
  function prepareMotion() {
    motion = motionSet(shot, records)
    direct = makeDirector(shot, models, sim, ratio)
    dynamics = shot.nodes.some(n=>n.secondary) && motionContext(shot, sim, direct)
    const movers = new Set(motion.nodes.map((n) => records.get(n.id).o))
    movingRoots = new Set()
    shapesMove = lampsMove = false
    for (const n of motion.nodes) {
      const { o, pose } = records.get(n.id)
      if (!pose && !n.direction && !n.keys?.length && n.physics !== 'dynamic' && !n.wind && !n.track) continue
      if (o.isLight) lampsMove = true
      else if (!o.isCamera) {
        movingRoots.add(o)
        shapesMove = true
        if (n.kind === 'group') lampsMove = true
      }
    }
    lens.temporal.track(shot.temporalAA ? movingRoots : [])
    movingInstances = batches.some(({ parts }) =>
      parts.some((part) => {
        for (let o = part; o; o = o.parent) if (movers.has(o)) return true
        return false
      }),
    )
  }
  function seek(f, full = false) {
    if (full) {
      native.reset()
      lens.temporal.reset()
      geometry.occlusion.reset()
      virtual.reset()
    }
    frame = f
    if (!shot || !records.size) return
    const evaluated = evaluate(full ? shot : motion, frame, sim)
    const directed = direct?.(evaluated,frame)
    directedActors = directed?.actors
    for (const n of evaluated) {
      const rec = records.get(n.id)
      if (!rec) continue
      rec.n = n
      if (n.id === primary?.id) {
        primary = n
        if (n.kind === 'camera') events.focus?.(n.focus)
        if (pin && !drag && n.ik?.[pinIndex]) pin.position.fromArray(at(n.ik[pinIndex], f).p)
      }
      const { o, pose, material } = rec
      if (!drag || control.object !== o) look(o, n)
      if (n.wind) o.position.addScaledVector(vec(n.wind), f / 30)
      o.visible = !n.hidden || o.isCamera
      if (o.isCamera) {
        o.fov = lensFov(n.lens, ratio, n.sensor)
        o.aspect = ratio
        o.updateProjectionMatrix()
      }
      if (o.isLight) {
        o.color.set(n.color)
        if (o.isRectAreaLight) {
          o.width = n.size
          o.height = n.areaHeight ?? n.size
          // The raster preview cannot separate glossy rays or trace flags.
          // Never turn either into an extra diffuse lamp.
          o.intensity = n.lightMode === 'flag' || n.lightMode === 'reflection'
            ? 0 : n.power / Math.max(1e-8, o.width * o.height)
        } else o.intensity = n.power * (o.isDirectionalLight ? 1 : 0.095)
        if (o.isSpotLight) {
          o.angle = rad((n.angle || 45) / 2)
          o.penumbra = n.penumbra ?? 0.15
        }
        if (o.target) o.target.position.fromArray(n.target)
      }
      if (material?.emissive) {
        material.color.set(n.layers?.length ? '#ffffff' : n.color)
        material.emissive.set(n.color)
        material.emissiveIntensity = n.glow || 0
        material.roughness = n.rough ?? 0.55
        material.metalness = n.metal || 0
        material.opacity = n.opacity ?? 1
        material.transparent = material.opacity < 1
      } else if (material?.isPointsMaterial) {
        material.size = n.size * 2
        material.color.set(n.color)
        material.opacity = n.opacity
      }
      pose?.(n, f, directed?.actors.get(n.id)?.performance, dynamics)
    }
    if (full || movingInstances) instancesDirty = true
    if (full || motion.nodes.length || shot.cuts?.length) renderer.shadowMap.needsUpdate = true
    invalidate()
  }
  async function sync(data, assets, length, f, aspect, alignOnLoad = false) {
    const generation = ++epoch
    loading?.abort()
    loading = new AbortController()
    const { signal } = loading
    if (data.nodes.some((node) => node.kind === 'area')) {
      await prepareAreaLights()
      if (dead || generation !== epoch) return
    }
    const needed = new Set([data.environment])
    const originals = new Set()
    for (const actor of directionSubjects(data)) originals.add(actor.asset)
    const hidden = new Set(data.nodes.filter((n) => n.hidden).map((n) => n.id))
    for (const id of hidden) for (const n of data.nodes) if (n.parent === id) hidden.add(n.id)
    for (const n of data.nodes) {
      if (hidden.has(n.id)) continue
      if (n.scatterAsset) originals.add(n.scatterAsset)
      if (n.actions?.length || n.ik || n.bones || n.faces || n.drivers?.length || n.springs?.length || n.secondary?.chains.length) originals.add(n.asset)
      for (const action of n.actions || []) originals.add(action.asset)
      for (const id of [
        ...textureSlots.map((k) => n[k]),
        ...(n.finishes || []).flatMap((finish) => textureSlots.map((k) => finish[k])),
        n.asset,
        n.scatterAsset,
        ...(n.actions || []).map((c) => c.asset),
      ])
        if (id) needed.add(id)
    }
    for (const [id, item] of models) {
      if ((item.geometryURL && originals.has(id)) || (item.originalRequired && !originals.has(id))) {
        geometry.release(item)
        virtual.release(item.scene)
        disposeTree(item.scene)
        models.delete(id)
      }
    }
    const queue = assets
      .filter((a) => needed.has(a.id) && !models.has(a.id) && !textures.has(a.id))
      .sort((a, b) => Number(b.type === 'environment') - Number(a.type === 'environment') || a.size - b.size)
    const load = async (a) => {
      const isModel = a.type === 'model'
      try {
        const item = await (isModel
          ? loadModel(a, loader, originals.has(a.id), signal)
          : (a.type === 'environment' ? hdr : raster).loadAsync(a.url))
        if (dead || generation !== epoch) {
          if (isModel) disposeTree(item.scene)
          else item.dispose()
          return
        }
        if (isModel) {
          geometry.retain(item)
          models.set(a.id, item)
        } else {
          if (a.type === 'environment') item.mapping = T.EquirectangularReflectionMapping
          textures.set(a.id, item)
        }
      } catch (err) {
        if (generation === epoch) events.issue('素材读取失败 · ' + a.name + ' ' + err.message)
      }
    }
    // Display the camera, procedural set and cached assets immediately.
    // Limit simultaneous decodes and discard stale results after shot changes.
    const streamed = queue.length > 0
    const simulation = physics(data, length)
    if (streamed) {
      reconcile(data, needed, length, f, aspect, alignOnLoad, simulation)
      select(picked)
      events.streaming?.(0, queue.length)
    }
    for (let i = 0; i < queue.length; i += 3) {
      await Promise.all(queue.slice(i, i + 3).map(load))
      if (dead || generation !== epoch) return
      events.streaming?.(Math.min(queue.length, i + 3), queue.length)
      if (i + 3 < queue.length) {
        reconcile(data, needed, length, frame, aspect, false, simulation)
        select(picked)
        await new Promise((resolve) => requestAnimationFrame(resolve))
        if (dead || generation !== epoch) return
      }
    }
    reconcile(data, needed, length, streamed ? frame : f, aspect, !streamed && alignOnLoad, simulation)
  }
  function reconcile(data, needed, length, f, aspect, alignOnLoad, simulation) {
    // Diff immutable snapshots. Keep source hierarchies and GPU batches alive
    // when an edit only affects values, including animation and the sky.
    for (const [id, item] of models)
      if (!needed.has(id)) {
        geometry.release(item)
        virtual.release(item.scene)
        disposeTree(item.scene)
        models.delete(id)
      }
    for (const [id, item] of textures)
      if (!needed.has(id)) {
        item.dispose()
        textures.delete(id)
      }
    const next = new Map(data.nodes.map((n) => [n.id, n]))
    const replace = new Set()
    for (const [id, rec] of records) {
      const n = next.get(id)
      if (!n || shapeKey(n, models, textures) !== rec.shape || !!rec.surface !== (id === data.mirror)) replace.add(id)
      else if (rec.pose) n.actions = rec.n.actions
    }
    const rebuild =
      replace.size ||
      data.nodes.some((n) => {
        const rec = records.get(n.id)
        return !rec || rec.n.parent !== n.parent || (!rec.surface && rec.groupKey !== solidKey(n))
      })
    if (rebuild) {
      detachSelection()
      clearBatches()
      // Unparent before releasing an old group, so its surviving children
      // keep their own skeletons, shadows and materials.
      for (const { o, lightTarget } of records.values()) {
        o.removeFromParent()
        lightTarget?.removeFromParent()
      }
      for (const id of replace) {
        release(records.get(id))
        records.delete(id)
      }
    }
    const changeBounce = !!shot?.sunBounce !== !!data.sunBounce
    const changeProbes = !!shot?.probeGI !== !!data.probeGI
    shot = data
    total = length
    ratio = aspect
    scene.environment = textures.get(shot.environment) || null
    scene.environmentIntensity = shot.ambient
    const skyGain = 2 ** (shot.skyEV || 0)
    scene.background = scene.environment || new T.Color(shot.sky).multiplyScalar(skyGain)
    scene.backgroundIntensity = shot.ambient * skyGain
    scene.environmentRotation.y = scene.backgroundRotation.y = rad(shot.skyYaw || 0)
    fogHeight.value = shot.fogHeight || 0
    scene.fog = shot.fog ? new T.FogExp2(shot.haze || shot.sky, shot.fog) : null
    sunFill.intensity = shot.ambient * (scene.environment ? 0.3 : 2)
    renderer.toneMappingExposure = 2 ** shot.exposure
    sim = simulation
    if (rebuild) {
      for (const n of shot.nodes) if (!records.has(n.id)) make(n)
      for (const n of shot.nodes) {
        const rec = records.get(n.id)
        if (!rec.surface) rec.groupKey = solidKey(n)
        rec.n = n
        const { o, lightTarget } = rec
        const parent = records.get(n.parent)?.o || scene
        parent.add(o)
        if (lightTarget) parent.add(lightTarget)
      }
      batchStaticMeshes()
      virtual.sync(scene, atmosphericFog)
    }
    if (rebuild || changeBounce) bounce.configure(scene, !!shot.sunBounce)
    if (rebuild || changeProbes) native.configure(scene, !!shot.probeGI)
    prepareMotion()
    seek(f, true)
    // Native preview only traces opaque surfaces. Keep glass visible in
    // the camera monitor by using the refractive viewport for these sets.
    hasTransmission = false
    scene.traverseVisible((o) => {
      if (!hasTransmission && o.isMesh)
        hasTransmission = Array.isArray(o.material)
          ? o.material.some((m) => m?.transmission > 0)
          : o.material?.transmission > 0
    })
    if (alignOnLoad) align()
    if (!rebuild) return
    const info = {}
    for (const [id, gltf] of models) {
      const face = new Set(), joints = []
      gltf.scene.traverse((o) => {
        if (o.isBone) joints.push(o.name)
        for (const k of Object.keys(o.morphTargetDictionary || {})) face.add(k)
      })
      info[id] = {
        faces: [...face], joints, gestures: gestureControls(gltf.scene),
        materials: (gltf.parser.json.materials || []).map((m, i) => m.name || '材质 ' + (i + 1)),
        surfaces: inspectSurfaces(gltf.parser.json),
        character: characterReport(gltf.parser.json),
        spareMaps: spareMaps(gltf.parser.json),
        clips: gltf.animations.map((a) => a.name),
      }
    }
    events.ready(info)
  }
  let previousDraw = 0,
    sampleStart = 0,
    drawn = 0,
    fps = 0
  function draw(playing = false) {
    if (dead || !shot || !records.size) return
    if (wasPlaying !== playing && (nativePreview || shot.probeGI)) dirty = true
    wasPlaying = playing
    if (!playing && lens.temporal.active) dirty = true
    if (!dirty) {
      if (!playing && !drag) lens.refine()
      return
    }
    dirty = false
    pages.advance()
    planar.reset()
    bounce.reset()
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return lens.cancel()
    const dpr = quality === 'draft' ? 0.6 : quality === 'high' ? Math.min(2, devicePixelRatio) : 1
    if (renderer.getPixelRatio() !== dpr || canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      renderer.setPixelRatio(dpr)
      renderer.setSize(w, h, false)
    }
    const active = records.get(cameraAt(shot, frame))
    const camera = active?.o
    if (!camera) return lens.cancel()
    const free = mode === 'perspective'
    viewCam = mode === 'camera' ? camera : free ? editor : ortho
    editor.aspect = w / h
    editor.updateProjectionMatrix()
    ortho.left = (-5 * w) / h
    ortho.right = -ortho.left
    ortho.updateProjectionMatrix()
    updateBounds(primary, records.get(primary?.id)?.o)
    const single = mode === 'camera'
    if (!single) lens.cancel()
    const width = Math.min(w, h * ratio) * (single ? 1 : 0.32)
    const height = width / ratio
    const views = single ? [] : [[viewCam, h * dpr]]
    if (single || preview) views.push([camera, height * dpr])
    for (const [cam] of views) cam.updateWorldMatrix(true, false)
    const refractive = single && !!nativePreview && hasTransmission
    const monitor = single && !!nativePreview && !drag && !hasTransmission
    if (native.update({
      scene, records, camera, shot, quality, frame, playing, monitor, shapesMove, lampsMove, movingRoots, optics: active.n,
      keepScene: single && !!nativePreview && !hasTransmission,
      continuous: monitor && nativePreview === 'live',
    })) {
      renderer.setScissorTest(false)
      renderer.setViewport(0, 0, w, h)
      renderer.setClearColor(0x090c10)
      renderer.clear()
      renderer.setViewport((w - width) / 2, (h - height) / 2, width, height)
      native.present(lens)
      const traced = native.stats()
      events.stats?.({ fps: traced.live?.fps || 0, calls: 1, triangles: 1, native: traced, pages: pages.stats() })
      return
    }
    if (native.partial()) return
    // A resident ray request is normally faster than a redundant full
    // raster pass. Keep the last presentation until a new one is ready.
    if (native.waiting()) {
      lens.cancel()
      events.stats?.({ fps: 0, calls: 0, triangles: 0, native: null, pages: pages.stats() })
      return
    }
    if (geometry.update(views, quality, motion.nodes.length ? frame : 0)) {
      instancesDirty = true
      renderer.shadowMap.needsUpdate = true
      lens.temporal.reset()
    }
    updateInstances()
    for (const batch of batches) if (levels.update(batch, views, quality)) renderer.shadowMap.needsUpdate = true
    renderer.info.reset()
    if (virtual.update(scene, views, motion.nodes.length ? frame : 0)) {
      renderer.shadowMap.needsUpdate = true
      lens.temporal.reset()
    }
    const updateLight = renderer.shadowMap.enabled && renderer.shadowMap.needsUpdate
    if (updateLight) for (const { o } of records.values()) if (o.isDirectionalLight) fitSun(o, camera, active.n)
    renderer.setScissorTest(false)
    renderer.setViewport(0, 0, w, h)
    renderer.setClearColor(0x090c10)
    renderer.clear()
    const pass = (cam, x, y, width, height, editorView) => {
      tools.visible = editorView
      if (pin) pin.visible = editorView
      for (const r of records.values()) if (r.marker) r.marker.visible = editorView
      renderer.setScissorTest(true)
      renderer.setScissor(x, y, width, height)
      renderer.setViewport(x, y, width, height)
      renderer.clearDepth()
      if (editorView) {
        renderer.render(scene, cam)
        geometry.occlusion.submit(cam)
      } else {
        const sun =
          (shot.volume || shot.sunBounce) &&
          [...records.values()].find(({ o }) => {
            if (!o.isDirectionalLight) return false
            for (let parent = o; parent; parent = parent.parent) if (!parent.visible) return false
            return true
          })?.o
        bounce.render(scene, sun, shot.sunBounce, quality, updateLight, shot.sunBounces)
        planar.render(scene, cam, records.get(shot.mirror)?.surface, width, height, quality, shot.reflections)
        lens.render(
          scene, cam, active.n, shot, width, height, quality, sun || null,
          single && !native.provisional(), playing ? frame : null, false, geometry.occlusion.submit,
        )
      }
    }
    if (mode !== 'camera') pass(viewCam, 0, 0, w, h, true)
    if (single || preview) {
      pass(camera, single ? (w - width) / 2 : w - width - 12, single ? (h - height) / 2 : 12, width, height, false)
    }
    renderer.setScissorTest(false)
    const now = performance.now()
    if (now - previousDraw > 400 || !sampleStart) {
      sampleStart = now
      drawn = fps = 0
    } else if (++drawn && now - sampleStart >= 500) {
      fps = Math.round((drawn * 1000) / (now - sampleStart))
      sampleStart = now
      drawn = 0
    }
    previousDraw = now
    const { calls, triangles } = renderer.info.render
    events.stats?.({
      fps,
      calls,
      triangles,
      refractive,
      native: native.stats(),
      pages: pages.stats(),
      geometry: geometry.stats(),
      tiles: virtual.stats(),
    })
  }
  function dispose() {
    dead = true
    loading?.abort()
    epoch++
    resize.disconnect()
    canvas.removeEventListener('pointerdown', onDown)
    canvas.removeEventListener('pointerup', onUp)
    detachSelection()
    clearBatches()
    virtual.dispose()
    for (const { o } of records.values()) o.removeFromParent()
    for (const rec of records.values()) release(rec)
    records.clear()
    for (const geo of solidGeometry.values()) geo.dispose()
    orbit.dispose()
    control.dispose()
    for (const item of models.values()) {
      geometry.release(item)
      disposeTree(item.scene)
    }
    for (const item of textures.values()) item.dispose()
    disposeTree(scene)
    lens.dispose()
    planar.dispose()
    bounce.dispose()
    native.dispose()
    levels.dispose()
    geometry.occlusion.dispose()
    renderer.dispose()
    thumbRenderer?.dispose()
  }
  function previewKeys(draft, f) {
    if (!shot) return
    const keys = new Map(draft.nodes.map((n) => [n.id, n.keys]))
    for (const n of shot.nodes) n.keys = keys.get(n.id)
    prepareMotion()
    seek(f, true)
  }
  return {
    sync,
    motionState: id => records.get(id)?.pose?.capture?.(frame),
    record: id => records.get(id),
    async inspectEyes(id) {
      const camera = records.get(id)
      const d = camera?.n.direction
      if (!d || !directedActors) return '等待机位更新'
      const generation = epoch, tick = frame
      scene.updateMatrixWorld(true)
      const eye = camera.o.getWorldPosition(new T.Vector3())
      const roots = [...records.values()].filter(rec => !rec.n.parent && !rec.marker).map(rec => rec.o)
      const issues = []
      for (const target of d.mode === 'pair' ? [d.target, d.partner] : [d.target]) {
        const actor = directedActors.get(target)
        if (!actor) return '主体不可见'
        const name = records.get(target).n.name
        const ndc = actor.point.clone().project(camera.o)
        if (Math.max(Math.abs(ndc.x),Math.abs(ndc.y),Math.abs(ndc.z)) > 1) {
          issues.push(name + ' 出框')
          continue
        }
        const aim = actor.point.clone().sub(eye)
        const ray = new T.Raycaster(eye,aim.clone().normalize(),camera.o.near,aim.length())
        ray.layers.enable(31)
        const hits = await geometry.intersections(ray, roots)
        if (!hits || dead || generation !== epoch || tick !== frame) return
        for (const hit of hits) {
          if (!hit.object.isMesh) continue
          const material = hit.object.material
          const surface = Array.isArray(material) ? material[hit.face?.materialIndex] : material
          if (surface?.transmission > .1 || surface?.opacity < .5) continue
          let owner, visible = true
          for (let o = hit.object; o; o = o.parent) {
            visible &&= o.visible
            owner ||= o.userData.stageId
          }
          if (!visible || !owner || owner === target || records.get(owner)?.marker) continue
          issues.push(name + ' 可能被遮挡 · ' + records.get(owner)?.n.name)
          break
        }
      }
      return issues.join(' / ') || '主体中心视线通畅'
    },
    async embeddedMap(id, type) {
      const parser = models.get(id)?.parser
      const image = parser && parser.json.images?.[spareMaps(parser.json)[type]]
      if (!image) throw Error('未找到内嵌贴图')
      const bytes = await parser.getDependency('bufferView', image.bufferView)
      const ext = image.mimeType === 'image/png' ? '.png' : '.jpg'
      return new File([bytes], type + '-' + id.slice(0, 8) + ext, { type: image.mimeType })
    },
    seek,
    thumbnail,
    preview: previewKeys,
    align,
    fit,
    lightRig(id, options) {
      const actor = records.get(id)?.o
      const anchor = options.offset ? options : measureLightAnchor(actor)
      if (!anchor) throw Error('请选择手动锚点')
      const parts = createLightRig(shot, id, frame, { ...anchor, ...options }, sim)
      if (options.capture || (options.follow && ['eyes', 'head'].includes(anchor.source)
          && shot.nodes.some(n => n.id === id && n.kind === 'model'))) {
        const model = shot.nodes.find((n) => n.id === id)
        parts[0].lightRig.path = captureHeadPath(model, models, anchor, total)
      }
      return parts
    },
    configure,
    select,
    dispose,
    draw,
    capture: () => ({
      p: editor.position.toArray(),
      target: orbit.target.toArray(),
      lens: 18 / (ratio * Math.tan(rad(editor.fov) / 2)),
      focus: editor.position.distanceTo(orbit.target),
    }),
  }
}
