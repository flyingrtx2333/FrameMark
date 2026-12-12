import * as T from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { at, cameraAt, evaluate, rotation } from '../../desktop/stage/timeline.mjs'
import { rayMedia, mediaShader } from './ray-media.js'
import { rayParticles } from './ray-particles.js'
import { raySensor } from './ray-sensor.js'
import { patchError, settled } from './ray-samples.js'

// Raw alpha is the camera-axis depth, with misses at zero. Sample depth
// separately from the linear HDR plate after its variance filter.
const vertexShader = `
  varying vec2 coord;
  void main(){ coord=uv; gl_Position=vec4(position.xy,0.,1.); }`

const develop = `
  varying vec2 coord;
  uniform sampler2D image, depthPlate;
  uniform float exposure;
  uniform sampler2D varianceMap;
  uniform float varianceScale;
  uniform vec2 invFocal;
  uniform vec3 mediumTint;
  uniform mat4 opening, closing;
  uniform bool shutter;
  ${mediaShader}
  vec4 readAt(vec2 p){
    return vec4(textureLod(image,p,0.).rgb,textureLod(depthPlate,p,0.).a);
  }
  vec3 expose(vec4 center, vec3 ray) {
    if(!shutter) return center.rgb;
    vec4 pos=vec4(ray, center.a>0. ? 1./center.a : 0.);
    vec4 a=opening*pos,b=closing*pos;
    if(min(a.w,b.w)<.001) return center.rgb;
    vec2 velocity=.5*(b.xy/b.w-a.xy/a.w);
    float span=length(velocity*vec2(textureSize(image,0)));
    if(span<.6) return center.rgb;
    float resolution=max(float(textureSize(image,0).x),float(textureSize(image,0).y))/768.;
    velocity*=min(1.,28.*max(1.,resolution)/span);
    // Spread the exposure perpendicular to the motion on noisy glossy
    // surfaces. Gather a footprint rather than widening a lone outlier.
    vec2 texel=1./vec2(textureSize(image,0));
    vec3 y=vec3(.2126,.7152,.0722);
    float energy=dot(center.rgb,y);
    float variance=textureLod(varianceMap,coord,0.).r;
    vec3 guide=center.rgb;
    for (int i=0;i<4;i++) {
      vec2 delta=i<2 ? vec2(2.,0.) : vec2(0.,2.);
      vec2 uv=coord+texel*delta*(i%2==0?1.:-1.);
      variance+=textureLod(varianceMap,uv,0.).r;
      guide+=textureLod(image,uv,0.).rgb;
    }
    float sigma=sqrt(.2*variance*varianceScale);
    float width=3.25*smoothstep(.1,.65,sigma/(.008+.2*dot(guide,y)));
    width*=1.-smoothstep(.20,.55,max(energy,.2*dot(guide,y)));
    vec2 axis=normalize(velocity*vec2(textureSize(image,0)));
    vec2 side=vec2(-axis.y,axis.x)/vec2(textureSize(image,0));
    int taps=int(min(14.,ceil(span*.75+width*2.)));
    vec3 sum=center.rgb;
    float total=1.;
    for(int i=1;i<=taps;i++){
      float t=float(i)/float(taps*2);
      for(int j=-1;j<=1;j+=2){
        float offset=fract(.618034*float(i))-.5;
        vec4 sampleColor=readAt(coord+(velocity*t+side*offset*width*2.)*float(j));
        // A moving foreground must not paint over a distant surface.
        float delta=abs(sampleColor.a-center.a)/max(.001,center.a);
        float weight=1.-smoothstep(.06,.25,delta);
        // Bound a bright neighbour only across the shutter width.
        float limit=max(energy,.2*dot(guide,y))*3.+.05;
        float scale=min(1.,limit/max(.001,dot(sampleColor.rgb,y)));
        sum+=weight*sampleColor.rgb*mix(1.,scale,smoothstep(0.,2.,width));
        total+=weight;
      }
    }
    return sum/total;
  }
  void main(){
    vec4 center=readAt(coord);
    vec3 ray=vec3((coord*2.-1.)*invFocal,-1.);
    vec3 color=expose(center,ray);
    // Use a wider lens footprint over low-contrast regions. Keep
    // thin lights and silhouettes on the full-resolution estimate.
    vec3 filtered=textureLod(image,coord,1.5).rgb;
    vec3 y=vec3(.2126,.7152,.0722);
    float lum=dot(y,color);
    float base=dot(y,filtered);
    float reject=smoothstep(.35,.95,abs(lum-base)/(.018+max(lum,base)));
    float amount=(1.-reject)*.33;
    color=mix(color,filtered,amount);
    color=scatterMedia(color,ray,center.a);
    // Approximate the offline AgX medium-high contrast in log light.
    // Preserve highlight energy for the bloom pass that follows.
    // One shared exposure calibration for the linear native preview.
    color*=exp2(-.65);
    vec3 linear=max(color*exposure,vec3(.000001));
    vec3 slope=pow(min(linear/.18,vec3(1.)),vec3(.17));
    gl_FragColor=vec4(color*slope,1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`

