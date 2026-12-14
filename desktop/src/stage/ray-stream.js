import * as T from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

// One primary ray per pixel, reconstructed onto a stable, unjittered grid.
// The native kernel supplies a previous hit from the same triangle and
// barycentrics, even when the camera, an instance and its skin all move.
const resolve = `
  varying vec2 uvScreen;
  uniform highp usampler2D packet, prior;
  uniform sampler2D history;
  uniform vec2 jitter, oldJitter;
  uniform float weight;
  vec3 radiance(uint bits){
    uvec3 v=uvec3(bits,bits>>9u,bits>>18u)&511u;
    return vec3(v)*exp2(float(bits>>27u)-24.);
  }
  vec3 normalAt(uint key){
    vec2 p=vec2(uvec2(key>>16u,key>>24u)&255u)*(2./255.)-1.;
    vec3 n=vec3(p,1.-abs(p.x)-abs(p.y));
    n.xy-=clamp(-n.z,0.,1.)*mix(vec2(-1.),vec2(1.),step(vec2(0.),n.xy));
    return normalize(n);
  }
  void main(){
    ivec2 size=textureSize(packet,0);
    vec2 p=uvScreen*vec2(size)-jitter;
    ivec2 center=clamp(ivec2(floor(p+.5)),ivec2(0),size-1);
    uvec4 hit=texelFetch(packet,center,0);
    vec2 depth=unpackHalf2x16(hit.y);
    vec3 n=normalAt(hit.w);
    vec2 delta=p-vec2(center);
    uvec4 foreground=hit;
    vec2 motionOffset=delta;
    float nearest=depth.x>0.?depth.x:1.e8;
    vec3 sum=vec3(0.),mean=vec3(0.),moment=vec3(0.);
    float total=0.,coverage=0.,edge=0.,fogDepth=0.;
    vec3 border=vec3(0.),lo=vec3(64.),hi=vec3(0.);
    // Keep small highlights but limit single-ray outliers. Depth, surface
    // normal and object identity prevent filtering through silhouettes.
    for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){
      ivec2 pos=center+ivec2(x,y);
      if(any(lessThan(pos,ivec2(0)))||any(greaterThanEqual(pos,size))) continue;
      uvec4 q=texelFetch(packet,pos,0);
      float z=unpackHalf2x16(q.y).x;
      float dz=(z-depth.x)/max(.001,depth.x*.03);
      vec2 diff=vec2(x,y)-delta;
      float surface=dot(n,normalAt(q.w));
      float same=((q.w^hit.w)&65535u)==0u?1.:0.;
      float match=same*exp2(-dz*dz)*smoothstep(.62,.95,surface);
      float a=exp2(-dot(diff,diff)*1.25)*match;
      vec3 rgb=radiance(q.x);
      vec3 c=sqrt(rgb);
      // Coverage is separate from the same-surface noise estimate. Thin
      // edges would otherwise snap to a whole low-resolution texel.
      vec2 extent=max(vec2(0.),1.-abs(diff));
      float area=extent.x*extent.y;
      coverage+=area;
      border+=area*(1.-match)*rgb;
      edge+=area*(1.-match);
      fogDepth+=area*z;
      lo=min(lo,c);
      hi=max(hi,c);
      // Use the closest covered surface for motion, otherwise a moving
      // foreground edge follows the background between jitter phases.
      if(area>.075 && z>0. && z<nearest*.98){
        foreground=q;
        nearest=z;
        motionOffset=-diff;
      }
      sum+=rgb*a;
      mean+=c*a;
      moment+=c*c*a;
      total+=a;
    }
    total=max(total,.0001);
    mean/=total;
    vec3 sigma=sqrt(max(vec3(0.),moment/total-mean*mean));
    vec3 current=mix(mean*mean,sum/total,.55);
    float transition=edge/max(.001,coverage);
    current=current*(1.-transition)+border/max(.001,coverage);
    gl_FragColor=vec4(current,fogDepth/max(.001,coverage));
    depth=unpackHalf2x16(foreground.y);
    if(weight==0. || depth.y<=0.) return;
    vec2 oldUV=unpackHalf2x16(foreground.z)+motionOffset/vec2(size);
    if(any(lessThanEqual(oldUV,vec2(0.)))||any(greaterThanEqual(oldUV,vec2(1.)))) return;
    ivec2 lastSize=textureSize(prior,0);
    vec2 last=oldUV*vec2(lastSize)-oldJitter;
    float trust=0.;
    n=normalAt(foreground.w);
    for(int i=0;i<4;i++){
      ivec2 pos=ivec2(floor(last))+ivec2(i%2,i/2);
      uvec4 q=texelFetch(prior,clamp(pos,ivec2(0),lastSize-1),0);
      if(((q.w^foreground.w)&65535u)!=0u) continue;
      float dz=abs(unpackHalf2x16(q.y).x-depth.y)/max(.01,depth.y);
      float match=(1.-smoothstep(.004,.03,dz))*smoothstep(.65,.97,dot(n,normalAt(q.w)));
      trust=max(trust,match*(1.-smoothstep(.7,1.3,length(vec2(pos)-last))));
    }
    if(trust<=0.) return;
    vec4 old=texture2D(history,oldUV);
    vec3 radius=2.*sigma+.035;
    float edgeWeight=smoothstep(.01,.25,transition);
    vec3 bounded=clamp(sqrt(max(old.rgb,vec3(0.))),mix(mean-radius,lo,edgeWeight),mix(mean+radius,hi,edgeWeight));
    float travel=length(oldUV-uvScreen);
    trust*=1.-smoothstep(.025,.14,travel);
    gl_FragColor.rgb=mix(current,bounded*bounded,weight*trust);
  }`

