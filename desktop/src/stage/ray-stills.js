import * as T from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

// Keep only display-ready camera frames. No HDR buffers, material bindings
// or geometry are retained here. Never feed these values to a ray sample.
const budget = 24 * 1024 * 1024

export function rayStills(renderer) {
  const frames = new Map()
  const canvas = renderer.domElement
  const image = { value: null }
  let session, quad

  function clear() {
    for (const entry of frames.values()) entry.texture.dispose()
    frames.clear()
    session = image.value = null
  }
  canvas.addEventListener('webglcontextlost', clear)

  function lookup({ shot, quality, frame, camera, optics }) {
    const { width, height } = canvas
    if (
      session &&
      (session.shot !== shot ||
        session.width !== width ||
        session.height !== height ||
        session.quality !== quality ||
        session.exposure !== renderer.toneMappingExposure ||
        session.mapping !== renderer.toneMapping ||
        session.space !== renderer.outputColorSpace)
    )
      clear()
    if (width * height * 8 > budget) return null
    if (!quad) prepare(camera)
    const entry = frames.get(frame)
    if (
      !entry ||
      camera !== entry.camera ||
      entry.focus !== optics?.focus ||
      entry.aperture !== optics?.aperture ||
      entry.lens !== optics?.lens ||
      entry.sensor !== optics?.sensor ||
      !camera.matrixWorld.equals(entry.pose) ||
      !camera.projectionMatrix.equals(entry.projection)
    )
      return null
    // The oldest Map entry is the next to be recycled.
    frames.delete(frame)
    frames.set(frame, entry)
    return entry
  }

  function remember(state, stats) {
    if (!stats?.settled || stats.proxy || stats.live || renderer.getRenderTarget()) return
    const { shot, quality, frame, camera } = state
    const { width, height } = canvas
    const capacity = Math.min(8, Math.floor(budget / (4 * width * height)))
    if (capacity < 2 || lookup(state)) return
    session ??= {
      shot,
      quality,
      width,
      height,
      exposure: renderer.toneMappingExposure,
      mapping: renderer.toneMapping,
      space: renderer.outputColorSpace,
    }
    let texture
    if (frames.has(frame) || frames.size >= capacity) {
      const oldest = frames.has(frame) ? frame : frames.keys().next().value
      texture = frames.get(oldest).texture
      frames.delete(oldest)
    } else texture = new T.FramebufferTexture(width, height)
    renderer.copyFramebufferToTexture(texture)
    frames.set(frame, {
      texture,
      camera,
      focus: state.optics?.focus,
      aperture: state.optics?.aperture,
      lens: state.optics?.lens,
      sensor: state.optics?.sensor,
      pose: camera.matrixWorld.clone(),
      projection: camera.projectionMatrix.clone(),
      stats: { ...stats, cached: true, uploadBytes: 0 },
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