// Project a camera-space point at the two shutter endpoints without
// changing the active camera or needing an earlier frame in memory.
export function shutterMatrices({ shot, camera, frame }, opening, closing) {
  if (!shot.blur) return false
  const id = cameraAt(shot, frame)
  const node = shot.nodes.find((n) => n.id === id)
  if (!node) return false
  const tracked = node.parent || node.track || node.shake
  if (!tracked && !node.keys?.length) return false
  const half = (shot.shutter || 151.2) / 720
  if (cameraAt(shot, frame - half) !== id || cameraAt(shot, frame + half) !== id) return false
  function project(time, out) {
    const poses = tracked ? new Map(evaluate(shot, time).map((n) => [n.id, n])) : null
    const n = tracked ? poses.get(id) : at(node, time)
    const pose = new T.Matrix4()
    for (let part = n; part; part = poses?.get(part.parent)) {
      const eye = new T.Vector3(...part.p)
      const local = new T.Matrix4()
      if (part.target) local.lookAt(eye, new T.Vector3(...part.target), camera.up)
      else local.makeRotationFromQuaternion(rotation(part))
      local.setPosition(eye)
      if (part.s) local.scale(new T.Vector3(...part.s))
      pose.premultiply(local)
    }
    out.copy(camera.projectionMatrix)
    out.elements[0] = (2 * n.lens) / (n.sensor || 36)
    out.elements[5] = out.elements[0] * camera.aspect
    out.multiply(pose.invert()).multiply(camera.matrixWorld)
  }
  project(Math.max(0, frame - half), opening)
  project(frame + half, closing)
  return !opening.equals(closing)
}

// The shot stores flux. The preview kernel multiplies by cosine and
// inverse distance squared. Convert watts to intensity before dispatch.
// Raster area intensity already has the emitting area divided out and
// traceLights restores it. Point/spot preview lights use a .095 scale.
export function lampFlux(lights) {
  for (let offset = 0; offset < lights.length; offset += 12) {
    const kind = lights[offset + 3]
    if (!kind) continue
    const scale = kind === 3 ? 1 / Math.PI : 1 / (4 * Math.PI * 0.095)
    for (let i = 4; i <= 6; i++) lights[offset + i] *= scale
  }
  return lights
}

