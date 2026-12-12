import * as T from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

// Reflective shadow map for the first directional light. The sun sees
// diffuse surfaces even when the shot camera cannot. Store diffuse albedo
// with a 5+5 bit light-space normal in the exact integer range of binary16.
const capture = `
  if (fmCapture) {
    if (diffuseColor.a < .99 || normal.z <= 0.) discard;
    vec2 q = floor(clamp(normal.xy * .5 + .5, 0., 1.) * 31. + .5);
    gl_FragColor = vec4(material.diffuseContribution, 2. + q.x + 32. * q.y);
    return;
  }`

// Shared light-space transport for the surface pass and the optional
// propagation passes. Light-space area already includes the incidence cosine.
const transport = `
  uniform sampler2D fmAlbedo, fmDepth;
  uniform vec3 fmScale;
  uniform int fmSamples;

  vec3 fmNormal(float code) {
    code -= 2.;
    vec2 xy = vec2(mod(code,32.), floor(code/32.)) * (2./31.) - 1.;
    return vec3(xy, sqrt(max(0., 1. - dot(xy,xy))));
  }

  vec3 fmTransfer(vec3 p, vec3 n) {
    vec2 size = vec2(textureSize(fmAlbedo, 0));
    float bias = fmScale.x / size.x;
    float radius = fmScale.x * .16;
    vec3 light = vec3(0.);
    vec2 dir = vec2(1., 0.);
    for (int i=0; i<fmSamples; ++i) {
      dir = mat2(-.737369, .67549, -.67549, -.737369) * dir;
      float r = radius * (float(i) + .5) / float(fmSamples);
      vec2 uv = p.xy + dir * r / fmScale.xy;
      if (any(greaterThanEqual(abs(uv - .5), vec2(.5)))) continue;
      ivec2 texel = ivec2(uv * size);
      vec4 source = texelFetch(fmAlbedo, texel, 0);
      if (source.a < 2.) continue;
      float z = texelFetch(fmDepth, texel, 0).r;
      vec3 d = (vec3((vec2(texel) + .5) / size, z) - p) * fmScale;
      float d2 = dot(d,d);
      if (d2 > radius * radius || d2 < bias * bias) continue;
      vec3 m = fmNormal(source.a);
      // Two cosine factors, inverse-square falloff and polar area weight.
      // Projected area already accounts for the light's incidence angle.
      float form = max(0.,dot(n,d)-bias) * max(0.,-dot(m,d)-bias);
      float falloff = 1. - smoothstep(.55, 1., d2 / (radius * radius));
      light += source.rgb * (min(4., 2. * radius * r * form / (d2 * d2)) * falloff);
    }
    float border = 1. - smoothstep(.4, .5, max(abs(p.x-.5), abs(p.y-.5)));
    return light * (border / float(fmSamples));
  }`

const gather =
  transport +
  `
  uniform bool fmCapture;
  uniform mat4 fmFromWorld;
  uniform vec3 fmRadiance;

  vec3 diffuseBounce(vec3 eyePoint, vec3 eyeNormal) {
    vec3 world = cameraPosition - (vec4(eyePoint, 0.) * viewMatrix).xyz;
    vec3 p = (fmFromWorld * vec4(world, 1.)).xyz;
    if (any(greaterThan(abs(p - .5), vec3(.5)))) return vec3(0.);
    vec3 n = (vec4(eyeNormal, 0.) * viewMatrix).xyz;
    n = normalize((mat3(fmFromWorld) * n) * fmScale);
    return fmRadiance * fmTransfer(p,n);
  }`

// Re-inject the original direct flux once per iteration. Reusing the old
// accumulated light as the direct term would count the first bounce twice.
const propagate =
  transport +
  `
  uniform sampler2D fmDirect;
  void main() {
    ivec2 xy = ivec2(gl_FragCoord.xy);
    vec4 base = texelFetch(fmDirect, xy, 0);
    if (base.a < 2.) { gl_FragColor = vec4(0.); return; }
    vec3 n = fmNormal(base.a);
    vec3 p = vec3(gl_FragCoord.xy / vec2(textureSize(fmDirect,0)), texelFetch(fmDepth,xy,0).r);
    vec3 indirect = fmTransfer(p,n) / max(n.z,.25);
    // Limit amplification at grazing angles and near depth discontinuities.
    gl_FragColor = vec4(base.rgb * (1. + clamp(indirect,0.,.9)), base.a);
  }`

