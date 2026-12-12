import { blankShot, object3d } from '../desktop/stage/timeline.mjs'

// Compare a subpixel pan across thin, neutral rails with an independently
// refined still of each frame. Compare deltas of errors, not of raw pictures:
// the intended camera movement itself must not be counted as flicker.
export async function measureEdges(view, canvas, gl) {
  const width = 960,
    height = 540
  const dpr = Math.min(2, devicePixelRatio)
  canvas.style.width = width / dpr + 'px'
  canvas.style.height = height / dpr + 'px'
  const shot = blankShot()
  const [camera, sun, floor] = shot.nodes
  camera.lens = 36
  camera.keys = [
    { f: 0, p: [0, 1, 8], target: [0, 1, 0], ease: 'linear' },
    { f: 24, p: [0.072, 1, 8], target: [0.072, 1, 0] },
  ]
  sun.power = 0
  Object.assign(floor, { p: [0, 1, -1], r: [90, 0, 0], color: '#141414' })
  shot.ambient = 0.3
  shot.sky = '#050505'
  for (let i = 0; i < 42; i++) {
    shot.nodes.push({
      ...object3d('box', 'rail' + i),
      p: [-3.3 + i * 0.16, 1, 0],
      s: [0.003 + (i % 7) * 0.002, 3, 0.001],
      r: [0, 0, -12 + (i % 5) * 5],
      color: '#dddddd',
      glow: 0.7,
    })
  }
  shot.nodes.push({ ...object3d('camera', 'second'), p: [-3, 2, 7], target: [0.6, 1, 0] })
  shot.cuts = [{ id: 'second', f: 18 }]
  view.configure({ mode: 'camera', quality: 'high', gizmo: 'translate', grid: false })
  const rgba = new Uint8Array(width * height * 4)
  function read() {
    if (canvas.width !== width || canvas.height !== height) throw Error('校准分辨率不匹配')
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error('读取校准画面失败')
    const red = new Uint8Array(width * height)
    for (let i = 0; i < red.length; i++) red[i] = rgba[4 * i]
    if (!red.some((value) => value > 100)) throw Error('画面缺少校准线')
    return red
  }
  async function sweep(temporalAA) {
    await view.sync({ ...structuredClone(shot), temporalAA }, [], 30, 0, 16 / 9)
    const frames = []
    for (let f = 0; f <= 18; f++) {
      view.seek(f)
      view.draw(true)
      if (f >= 8) frames.push(read())
    }
    return frames
  }
  const base = await sweep(false)
  const filtered = await sweep(true)
  const matches = (a, b) => a.every((value, i) => value === b[i])
  if (!matches(base.pop(), filtered.pop())) throw Error('切机位后仍有历史残留')
  view.seek(11)
  view.draw(true)
  if (!matches(base[3], read())) throw Error('跳帧后仍有历史残留')
  view.seek(12)
  view.draw(true)
  view.draw(false)
  if (!matches(base[4], read())) throw Error('暂停后仍有历史残留')
  const stills = []
  for (let f = 8; f < 18; f++) {
    view.seek(f)
    view.draw(false)
    await new Promise((resolve) => setTimeout(resolve, 210))
    for (let i = 0; i < 8; i++) view.draw(false)
    stills.push(read())
  }
  function errors(frames) {
    let absolute = 0,
      delta = 0
    const previous = new Int16Array(width * height)
    for (const [f, pixels] of frames.entries()) {
      for (let i = 0; i < pixels.length; i++) {
        const difference = pixels[i] - stills[f][i]
        absolute += Math.abs(difference)
        if (f) delta += Math.abs(difference - previous[i])
        previous[i] = difference
      }
    }
    return {
      meanAbs: absolute / previous.length / frames.length,
      meanDelta: delta / previous.length / (frames.length - 1),
    }
  }
  return { resolution: [width, height], frameCount: stills.length, base: errors(base), temporal: errors(filtered) }
}
