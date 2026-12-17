import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { celInspection, isCharacterModel, isHead } from './celInspection.js'
import { disposeTree, stageLoaders } from './loaders.js'

// The inspector always reads the original GLB, never a stage proxy or poster.
async function readModel(url, signal) {
  const source = new URL(url, location.origin)
  if (source.origin !== location.origin || !source.pathname.startsWith('/media/')) throw Error('模型地址无效')
  const manager = new T.LoadingManager().setURLModifier(uri => {
    if (uri.startsWith('blob:') || uri.startsWith('data:')) return uri
    throw Error('请使用已内嵌贴图的 GLB')
  })
  const { loader } = stageLoaders(new T.TextureLoader(manager), manager)
  const response = await fetch(source, { signal, redirect: 'error' })
  if (!response.ok) throw Error('读取模型失败（' + response.status + '）')
  const buffer = await response.arrayBuffer()
  signal.throwIfAborted()
  return loader.parseAsync(buffer, '')
}

export async function inspectModel(canvas, asset, signal, onTime) {
  const gltf = await readModel(asset.url, signal)
  const { scene: model, animations } = gltf
  const character = isCharacterModel(gltf, asset)
  let cel
  let renderer, controls, environment, resize, action, head, skeleton
  let frame = 0, playing = false, previous = 0, showWire = false
  const scene = new T.Scene()
  const camera = character ? new T.OrthographicCamera() : new T.PerspectiveCamera(32)
  const wire = new T.MeshBasicMaterial({
    color: 0x104f72, wireframe: true, transparent: true, opacity: 0.4, depthWrite: false,
    stencilWrite: true, stencilFunc: T.EqualStencilFunc, stencilRef: 0, stencilZPass: T.IncrementStencilOp,
  })
  const mixer = new T.AnimationMixer(model)
  // Isolate preview tracking from the clip and its original root transform.
  const stage = new T.Group()
  stage.add(model)
  scene.add(stage)
  const materials = new Set()
  let triangles = 0
  function dispose() {
    cancelAnimationFrame(frame)
    resize?.disconnect()
    controls?.dispose()
    mixer.stopAllAction()
    mixer.uncacheRoot(model)
    cel?.dispose()
    disposeTree(model)
    skeleton?.dispose()
    environment?.dispose()
    wire.dispose()
    renderer?.dispose()
    renderer?.forceContextLoss()
  }
  try {
    signal.throwIfAborted()
    model.updateMatrixWorld(true)
    model.traverse(o => {
      if (isHead(o)) head = o
      if (!o.isMesh) return
      triangles += (o.geometry.index || o.geometry.attributes.position).count / 3
      for (const m of [o.material].flat()) materials.add(m)
      if (o.isSkinnedMesh) o.frustumCulled = false
    })
    const bounds = new T.Box3().setFromObject(model)
    const size = bounds.getSize(new T.Vector3())
    const center = bounds.getCenter(new T.Vector3())
    const extent = Math.max(size.x, size.y, size.z)
    if (!Number.isFinite(extent) || !extent) throw Error('模型没有可检视的几何体')
    renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true, stencil: true, powerPreference: 'high-performance' })
    renderer.toneMappingExposure = 0.76
    renderer.setPixelRatio(T.MathUtils.clamp(devicePixelRatio, character ? 1.5 : 1, 1.75))
    renderer.toneMapping = T.NeutralToneMapping
    if (character) {
      cel = celInspection(gltf, bounds, head)
    } else {
      const room = new RoomEnvironment()
      const pmrem = new T.PMREMGenerator(renderer)
      try {
        environment = pmrem.fromScene(room, 0.04)
      } finally {
        room.dispose()
        pmrem.dispose()
      }
      scene.environment = environment.texture
      scene.environmentIntensity = 0.62
      const key = new T.DirectionalLight(0xfff5ed, 1.65)
      const rim = new T.DirectionalLight(0xd6e5ff, 2.1)
      key.position.set(-3, 3, 4)
      rim.position.set(2, 2, -3)
      scene.add(key, rim)
    }
    camera.near = extent / 1000
    camera.far = extent * 45
    controls = new OrbitControls(camera, canvas)
    controls.zoomToCursor = true
    controls.minZoom = 0.2
    controls.maxZoom = 38
    controls.minDistance = extent * 0.015
    controls.maxDistance = extent * 16
    controls.addEventListener('change', draw)
    skeleton = new T.SkeletonHelper(model)
    skeleton.material.depthTest = false
    skeleton.material.allowOverride = false
    skeleton.renderOrder = 1000
    skeleton.visible = false
    scene.add(skeleton)
    const anchor = skeleton.bones.find(b => !b.parent?.isBone)
    const anchorRest = anchor?.getWorldPosition(new T.Vector3())
    const delta = new T.Vector3()
    function evaluate(seconds) {
      mixer.update(seconds)
      if (!anchor) return
      // Remove travel on the ground, but retain footfalls, crouching and jumps.
      stage.position.set(0, 0, 0)
      anchor.getWorldPosition(delta).sub(anchorRest)
      stage.position.set(-delta.x, 0, -delta.z)
    }
    let aspect = 1, span = extent
    let preset = character ? 'portrait' : 'front'
    function projection() {
      if (character) {
        camera.top = span / 2
        camera.bottom = -camera.top
        camera.right = camera.top * aspect
        camera.left = -camera.right
      } else camera.aspect = aspect
      camera.updateProjectionMatrix()
    }
    function focus(view) {
      preset = view
      const side = view === 'side'
      const face = view === 'head' && head
      const angled = character && (view === 'portrait' || face)
      const width = side ? size.z : angled ? size.x*.951 + size.z*.309 : size.x
      span = face ? size.y * .263 * Math.max(1,.92/aspect) : Math.max(size.y,width/aspect)*1.11
      controls.target.copy(center)
      if (face && !cel?.faceCenter(controls.target)) head.getWorldPosition(controls.target).y += size.y * .036
      const distance = character ? extent*3 : span / (2*Math.tan(T.MathUtils.degToRad(camera.fov/2))) +
        (face ? size.y*.06 : (side ? size.x : size.z)*.5)
      camera.zoom = 1
      projection()
      const yaw = side ? 90 : view === 'back' ? 180 : angled ? -18 : 0
      camera.position.setFromSphericalCoords(distance, T.MathUtils.degToRad(angled ? 87 : 90), T.MathUtils.degToRad(yaw))
        .add(controls.target)
      controls.update()
      draw()
    }
    function sizeCanvas() {
      if (!canvas.clientWidth || !canvas.clientHeight) return
      aspect = canvas.clientWidth / canvas.clientHeight
      projection()
      renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
      if (preset) focus(preset)
      else draw()
    }
    function draw() {
      if (!frame && !signal.aborted) frame = requestAnimationFrame(render)
    }
    function render(now) {
      frame = 0
      if (playing && action) {
        evaluate((now - previous) / 1000)
        previous = now
        onTime(action.time)
        draw()
      }
      cel?.update()
      renderer.render(scene, camera)
      if (cel && !showWire) cel.outline(renderer, scene, camera)
      if (showWire) {
        // Keep the shaded depth buffer. Draw only the visible edges, once per
        // pixel, so dense meshes retain their silhouette and material detail.
        renderer.autoClear = false
        scene.overrideMaterial = wire
        try { renderer.render(scene, camera) }
        finally {
          scene.overrideMaterial = null
          renderer.autoClear = true
        }
      }
    }
    function play(value) {
      playing = Boolean(value && action)
      previous = performance.now()
      draw()
    }
    controls.addEventListener('start', () => { preset = null })
    resize = new ResizeObserver(sizeCanvas)
    resize.observe(canvas)
    sizeCanvas()
    signal.addEventListener('abort', dispose, { once: true })
    return {
      character, triangles: Math.round(triangles), materials: materials.size, hasHead: !!head,
      hasBones: skeleton.bones.length > 0, clips: animations.map(a => ({ name: a.name, duration: a.duration })),
      focus, play,
      select(index) {
        mixer.stopAllAction()
        action = animations[index] ? mixer.clipAction(animations[index]).reset().play() : null
        evaluate(0)
        onTime(0)
        play(!!action)
      },
      seek(time) {
        if (!action) return
        play(false)
        action.time = Math.max(0, Math.min(time, action.getClip().duration - 1e-6))
        evaluate(0)
        onTime(time)
      },
      display(lines, bones) {
        showWire = lines
        skeleton.visible = bones
        draw()
      },
    }
  } catch (e) {
    dispose()
    throw e
  }
}
