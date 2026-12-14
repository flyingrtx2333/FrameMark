import * as T from 'three'
import { blankShot, object3d } from '../desktop/stage/timeline.mjs'
import { viewport } from '../src/stage/viewport.js'
import { objectVelocity } from '../src/stage/velocity.js'

// Independent displacement at z=4, 90° vertical FOV: 32 pixels per metre.
// Root and bone each move 25 cm. Face moves another 12.5 cm vertically.
function measurePose() {
  const renderer = new T.WebGLRenderer()
  const flow = objectVelocity(renderer)
  const camera = new T.PerspectiveCamera(90, 1, 0.01, 20000)
  camera.position.z = 4
  camera.updateMatrixWorld()
  const geo = new T.PlaneGeometry(2, 2)
  geo.setAttribute('skinIndex', new T.Uint16BufferAttribute(new Uint16Array(16), 4))
  geo.setAttribute('skinWeight', new T.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4))
  geo.morphTargetsRelative = true
  geo.morphAttributes.position = [new T.Float32BufferAttribute([0, 0.25, 0, 0, 0.25, 0, 0, 0.25, 0, 0, 0.25, 0], 3)]
  const rig = new T.Bone()
  const mesh = new T.SkinnedMesh(geo, new T.MeshStandardMaterial())
  mesh.add(rig)
  mesh.bind(new T.Skeleton([rig]))
  flow.track([mesh])
  function draw(previous) {
    mesh.updateMatrixWorld(true)
    mesh.skeleton.update()
    return flow.render(camera, 256, 256, previous)
  }
  try {
    draw(false)
    mesh.position.x = 0.25
    rig.position.x = 0.25
    mesh.morphTargetInfluences[0] = 0.5
    const data = new Uint16Array(4)
    renderer.readRenderTargetPixels(draw(true), 144, 132, 1, 1, data)
    const result = Array.from(data, (x, i) => T.DataUtils.fromHalfFloat(x) * (i < 2 ? 256 : 1))
    if (result.some((v, i) => !Number.isFinite(v) || Math.abs(v - [-16, -4, 4, 4][i]) > 0.05))
      throw Error('运动矢量偏差 ' + result)
    return result
  } finally {
    flow.dispose()
    mesh.skeleton.dispose()
    geo.dispose()
    mesh.material.dispose()
    renderer.dispose()
  }
}

