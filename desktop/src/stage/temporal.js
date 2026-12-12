import * as T from 'three'
import { objectVelocity } from './velocity.js'

// Shared by playback and still refinement. Offsets are in 1/16 pixel units.
export const offsets = [
  [1, -3],
  [-1, 3],
  [-5, -1],
  [3, 5],
  [-3, -5],
  [5, 1],
  [-7, 7],
  [7, -7],
]

export function jitter(camera, width, height, index, draw, radius = 1) {
  const matrix = camera.projectionMatrix
  const x = matrix.elements[8],
    y = matrix.elements[9]
  const [dx, dy] = offsets[index % offsets.length]
  try {
    matrix.elements[8] = x + (radius * dx) / (8 * width)
    matrix.elements[9] = y + (radius * dy) / (8 * height)
    camera.projectionMatrixInverse.copy(matrix).invert()
    draw()
  } finally {
    matrix.elements[8] = x
    matrix.elements[9] = y
    camera.projectionMatrixInverse.copy(matrix).invert()
  }
}

// Reproject onto the *unjittered* pixel grid. The two half-float targets
// store scene-linear radiance and positive view depth in metres.
const resolve = `
  varying vec2 texCoord;
  uniform sampler2D colorMap, depthMap, history;
  uniform sampler2D velocityMap;
  uniform bool hasVelocity;
  uniform vec4 velocityRect;
  uniform mat4 previousClip;
  uniform vec2 pixel, invClip, sampleOffset;
  uniform float weight;
  void main() {
    vec2 surface = texCoord;
    float z = texture2D(depthMap, surface).x;
    // An MSAA depth resolve can miss a thin object even though some samples
    // contain its colour. Dilate the closest surface for reprojection only.
    for (int i=0; i<4; ++i) {
      vec2 p = texCoord + (i<2 ? vec2(pixel.x,0.) : vec2(0.,pixel.y)) * (i%2==0 ? 1. : -1.);
      float d = texture2D(depthMap,p).x;
      if (d < z) { z=d; surface=p; }
    }
    float depth = 1. / mix(invClip.x, invClip.y, z);
    vec3 current = texture2D(colorMap, texCoord + sampleOffset).rgb;
    gl_FragColor = vec4(current, depth);
    if (weight == 0. || z >= 1.) return;
    vec4 clip = previousClip * vec4(vec3(texCoord, z) * 2. - 1., 1.);
    float expected = clip.w * depth;
    vec2 uv = .5 + .5 * clip.xy / max(clip.w,.0001);
    vec2 at = surface * velocityRect.xy + velocityRect.zw;
    if (hasVelocity && all(lessThan(abs(at-.5),vec2(.5)))) {
      vec4 motion = texture2D(velocityMap, at);
      // The velocity pass only draws movers. Reject any behind a static surface.
      if (motion.w > 0. && abs(motion.w-depth) < max(.001,depth*.002)) {
        uv = texCoord + motion.xy;
        expected = motion.z;
      }
    }
    if (expected <= 0.) return;
    if (any(greaterThan(abs(uv - .5), .5 - .5 * pixel))) return;
    vec4 old = texture2D(history, uv);
    // Reject surfaces newly uncovered by moving objects, and history
    // bilinearly mixed across a depth discontinuity.
    float error = abs(old.a - expected) / max(.01, expected);
    if (error > .025) return;

    // Bound old radiance by the current footprint. This limits trails from
    // moving highlights, particles and newly exposed details.
    vec3 lo = current, hi = current;
    for (int y=-1; y<=1; ++y) for (int x=-1; x<=1; ++x) {
      vec3 c = texture2D(colorMap, texCoord + vec2(x,y) * pixel).rgb;
      lo = min(lo, c);
      hi = max(hi, c);
    }
    vec3 past = clamp(old.rgb, lo, hi);
    float travel = length((uv - texCoord) / pixel);
    float confidence = (1. - smoothstep(.003, .025, error)) * (1. - smoothstep(12., 80., travel));
    gl_FragColor.rgb = mix(current, past, weight * confidence);
  }`

export function temporalFilter(renderer, uniforms, pass) {
  const velocity = objectVelocity(renderer)
  const target = () => new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false })
  let read = target(),
    write = target(),
    previous,
    lastFrame,
    count = 0
  const previousVP = new T.Matrix4()
  const previousClip = new T.Matrix4()
  Object.assign(uniforms, {
    history: { value: null },
    velocityMap: { value: null },
    hasVelocity: { value: false },
    velocityRect: { value: velocity.rect },
    previousClip: { value: previousClip },
    sampleOffset: { value: new T.Vector2() },
    weight: { value: 0 },
  })
  const quad = pass(resolve)

  function reset() {
    previous = null
    count = 0
    uniforms.history.value = null
  }
  function clear() {
    reset()
    velocity.clear()
    read.setSize(1, 1)
    write.setSize(1, 1)
  }
  function render(camera, frame, w, h, sample) {
    if (frame == null || previous !== camera || frame !== lastFrame + 1 || read.width !== w || read.height !== h) reset()
    previousClip.multiplyMatrices(previousVP, camera.matrixWorld).multiply(camera.projectionMatrixInverse)
    // The first image after a cut is always the exact centre sample.
    const offset = uniforms.sampleOffset.value
    if (count) {
      // The image already has four coverage samples. Keep the extra phase
      // shift below a tenth of a pixel to avoid shaking high-contrast wires.
      const radius = 0.2
      const [x, y] = offsets[(count - 1) % offsets.length]
      offset.set((-x * radius) / (16 * w), (-y * radius) / (16 * h))
      jitter(camera, w, h, count - 1, sample, radius)
    } else {
      offset.set(0, 0)
      sample()
    }
    const motion = frame == null ? null : velocity.render(camera, w, h, count > 0)
    uniforms.velocityMap.value = motion?.texture || null
    uniforms.hasVelocity.value = !!motion
    uniforms.weight.value = Math.min(0.62, count / (count + 1))
    // On the paused centre frame compile the actual playback shaders and
    // allocate both targets before the timeline clock starts.
    if (read.width !== w || read.height !== h) {
      read.setSize(w, h)
      renderer.setRenderTarget(read)
    }
    uniforms.history.value = read.texture
    write.setSize(w, h)
    renderer.setRenderTarget(write)
    quad.render(renderer)
    uniforms.colorMap.value = write.texture
    if (frame == null) return
    previousVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    previous = camera
    lastFrame = frame
    count++
    const swap = read
    read = write
    write = swap
  }
  return {
    render,
    track: velocity.track,
    reset,
    clear,
    get active() {
      return !!count
    },
    dispose() {
      velocity.dispose()
      read.dispose()
      write.dispose()
      quad.material.dispose()
      quad.dispose()
    },
  }
}
