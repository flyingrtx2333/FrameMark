import * as T from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

// Keep only display-ready camera frames. No HDR buffers, material bindings
// or geometry are retained here. Never feed these values to a ray sample.
const budget = 24 * 1024 * 1024

// Keep the previous linear light only if the ray scene is invariant.
// Animated particle points and translucent smoke are drawn separately
// after tracing. A moving group, lamp or solid always requires new rays.
function stableLighting({ shapesMove, lampsMove, movingRoots, records }) {
  if (lampsMove) return false
  if (!shapesMove) return true
  if (!movingRoots?.size) return false
  let effects = 0
  for (const { n, o } of records.values()) {
    if (!movingRoots.has(o)) continue
    if (o.children.length) return false
    if (n.kind === 'particles' && o.isPoints) effects++
    else if (n.kind === 'smoke' && o.isMesh && o.material?.opacity < 0.99) effects++
    else return false
  }
  return effects === movingRoots.size
}

export function rayStills(renderer) {
  const frames = new Map()
  const canvas = renderer.domElement
  const image = { value: null }
  let session, held, quad

  function clear() {
    for (const entry of frames.values()) entry.texture.dispose()
    frames.clear()
    session = held = image.value = null
  }
  canvas.addEventListener('webglcontextlost', clear)

  function matchesView(entry, { camera, optics }) {
    return (
      entry &&
      camera === entry.camera &&
      entry.focus === optics?.focus &&
      entry.aperture === optics?.aperture &&
      entry.lens === optics?.lens &&
      entry.sensor === optics?.sensor &&
      camera.matrixWorld.equals(entry.pose) &&
      camera.projectionMatrix.equals(entry.projection)
    )
  }

  function sameSession({ shot, quality }) {
    return (
      session &&
      session.shot === shot &&
      session.quality === quality &&
      session.width === canvas.width &&
      session.height === canvas.height &&
      session.exposure === renderer.toneMappingExposure &&
      session.mapping === renderer.toneMapping &&
      session.space === renderer.outputColorSpace
    )
  }

  function capacity() {
    return Math.min(8, Math.floor(budget / (4 * canvas.width * canvas.height)))
  }

  function lookup(state) {
    if (session && !sameSession(state)) clear()
    if (capacity() < 2) return null
    if (!quad) prepare(state.camera)
    const entry = frames.get(state.frame)
    if (!matchesView(entry, state)) return null
    // The oldest Map entry is the next to be recycled.
    frames.delete(state.frame)
    frames.set(state.frame, entry)
    return entry
  }

  function remember(state, stats) {
    held = null
    if (!stats?.settled || stats.proxy || stats.live || renderer.getRenderTarget()) return
    const { shot, quality, frame, camera, optics } = state
    const { width, height } = canvas
    session ??= {
      shot,
      quality,
      width,
      height,
      exposure: renderer.toneMappingExposure,
      mapping: renderer.toneMapping,
      space: renderer.outputColorSpace,
    }
    // Only the camera signature is needed to reuse the tracer's own
    // resident plate. This works even when the display is too large to cache.
    const signature = {
      frame,
      camera,
      focus: optics?.focus,
      aperture: optics?.aperture,
      lens: optics?.lens,
      sensor: optics?.sensor,
      pose: camera.matrixWorld.clone(),
      projection: camera.projectionMatrix.clone(),
    }
    if (stableLighting(state)) held = signature
    const limit = capacity()
    if (limit < 2 || (frames.has(frame) && matchesView(frames.get(frame), state))) return
    let texture
    if (frames.has(frame) || frames.size >= limit) {
      const oldest = frames.has(frame) ? frame : frames.keys().next().value
      texture = frames.get(oldest).texture
      frames.delete(oldest)
    } else texture = new T.FramebufferTexture(width, height)
    renderer.copyFramebufferToTexture(texture)
    frames.set(frame, {
      texture,
      ...signature,
      stats: { ...stats, cached: true, reusedLighting: false, uploadBytes: 0 },
    })
  }

  function prepare(camera) {
    // gl_FragCoord preserves letterboxing and fractional device pixel
    // ratios. The saved frame has already gone through color conversion.
    quad = new FullScreenQuad(
      new T.ShaderMaterial({
        uniforms: { image },
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        vertexShader: 'void main(){ gl_Position=vec4(position.xy,0.,1.); }',
        fragmentShader: `uniform sampler2D image;
        void main(){ gl_FragColor=texelFetch(image,ivec2(gl_FragCoord.xy),0); }`,
      }),
    )
    // Link while the first native job is running, before the user
    // returns to the frame. No cache texture or draw is needed yet.
    const mesh = new T.Mesh(undefined, quad.material)
    renderer.compile(mesh, camera)
    mesh.geometry.dispose()
  }

  function show(entry) {
    image.value = entry.texture
    quad.render(renderer)
  }
  return {
    lookup,
    remember,
    canReuse(state, previous) {
      return (
        state.frame !== previous.frame &&
        held?.frame === previous.frame &&
        sameSession(state) &&
        matchesView(held, state) &&
        stableLighting(state)
      )
    },
    show,
    clear,
    dispose() {
      canvas.removeEventListener('webglcontextlost', clear)
      clear()
      quad?.material.dispose()
      quad?.dispose()
    },
  }
}
