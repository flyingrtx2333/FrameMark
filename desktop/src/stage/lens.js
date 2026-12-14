import { lightPass } from './lighting.js'
import { jitter, offsets, temporalFilter } from './temporal.js'
import * as T from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

const vertexShader = `
  varying vec2 texCoord;
  void main() {
    texCoord = uv;
    gl_Position = vec4(position.xy, 0., 1.);
  }`

const present = `
  varying vec2 texCoord;
  uniform sampler2D accumulated;
  void main() {
    gl_FragColor = vec4(texture2D(accumulated, texCoord).rgb, 1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`

// Downsample linear highlights before filtering them. Mips give several
// bloom radii without a full-resolution blur chain.
const extract = `
  varying vec2 texCoord;
  uniform sampler2D colorMap;
  uniform vec2 pixel;
  vec3 bright(vec2 offset) {
    vec3 c = texture2D(colorMap, texCoord + pixel * offset).rgb;
    float peak = max(c.r, max(c.g, c.b));
    return c * (max(0., peak - 1.2) / max(peak, .001));
  }
  void main() {
    gl_FragColor = vec4(.25 * (bright(vec2(-1., -1.)) + bright(vec2(1., -1.))
                      + bright(vec2(-1., 1.)) + bright(vec2(1., 1.))), 1.);
  }`

const develop = `
  varying vec2 texCoord;
  uniform sampler2D colorMap, depthMap, shine;
  uniform vec2 pixel, invClip;
  uniform float focus, blurScale, glow, maxRadius;
  uniform int taps;
  float inverseDepth(vec2 uv) {
    return mix(invClip.x, invClip.y, texture2D(depthMap, uv).x);
  }
  vec3 lens(vec3 center) {
    if (blurScale <= 0.) return center;
    float depth = inverseDepth(texCoord);
    float radius = min(maxRadius, abs(1. - focus * depth) * blurScale);
    if (radius < .5) return center;
    vec3 sum = center;
    float weight = 1.;
    vec2 dir = vec2(1., 0.);
    // Equal-area disk samples. Avoid bleeding a sharp foreground subject
    // into a blurred background when sampling across a depth edge.
    for (int i = 0; i < taps; ++i) {
      dir = mat2(-.737369, .67549, -.67549, -.737369) * dir;
      float r = radius * sqrt((float(i) + .5) / float(taps));
      vec2 uv = texCoord + dir * pixel * r;
      float d = inverseDepth(uv);
      float w = d > depth ? smoothstep(r - .7, r + .7, abs(1. - focus * d) * blurScale) : 1.;
      sum += texture2D(colorMap, uv).rgb * w;
      weight += w;
    }
    return mix(center, sum / weight, smoothstep(.5, 1.5, radius));
  }
  void main() {
    vec3 color = lens(texture2D(colorMap, texCoord).rgb);
    if (glow > 0.) {
      color += glow * (.34 * textureLod(shine, texCoord, .5).rgb
                     + .24 * textureLod(shine, texCoord, 1.5).rgb
                     + .18 * textureLod(shine, texCoord, 2.5).rgb
                     + .14 * textureLod(shine, texCoord, 3.5).rgb
                     + .10 * textureLod(shine, texCoord, 4.5).rgb);
    }
    #ifdef ACCUMULATE
      gl_FragColor = vec4(color, 1. / float(ACCUMULATE));
    #else
      gl_FragColor = vec4(color, 1.);
    #endif
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`

