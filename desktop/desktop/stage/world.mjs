// Coordinates, topology, seeds and timing shared by Three and Cycles.
export const generators = {
  terrain: { seed: 7, relief: 1.6, frequency: 3, steps: 96, color: '#87765c', s: [24, 1, 24] },
  forest: { seed: 11, count: 180, extent: 48, relief: 1.2, frequency: 3, height: 5, color: '#424932' },
  city: { seed: 16, count: 64, extent: 120, height: 28, color: '#303744' },
  water: { waves: 0.12, speed: 1, frequency: 4, steps: 96, s: [32, 1, 32], rough: 0.13, metal: 0.68, color: '#236479' },
  rain: {
    seed: 12,
    count: 2400,
    extent: 14,
    height: 9,
    speed: 9,
    size: 0.007,
    color: '#a4c6d7',
    glow: 0.23,
    opacity: 0.45,
  },
  snow: { seed: 19, count: 1300, extent: 14, height: 9, speed: 1.1, size: 0.024, color: '#ecfaff', glow: 0.21 },
}
export const fieldLimits = {
  seed: ['种子', 1, 999999, 1],
  extent: ['宽度 m', 1, 4000, 0.5],
  height: ['高度 m', 0.2, 600, 0.1],
  relief: ['起伏 m', 0, 500, 0.1],
  frequency: ['频率', 0.25, 16, 0.25],
  steps: ['网格细分', 16, 224, 1],
  waves: ['浪高 m', 0, 10, 0.01],
  speed: ['速度', 0, 50, 0.1],
}
export function fieldKey(n) {
  if (!Object.hasOwn(generators, n.kind)) return null
  return Object.keys(generators[n.kind]).map((key) => n[key])
}
const tau = 2 * Math.PI
function random(seed) {
  let state = seed | 0
  return () => ((state = Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296
}
function lattice(i, j, seed) {
  let n = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(seed, 1597334677)
  n = Math.imul(n ^ (n >>> 13), 1274126177)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}
const mix = (a, b, t) => a + (b - a) * t * t * (3 - 2 * t)
export function noise(x, y, seed) {
  const i = Math.floor(x),
    j = Math.floor(y)
  return mix(
    mix(lattice(i, j, seed), lattice(i + 1, j, seed), x - i),
    mix(lattice(i, j + 1, seed), lattice(i + 1, j + 1, seed), x - i),
    y - j,
  )
}
function elevation(n, x, z) {
  if (!n.relief) return 0
  let h = 0
  for (let i = 0; i < 5; i++) {
    const f = n.frequency * 2 ** i
    h += (noise((x + 0.5) * f, (z + 0.5) * f, n.seed + i) - 0.5) / 2 ** i
  }
  return h * n.relief
}
const waves = [
  [1, 0.31, 1, 1.4],
  [-0.6, 1.25, 0.51, 2.05],
  [1.92, -1.15, 0.26, 2.85],
]
export function waveWeights(n, frame) {
  const t = (frame * n.speed) / 30
  return waves.flatMap(([, , , rate]) => [Math.cos(rate * t), Math.sin(rate * t)])
}
export function ground(n) {
  const positions = [],
    indices = [],
    offsets = []
  const steps = n.steps || (n.relief ? 80 : 1),
    span = n.extent || 1
  if (n.kind === 'water') for (const wave of waves) offsets.push([], [])
  for (let j = 0; j <= steps; j++)
    for (let i = 0; i <= steps; i++) {
      const x = i / steps - 0.5,
        z = j / steps - 0.5,
        k = positions.length
      positions.push([x * span, elevation(n, x, z), z * span])
      if (i < steps && j < steps) indices.push([k, k + steps + 1, k + 1], [k + 1, k + steps + 1, k + steps + 2])
      if (offsets.length)
        waves.forEach(([dx, dz, a], h) => {
          const angle = tau * n.frequency * (x * dx + z * dz)
          offsets[h * 2].push(Math.sin(angle) * a * n.waves)
          offsets[h * 2 + 1].push(Math.cos(angle) * a * n.waves)
        })
    }
  return { positions, indices, offsets }
}
export function weatherPosition(n, frame, layer) {
  const phase = (layer / 8 + ((frame / 30) * n.speed) / n.height) % 1
  const drift = n.kind === 'snow' ? 0.66 : 0.18
  return [Math.sin(phase * tau + layer) * drift, n.height * (1 - phase), Math.cos(phase * tau) * drift * 0.3]
}
export function districts(n) {
  const groups = new Map(),
    rand = random(n.seed),
    placements = []
  const add = (name, shape, color, props = {}) => {
    if (!groups.has(name)) groups.set(name, { name, shape, color, instances: [], ...props })
    return groups.get(name).instances
  }
  if (n.kind === 'forest') {
    const wood = add('树干', 'trunk', '#5f4535')
    const leaves = ['#183d30', '#24503c', '#416038', '#385047'].map((color, i) => add('针叶' + i, 'cone', color))
    const rock = add('林石', 'stone', '#6a6960')
    for (let i = 0; i < n.count; i++) {
      const x = rand() - 0.5,
        z = rand() - 0.5,
        y = elevation(n, x, z),
        h = n.height * (0.42 + rand() * 0.82)
      const px = x * n.extent,
        pz = z * n.extent,
        yaw = rand() * tau
      placements.push([px, y, pz, h, yaw])
      wood.push([px, y + h * 0.33 - 0.1, pz, h * 0.058, h * 0.7 + 0.32, h * 0.058, yaw])
      const leaf = leaves[Math.floor(rand() * leaves.length)]
      for (let j = 0; j < 5; j++) {
        const radius = h * (0.43 - j * 0.066)
        leaf.push([px, y + h * (0.34 + j * 0.132), pz, radius, h * (0.42 - 0.026 * j), radius, yaw + j * 0.83])
      }
      if (rand() < 0.45) rock.push([px + h * 0.12, y, pz, h * 0.28, h * 0.13, h * 0.24, yaw])
    }
  } else if (n.kind === 'city') {
    const blocks = ['#516276', '#334655', '#787f89', '#435663'].map((c, i) =>
      add('塔楼' + i, 'box', c, { metal: 0.62, rough: 0.28 }),
    )
    const caps = add('设备层', 'box', '#222b35', { metal: 0.6 })
    const warm = add('暖窗', 'box', '#ffb55e', { glow: 2.5 })
    const cool = add('冷窗', 'box', '#85d2ef', { glow: 1.4 })
    const grid = Math.ceil(Math.sqrt(n.count)),
      step = n.extent / grid
    for (let i = 0; i < n.count; i++) {
      const x = ((i % grid) + 0.5 - grid / 2) * step,
        z = (Math.floor(i / grid) + 0.5 - grid / 2) * step
      const h = n.height * (0.14 + rand() ** 1.8) * (1.2 - Math.hypot(x, z) / n.extent)
      const w = step * (0.41 + 0.31 * rand()),
        d = step * (0.46 + 0.28 * rand())
      placements.push([x, 0, z, h, 0])
      blocks[Math.floor(rand() * blocks.length)].push([x, h / 2, z, w, h, d, 0])
      caps.push([x, h * 1.04, z, w * 0.62, h * 0.08, d * 0.71, 0])
      if (rand() < 0.32) caps.push([x, h * 1.18, z, w * 0.024, h * 0.26, d * 0.024, 0])
      const floors = Math.min(22, Math.max(2, Math.floor(h / 2.8)))
      for (let k = 1; k < floors; k++) {
        if (rand() < 0.3) continue
        const strip = rand() < 0.38 ? warm : cool
        const y = (h * k) / floors,
          thickness = (h / floors) * (0.045 + rand() * 0.09)
        strip.push([x, y, z, w * 1.015, thickness, d * 1.015, 0])
      }
    }
  } else if (['rain', 'snow'].includes(n.kind)) {
    const rain = n.kind === 'rain'
    for (let i = 0; i < n.count; i++) {
      const layer = i % 8
      const r = n.size * (0.45 + 0.85 * rand())
      add('降水' + layer, 'stone', n.color, { layer }).push([
        (rand() - 0.5) * n.extent,
        ((rand() - 0.5) * n.height) / 8,
        (rand() - 0.5) * n.extent,
        r,
        r * (rain ? 23 : 1),
        r,
        rand() * tau,
      ])
    }
  }
  return n.scatterAsset && placements.length ? [{ shape: 'asset', instances: placements }] : [...groups.values()]
}

import { BoxGeometry, CylinderGeometry, ConeGeometry, OctahedronGeometry } from 'three'
export const primitive = {
  box: () => new BoxGeometry(),
  trunk: () => new CylinderGeometry(0.28, 0.5, 1, 9),
  cone: () => new ConeGeometry(0.5, 1, 11),
  stone: () => new OctahedronGeometry(0.5),
}
export function fieldFrames(n, start, end, tick = (i) => i) {
  const field = { batches: districts(n) }
  const sequence = (fn) => Array.from({ length: end - start + 1 }, (_, i) => fn(tick(start + i)))
  if (n.kind !== 'snow' && n.kind !== 'rain') field.ground = ground(n)
  if (n.kind === 'water') field.weights = sequence((f) => waveWeights(n, f))
  for (const group of field.batches) {
    if (group.shape === 'asset') continue
    const geo = primitive[group.shape]()
    const vertices = geo.attributes.position.array
    const indices = geo.index?.array || Array.from({ length: vertices.length / 3 }, (_, i) => i)
    group.vertices = Array.from({ length: vertices.length / 3 }, (_, i) => Array.from(vertices.slice(i * 3, i * 3 + 3)))
    group.triangles = Array.from({ length: indices.length / 3 }, (_, i) => Array.from(indices.slice(i * 3, i * 3 + 3)))
    if (group.layer != null) group.motion = sequence((f) => weatherPosition(n, f, group.layer))
    geo.dispose()
  }
  return field
}
