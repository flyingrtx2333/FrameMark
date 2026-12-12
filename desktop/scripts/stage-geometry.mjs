import { blankShot, object3d } from '../desktop/stage/timeline.mjs'
import { viewport } from '../src/stage/viewport.js'
import { measureMaterials } from './stage-materials.mjs'

function difference(source, target) {
  let sum = 0,
    changed = 0
  for (let i = 0; i < source.length; i += 4) {
    const r = Math.abs(source[i] - target[i]),
      g = Math.abs(source[i + 1] - target[i + 1]),
      b = Math.abs(source[i + 2] - target[i + 2])
    sum += r + g + b
    if (Math.max(r, g, b) > 8) changed++
  }
  return {
    meanAbsRGB: +(sum / (source.length * 0.75)).toFixed(4),
    pixelsOver8Pct: +((400 * changed) / source.length).toFixed(4),
  }
}

async function run() {
  const { asset, ...fixture } = await (await fetch('/fixture.json')).json()
  let stats, selected
  const canvas = document.querySelector('canvas')
  const view = viewport(canvas, {
    ready() {},
    stats(value) {
      stats = value
    },
    select(id) {
      selected = id
    },
    issue(message) {
      throw Error(message)
    },
  })
  const gl = canvas.getContext('webgl2')
  const pixel = new Uint8Array(4)
  const size = [1920, 1080]
  const wait = () => new Promise((resolve) => setTimeout(resolve, 10))
  function configure(quality) {
    const scale = quality === 'high' ? Math.min(devicePixelRatio, 2) : 1
    canvas.style.width = size[0] / scale + 'px'
    canvas.style.height = size[1] / scale + 'px'
    view.configure({ mode: 'camera', quality, gizmo: 'translate', grid: false })
  }
  function draw(frame = 0) {
    const t = performance.now()
    view.seek(frame)
    view.draw(true)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    return performance.now() - t
  }
  async function settle(medium = false) {
    const t = performance.now()
    while (
      stats.geometry &&
      (stats.geometry.ready < stats.geometry.selected ||
        stats.geometry.pendingQueries ||
        (medium && stats.geometry.preparing))
    ) {
      if (performance.now() - t > 30000) throw Error('高模未就绪 ' + JSON.stringify(stats.geometry))
      await wait()
      draw()
    }
  }
  function frame(name) {
    const error = gl.getError()
    if (
      gl.drawingBufferWidth !== size[0] ||
      gl.drawingBufferHeight !== size[1] ||
      gl.isContextLost() ||
      error !== gl.NO_ERROR
    )
      throw Error(
        ['高模帧无效', name, gl.drawingBufferWidth, gl.drawingBufferHeight, error, devicePixelRatio].join(' '),
      )
    const data = new Uint8Array(size[0] * size[1] * 4)
    gl.readPixels(0, 0, ...size, gl.RGBA, gl.UNSIGNED_BYTE, data)
    for (const y of [270, 810])
      for (const x of [480, 1440]) {
        if (data[4 * (y * size[0] + x)] < 24) throw Error('画面覆盖不完整 ' + name)
      }
    if (__STAGE_CAPTURE__)
      console.log(
        'stage-frame=' + JSON.stringify({ file: name + '.png', data: canvas.toDataURL('image/png').split(',')[1] }),
      )
    return data
  }
  const results = {},
    reference = {}
  const report = {
    workload: 'ridge-v2',
    resolution: size,
    sourceBytes: asset.size,
    sourceTriangles: asset.triangles,
    ...fixture,
    results,
  }
  const scene = blankShot()
  const camera = scene.nodes[0]
  scene.nodes.pop()
  const ridge = { ...object3d('model', 'ridge'), asset: asset.id }
  try {
    configure('balanced')
    await view.sync(scene, [], 12, 0, 16 / 9)
    draw()
    for (const variant of ['source', 'stream']) {
      const streamable = variant === 'stream'
      scene.nodes = [camera, scene.nodes[1], ridge]
      for (const [shot, quality, p] of [
        ['wide', 'balanced', [0, 105, 125]],
        ['close', 'high', [1.5, 6, 4]],
      ]) {
        configure(quality)
        const start = performance.now()
        camera.keys = [
          { f: 0, p, target: [0, 0, 0], ease: 'linear' },
          { f: 11, p: [p[0] + 0.15, p[1], p[2]], target: [0, 0, 0] },
        ]
        await view.sync(structuredClone(scene), [{ ...asset, streamable }], 12, 0, 16 / 9)
        draw()
        const firstMs = Math.round(performance.now() - start)
        if (streamable && !stats.geometry) throw Error('未进入高模视口')
        await settle()
        const readyMs = Math.round(performance.now() - start)
        const times = []
        for (let f = 0; f < 12; f++) times.push(draw(f))
        times.sort((a, b) => a - b)
        draw()
        await settle()
        const key = variant + '_' + shot,
          image = frame(key)
        const result = (results[key] = {
          firstMs,
          readyMs,
          syncFrameMedianMs: +((times[5] + times[6]) / 2).toFixed(2),
          calls: stats.calls,
          triangles: stats.triangles,
          geometry: stats.geometry,
        })
        if (!streamable) reference[shot] = image
        else {
          result.error = difference(reference[shot], image)
          if (
            shot === 'close' &&
            (!stats.geometry.ready || stats.geometry.ready === stats.geometry.total || result.error.meanAbsRGB > 1)
          )
            throw Error('特写细节异常 ' + JSON.stringify(result))
        }
      }
      if (!streamable) {
        Object.assign(camera, { keys: [], p: [0, 18, 15], target: [0, 0, 0] })
        await view.sync(structuredClone(scene), [{ ...asset, streamable }], 12, 0, 16 / 9)
        draw()
        reference.revealed = frame('source_revealed')
        await view.sync(blankShot(), [], 12, 0, 16 / 9)
        draw()
      }
    }
    // A second copy, with independent transform and the same full-detail
    // working set. The off-screen copy must not allocate its own fine buffers.
    scene.nodes.push({ ...ridge, id: 'second', p: [100, 0, 0] })
    await view.sync(structuredClone(scene), [asset], 12, 0, 16 / 9)
    draw()
    await settle()
    results.copy = stats.geometry
    if (stats.geometry.bytes !== results.stream_close.geometry.bytes) throw Error('重复布景占用了额外分块')
    configure('draft')
    draw()
    const rect = canvas.getBoundingClientRect()
    const reads = () => performance.getEntriesByType('resource').filter((r) => r.name.endsWith('.bin')).length
    const before = reads()
    console.log(
      'stage-pick=' +
        JSON.stringify({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }),
    )
    for (let i = 0; i < 300 && selected === undefined; i++) await wait()
    if (selected !== 'ridge' || stats.geometry.bytes || reads() === before) throw Error('草稿选取或分块释放失败')
    results.draftPick = { selected, pagesRead: reads() - before }
    // A dolly on the same asset must use the intermediate level and retire
    // stale visibility when the foreground blocker is removed.
    scene.nodes.pop()
    configure('balanced')
    Object.assign(camera, { keys: [], p: [0, 5, 3], target: [0, 0, 0] })
    await view.sync(structuredClone(scene), [asset], 12, 0, 16 / 9)
    draw()
    await settle(true)
    results.medium = stats.geometry
    if (!stats.geometry.medium) throw Error('中间精度未命中 ' + JSON.stringify(stats.geometry))
    configure('high')
    camera.p = [0, 18, 15]
    scene.nodes.push({ ...object3d('box', 'wall'), p: [0, 10, 8], s: [50, 1, 50] })
    await view.sync(structuredClone(scene), [asset], 12, 0, 16 / 9)
    draw()
    for (let i = 0; i < 60 && (!stats.geometry.queries || stats.geometry.pendingQueries); i++) {
      await wait()
      draw()
    }
    results.hidden = stats.geometry
    if (!stats.geometry.occluded || stats.geometry.selected) throw Error('遮挡异常 ' + JSON.stringify(stats.geometry))
    scene.nodes.pop()
    await view.sync(structuredClone(scene), [asset], 12, 0, 16 / 9)
    draw()
    await settle()
    results.revealed = { ...stats.geometry, error: difference(reference.revealed, frame('stream_revealed')) }
    if (!stats.geometry.ready || results.revealed.error.meanAbsRGB > 1 || gl.getError()) throw Error('遮挡失效后未恢复')
    configure('balanced')
    results.materials = await measureMaterials(
      asset.project_id,
      view,
      () => {
        draw()
        return stats
      },
      frame,
      difference,
    )
    return report
  } finally {
    view.dispose()
  }
}
run()
  .then((report) => console.log('stage-result=' + JSON.stringify(report)))
  .catch((e) => console.error(e.stack))
