// FrameMark 48-frame red-light sweep, run from desktop/ with node.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { object3d, blankShot } from '../../desktop/stage/timeline.mjs'
import { bake } from '../../desktop/stage/bake.mjs'
const root = fileURLToPath(new URL('../../desktop/stage', import.meta.url))
const device = process.argv[4] || 'OPTIX'
if (
  !process.argv[2] ||
  !['64', '256'].includes(process.argv[3] || '64') ||
  !['OPTIX', 'METAL'].includes(device)
)
  throw Error('node scripts/stage-reference/prepare-sweep.mjs 新目录 [64 | 256] [OPTIX | METAL]')
const dir = path.resolve(process.argv[2])
const samples = Number(process.argv[3] || 64),
  primary = samples === 64
const shot = {
  ...blankShot(),
  sky: '#152640',
  ambient: 0.26,
  bloom: 0.1,
  blur: false,
  fog: 0,
  exposure: 0,
  nodes: [],
}
const add = (kind, id, props) => shot.nodes.push({ ...object3d(kind, id), name: id, ...props })
const key = (f, p, target) => ({ f, p, ...(target ? { target } : {}), ease: 'linear' })
const look = [0, 1.06, 0]
add('camera', 'cam', {
  p: [-0.96, 1.84, 8.06],
  target: look,
  lens: 60,
  sensor: 36,
  focus: 8,
  keys: [key(0, [-0.96, 1.84, 8.06], look), key(59, [1.06, 1.53, 7.9], look)],
})
add('plane', 'floor', { color: '#192439', metal: 0.48, rough: 0.23 })
add('box', 'back', { p: [0, 2, -3], s: [16, 7, 0.04], color: '#101626', metal: 0.2, rough: 0.58 })
add('area', 'soft', {
  p: [-3, 5, 1.6],
  target: look,
  power: 184,
  color: '#ffdec1',
  size: 3,
  areaHeight: 1.17,
})
add('area', 'blue', {
  p: [3.2, 2.8, -1.6],
  target: look,
  power: 215,
  color: '#84ceff',
  size: 1.7,
  areaHeight: 2.3,
})
add('point', 'sweep', {
  p: [-3.45, 1, 1.28],
  size: 0.14,
  power: 155,
  color: '#ff1109',
  keys: [key(0, [-3.45, 1, 1.28]), key(28, [0, 1.85, 1.53]), key(59, [3.45, 0.76, 1.35])],
})
for (let i = 0; i < 17; i++) {
  const x = (i - 8) * 0.39
  add('box', 'strip' + i, {
    p: [x, 1.35, -2.4],
    s: [0.018, 2.7 + 0.7 * Math.cos(i), 0.018],
    glow: 4,
    color: i < 8 ? '#ffb870' : '#85cfff',
  })
}
for (const [id, x, z, h, size, color, metal, rough, optics] of [
  ['metal', -1.28, 0.08, 0.22, 1.12, '#eba356', 0.95, 0.24, { coat: 0.35 }],
  [
    'glass',
    0,
    -0.35,
    0.6,
    1.52,
    '#c7e2fc',
    0,
    0.042,
    { transmission: 1, ior: 1.49, absorptionDistance: 0.75 },
  ],
  ['coat', 1.24, 0.19, 0.13, 1.1, '#9d2015', 0.22, 0.19, { coat: 0.95, coatRough: 0.08 }],
]) {
  add('cylinder', id + '-base', {
    p: [x, h / 2, z],
    s: [size * 0.86, h, size * 0.86],
    rough: 0.27,
    metal: 0.86,
    color: '#847561',
  })
  add('sphere', id, { p: [x, h + size * 0.5, z], s: [size, size, size], rough, metal, color, optics })
}
const delivery = {
  rate: '24',
  master: false,
  passes: primary ? ['geometry', 'motion', 'light'] : [],
  sampling: 'uniform',
  filmFilter: 'transport',
  temporalMode: primary ? 'linear' : undefined,
  linearGpu: primary && device === 'OPTIX',
  view: 'AgX',
  still: false,
  fingerprint: 'sweep-v1-' + samples,
}
await fs.mkdir(dir)
await bake(
  shot,
  {},
  dir,
  60,
  0,
  47,
  [1280, 720],
  device,
  samples,
  'feature',
  delivery,
)
const { copyEngine } = await import('../../desktop/stage/engine-bundle.cjs')
await copyEngine(dir)
for (const f of ['output.py', 'transport.py', 'exr_blocks.py', 'linear.py', 'linear.cl', 'reconstruct_gpu.py'])
  await fs.copyFile(path.join(root, f), path.join(dir, f))
await fs.copyFile(new URL('./capture-temporal.py', import.meta.url), path.join(dir, 'capture.py'))
console.log(samples, dir)