export function rayResolve(renderer, invalidate) {
  const supported = renderer.extensions.has('EXT_color_buffer_float')
  const media = rayMedia()
  const particles = rayParticles()
  const u = {
    ...media.uniforms,
    image: { value: null },
    depthPlate: { value: null },
    invFocal: { value: new T.Vector2() },
    opening: { value: new T.Matrix4() },
    closing: { value: new T.Matrix4() },
    shutter: { value: false },
    exposure: { value: 1 },
    varianceMap: { value: null },
    varianceScale: { value: 0 },
  }
  const optics = new FullScreenQuad(
    new T.ShaderMaterial({ uniforms: u, vertexShader, fragmentShader: develop, depthTest: false, depthWrite: false }),
  )
  const sensor = raySensor()
  const clean = new T.WebGLRenderTarget(1, 1, {
    type: T.HalfFloatType,
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
  })
  // Render the existing depth/variance filter directly into our linear
  // plate. Defer bloom and display conversion until after the shutter.
  const linearLens = {
    renderNative(quad) {
      const { moment, varianceScale } = quad.material.uniforms
      u.varianceMap.value = moment?.value || null
      u.varianceScale.value = varianceScale?.value || 0
      quad.render(renderer)
    },
  }
  let version = -1,
    done = false,
    error = null
  // Show a current raster view on a cold upload. When a scene is
  // resident give the new ray frame a short head start. Page uploads,
  // TAA and LOD callbacks can invalidate the same view dozens of times
  // while the tracer is busy. A different camera or seek can paint again.
  let fallback,
    shown,
    expired = false
  function defer(state, resident) {
    if (!state) {
      clearTimeout(fallback)
      fallback = shown = undefined
      expired = false
      return false
    }
    const { width, height } = renderer.domElement
    const { camera, frame, shot, quality } = state
    if (
      shown &&
      shown.camera === camera &&
      shown.frame === frame &&
      shown.shot === shot &&
      shown.quality === quality &&
      shown.width === width &&
      shown.height === height
    )
      return true
    if (resident && !expired) {
      fallback ??= setTimeout(() => {
        expired = true
        invalidate()
      }, 240)
      return true
    }
    shown = { camera, frame, shot, quality, width, height }
    return false
  }
  // Continuous playback owns its own pause/promotion policy. Keep its
  // sampling target intact even after its last live frame has retired.
  function enabled(state) {
    return supported && state.monitor && !state.continuous && !state.live && state.quality !== 'draft'
  }
  function observe(plate, data, w, h, count, spp, state) {
    const { quality } = state
    if (!count) reset()
    defer(false)
    const expanded = quality === 'high' && Math.max(w, h) > 1280
    const minimum = expanded || quality === 'balanced' ? 8 : Infinity
    if (enabled(state) && plate && count + spp >= minimum)
      error = patchError(plate.image.data, data, w, h, count, spp, renderer.toneMappingExposure)
    done = settled(quality, count + spp, error)
  }
  function render(plate, state, draw, lens) {
    const { camera, quality, shot } = state
    if (!plate || !enabled(state)) return draw(lens)
    const { width, height } = plate.image
    const expanded = quality === 'high' && Math.max(width, height) > 1280
    if (
      u.depthPlate.value !== plate ||
      version !== plate.version ||
      u.exposure.value !== renderer.toneMappingExposure
    ) {
      const previous = renderer.getRenderTarget()
      try {
        clean.setSize(width, height)
        renderer.setRenderTarget(clean)
        draw(linearLens)
        particles.render(renderer, plate, state)
      } finally {
        renderer.setRenderTarget(previous)
      }
      if (u.depthPlate.value !== plate) {
        media.prepare(state)
        u.shutter.value = shutterMatrices(state, u.opening.value, u.closing.value)
        u.invFocal.value.set(1 / camera.projectionMatrix.elements[0], 1 / camera.projectionMatrix.elements[5])
      }
      u.image.value = clean.texture
      u.depthPlate.value = plate
      u.exposure.value = renderer.toneMappingExposure
      if (expanded) sensor.expose(renderer, optics, plate, state.optics)
      else sensor.release()
      version = plate.version
    }
    const output = expanded ? sensor.reconstruct : optics
    if (lens) lens.renderNative(output, width, height, shot.bloom, quality)
    else output.render(renderer)
  }
  function recompose() {
    sensor.reset()
    u.depthPlate.value = u.varianceMap.value = null
  }
  function reset() {
    recompose()
    done = false
    error = null
  }
  // Release the full-frame intermediates when leaving still mode. Reuse
  // them across seeks on the same timeline to avoid reallocating per cut.
  function park() {
    reset()
    defer(false)
    clean.setSize(1, 1)
    sensor.release()
  }
  function dispose() {
    defer(false)
    particles.dispose()
    media.dispose()
    sensor.dispose()
    clean.dispose()
    optics.material.dispose()
    optics.dispose()
  }
  return {
    supported,
    enabled,
    observe,
    render,
    recompose,
    reset,
    park,
    defer,
    get provisional() {
      return !!shown
    },
    dispose,
    get settled() {
      return done
    },
    get error() {
      return error
    },
  }
}
