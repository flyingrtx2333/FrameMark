import { object3d } from '../../desktop/stage/timeline.mjs'

// A front-facing, coplanar light panel has an analytic pixel integral.
// All rectangles are disjoint, face the camera and have no incident light.
// Coordinates describe the physical film gate, independent of either renderer.
export function detailChart() {
  const width = 1280,
    height = 720,
    count = 8
  const distance = 4,
    lens = 50,
    sensor = 36
  const pitch = (distance * sensor) / (lens * width)
  const camera = object3d('camera', 'camera')
  const offsets = Array.from({ length: count }, (_, i) => [0.37 * i, 0.19 * i])
  const poses = offsets.map(([u, v], f) => ({
    f,
    p: [u * pitch, -v * pitch, distance],
    target: [u * pitch, -v * pitch, 0],
    ease: 'linear',
  }))
  Object.assign(camera, { lens, sensor, focus: distance, p: poses[0].p, target: poses[0].target, keys: poses })
  const nodes = [camera],
    rectangles = []
  function strip(x, y, w, h, angle, color) {
    const id = 'wire' + rectangles.length
    rectangles.push([x, y, w, h, angle, color])
    nodes.push({
      ...object3d('plane', id),
      name: id,
      color,
      glow: 1,
      rough: 1,
      p: [(x - width / 2) * pitch, (height / 2 - y) * pitch, 0],
      r: [90, -angle, 0],
      s: [w * pitch, 1, h * pitch],
    })
  }
  for (const [radius, length, n, thickness, sweep, color] of [
    [280, 44, 180, 0.6, 0, '#bbdffc'],
    [202, 90, 120, 1.1, 14, '#ffc073'],
    [121, 35, 96, 0.45, -21, '#ffffff'],
    [73, 32, 48, 2, 0, '#ff9055'],
  ]) {
    for (let i = 0; i < n; i++) {
      const a = (i * 360) / n
      const t = (Math.PI * a) / 180
      strip(
        width / 2 + radius * Math.cos(t),
        height / 2 + radius * Math.sin(t),
        length + (i % 5 === 0 ? 12 : 0),
        thickness,
        a + sweep,
        color,
      )
    }
  }
  strip(640, 360, 44, 44, 45, '#ffffff')
  for (const side of [-1, 1]) {
    for (let k = 0; k < 4; k++) {
      const a = (Math.PI * [0, 7, 23, 45][k]) / 180
      for (let i = 0; i < 21; i++) {
        const span = (i - 10) * 6.5
        strip(
          640 + side * (486 + span * Math.cos(a)),
          111 + k * 166 + span * Math.sin(a),
          0.35 + 0.14 * i,
          100,
          (side * a * 180) / Math.PI,
          side < 0 ? '#ffffff' : '#8ccff0',
        )
      }
    }
  }
  return {
    shot: { camera: camera.id, sky: '#000000', ambient: 0, fog: 0, exposure: 0, blur: false, nodes, cuts: [] },
    seconds: count / 30,
    resolution: [width, height],
    chart: { offsets, rectangles },
  }
}
