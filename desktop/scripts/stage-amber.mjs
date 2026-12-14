// Original, editable macro-set assets. Geometry is authored in mm and stored
// in metres. Pass library IDs to amberShot after importing the generated GLBs.
import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { binary } from '../desktop/stage/glb.cjs'
import { blankShot, object3d } from '../desktop/stage/timeline.mjs'
import { splitVessel, contactMask, scratchMask, softboxMap } from './stage-surfaces.mjs'

const random = (seed) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const vec = (p) => new T.Vector3(...p)
const box = (w, h, d, x, y, z, r = 0) =>
  (r ? new RoundedBoxGeometry(w, h, d, 3, r) : new T.BoxGeometry(w, h, d)).translate(x, y, z)
const spin = (profile, segments = 192) =>
  new T.LatheGeometry(
    profile.map((p) => new T.Vector2(...p)),
    segments,
  )
const bead = (x, y, z, a, b, c, segments = 12) =>
  new T.SphereGeometry(1, segments, Math.ceil(segments * 0.66)).scale(a, b, c).translate(x, y, z)
const tube = (pts, r, steps = 48, n = 24) => new T.TubeGeometry(new T.CatmullRomCurve3(pts.map(vec)), steps, r, n)
const ring = (radius, wire, h) =>
  new T.TorusGeometry(radius, wire, 12, 192).rotateX(Math.PI / 2).translate(0, h, 0)

function geometry(name, parts) {
  const g = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)))
  g.scale(0.001, 0.001, 0.001)
  g.computeBoundingBox()
  let length = 0
  const buffers = [],
    bufferViews = [],
    accessors = [],
    attributes = {}
  for (const [channel, key] of [
    ['position', 'POSITION'],
    ['normal', 'NORMAL'],
    ['uv', 'TEXCOORD_0'],
  ]) {
    const a = g.attributes[channel]
    const b = Buffer.from(a.array.buffer, a.array.byteOffset, a.array.byteLength)
    attributes[key] = accessors.length
    accessors.push({
      bufferView: bufferViews.length,
      componentType: 5126,
      count: a.count,
      type: 'VEC' + a.itemSize,
      ...(key === 'POSITION' ? { min: g.boundingBox.min.toArray(), max: g.boundingBox.max.toArray() } : {}),
    })
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: b.length, target: 34962 })
    buffers.push(b)
    length += b.length
  }
  return binary(
    {
      asset: { version: '2.0', generator: 'FrameMark' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name }],
      meshes: [{ name, primitives: [{ attributes, material: 0 }] }],
      materials: [{ name, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.25 } }],
      buffers: [{ byteLength: length }],
      bufferViews,
      accessors,
    },
    Buffer.concat(buffers),
  )
}

