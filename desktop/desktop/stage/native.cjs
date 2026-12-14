const { execFile, spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const path = require('node:path')

function failure(status = 503) {
  return Object.assign(new Error('原生光照预览不可用'), { status })
}

// One persistent GPU process and one in-flight dispatch per workspace.
// A scene token identifies the BVH resident on that device, including across tabs.
function nativeRenderer() {
  const mac = process.platform === 'darwin'
  const binary = mac ? 'stage-trace' : 'stage-trace.exe'
  const root = path.resolve(__dirname, '../..')
  const helper =
    path.basename(root) === 'app.asar'
      ? path.resolve(root, '..', binary)
      : path.join(root, '.vendor', mac ? 'mac' : 'win', process.arch, binary)
  let child,
    token,
    residentLights = 0,
    pending,
    idle,
    supported,
    accelerated = false,
    reading = false,
    closed = false
  function hardwareAvailable() {
    return (supported ??= new Promise((resolve) => {
      if (!mac && process.platform !== 'win32') return resolve(false)
      const probe = execFile(helper, ['--probe'], { windowsHide: true, timeout: 5000 }, (err, result) => {
        resolve(!err && result.trim() === 'stage-rt-v4')
      })
      probe.stdin?.end()
    }))
  }
  function stop(worker) {
    if (!worker || child !== worker) return
    child = token = null
    clearTimeout(idle)
    pending?.reject(failure())
    pending = null
    worker.kill()
  }
  function launch(hardware) {
    accelerated = hardware
    const diagnostic = !mac && process.env?.FRAMEMARK_STAGE_GPU_DIAGNOSTICS === '1'
    const args = hardware ? ['--rt'] : []
    if (diagnostic) args.push('--dred')
    const worker = spawn(helper, args, { windowsHide: true, stdio: ['pipe', 'pipe', diagnostic ? 'inherit' : 'ignore'] })
    child = worker
    const failed = () => stop(worker)
    worker.on('error', failed).on('exit', failed)
    worker.stdin.on('error', failed)
    worker.stdout.on('error', failed).on('data', (chunk) => {
      if (worker !== child) return
      if (!pending || pending.offset + chunk.length > pending.bytes.length) return failed()
      chunk.copy(pending.bytes, pending.offset)
      pending.offset += chunk.length
      if (pending.offset === pending.bytes.length) {
        pending.resolve(pending.bytes)
        pending = null
        clearTimeout(idle)
        idle = setTimeout(failed, 60000)
        idle.unref()
      }
    })
  }
  async function trace(req, res) {
    if (req.method === 'GET') {
      const hardware = await hardwareAvailable()
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      return res.end(JSON.stringify({ hardware }))
    }
    const hardware = req.headers['x-stage-ray'] === 'hardware'
    const size = Number(req.headers['content-length'])
    if (
      req.headers['content-type'] !== 'application/octet-stream' ||
      !Number.isInteger(size) ||
      size < 128 ||
      size > (hardware ? 160 : 16) * 1024 * 1024 ||
      size % 16
    )
      throw failure(400)
    if (closed || (!mac && process.platform !== 'win32') || (hardware && !(await hardwareAvailable()))) throw failure()
    if (pending || reading) throw failure(429)
    // Limit a workspace to one incoming scene. Read directly into the framed
    // packet instead of concatenating a second copy of large geometry buffers.
    const packet = Buffer.allocUnsafe(size + 4)
    packet.writeUInt32LE(size)
    const scene = packet.subarray(4)
    let count = 0
    reading = true
    try {
      for await (const chunk of req) {
        if (count + chunk.length > size) throw failure(400)
        chunk.copy(scene, count)
        count += chunk.length
      }
    } finally {
      reading = false
    }
    if (count !== size) throw failure(400)
    const format = scene.readFloatLE(124)
    const budget = req.headers['x-stage-budget']
    const gi = budget === 'restir-gi'
    const tree = gi || budget === 'light-tree'
    const restir = tree || budget === 'restir'
    const limit = tree ? 1024 : restir ? 128 : 24
    const [mode, w, h, spp, triangles, lights] = Array.from({ length: 6 }, (_, i) => scene.readFloatLE(i * 4))
    if (
      ![mode, w, h, spp, triangles, lights].every(Number.isInteger) ||
      (mode !== 0 && mode !== 1 && !(mode === 2 && hardware && spp === 1)) ||
      w < 1 ||
      h < 1 ||
      w > 1280 ||
      h > 1280 ||
      (!mode && (w !== 48 || h !== 64)) ||
      spp < 1 ||
      spp > (mode ? 4 : 64) ||
      w * h * spp > 2000000 ||
      (size > 128 &&
        (lights < 0 ||
          lights > limit ||
          triangles < 0 ||
          (hardware && triangles > 0
            ? triangles > 4000000 || ![2, 3].includes(format) || size < 128 + 48 * lights + 160
            : triangles > 120000 || size !== 128 + 48 * lights + 128 * triangles)))
    )
      throw failure(400)
    if (closed) throw failure()
    // Opt in per request. Fixed-budget clients and the live/probe wire
    // formats stay unchanged, including their resident geometry tokens.
    if (size === 128 && residentLights > limit) throw failure(400)
    if (budget !== undefined) {
      const phase = scene.readFloatLE(24)
      if (
        (!restir && budget !== 'adaptive') ||
        process.platform !== 'win32' ||
        mode !== 1 ||
        spp !== 4 ||
        w < 2 ||
        h < 2 ||
        !(phase >= 0 && phase < 2 ** 22 && phase % 4 === 0)
      )
        throw failure(400)
      scene.writeFloatLE(gi ? 6 : tree ? 5 : restir ? 4 : 3, 0)
    }
    const update = hardware ? format === 3 : scene.readFloatLE(116)
    if (
      (size === 128 || !triangles || update) &&
      (accelerated !== hardware || !token || token !== req.headers['x-stage-scene'])
    )
      throw failure(409)
    if (child && accelerated !== hardware) stop(child)
    if (!child) launch(hardware)
    if (size > 128) {
      token = randomUUID()
      residentLights = lights
    }
    clearTimeout(idle)
    // The first ReSTIR request also compiles a separate GPU pipeline.
    idle = setTimeout(stop, restir ? 45000 : 12000, child)
    const bytes = await new Promise((resolve, reject) => {
      pending = { resolve, reject, bytes: Buffer.allocUnsafe(w * h * 16), offset: 0 }
      child.stdin.write(packet)
    })
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': bytes.length,
      'Cache-Control': 'no-store',
      'X-Stage-Scene': token,
      ...(budget ? { 'X-Stage-Budget': budget } : {}),
      'X-Stage-GPU': hardware ? (mac ? 'Metal RT' : 'DXR 1.1') : mac ? 'Metal' : 'D3D12',
    })
    res.end(bytes)
  }
  return {
    trace,
    close() {
      closed = true
      stop(child)
    },
  }
}
module.exports = { nativeRenderer }
