import { rayStills } from './ray-stills.js'
import { rayBands } from './ray-bands.js'
import { rayResolve, lampFlux } from './ray-resolve.js'
import * as T from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { traceGeometry, traceHeader, traceLights } from './trace-scene.js'

// Six 8³ directional volumes sit side-by-side in one 3D texture. Linear
// filtering resolves all eight neighbours in three texture reads per pixel.
const gather = `
  uniform highp sampler3D fmProbes;
  uniform vec3 fmOrigin;
  uniform float fmInvStep, fmGain;
  vec3 fmProbeLight(vec3 eye,vec3 eyeNormal){
    vec3 world=cameraPosition-(vec4(eye,0.)*viewMatrix).xyz;
    vec3 n=normalize((vec4(eyeNormal,0.)*viewMatrix).xyz);
    vec3 p=(world-fmOrigin)*fmInvStep + n*.45;
    vec3 edge=abs(p-3.5);
    float fade=1.-smoothstep(3.,4.,max(edge.x,max(edge.y,edge.z)));
    if(fade<=0.) return vec3(0.);
    vec3 coord=(clamp(p,0.,7.)+.5)/vec3(48.,8.,8.);
    vec3 sides=(vec3(1.,3.,5.)-step(vec3(0.),n))/6.;
    vec4 a=texture(fmProbes,coord+vec3(sides.x,0.,0.));
    vec4 b=texture(fmProbes,coord+vec3(sides.y,0.,0.));
    vec4 c=texture(fmProbes,coord+vec3(sides.z,0.,0.));
    vec4 light=a*n.x*n.x+b*n.y*n.y+c*n.z*n.z;
    return light.rgb * (fmGain*fade*smoothstep(.03,.42,light.w*fmInvStep));
  }`