export function sunBounce(renderer) {
  const supported = renderer.extensions.has('EXT_color_buffer_float')
  const uniforms = {
    fmCapture: { value: false },
    fmFromWorld: { value: new T.Matrix4() },
    fmScale: { value: new T.Vector3() },
    fmRadiance: { value: new T.Color() },
    fmAlbedo: { value: null },
    fmDepth: { value: null },
    fmSamples: { value: 0 },
  }
  let target,
    propagation,
    count = 0,
    radiance
  const buffers = []
  function propagateLight(size, bounces) {
    if (bounces > 1 && !propagation) {
      propagation = new FullScreenQuad(
        new T.ShaderMaterial({
          vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
          fragmentShader: propagate,
          uniforms: { ...uniforms, fmDirect: { value: target.texture } },
          depthTest: false,
          depthWrite: false,
        }),
      )
    }
    const previous = renderer.getRenderTarget()
    let source = target.texture
    try {
      uniforms.fmDepth.value = target.depthTexture
      uniforms.fmSamples.value = size === 768 ? 32 : 20
      for (let i = 0; i < bounces - 1; i++) {
        const next = (buffers[i] ??= new T.WebGLRenderTarget(size, size, {
          type: T.HalfFloatType,
          depthBuffer: false,
          magFilter: T.NearestFilter,
          minFilter: T.NearestFilter,
        }))
        next.setSize(size, size)
        uniforms.fmAlbedo.value = source
        renderer.setRenderTarget(next)
        propagation.render(renderer)
        source = next.texture
      }
      while (buffers.length > bounces - 1) buffers.pop().dispose()
      count = bounces
      radiance = source
    } finally {
      renderer.setRenderTarget(previous)
    }
  }
  function patch(shader) {
    if (!shader.defines?.STAGE_BOUNCE) return
    Object.assign(shader.uniforms, uniforms)
    shader.fragmentShader =
      gather +
      '\n' +
      shader.fragmentShader
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>' + capture)
        .replace(
          '#include <aomap_fragment>',
          `if (fmSamples > 0 && material.metalness < 1.) reflectedLight.indirectDiffuse += material.diffuseContribution * diffuseBounce(vViewPosition, normal);
           #include <aomap_fragment>`,
        )
  }
  function configure(scene, enabled) {
    scene.traverse((o) => {
      if (!o.material?.isMeshStandardMaterial) return
      const mat = o.material
      if (!!mat.defines.STAGE_BOUNCE === (enabled && supported)) return
      if (enabled && supported) mat.defines.STAGE_BOUNCE = 1
      else delete mat.defines.STAGE_BOUNCE
      mat.needsUpdate = true
    })
    if (!enabled) dispose()
  }
  function reset() {
    uniforms.fmSamples.value = 0
    uniforms.fmAlbedo.value = uniforms.fmDepth.value = null
  }
  function dispose() {
    reset()
    target?.dispose()
    target = radiance = null
    for (const buffer of buffers) buffer.dispose()
    buffers.length = count = 0
    propagation?.material.dispose()
    propagation?.dispose()
    propagation = null
  }
  function render(scene, sun, strength, quality, dirty, bounces = 1) {
    if (!supported || quality === 'draft' || !strength || !sun) return dispose()
    const size = quality === 'high' ? 768 : 384
    const { shadow } = sun
    const camera = shadow.camera
    const refresh = dirty || !target || target.width !== size
    if (refresh) {
      target ??= new T.WebGLRenderTarget(size, size, {
        type: T.HalfFloatType,
        minFilter: T.NearestFilter,
        magFilter: T.NearestFilter,
        depthTexture: new T.DepthTexture(size, size),
      })
      target.setSize(size, size)
      sun.updateWorldMatrix(true, false)
      sun.target.updateWorldMatrix(true, false)
      shadow.updateMatrices(sun)
      const previous = renderer.getRenderTarget()
      const background = scene.background
      try {
        reset()
        uniforms.fmCapture.value = true
        scene.background = null
        renderer.setRenderTarget(target)
        renderer.clear()
        renderer.render(scene, camera)
      } finally {
        uniforms.fmCapture.value = false
        scene.background = background
        renderer.setRenderTarget(previous)
      }
    }
    uniforms.fmFromWorld.value.copy(shadow.matrix)
    uniforms.fmScale.value.set(camera.right - camera.left, camera.top - camera.bottom, camera.near - camera.far)
    uniforms.fmRadiance.value.copy(sun.color).multiplyScalar((sun.intensity * strength) / Math.PI)
    if (refresh || count !== bounces) propagateLight(size, [2, 3].includes(bounces) ? bounces : 1)
    uniforms.fmAlbedo.value = radiance
    uniforms.fmDepth.value = target.depthTexture
    uniforms.fmSamples.value = quality === 'high' ? 48 : 24
  }
  return { configure, patch, reset, render, dispose }
}
