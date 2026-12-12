import { REVISION } from 'three'
import { blankShot, object3d } from '../desktop/stage/timeline.mjs'
import { viewport } from '../src/stage/viewport.js'
import { calibration, layout, liveLayout, district } from './stage-fixtures.mjs'
import { measureEdges } from './stage-edges.mjs'

const frameCount = 120
const waterfront = blankShot()
const [camera, sun] = waterfront.nodes
camera.keys = [
  { f: 0, p: [-58, 14, 46], target: [-4, 8, -5], ease: 'linear' },
  { f: frameCount - 1, p: [34, 5, 38], target: [3, 9, -24] },
]
waterfront.nodes = [
  camera,
  sun,
  { ...object3d('city', 'city'), p: [0, 0, -58], extent: 96, height: 36, count: 400, seed: 11 },
  { ...object3d('forest', 'forest'), p: [-70, 0, -20], extent: 44, count: 800, seed: 27 },
  { ...object3d('water', 'water'), p: [0, -0.35, 0], s: [224, 1, 224], steps: 128 },
]
const bounce = { indirect: 0.8, contact: 0.9 }
const reflections = { reflections: 0.65 }
const volume = { volume: 0.005, volumeRange: 90 }
const scene = __STAGE_SCENE__
const shot = { calibration, layout, live: liveLayout, district }[scene]?.() ?? waterfront
const workload = scene === 'live' ? 'live-taa-v1' : scene + '-v1'
const variants = {
  waterfront: { base: {}, bounce, reflections, volume, combined: { ...bounce, ...reflections, ...volume } },
  district: { base: {}, playback: { sunBounce: 1, temporalAA: true } },
}[scene] ?? { base: {} }
const round = (n) => Math.round(n * 100) / 100
function summary(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const percentile = (p) => round(sorted[Math.ceil(p * sorted.length) - 1])
  return { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) }
}

async function run() {
  const canvas = document.querySelector('canvas')
  let stats
  const view = viewport(canvas, {
    ready() {},
    stats: (data) => (stats = data),
    issue: (message) => {
      throw Error(message)
    },
  })
  const gl = canvas.getContext('webgl2')
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
  const pixel = new Uint8Array(4)
  const results = {}
  // Deliberately fence each frame with a readback. This includes the transfer
  // and pipeline stall. It is neither GPU-only timing nor displayed FPS.
  function draw(f) {
    const start = performance.now()
    view.seek(f)
    view.draw(true)
    gl.readPixels(960, 540, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    return performance.now() - start
  }
  function capture(f, name) {
    draw(f)
    const data = canvas.toDataURL('image/png').split(',')[1]
    const file = name + '_' + String(f).padStart(6, '0') + '.png'
    console.log('stage-frame=' + JSON.stringify({ file, data }))
  }
  try {
    if (!gl.getExtension('EXT_color_buffer_float')) throw Error('缺少浮点渲染支持，无法对比光照')
    if (scene === 'edges') return { workload, renderer, ...(await measureEdges(view, canvas, gl)) }
    view.configure({ mode: 'camera', quality: 'balanced', gizmo: 'translate', grid: false })
    if (scene === 'calibration') {
      if (!__STAGE_CAPTURE__) throw Error('请指定 --capture=新目录')
      await view.sync(shot, [], 6, 0, 16 / 9)
      for (let f = 0; f < 6; f++) capture(f, 'shot')
      return { workload, resolution: [1920, 1080], frameCount: 6, renderer }
    }
    if (scene === 'live') {
      await view.sync(shot, [], frameCount, 0, 16 / 9)
      for (let f = 0; f < frameCount; f++) draw(f)
      const times = []
      for (let i = 0; i < frameCount * 3; i++) times.push(draw(i % frameCount))
      const result = {
        workload,
        resolution: [1920, 1080],
        renderer,
        frameCount: times.length,
        syncFrameMs: summary(times),
      }
      // GPU timing must exclude the deliberate synchronous readback.
      const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2')
      const queries = []
      const start = performance.now()
      for (let i = 0; i < frameCount * 3; i++) {
        if (ext) {
          queries.push(gl.createQuery())
          gl.beginQuery(ext.TIME_ELAPSED_EXT, queries.at(-1))
        }
        view.seek(i % frameCount)
        view.draw(true)
        if (ext) gl.endQuery(ext.TIME_ELAPSED_EXT)
      }
      gl.readPixels(960, 540, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      result.pipelinedMeanMs = round((performance.now() - start) / times.length)
      if (
        gl.drawingBufferWidth !== 1920 ||
        gl.drawingBufferHeight !== 1080 ||
        gl.isContextLost() ||
        gl.getError() !== gl.NO_ERROR
      )
        throw Error('实时基准渲染失败')
      if (__STAGE_CAPTURE__) for (const f of [0, 59, 119]) capture(f, 'live')
      if (ext) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (
          queries.every((q) => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) &&
          !gl.getParameter(ext.GPU_DISJOINT_EXT)
        )
          result.gpuMs = summary(queries.map((q) => gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6))
        for (const q of queries) gl.deleteQuery(q)
      }
      return result
    }
    const passes = Object.keys(variants)
    // Reverse the second half to reduce order bias. Use identical camera
    // paths and unmeasured shader warmup in each configuration.
    for (const start of [0, frameCount / 2]) {
      for (const key of start ? [...passes].reverse() : passes) {
        const data = (results[key] ??= { times: [], calls: [], triangles: [] })
        await view.sync({ ...shot, ...variants[key] }, [], frameCount, start, 16 / 9)
        for (let i = 0; i < 6; i++) draw(start + i)
        if (gl.drawingBufferWidth !== 1920 || gl.drawingBufferHeight !== 1080) throw Error('视口尺寸不符')
        for (let f = start; f < start + frameCount / 2; f++) {
          data.times.push(draw(f))
          data.calls.push(stats.calls)
          data.triangles.push(stats.triangles)
        }
        if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error('WebGL 渲染失败')
      }
    }
    if (results.combined && Math.max(...results.combined.calls) <= Math.max(...results.base.calls))
      throw Error('光照通道未执行')
    if (__STAGE_CAPTURE__) {
      for (const key of ['base', 'combined']) {
        if (!variants[key]) continue
        await view.sync({ ...shot, ...variants[key] }, [], frameCount, 0, 16 / 9)
        for (const f of [0, 59, 119]) capture(f, key)
      }
    }
    for (const [key, { times, calls, triangles }] of Object.entries(results)) {
      results[key] = {
        syncFrameMs: summary(times),
        over33ms: times.filter((t) => t > 1000 / 30).length,
        peakCalls: Math.max(...calls),
        peakTriangles: Math.max(...triangles),
      }
    }
    return { workload, frameCount, resolution: [1920, 1080], renderer, three: REVISION, results }
  } finally {
    view.dispose()
  }
}

run()
  .then((report) => console.log('stage-result=' + JSON.stringify(report)))
  .catch((e) => console.error(e.stack))
