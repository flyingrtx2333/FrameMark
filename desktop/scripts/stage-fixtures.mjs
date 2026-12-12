import { blankShot, object3d } from '../desktop/stage/timeline.mjs'

// Four isolated targets at different depths. A hard cut and a focal length
// change must land on the same frames in the viewport and the native editor.
export function calibration() {
  const a = object3d('camera', 'a')
  const b = object3d('camera', 'b')
  const keys = (p, end, lens, last) => [
    { f: 0, p, lens, ease: 'linear' },
    { f: 5, p: end, lens: last },
  ]
  a.keys = keys([0, 1.5, 8], [1.5, 1.6, 8], 38, 42)
  b.keys = keys([-4, 2.4, 8], [-2, 2.2, 7], 44, 44)
  const targets = [
    [[-1.8, 1.9, -1.6], '#ff0000'],
    [[1.65, 1.8, -0.8], '#00ff00'],
    [[0.5, 0.35, 0.8], '#0000ff'],
    [[-1.2, 0.65, 0.45], '#ffff00'],
  ].map(([p, color], i) => ({
    ...object3d('sphere', 'target' + i),
    p,
    color,
    glow: 1,
    s: [0.16, 0.16, 0.16],
  }))
  return {
    ...blankShot(),
    sky: '#000000',
    ambient: 0,
    camera: a.id,
    cuts: [{ id: b.id, f: 3 }],
    nodes: [a, b, ...targets],
  }
}

// Separate editable nodes, not a procedural district. Repeated materials,
// parent motion and a moving subject exercise the instancing and sampling paths.
export function layout() {
  const shot = blankShot()
  const [cam, , ground] = shot.nodes
  cam.keys = [
    { f: 0, p: [-9, 4, 18], target: [0, 1, -2], ease: 'linear' },
    { f: 119, p: [9, 3, 12], target: [0, 2, -5] },
  ]
  ground.s = [48, 1, 48]
  const rail = object3d('group', 'rail')
  rail.keys = [
    { f: 0, p: [0, 0, 0] },
    { f: 119, p: [0, 0.4, 0] },
  ]
  shot.nodes.push(rail)
  for (let row = 0; row < 30; row++) {
    for (let col = 0; col < 40; col++) {
      const h = 0.5 + ((col * 17 + row * 5) % 11) / 8
      shot.nodes.push({
        ...object3d('box', 'piece-' + row + '-' + col),
        color: ['#baa581', '#1c5965', '#6c7e95', '#734e48'][col % 4],
        p: [col - 19.5, h / 2, 5 - row],
        s: [0.8, h, 0.7],
        ...(row === 2 ? { parent: rail.id } : {}),
      })
    }
  }
  const ball = object3d('sphere', 'subject')
  ball.keys = [
    { f: 0, p: [-5, 2.5, 4] },
    { f: 119, p: [6, 2.5, 4] },
  ]
  shot.nodes.push(ball)
  return shot
}

// Direct lighting only. Leave both sky and environment black so differences
// in sky lighting don't dominate the live comparison.
export function liveLayout() {
  return { ...layout(), sky: '#000000', ambient: 0, temporalAA: true }
}

// A tracking shot through a large set, always keeping some shadow casters
// outside the shot. Every district stays within the editor's per-node limits.
export function district() {
  const shot = blankShot()
  const [camera, , ground] = shot.nodes
  ground.s = [1300, 1, 1300]
  ground.p[1] = -2
  camera.lens = 55
  camera.keys = [
    { f: 0, p: [-94, 15, 95], target: [-50, 9, 78], ease: 'linear' },
    { f: 59, p: [-16, 26, 80], target: [11, 13, 36], ease: 'linear' },
    { f: 119, p: [88, 9, 23], target: [55, 11, -20] },
  ]
  for (const side of [-1, 1]) {
    const x = side * 178
    shot.nodes.push(
      { ...object3d('forest', 'trees' + side), p: [x, 0, 182], count: 3000, extent: 356, seed: 8 + side, height: 11 },
      { ...object3d('city', 'city' + side), p: [x, 0, -174], count: 1024, extent: 356, seed: 23 + side, height: 58 },
    )
  }
  return shot
}