export function lensPreview(renderer) {
  const supported = renderer.extensions.has('EXT_color_buffer_float')
  const plate = new T.WebGLRenderTarget(1, 1, {
    type: T.HalfFloatType,
    depthTexture: new T.DepthTexture(1, 1),
    samples: Math.min(4, renderer.capabilities.maxSamples),
  })
  const highlights = new T.WebGLRenderTarget(1, 1, {
    type: T.HalfFloatType,
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
    depthBuffer: false,
  })
  const sum = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false })
  const uniforms = {
    accumulated: { value: sum.texture },
    colorMap: { value: plate.texture },
    depthMap: { value: plate.depthTexture },
    shine: { value: null },
    pixel: { value: new T.Vector2() },
    invClip: { value: new T.Vector2() },
    blurScale: { value: 0 },
    maxRadius: { value: 0 },
    focus: { value: 0 },
    glow: { value: 0 },
    taps: { value: 0 },
  }
  function pass(fragmentShader) {
    return new FullScreenQuad(
      new T.ShaderMaterial({
        uniforms,
        vertexShader,
        fragmentShader,
        depthTest: false,
        depthWrite: false,
      }),
    )
  }
  const light = lightPass(uniforms, pass)
  const temporal = temporalFilter(renderer, uniforms, pass)
  const bright = pass(extract)
  const final = pass(develop)
  const add = pass(develop)
  add.material.defines.ACCUMULATE = offsets.length
  add.material.transparent = true
  add.material.blending = T.AdditiveBlending
  const show = pass(present)
  let pending, index, resumeAt

  function cancel(keepTarget = false) {
    pending = null
    temporal.clear()
    if (!keepTarget && sum.width !== 1) sum.setSize(1, 1)
  }
  function extractHighlights(w, h) {
    highlights.setSize(Math.ceil(w / 4), Math.ceil(h / 4))
    renderer.setRenderTarget(highlights)
    bright.render(renderer)
    uniforms.shine.value = highlights.texture
  }
  // The ray tracer already sampled the aperture. Only develop its linear
  // highlights here, reusing the idle raster accumulation target.
  function renderNative(image, w, h, bloom, quality) {
    const glow = supported && bloom > 0 && quality !== 'draft'
    cancel(glow)
    if (!glow) return image.render(renderer)
    uniforms.pixel.value.set(1 / w, 1 / h)
    uniforms.blurScale.value = 0
    uniforms.glow.value = bloom
    sum.setSize(w, h)
    try {
      renderer.setRenderTarget(sum)
      image.render(renderer)
      uniforms.colorMap.value = sum.texture
      extractHighlights(w, h)
    } finally {
      renderer.setRenderTarget(null)
    }
    final.render(renderer)
  }
  // Only paused, full-frame high-quality monitoring accumulates. Never mix
  // history across movements, edits or cuts. Keep the live image on screen
  // until the replacement is complete and restore the exact picking camera.
  function refine() {
    if (!pending || performance.now() < resumeAt) return
    const { camera, sample } = pending
    try {
      jitter(camera, plate.width, plate.height, index, sample)
      sum.setSize(plate.width, plate.height)
      renderer.setRenderTarget(sum)
      if (!index) {
        renderer.setClearColor(0)
        renderer.clear()
      }
      add.render(renderer)
    } finally {
      renderer.setRenderTarget(null)
    }
    if (++index === offsets.length) {
      pending = null
      renderer.setClearColor(0x090c10)
      renderer.clear()
      show.render(renderer)
    }
  }

  function render(scene, camera, n, world, width, height, quality, sun, monitor, tick = null, accumulating = false, afterDepth) {
    const { bloom } = world
    const fx = world.indirect || world.contact || world.reflections || world.volume
    const refineStill = monitor && quality === 'high' && supported
    const filtering = !accumulating && monitor && world.temporalAA && quality !== 'draft' && supported
    if (!accumulating) {
      if (!filtering) temporal.clear()
      if (refineStill && !(filtering && tick != null)) {
        index = 0
        resumeAt = performance.now() + 180
        pending = {
          camera,
          sample: () => render(scene, camera, n, world, width, height, quality, sun, true, null, true),
        }
      } else {
        pending = null
        sum.setSize(1, 1)
      }
    }
    if (!supported || quality === 'draft' || !(filtering || refineStill || n.aperture > 0 || bloom > 0 || fx)) {
      renderer.render(scene, camera)
      afterDepth?.(camera)
      return
    }
    const w = Math.max(1, Math.round(width * renderer.getPixelRatio()))
    const h = Math.max(1, Math.round(height * renderer.getPixelRatio()))
    plate.setSize(w, h)
    uniforms.pixel.value.set(1 / w, 1 / h)
    uniforms.invClip.value.set(1 / camera.near, 1 / camera.far)
    uniforms.focus.value = n.focus
    // Thin lens circle of confusion in screen pixels. Scene units are
    // metres, while the focal length and sensor width are millimetres.
    uniforms.blurScale.value =
      n.aperture > 0
        ? (w * n.lens ** 2) / (2 * (n.sensor || 36) * n.aperture * Math.max(1, 1000 * n.focus - n.lens))
        : 0
    uniforms.taps.value = quality === 'high' ? 36 : 16
    uniforms.maxRadius.value = Math.min(32, w * 0.018)
    uniforms.glow.value = bloom || 0
    const direct = fx && !accumulating && !filtering && !uniforms.blurScale.value && !uniforms.glow.value
    function sample() {
      renderer.setRenderTarget(plate)
      renderer.clear()
      renderer.render(scene, camera)
      afterDepth?.(camera)
      uniforms.colorMap.value = plate.texture
      // Only lens filters need a second full-resolution HDR image. Otherwise
      // develop in the lighting shader without another write/read of the plate.
      if (fx) {
        const image = light.render(renderer, camera, world, sun, w, h, quality, direct)
        if (!direct) uniforms.colorMap.value = image
      }
    }
    try {
      if (filtering) temporal.render(camera, tick, w, h, sample)
      else sample()
      if (direct) return
      if (bloom > 0) extractHighlights(w, h)
    } finally {
      // Restores the letterbox or picture-in-picture scissor and viewport.
      renderer.setRenderTarget(null)
    }
    if (!accumulating) final.render(renderer)
  }
  function dispose() {
    light.dispose()
    temporal.dispose()
    plate.dispose()
    highlights.dispose()
    sum.dispose()
    pending = null
    for (const quad of [bright, final, add, show]) {
      quad.material.dispose()
      quad.dispose()
    }
  }
  return { render, renderNative, refine, cancel, dispose, temporal }
}