async function run() {
  const pose = measurePose()
  const canvas = document.querySelector('canvas')
  const w = 768,
    h = 432
  canvas.style.width = w + 'px'
  canvas.style.height = h + 'px'
  let stats, error
  const view = viewport(canvas, { ready() {}, stats: (s) => (stats = s), issue: (m) => (error = m) })
  const gl = canvas.getContext('webgl2')
  const config = (native) => view.configure({ mode: 'camera', quality: 'balanced', gizmo: 'translate', native })
  const shot = blankShot()
  const [camera, , floor] = shot.nodes
  Object.assign(camera, { p: [0, 1.6, 4], target: [0, 0, 0], focus: 4.3, lens: 46 })
  const box = (opts) => Object.assign(object3d('box'), opts)
  const left = box({
    p: [-3, 1.6, 0],
    s: [0.12, 3.2, 4],
    color: '#ff0000',
    keys: [
      { f: 0, glow: 5 },
      { f: 10, glow: 0 },
    ],
  })
  const right = box({
    p: [3, 1.6, 0],
    s: [0.12, 3.2, 4],
    color: '#0000ff',
    keys: [
      { f: 0, glow: 0 },
      { f: 10, glow: 5 },
    ],
  })
  const ball = Object.assign(object3d('sphere'), { p: [0, 0.54, 0], color: '#dedede', s: [1.08, 1.08, 1.08] })
  Object.assign(shot, {
    sky: '#000000',
    ambient: 0,
    probeGI: 1,
    probeSpan: 8,
    nodes: [camera, floor, left, right, ball],
  })
  function read(name) {
    if (gl.getError() || gl.isContextLost()) throw Error('视口异常')
    const pixels = new Uint8Array(w * h * 4)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    if (__STAGE_CAPTURE__ && name)
      console.log('stage-frame=' + JSON.stringify({ file: name + '.png', data: canvas.toDataURL().split(',')[1] }))
    return pixels
  }
  function average(pixels) {
    const sum = [0, 0, 0]
    for (let j = 0; j < 3; j++) for (let i = j; i < pixels.length; i += 4) sum[j] += pixels[i]
    return sum.map((n) => +(n / (w * h)).toFixed(2))
  }
  async function waitFor(test, name, playing = false) {
    const start = performance.now()
    for (;;) {
      view.draw(playing)
      if (error) throw Error(error)
      if (test(stats?.native)) {
        const mean = average(read(name))
        return { ms: Math.round(performance.now() - start), mean, ...stats.native }
      }
      if (performance.now() - start > 15000) throw Error('光照超时 ' + JSON.stringify(stats))
      await new Promise((resolve) => setTimeout(resolve, 4))
    }
  }
  try {
    config(false)
    await view.sync(shot, [], 60, 0, 16 / 9)
    view.draw(false)
    const unlit = average(read())
    const red = await waitFor((s) => s?.probes, 'left')
    view.seek(10)
    const blue = await waitFor((s) => s?.probes, 'right')
    if (Math.max(...unlit) > 2 || red.mean[0] < red.mean[2] + 5 || blue.mean[2] < blue.mean[0] + 5)
      throw Error('画外反弹无效 ' + JSON.stringify({ unlit, red, blue }))
    // Four transforms (two lights made of shared boxes, floor, sphere), three mesh descriptors.
    const updateSize = blue.unique ? 128 + 4 * 144 + 3 * 16 : 128 + 24 * 128
    if (blue.uploadBytes !== updateSize || blue.uploadBytes >= red.uploadBytes) throw Error('静态布景重复上传')

    const light = Object.assign(object3d('area'), { p: [1, 3, 1], size: 2, power: 32 })
    Object.assign(shot, { sky: '#7b8bb4', ambient: 0.36, probeGI: 0, temporalAA: true })
    Object.assign(left, { color: '#ff8439', p: [-1.4, 1, -0.7], s: [0.1, 2, 1], keys: [], glow: 2.5 })
    Object.assign(right, { color: '#3476cc', p: [1.2, 0.5, -0.25], s: [0.85, 1, 0.9], keys: [], glow: 0 })
    Object.assign(ball, {
      metal: 0.72,
      rough: 0.23,
      keys: [
        { f: 0, p: [-0.45, 0.54, 0] },
        { f: 15, p: [0.45, 0.54, 0] },
      ],
    })
    shot.nodes.push(light)
    config(true)
    await view.sync(shot, [], 60, 0, 16 / 9)
    const first = await waitFor((s) => s?.spp, 'first')
    const final = await waitFor((s) => s?.settled && s.spp >= 8 && s.spp <= 16, 'preview')
    if (Math.max(...final.mean) < 10 || final.uploadBytes !== 128) throw Error('光追画面或采样复用异常')
    // Return to a completed still while a moving object is being traced.
    // Neither the partial upload nor a later edit may replace that still.
    const saved = read()
    view.seek(12)
    view.draw(false)
    if (stats.native?.cached || stats.native?.reusedLighting) throw Error('运动物体错误复用旧光照')
    view.seek(0)
    view.draw(false)
    const restored = read()
    if (!stats.native?.cached || stats.native.uploadBytes || !saved.every((v, i) => v === restored[i]))
      throw Error('停帧回看与原始输出不一致')
    view.seek(0, true)
    view.draw(false)
    if (stats.native?.cached) throw Error('编辑后仍在使用旧帧')
    const times = [],
      pixel = new Uint8Array(4)
    for (let f = 0; f < 16; f++) {
      const start = performance.now()
      view.seek(f)
      view.draw(true)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      if (stats.native?.spp) throw Error('播放仍显示旧帧')
      if (f > 3) times.push(performance.now() - start)
    }
    view.seek(4)
    view.draw(true)
    const cut = read('seek')
    view.seek(4, true)
    view.draw(true)
    const reference = read()
    if (!reference.every((v, i) => v === cut[i])) throw Error('跳帧残留历史')
    let live
    if (final.unique && gl.getExtension('EXT_color_buffer_float')) {
      const second = Object.assign(object3d('camera'), { p: [-2, 1, 3], target: [0, 0.5, 0] })
      shot.nodes.push(second)
      shot.cuts = [{ f: 3, id: second.id }]
      config('live')
      await view.sync(shot, [], 60, 1, 16 / 9)
      const atFrame = (f) => waitFor((s) => s?.live?.frame === f, null, true)
      await atFrame(1)
      view.seek(2)
      const next = await atFrame(2)
      view.seek(3)
      live = await atFrame(3)
      const afterCut = read()
      view.seek(3, true)
      await atFrame(3)
      const clean = read()
      if (!next.live.history || live.live.history || !clean.every((v, i) => v === afterCut[i]))
        throw Error('连续光追切镜历史异常')
      view.seek(1)
      const scrub = await waitFor((s) => s?.live?.frame === 1 || s?.spp >= 2)
      if (scrub.live?.history) throw Error('倒拖残留光追历史')
      await waitFor((s) => !s?.live && s?.spp >= 16)
    }
    return { pose, unlit, red, blue, first, final, live, playbackMedianMs: +times.sort((a, b) => a - b)[6].toFixed(2) }
  } finally {
    view.dispose()
  }
}

run()
  .then((result) => console.log('stage-result=' + JSON.stringify(result)))
  .catch((e) => console.error(e.stack))