const profiles = {
  draft: { start: 320, min: 224, max: 448, display: 448 },
  balanced: { start: 352, min: 288, max: 640, display: 768 },
  high: { start: 512, min: 320, max: 896, display: 1152 },
}

function dimensions(side, aspect) {
  return [Math.max(1, Math.round(side * Math.min(1, aspect))), Math.max(1, Math.round(side / Math.max(1, aspect)))]
}

export function rayStream(renderer) {
  const uniforms = {
    packet: { value: null },
    prior: { value: null },
    history: { value: null },
    jitter: { value: new T.Vector2() },
    oldJitter: { value: new T.Vector2() },
    weight: { value: 0 },
  }
  const quad = new FullScreenQuad(
    new T.ShaderMaterial({
      uniforms,
      vertexShader: 'varying vec2 uvScreen; void main(){uvScreen=uv; gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: resolve,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    }),
  )
  const target = () => new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false })
  let read = target(),
    write = target(),
    packet,
    prior,
    ready,
    shown
  let side,
    average,
    cooldown = 0,
    fast = 0,
    slow = 0,
    serial = 0,
    age = 0,
    since = 0,
    frames = 0,
    fps = 0
  function clear() {
    shown = ready = null
    age = frames = since = fps = 0
  }
  function release() {
    clear()
    side = average = null
    cooldown = fast = slow = 0
    packet?.dispose()
    prior?.dispose()
    packet = prior = null
    uniforms.packet.value = uniforms.prior.value = uniforms.history.value = null
    read.setSize(1, 1)
    write.setSize(1, 1)
  }
  function request({ quality, camera, frame }) {
    const profile = profiles[quality]
    side ??= profile.start
    const [w, h] = dimensions(side, camera.aspect)
    return {
      live: true,
      frame,
      w,
      h,
      spp: 1,
      autoBounces: quality === 'high' ? 2 : 1,
      offset: frame % 4096,
      serial: ++serial,
      profile,
      aspect: camera.aspect,
    }
  }
  // Leave time for composition in a 30 Hz timeline. Only steady-state
  // dispatches enter the controller, never a shader build or scene upload.
  function receive(job, pixels, header, elapsed, resident) {
    ready = { ...job, pixels, header, elapsed, resident }
    if (!resident) return
    const { min, max } = job.profile
    average = average == null ? Math.min(35, elapsed) : average * 0.7 + Math.min(45, elapsed) * 0.3
    fast = average < 18 ? fast + 1 : 0
    slow = average > 28 ? slow + 1 : 0
    if (cooldown > 0) {
      cooldown--
      return
    }
    if (slow >= 3 || fast >= 10) {
      const factor = T.MathUtils.clamp(Math.sqrt(22 / average), 0.72, 1.2)
      side = T.MathUtils.clamp(Math.round((side * factor) / 32) * 32, min, max)
      cooldown = 5
      fast = slow = 0
      average = null
    }
  }
  function canShow(state) {
    const current = ready || shown
    if (!current || !state) return false
    const lag = (state.frame - current.frame) * state.direction
    return lag >= 0 && lag <= (state.playing ? 2 : state.live ? 1 : 0)
  }
  let warmed = false
  function warm() {
    if (warmed) return
    // Compile while the still is refining, before the playback clock starts.
    const pixel = new T.DataTexture(new Uint32Array(4), 1, 1, T.RGBAIntegerFormat, T.UnsignedIntType)
    pixel.needsUpdate = true
    uniforms.packet.value = uniforms.prior.value = pixel
    uniforms.history.value = read.texture
    try {
      renderer.setRenderTarget(write)
      quad.render(renderer)
      warmed = true
    } finally {
      renderer.setRenderTarget(null)
      uniforms.packet.value = uniforms.prior.value = null
      pixel.dispose()
    }
  }
  function present() {
    if (!ready) return { texture: read.texture, header: shown.header }
    const job = ready
    warmed = true
    ready = null
    const { frame, serial, w, h, offset, profile, aspect, pixels } = job
    const [width, height] = dimensions(profile.display, aspect)
    const continuous =
      job.resident &&
      shown &&
      frame === shown.frame + 1 &&
      serial === shown.serial + 1 &&
      read.width === width &&
      read.height === height
    age = continuous ? age + 1 : 0
    if (!packet || packet.image.width !== w || packet.image.height !== h) {
      packet?.dispose()
      packet = new T.DataTexture(pixels, w, h, T.RGBAIntegerFormat, T.UnsignedIntType)
    }
    packet.image.data = pixels
    packet.needsUpdate = true
    uniforms.packet.value = packet
    uniforms.prior.value = prior || packet
    uniforms.history.value = read.texture
    uniforms.weight.value = Math.min(0.84, age / (age + 1))
    const phase = offset % 64
    uniforms.oldJitter.value.copy(uniforms.jitter.value)
    uniforms.jitter.value.set((0.5 + phase * 0.754877666) % 1, (0.5 + phase * 0.569840291) % 1)
    write.setSize(width, height)
    try {
      renderer.setRenderTarget(write)
      quad.render(renderer)
    } finally {
      renderer.setRenderTarget(null)
    }
    ;[read, write] = [write, read]
    ;[packet, prior] = [prior, packet]
    const now = performance.now()
    if (!since || now - since > 2000) {
      since = now
      frames = fps = 0
    } else if (++frames && now - since >= 500) {
      fps = Math.round((1000 * frames) / (now - since))
      frames = 0
      since = now
    }
    shown = { frame, serial, w, h, header: job.header, ms: Math.round(job.elapsed), fps, history: !!continuous }
    return { texture: read.texture, header: job.header }
  }
  return {
    request,
    receive,
    canShow,
    present,
    clear,
    release,
    warm,
    get frame() {
      return (ready || shown)?.frame
    },
    stats() {
      if (!shown) return null
      const { frame, w, h, ms, fps, history } = shown
      return { frame, w, h, ms, fps, history }
    },
    dispose() {
      release()
      read.dispose()
      write.dispose()
      quad.material.dispose()
      quad.dispose()
    },
  }
}