export function nativeLighting(renderer, invalidate, issue, proxy) {
  const uniforms = {
    fmProbes: { value: null },
    fmOrigin: { value: new T.Vector3() },
    fmInvStep: { value: 0 },
    fmGain: { value: 0 },
  }
  let quad,
    plate,
    token,
    geometry,
    animated,
    lights,
    gpu,
    busy = false,
    disposed = false,
    failed = false,
    retry
  let epoch = 0,
    last,
    probeKey,
    count = 0,
    lastDispatch = -Infinity,
    shapeFrame,
    lightFrame,
    uploadBytes = 0
  const linear = renderer.extensions.has('OES_texture_float_linear')
  const resolve = rayResolve(renderer, invalidate)
  const stills = rayStills(renderer)
  const bands = rayBands(resolve.supported ? renderer.domElement : null)
  let calibratedLights = false
  function configure(scene, enabled) {
    scene.traverse((o) => {
      const m = o.material
      if (!m?.isMeshStandardMaterial || !!m.defines.STAGE_PROBES === enabled) return
      if (enabled) m.defines.STAGE_PROBES = 1
      else delete m.defines.STAGE_PROBES
      m.needsUpdate = true
    })
    if (!enabled) {
      uniforms.fmProbes.value?.dispose()
      uniforms.fmProbes.value = null
    }
  }
  function patch(shader) {
    if (!shader.defines?.STAGE_PROBES) return
    Object.assign(shader.uniforms, uniforms)
    shader.fragmentShader =
      gather +
      '\n' +
      shader.fragmentShader.replace(
        '#include <aomap_fragment>',
        `if(fmGain>0. && material.metalness<1.) reflectedLight.indirectDiffuse+=material.diffuseContribution*fmProbeLight(vViewPosition,normal);
      #include <aomap_fragment>`,
      )
  }
  function clearImage() {
    count = 0
    plate?.dispose()
    plate = null
  }
  function reset() {
    stills.clear()
    resolve.park()
    bands.reset()
    epoch++
    last = token = geometry = animated = lights = shapeFrame = lightFrame = probeKey = gpu = null
    failed = false
    uniforms.fmGain.value = 0
    clearImage()
    clearTimeout(retry)
  }
  function showProbes(data, origin, step, strength, key) {
    let tex = uniforms.fmProbes.value
    if (!tex) {
      tex = uniforms.fmProbes.value = new T.Data3DTexture(data, 48, 8, 8)
      tex.type = T.FloatType
      tex.format = T.RGBAFormat
      if (linear) tex.minFilter = tex.magFilter = T.LinearFilter
    }
    tex.image.data = data
    tex.needsUpdate = true
    uniforms.fmOrigin.value.copy(origin)
    uniforms.fmInvStep.value = 1 / step
    uniforms.fmGain.value = strength
    probeKey = key
  }
  function accumulate(data, w, h, spp) {
    const batch = bands.receive(data, w, h, count)
    if (!batch) return
    data = batch.data
    w = batch.w
    h = batch.h
    resolve.observe(plate, data, w, h, count, spp, last)
    if (resolve.settled) bands.release()
    if (!plate) {
      plate = new T.DataTexture(data, w, h, T.RGBAFormat, T.FloatType)
      if (linear) plate.minFilter = plate.magFilter = T.LinearFilter
    } else {
      const previous = plate.image.data
      const factor = spp / (count + spp)
      for (let i = 0; i < data.length; i++) previous[i] += (data[i] - previous[i]) * factor
    }
    count += spp
    plate.needsUpdate = true
  }
  function present() {
    quad ??= new FullScreenQuad(
      new T.ShaderMaterial({
        uniforms: { image: { value: null } },
        depthTest: false,
        depthWrite: false,
        vertexShader: 'varying vec2 coord;void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader: `varying vec2 coord; uniform sampler2D image;
        void main(){
          vec4 center=texture2D(image,coord);
          vec2 texel=1./vec2(textureSize(image,0));
          vec3 lo=vec3(64.),hi=vec3(0.);
          for(int i=0;i<4;i++){
            vec2 off=(i<2?vec2(1.,0.):vec2(0.,1.))*(i%2==0?texel:-texel);
            vec3 v=texture2D(image,coord+off).rgb;
            lo=min(lo,v);
            hi=max(hi,v);
          }
          // Reject isolated specular outliers. Use view depth and compressed
          // colour distances to avoid mixing foreground and background.
          vec3 guide=sqrt(clamp(center.rgb,lo*.7,hi*1.25+.02));
          vec3 sum=vec3(0.);
          float weights=0.;
          for(int y=-2;y<=2;y++) for(int x=-2;x<=2;x++){
            vec2 off=vec2(x,y);
            vec4 v=texture2D(image,coord+off*texel);
            float dz=(v.a-center.a)/max(.002,.018*center.a);
            vec3 delta=sqrt(v.rgb)-guide;
            float w=exp2(-dot(off,off)*.22-dz*dz-dot(delta,delta)*10.);
            sum+=v.rgb*w;
            weights+=w;
          }
          gl_FragColor=vec4(weights>.001?sum/weights:center.rgb,1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      }),
    )
    quad.material.uniforms.image.value = plate
    quad.render(renderer)
  }
  async function dispatch(state, job) {
    busy = true
    const generation = epoch
    const { scene, records, shot, camera, frame, shapesMove, lampsMove, movingRoots } = state
    try {
      const header = traceHeader(shot, camera, job)
      const rebuild = !geometry || (shapesMove && shapeFrame !== frame)
      const relight = !lights || (lampsMove && lightFrame !== frame)
      if (rebuild || relight) {
        scene.updateMatrixWorld(true)
        const roots = Array.from(records.values(), (r) => r.o).filter((o) => o.parent === scene)
        if (rebuild) {
          const moving = (mesh) => {
            for (let node = mesh; node; node = node.parent) if (movingRoots.has(node)) return true
            return false
          }
          geometry ??= traceGeometry(roots, proxy, shapesMove ? (mesh) => !moving(mesh) : null)
          const next = shapesMove
            ? traceGeometry(roots, proxy, moving, 120000 - geometry.length / 32)
            : new Float32Array()
          if (!geometry.length && !next.length) throw Error('原生光照需要不透明表面')
          if (next.length !== animated?.length) token = null
          animated = next
          shapeFrame = frame
        }
        if (relight) {
          const next = traceLights(roots)
          if (next.length !== lights?.length) token = null
          lights = next
          lightFrame = frame
        }
      }
      // Only the sample/camera header normally crosses the loopback boundary.
      // A light-only update retains the resident triangle hierarchy as well.
      if (job.band) bands.aim(header, job.band)
      const parts = [header]
      const partial = token && rebuild && animated.length
      if (!token || relight || partial) {
        header[5] = lights.length / 12
        parts.push(lights)
      }
      if (!token || partial) {
        header[4] = ((partial ? 0 : geometry.length) + animated.length) / 32
        header[28] = geometry.length / 32
        header[29] = partial ? 1 : 0
        if (!partial) parts.push(geometry)
        if (animated.length) parts.push(animated)
      }
      // A mode switch may reuse the resident geometry and static lights.
      // Keep the original flux packet for probes, drafts and live frames.
      const calibrated = resolve.enabled(state) && !job.origin
      if (lights.length && calibrated !== calibratedLights && !header[5]) {
        header[5] = lights.length / 12
        parts.splice(1, 0, lights)
      }
      if (header[5] && calibrated) parts[1] = lampFlux(lights.slice())
      calibratedLights = calibrated
      const body = new Blob(parts, { type: 'application/octet-stream' })
      const response = await fetch('/api/stage/native', {
        method: 'POST',
        headers: token ? { 'X-Stage-Scene': token } : {},
        body,
      })
      if (generation !== epoch) {
        await response.body?.cancel()
        return
      }
      if (response.status === 409 || response.status === 429) {
        token = null
        retry = setTimeout(invalidate, 100)
        return
      }
      if (!response.ok) throw Error('原生光照不可用')
      const pixels = new Float32Array(await response.arrayBuffer())
      if (generation !== epoch) return
      if (pixels.length !== job.w * job.h * 4) throw Error('原生光照数据不完整')
      token = response.headers.get('X-Stage-Scene')
      gpu = response.headers.get('X-Stage-GPU')
      uploadBytes = body.size
      if (job.origin) showProbes(pixels, job.origin, job.step, shot.probeGI, job.key)
      else accumulate(pixels, job.w, job.h, job.spp)
      if (!last.playing) invalidate()
    } catch (error) {
      if (generation !== epoch) return
      failed = true
      clearImage()
      uniforms.fmGain.value = 0
      issue(error.message + '，已切回常规预览')
      invalidate()
    } finally {
      busy = false
      if (!disposed && generation !== epoch) invalidate()
    }
  }

  function update(state) {
    const { camera, quality, frame, playing, monitor, shot, focus, shapesMove, lampsMove } = state
    const probes = shot.probeGI > 0 && quality !== 'draft'
    if (!monitor) bands.reset()
    if (last && resolve.enabled(last) && !resolve.enabled(state)) {
      stills.clear()
      resolve.park()
    }
    if (!probes && !monitor) {
      if (last) reset()
      return false
    }
    const cut =
      last &&
      (last.camera !== camera ||
        bands.resized() ||
        last.continuous !== state.continuous ||
        last.quality !== quality ||
        last.monitor !== monitor ||
        last.playing !== playing ||
        frame < last.frame ||
        frame > last.frame + (playing ? 3 : 0))
    if (cut) {
      if (
        plate && !busy && !failed && resolve.settled && resolve.enabled(state) && stills.canReuse(state, last)
      ) {
        // Re-evaluate the shutter and moving media at the new time. The
        // existing linear HDR image and variance are still valid.
        last = state
        state.reusedLighting = true
        uploadBytes = 0
        resolve.recompose()
        return true
      }
      resolve.reset()
      bands.reset()
      epoch++
      // A superseded request may have updated the resident lights or geometry.
      if (busy) token = null
      clearImage()
      uniforms.fmGain.value = 0
      probeKey = null
      failed = false
    }
    last = state
    // Check after cut handling so an in-flight response still has to
    // match its generation, even if this frame needs no new rays.
    if (!failed && resolve.enabled(state)) {
      state.recalled = stills.lookup(state)
      if (state.recalled) {
        resolve.defer(null)
        return true
      }
    }
    if (!failed && !busy) {
      if (monitor) {
        const max = quality === 'high' ? 1152 : quality === 'draft' ? 448 : 768
        const w = Math.round(max * Math.min(1, camera.aspect)),
          h = Math.round(max / Math.max(1, camera.aspect))
        const spp = w * h <= 500000 && count >= 4 ? 4 : w * h <= 1000000 ? 2 : 1
        if (!count || !resolve.settled)
          void dispatch(state, bands.request(state, { w, h, spp, offset: count }))
      } else if (probes) {
        const step = (shot.probeSpan ?? 12) / 7
        const origin = camera
          .getWorldDirection(new T.Vector3())
          .multiplyScalar(focus || 5)
          .add(camera.getWorldPosition(new T.Vector3()))
          .divideScalar(step)
          .round()
          .addScalar(-3.5)
          .multiplyScalar(step)
        const key = [...origin.toArray(), lampsMove || shapesMove ? frame : 0].join('/')
        const now = performance.now()
        if (key !== probeKey && (!playing || now - lastDispatch > 65)) {
          lastDispatch = now
          void dispatch(state, { w: 48, h: 64, spp: playing ? 16 : quality === 'high' ? 64 : 32, origin, step, key })
        }
      }
    }
    return !!plate
  }
  return {
    configure,
    patch,
    // A response that only moves the band cursor must not repaint the
    // previous HDR frame or trigger a second full raster preview.
    partial: () => !failed && bands.partial,
    waiting() {
      const pending = busy && last && resolve.enabled(last) && !last.playing && !failed && !plate
      return resolve.defer(pending ? last : null, !!token)
    },
    provisional: () => resolve.provisional,
    update: (state) => update(state) && !bands.partial,
    present(lens) {
      if (last.recalled) return stills.show(last.recalled)
      resolve.render(plate, last, present, lens)
      if (resolve.settled && resolve.enabled(last)) stills.remember(last, this.stats())
    },
    reset,
    stats: () =>
      gpu && !failed
        ? {
            settled: count > 0 && resolve.settled,
            sampleError: count ? resolve.error : null,
            gpu,
            spp: count,
            probes: uniforms.fmGain.value ? 512 : 0,
            faces: (geometry.length + animated.length) / 32,
            uploadBytes,
            reusedLighting: !!last?.reusedLighting,
            ...last?.recalled?.stats,
          }
        : null,
    dispose() {
      disposed = true
      reset()
      quad?.material.dispose()
      stills.dispose()
      resolve.dispose()
      quad?.dispose()
      uniforms.fmProbes.value?.dispose()
    },
  }
}
