// Same geometry, materials, sample sequence and raw linear readback for both
// implementations. Timings are round-trips through the helper, not GPU time.
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as T from 'three'
import { indexedGeometry, traceGeometry, traceHeader, traceLights } from '../src/stage/trace-scene.js'

const mac = process.platform === 'darwin'
const helper = fileURLToPath(
  new URL(
    '../.vendor/' + (mac ? 'mac' : 'win') + '/' + process.arch + '/stage-trace' + (mac ? '' : '.exe'),
    import.meta.url,
  ),
)
const probe = spawnSync(helper, ['--probe'], { encoding: 'utf8', timeout: 5000 })
if (probe.status !== 0 || probe.stdout.trim() !== 'stage-rt-v4') throw Error('未检测到硬件光追或原生进程')
const scene = new T.Scene()
const camera = new T.PerspectiveCamera(50, 16 / 9, 0.01, 20000)
camera.position.set(0, 2, 4.8)
camera.lookAt(0, 0, 0)
const geo = new T.SphereGeometry(0.72, 64, 40)
const material = new T.MeshStandardMaterial({ color: 0xac8855, metalness: 0.6, roughness: 0.42 })
for (let row = 0; row < 4; row++)
  for (let i = 0; i < 6; i++) {
    const m = new T.Mesh(geo, material)
    m.position.set((i - 2.5) * 1.5, 0.1, -1.5 * row)
    scene.add(m)
  }
const light = new T.DirectionalLight(0xffddbb, 4)
light.position.set(2, 4, 2)
scene.add(light)
const floor = new T.Mesh(
  new T.PlaneGeometry(30, 30).rotateX(-Math.PI / 2),
  new T.MeshStandardMaterial({ color: 0xcccccc }),
)
floor.position.y = -0.63
scene.add(floor)
scene.updateMatrixWorld(true)

const size = { w: 768, h: 432, spp: 2 }
const lights = traceLights([scene])
const layout = indexedGeometry([scene])
async function measure(hardware) {
  const header = traceHeader({ sky: '#6a7950', ambient: 0.45 }, camera, size)
  header[5] = lights.length / 12
  const geo = hardware ? layout.packet(header) : traceGeometry([scene])
  if (!hardware) header[4] = geo.length / 32
  const payload = Buffer.concat([header, lights, geo].map((v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength)))
  const process = spawn(helper, hardware ? ['--rt'] : [], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 60000 })
  const out = Buffer.alloc(size.w * size.h * 16)
  let turn = 0,
    offset = 0,
    start
  const times = []
  function next() {
    const body = turn ? payload.subarray(0, 128) : payload
    body.writeFloatLE(turn * size.spp, 24)
    const prefix = Buffer.alloc(4)
    prefix.writeUInt32LE(body.length)
    start = performance.now()
    process.stdin.write(prefix)
    process.stdin.write(body)
  }
  next()
  try {
    for await (const block of process.stdout) {
      offset += block.copy(out, offset)
      if (offset !== out.length) continue
      times.push(performance.now() - start)
      offset = 0
      if (++turn === 10) process.stdin.end()
      else next()
    }
    if (turn !== 10) throw Error('原生光追未完成')
  } finally {
    process.kill()
  }
  const warm = times.slice(2).sort((a, b) => a - b)
  return {
    pixels: new Float32Array(out.buffer, out.byteOffset, out.length / 4),
    metrics: { bytes: payload.length, coldMs: times[0], medianMs: (warm[3] + warm[4]) / 2 },
  }
}
const a = await measure(false)
const b = await measure(true)
let sum = 0,
  delta = 0
for (let i = 0; i < a.pixels.length; i++) {
  if (i % 4 === 3) continue
  sum += a.pixels[i]
  delta += Math.abs(a.pixels[i] - b.pixels[i])
}
const meanAbsRGB = delta / (size.w * size.h * 3)
if (!Number.isFinite(meanAbsRGB) || !(sum > 0) || meanAbsRGB > 0.01) throw Error('光追输出偏差 ' + meanAbsRGB)
console.log(
  JSON.stringify(
    { size, triangles: layout.triangles, unique: layout.unique, compute: a.metrics, hardware: b.metrics, meanAbsRGB },
    null,
    2,
  ),
)