function spout() {
  const curve = new T.CatmullRomCurve3(
    [
      [73, 39, 0],
      [94, 47, 0],
      [111, 64, 0],
      [125, 96, 0],
      [142, 112, 0],
    ].map(vec),
  )
  const steps = 72,
    frames = curve.computeFrenetFrames(steps, false)
  const points = [],
    uv = [],
    indices = [],
    n = 48
  // Return along the inner wall and bridge both lips.
  const rows = [
    ...Array.from({ length: steps + 1 }, (_, i) => [i, 0]),
    ...Array.from({ length: steps + 1 }, (_, i) => [steps - i, 2.1]),
    [0, 0],
  ]
  for (const [j, [k, wall]] of rows.entries()) {
    const t = k / steps,
      center = curve.getPointAt(t),
      r = 7.6 + 10 * (1 - t) ** 3 + 2 * t ** 12 - wall
    for (let i = 0; i <= n; i++) {
      const angle = (i / n) * Math.PI * 2
      const v = center
        .clone()
        .addScaledVector(frames.normals[k], r * Math.cos(angle))
        .addScaledVector(frames.binormals[k], r * Math.sin(angle))
      points.push(...v.toArray())
      uv.push(i / n, j / (rows.length - 1))
      if (i && j) {
        const d = j * (n + 1) + i
        indices.push(d - n - 2, d - n - 1, d, d - n - 2, d, d - 1)
      }
    }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

export function* amberMasks() {
  yield ['contactMap', '茶汤 · 壶壁接触', contactMask()]
  yield ['scratchMap', '玻璃 · 弧形擦痕', scratchMask({ seed: 481, count: 620 })]
  yield ['diffuser', '偏心柔光板', softboxMap({ center: [.35, .47], spread: [.34, .45] })]
}

export function* amberAssets({ contact = false } = {}) {
  const rng = random(7341)
  const outer = [
    [0, 2.6],
    [43, 2.6],
    [47, 0.6],
    [49, 0.18],
    [52, 0.18],
    [55, 0.8],
    [59, 2.2],
    [63, 4.7],
    [67, 8],
    [71, 12.8],
    [74, 18],
    [76.4, 24],
    [78.6, 31],
    [80, 39],
    [80.5, 46],
    [80.4, 53],
    [79.6, 61],
    [77.9, 68],
    [75.4, 75],
    [72.3, 81],
    [68, 87],
    [63, 92],
    [57, 96.4],
    [51, 100],
    [46, 103],
    [43.8, 105],
    [42.5, 107],
    [42, 110],
    [42, 116],
    [42.5, 119],
    [44, 120.8],
    [44.5, 122.2],
    [44.1, 123.4],
    [43.2, 124],
    [42, 124.2],
    [40.7, 123.8],
    [39.8, 122.7],
    [39.6, 121.4],
  ]
  const inner = [
    [0, 6],
    [46, 6],
    [53, 6.5],
    [58, 7.7],
    [63, 10.2],
    [67.7, 14.6],
    [71.3, 20],
    [74, 26],
    [76.1, 32],
    [77.6, 39],
    [78.1, 46],
    [78, 53],
    [77.2, 61],
    [75.6, 68],
    [73.1, 75],
    [70, 81],
    [65.7, 87],
    [60.6, 92],
    [55, 96],
    [49, 99.1],
    [44.2, 102],
    [41.8, 104.2],
    [40.2, 106.5],
    [39.6, 110],
    [39.6, 116],
  ]
  const handle = tube(
    [
      [-58, 89, 0],
      [-85, 100, 0],
      [-112, 97, 0],
      [-122, 80, 0],
      [-119, 59, 0],
      [-101, 35, 0],
      [-72, 24, 0],
    ],
    6.3,
    96,
    36,
  )
  const { wet, dry, edge } = splitVessel(inner, 69.25)
  const profile = [...outer, ...(contact ? dry : inner).slice().reverse()]
  const wall = spin(profile)
  const fittings = [
    handle,
    bead(-62, 89, 0, 10, 9, 10, 32),
    bead(-74, 25, 0, 9, 10, 10, 32),
    spout(),
    ring(53, 1, 1.25),
  ]
  if (contact) {
    // Unwrap by meridian distance. Keep the polished lip, interior and
    // fittings off the abrasion atlas, avoiding stretched marks at the poles.
    const distance = [0]
    for (let j = 1; j < outer.length; j++) {
      const [x, y] = outer[j]
      distance.push(distance[j - 1] + Math.hypot(x - outer[j - 1][0], y - outer[j - 1][1]))
    }
    const uv = wall.attributes.uv
    for (let i = 0; i < uv.count; i++) {
      const j = i % profile.length
      if (j < outer.length) uv.setY(i, distance[j] / 256)
      else uv.setXY(i, 0, 0)
    }
    for (const part of fittings) part.attributes.uv.array.fill(0)
  }
  yield [
    'glass',
    '手吹玻璃壶',
    geometry('Borosilicate', [wall, ...fittings]),
  ]
  const free = [
    [74.91, 69.25],
    [74.52, 68.75],
    [74.17, 68.05],
    [73.8, 67.67],
    [73, 67.34],
    [72, 67.19],
    [70.2, 67.05],
    [64, 67],
    [0, 67],
  ]
  let liquid
  if (contact) {
    liquid = [spin(wet), spin([edge, ...free])]
    for (const [i, piece] of liquid.entries()) {
      const uv = piece.attributes.uv
      for (let j = 0; j < uv.count; j++) uv.setY(j, .125 + .5 * i + .25 * uv.getY(j))
    }
  } else {
    const body = inner.slice(0, 13).map(([r, y]) => [r && r + 0.045, y - 0.045])
    liquid = [spin([...body, [75.3, 69.1], ...free])]
  }
  yield ['liquid', '琥珀茶 · 弯月面', geometry('Meniscus', liquid)]
  const bubbles = []
  for (let i = 0; i < 164; i++) {
    const angle = rng() * Math.PI * 2,
      r = 0.12 + rng() ** 3 * 0.66
    bubbles.push(bead(Math.cos(angle) * 73.5, 67.41, Math.sin(angle) * 73.5, r, r * 0.68, r, 8))
  }
  yield ['foam', '沿壁微气泡', geometry('Pearls', bubbles)]
  yield [
    'brass',
    '黄铜壶箍',
    geometry('Brass', [
      spin([
        [41.9, 109],
        [42.6, 109],
        [42.65, 115.3],
        [41.9, 115.3],
        [41.9, 109],
      ]),
      ring(42.45, 0.65, 109.4),
      ring(42.45, 0.65, 115.2),
      ring(50, 0.52, 1),
    ]),
  ]
  yield ['wood', '倒角旧木桌', geometry('Oak', [box(1120, 32, 670, 0, -16, -215, 2.6)])]
  yield ['pane', '雨窗 · 双面玻璃', geometry('Window', [box(700, 700, 4, -308, 125, -380, 1.5)])]
  const beads = []
  for (let i = 0; i < 1250; i++) {
    const radius = 0.15 + rng() ** 4 * 2.15
    beads.push(
      bead(-362 + 389 * rng(), -80 + 490 * rng(), -377.9, radius, radius * (1 + rng() * 0.76), radius * 0.63, 8),
    )
  }
  yield ['drops', '凝结水珠', geometry('Condensation', beads)]
  yield [
    'drop',
    '滑落水痕',
    geometry('Rivulet', [
      bead(0, 0, 0, 2.2, 3.7, 1.2, 18),
      tube(
        [
          [0, 2, 0],
          [0.3, 8, 0],
          [-0.8, 21, 0],
          [0.6, 32, 0],
          [0.4, 39, 0],
        ],
        0.42,
        20,
        8,
      ),
    ]),
  ]
  const chassis = [],
    vent = [],
    leds = [],
    indicators = []
  for (let u = 0; u < 16; u++) {
    const y = u * 32 - 142
    chassis.push(box(298, 30.4, 125, 0, y, -62.5, 1.7))
    for (let k = 0; k < 26; k++) vent.push(box(4, 17, 1.6, 12 + k * 4.9, y, 0.8))
    for (let k = 0; k < 6; k++) vent.push(box(9, 21, 2, -62 + k * 11, y, 1))
    for (let k = 0; k < 9; k++) {
      const list = rng() > 0.84 ? indicators : leds
      if (rng() > 0.37) list.push(box(2 + rng() * 4, 2.6, 2, -142 + k * 8, y + 4, 1))
    }
    leds.push(box(1.7, 23, 2, -151, y, 1))
  }
  chassis.push(box(9, 530, 159, -155, 98, -76), box(9, 530, 159, 155, 98, -76))
  yield ['rack', '机柜 · 拉丝面板', geometry('Rack', chassis)]
  yield ['grille', '机柜 · 散热格栅', geometry('Vent', vent)]
  yield ['lights', '机柜 · 冷色指示灯', geometry('Status', leds)]
  yield ['signal', '机柜 · 琥珀指示灯', geometry('Signal', indicators)]
  yield [
    'strip',
    '机柜 · 斜向导光条',
    geometry('Strip', [box(410, 3.2, 2, 0, 0, 0, 0.9).rotateZ(0.37).translate(-30, 135, 5)]),
  ]
}

export function amberShot(ids) {
  const shot = {
    ...blankShot(),
    sky: '#314862',
    ambient: 0.32,
    bloom: 0.13,
    blur: false,
    nodes: [],
    exposure: 0.08,
  }
  const add = (kind, id, name, n) => shot.nodes.push({ ...object3d(kind, id), id, name, ...n })
  const model = (key, name, color, rough, props = {}) =>
    add('model', key, name, { asset: ids[key], color, rough, metal: 0, opacity: 1, glow: 0, ...props })
  const glass = { transmission: 1, ior: 1.472 }
  const water = { transmission: 1, ior: 1.333 }
  const keys = []
  for (let f = 0; f <= 300; f += 5) {
    const t = f / 300,
      b = t * t * (3 - 2 * t),
      push = t * (2 - t)
    const p = [-0.16 + 0.258 * b, 0.112 + 0.068 * b, 0.748 - 0.12 * push]
    const target = [-0.059 + 0.103 * b, 0.018 + 0.079 * b, 0.03]
    const rack = T.MathUtils.smoothstep(t, 0, 0.245)
    const focal = [-0.032 + 0.061 * b, 0.012 + 0.062 * b, 0.113 - 0.045 * rack - 0.019 * b]
    const focus = vec(focal)
      .sub(vec(p))
      .dot(vec(target).sub(vec(p)).normalize())
    keys.push({ f, ease: 'linear', p, target, focus, aperture: 11 - 3.3 * b, lens: 94 })
  }
  add('camera', 'cam', '微距 · 雨窗与琥珀茶', { ...keys[0], sensor: 36, blades: 9, manualFocus: true, keys })
  model('wood', '旧橡木 · 清漆', '#a27458', 0.68, {
    optics: { coat: 0.82, coatRough: 0.13 },
    map: ids.diff,
    normal: ids.nor_gl,
    roughMap: ids.rough,
    coatRoughMap: ids.rough,
    heightMap: ids.disp,
    repeat: 1.3,
    normalStrength: 0.6,
    displacement: 0.00018,
    subdivision: 2,
  })
  model('glass', '硼硅玻璃壶', '#fcffff', 0.021, {
    optics: glass, smooth: true, scratches: ids.scratchMap ? .27 : .12, scratchMap: ids.scratchMap, seed: 481,
  })
  model('liquid', '琥珀色茶汤', '#fffdf7', 0.012, {
    contactMap: ids.contactMap,
    optics: { ...water, outsideIOR: ids.contactMap ? glass.ior : undefined, absorptionColor: '#ff963c', absorptionDistance: 0.104 },
    smooth: true,
  })
  model('foam', '沿壁气泡', '#f7eac4', 0.032, { optics: water })
  model('brass', '黄铜细箍', '#d8954c', 0.28, { metal: 0.91, optics: { anisotropy: 0.6, coat: 0.3 } })
  add('group', 'teapot', '琥珀茶 · 玻璃茶壶', {})
  for (const n of shot.nodes) if (['glass', 'liquid', 'foam', 'brass'].includes(n.id)) n.parent = 'teapot'
  add('smoke', 'steam', '壶口蒸汽', {
    p: [0, 0.174, 0],
    s: [0.079, 0.15, 0.075],
    opacity: 6.6,
    turbulence: 3.25,
    wind: [0, 0, 0],
    rise: 0.057,
    seed: 1357,
    color: '#ffe8cf',
  })
  shot.nodes.at(-1).parent = 'teapot'
  add('group', 'window', '雨窗与水痕', {})
  model('pane', '厚玻璃雨窗', '#cfe9ff', 0.065, { optics: glass })
  model('drops', '附着水珠', '#c5e4f5', 0.043, { optics: water })
  const rng = random(759)
  for (let i = 0; i < 19; i++) {
    const x = -0.247 + rng() * 0.256,
      y = 0.14 + rng() * 0.284
    const steps = Array.from({ length: 11 }, (_, j) => ({
      f: j * 30,
      ease: 'linear',
      p: [x + 0.003 * Math.sin(j + i), y - j * 0.035 + rng() * 0.009, -0.3779],
    }))
    add('model', 'drop' + i, '水痕 ' + (i + 1), {
      asset: ids.drop,
      p: steps[0].p,
      keys: steps,
      color: '#def2ff',
      rough: 0.03,
      metal: 0,
      optics: water,
    })
  }
  add('rain', 'rain', '窗外夜雨', {
    p: [-0.17, 0.165, -0.75],
    seed: 1997,
    extent: 1,
    height: 0.74,
    count: 670,
    size: 0.00083,
    speed: 1.21,
    s: [1, 1, 0.48],
  })
  add('box', 'mullion', '窗框', {
    p: [0.026, 0.16, -0.377],
    s: [0.026, 0.8, 0.032],
    color: '#132737',
    metal: 0.73,
    rough: 0.32,
  })
  for (const n of shot.nodes)
    if (['pane', 'drops', 'mullion', 'rain'].includes(n.id) || n.id.startsWith('drop')) n.parent = 'window'
  add('group', 'servers', '机柜', { p: [0.192, -0.025, -0.36], r: [0, -7, 0] })
  model('rack', '服务器机架', '#223344', 0.29, { parent: 'servers', metal: 0.76, optics: { anisotropy: 0.52 } })
  model('grille', '风道与接缝', '#080c10', 0.42, { parent: 'servers', metal: 0.65 })
  model('lights', '蓝白灯珠', '#6ecaff', 0.14, { parent: 'servers', glow: 5 })
  model('signal', '暖色灯珠', '#ff983e', 0.2, { parent: 'servers', glow: 5 })
  model('strip', '斜向导光条', '#89d8ff', 0.1, { parent: 'servers', glow: 16 })
  const light = (key, name, p, power, color, size, areaHeight, target = [0, 0.062, 0]) =>
    add('area', key, name, { p, power, color, size, areaHeight, target })
  light('lamp', '暖色桌灯', [-0.33, 0.24, 0.132], 1.26, '#ffb46a', 0.069, 0.24)
  light('through', '茶汤透射光', [-0.246, 0.065, -0.204], 0.86, '#ffa644', 0.054, 0.11)
  light('edge', '冷色轮廓', [0.237, 0.17, -0.074], 0.88, '#86d9ff', 0.035, 0.29)
  light('sky', '雨窗天光', [-0.26, 0.52, -0.57], 3.5, '#87c5ff', 0.36, 0.4, [-0.17, 0.05, 0])
  light('striplight', '机柜反光', [0.048, 0.246, 0.08], 0.079, '#b8eeff', 0.28, 0.01)
  light('fill', '前景柔光', [0.35, 0.24, 0.46], 0.85, '#c0deff', 0.16, 0.28)
  shot.nodes.at(-1).indirectOnly = true
  light('rim', '蒸汽逆光', [0.086, 0.25, -0.168], 0.82, '#ffd7a0', 0.12, 0.075, [0, 0.158, 0])
  shot.nodes.at(-1).indirectOnly = true
  for (let i = 0; i < 16; i++) {
    add('sphere', 'city' + i, '窗外光点', {
      p: [-0.54 + rng() * 0.52, 0.02 + 0.32 * rng(), -0.92 - rng() * 0.5],
      s: [0.012, 0.012, 0.012],
      color: i % 5 ? '#78b8e4' : '#ffd190',
      glow: 1.6 + rng() * 3,
    })
  }
  if (ids.diffuser && ids.contactMap) {
    const set = (id, values) => Object.assign(shot.nodes.find((node) => node.id === id), values)
    const move = keys.map(({ f, ease }) => {
      const t = f / 300
      const b = T.MathUtils.smoothstep(t, 0, 1)
      const p = [-.135 + .222 * b, .08 + .109 * b, .616 - .064 * t * (2 - t)]
      const aim = [-.072 + .095 * b, .015 + .092 * b, .025]
      const focal = [-.045 + .067 * b, .015 + .071 * b, .107 - .045 * T.MathUtils.smoothstep(t, 0, .22) - .014 * b]
      const axis = aim.map((v, i) => v - p[i])
      const projection = focal.reduce((sum, v, i) => sum + (v - p[i]) * axis[i], 0) / Math.hypot(...axis)
      const focus = projection + .044 * (1 - Math.min(f / 60, 1)) ** 2
      const target = [aim[0] + .009 * (1 - t), aim[1] - .0048 * Math.sin(t * Math.PI), aim[2]]
      const aperture = 9.4 + 3.2 * T.MathUtils.smoothstep(t, .43, .74) - 4.5 * T.MathUtils.smoothstep(t, .82, 1)
      return { f, ease, p, target, focus, aperture, lens: 98 - 4 * b - 2.5 * t }
    })
    set('cam', { ...move[0], keys: move })
    set('teapot', { name: '玻璃茶壶 · 双介质' })
    set('glass', { rough: .017, scratches: .096 })
    set('liquid', {
      name: '琥珀茶 · 接触弯月面',
      optics: { ...water, outsideIOR: glass.ior, absorptionColor: '#ff8537', absorptionDistance: .097 },
    })
    set('wood', {
      name: '漆木 · 掠光', optics: { coat: .78, coatRough: .18 }, rough: .64,
      repeat: 2.73, normalStrength: 1.27, displacement: .00025,
    })
    set('window', { name: '雨窗 · 滑落水痕', p: [-.026, .012, .199] })
    set('pane', { color: '#dfedff', rough: .029 })
    set('drops', { color: '#deeeff', rough: .019, smooth: true })
    set('rain', { opacity: .54, count: 980, size: .00057 })
    set('steam', { name: '蒸汽 · 逆光', opacity: 5.1 })
    for (let i = 0; i < 19; i++) {
      // Peak oscillatory velocity is below the downward drift. A bead can
      // slow and accelerate, but never slide back up the glass.
      const track = move.map(({ f, ease }) => {
        const t = f / 30
        const dy = .024 * t + .0073 * Math.sin(2.1 * t + i * .79) + .0011 * Math.sin(4.8 * t + i)
        const x = -.152 + (i % 7) * .024 + .0017 * Math.sin(43 * dy + i)
        return { f, ease, p: [x, .21 + i * .019 - dy, -.3779] }
      })
      set('drop' + i, { smooth: true, p: track[0].p, keys: track, s: [.79 + (i % 3) * .166, .79 + (i % 4) * .087, 1.12] })
    }
    set('strip', { color: '#abe3ff', glow: 11.8 })
    set('lamp', { p: [-.335, .26, .069], power: .67, size: .047, areaHeight: .239 })
    set('through', { power: .69, color: '#ffac51', size: .028, areaHeight: .194, indirectOnly: false })
    set('edge', { power: .66 })
    set('sky', { power: 3.28 })
    set('striplight', { power: .043 })
    light('rainlight', '雨窗掠光', [-.258, .145, -.122], .047, '#8fc7ff', .009, .208, [-.09, .115, -.177])
    light('coldback', '雨幕反光', [-.32, .145, -.58], .09, '#4681bf', .06, .41, [-.144, .14, -.178])
    light('graze', '桌沿掠光', [-.48, .077, -.065], 1.86, '#ffc593', .14, .055, [-.11, .007, .066])
    shot.nodes.at(-1).indirectOnly = true
    add('plane', 'softbox', '茶汤透射柔光板', {
      p: [-.009, .028, -.099], r: [90, 0, -16], s: [.068, 1, .051], color: '#ffffff', rough: 0,
      glow: .252, optics: { transmission: 1, ior: 1 }, emissionMap: ids.diffuser,
    })
  }
  return shot
}