// A two-plane cavity has a known sequence of colours. The blue front
// surface sees the white emitter behind the camera on bounce one. Blue
// reaches the camera again only after travelling via the rear reflector.
function verifyTransport() {
  const view = new T.PerspectiveCamera(12, 1, 0.01, 2000)
  view.position.z = 0.5
  const plane = new T.PlaneGeometry(1000, 1000)
  const make = (params, z) => {
    const mesh = new T.Mesh(plane, new T.MeshPhysicalMaterial({ ior: 1, ...params }))
    mesh.position.z = z
    mesh.updateMatrixWorld()
    return mesh
  }
  const albedo = new T.DataTexture(new Uint8Array([128, 255, 255, 255]), 1, 1)
  albedo.colorSpace = T.SRGBColorSpace
  const front = make({ map: albedo, emissive: 0x0000ff, emissiveIntensity: 0.25 }, 0)
  const rear = make({ emissive: 0xffffff }, 1)
  const mask = make({ map: new T.DataTexture(new Uint8Array(4), 1, 1), alphaTest: 0.5, color: 0 }, 0.25)
  const sky = new T.DataTexture(new Float32Array([2, 1, 0.5, 1]), 1, 1, T.RGBAFormat, T.FloatType)
  const cavity = indexedGeometry([front, rear, mask])
  const outside = indexedGeometry([front, mask], null, { environment: sky })
  const target = { w: 64, h: 64, spp: 4 }
  const input = []
  function request(rayBounces, geometry, skyEV = 0) {
    const header = traceHeader({ sky: '#000000', ambient: 1, rayBounces, skyEV }, view, target)
    const payload = geometry?.packet(header)
    const size = Buffer.alloc(4)
    size.writeUInt32LE(header.byteLength + (payload?.byteLength || 0))
    input.push(size, Buffer.from(header.buffer))
    if (payload) input.push(Buffer.from(payload.buffer))
  }
  request(0, cavity)
  request(1)
  request(2)
  request(0, outside, -2)
  view.lookAt(0, 0, 1)
  request(0, null, -2)
  const run = spawnSync(helper, ['--rt'], { input: Buffer.concat(input), timeout: 15000 })
  if (run.status !== 0) throw Error(run.stderr?.toString() || '光追材质检查失败')
  const pixels = new Float32Array(run.stdout.buffer, run.stdout.byteOffset, run.stdout.length / 4)
  const count = target.w * target.h
  const red = new T.Color(0x80ffff).r
  const expected = [
    [0, 0, 0.25],
    [red, 1, 1.25],
    [red, 1, 1.5],
    [2 * red, 1, 0.75],
    [0.5, 0.25, 0.125],
  ]
  return expected.map((rgb, frame) =>
    rgb.map((value, channel) => {
      let mean = 0
      for (let i = 0; i < count; i++) mean += pixels[(frame * count + i) * 4 + channel] / count
      if (!Number.isFinite(mean) || Math.abs(mean - value) > 0.035)
        throw Error('光追反弹或贴图偏差 ' + JSON.stringify({ frame, channel, value, mean }))
      return +mean.toFixed(4)
    }),
  )
}
console.log(JSON.stringify({ transport: verifyTransport() }))

// An independent projection check: both camera and surface move 25 cm
// horizontally in opposite directions. The morph moves up and toward us.
function verifyMotion() {
  const view = new T.PerspectiveCamera(90, 1, 0.01, 100)
  view.position.z = 4
  const plane = new T.PlaneGeometry(12, 12)
  plane.morphTargetsRelative = true
  plane.morphAttributes.position = [new T.Float32BufferAttribute(Array(4).fill([0, 0.25, 0.5]).flat(), 3)]
  const mesh = new T.Mesh(plane, new T.MeshStandardMaterial())
  const scene = indexedGeometry([mesh])
  const input = []
  for (const f of [0, 1]) {
    view.position.x = -0.25 * f
    mesh.position.x = 0.25 * f
    mesh.morphTargetInfluences[0] = f
    mesh.updateMatrixWorld()
    const header = traceHeader({ sky: '#000000', ambient: 0, rayBounces: 0 }, view, {
      w: 64,
      h: 64,
      spp: 1,
      live: true,
    })
    const body = scene.packet(header, !!f)
    const size = Buffer.alloc(4)
    size.writeUInt32LE(header.byteLength + body.byteLength)
    input.push(size, Buffer.from(header.buffer), Buffer.copyBytesFrom(body))
  }
  const run = spawnSync(helper, ['--rt'], { input: Buffer.concat(input), timeout: 10000 })
  if (run.status !== 0 || run.stdout.length !== 2 * 64 * 64 * 16)
    throw Error(run.stderr?.toString() || '光追运动矢量检查失败')
  const center = (64 * 64 + 32 * 64 + 32) * 16
  const measured = [4, 6, 8, 10].map((i) => T.DataUtils.fromHalfFloat(run.stdout.readUInt16LE(center + i)))
  const expected = [3.5, 4, 0.5 + (3.5 / 64 - 0.5) / 8, 0.5 + (3.5 / 64 - 0.25) / 8]
  if (measured.some((v, i) => !Number.isFinite(v) || Math.abs(v - expected[i]) > 0.0005))
    throw Error('光追重投影偏差 ' + measured)
  return measured
}
console.log(JSON.stringify({ motion: verifyMotion() }))
