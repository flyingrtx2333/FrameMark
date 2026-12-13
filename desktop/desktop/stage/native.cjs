const { spawn } = require('node:child_process')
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
    closed = false
  function stop(worker) {
    if (!worker || child !== worker) return
    child = token = null
    clearTimeout(idle)
    pending?.reject(failure())
    pending = null
    worker.kill()
  }
  function launch() {
    const diagnostic = !mac && process.env?.FRAMEMARK_STAGE_GPU_DIAGNOSTICS === '1'
    const args = []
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
    const size = Number(req.headers['content-length'])
    if (
      req.headers['content-type'] !== 'application/octet-stream' ||
      !Number.isInteger(size) ||
      size < 128 ||
      size > 16 * 1024 * 1024 ||
      size % 16
    )
      throw failure(400)
    const chunks = []
    let count = 0
    for await (const chunk of req) {
      count += chunk.length
      if (count > size) throw failure(400)
      chunks.push(chunk)
    }
    if (count !== size) throw failure(400)
    const scene = Buffer.concat(chunks, size)
    const budget = req.headers['x-stage-budget']
    const gi = budget === 'restir-gi'
    const tree = gi || budget === 'light-tree'
    const restir = tree || budget === 'restir'
    const limit = tree ? 1024 : restir ? 128 : 24
    const [mode, w, h, spp, triangles, lights] = Array.from({ length: 6 }, (_, i) => scene.readFloatLE(i * 4))
    if (
      ![mode, w, h, spp, triangles, lights].every(Number.isInteger) ||
      ![0, 1].includes(mode) ||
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
          triangles > 120000 ||
          size !== 128 + 48 * lights + 128 * triangles))
    )
      throw failure(400)
    if (closed || (!mac && process.platform !== 'win32')) throw failure()
    if (pending) throw failure(429)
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
    const update = scene.readFloatLE(116)
    if ((size === 128 || !triangles || update) && (!token || token !== req.headers['x-stage-scene'])) throw failure(409)
    if (!child) launch()
    if (size > 128) {
      token = randomUUID()
      residentLights = lights
    }
    const prefix = Buffer.alloc(4)
    prefix.writeUInt32LE(size)
    clearTimeout(idle)
    // The first ReSTIR request also compiles a separate GPU pipeline.
    idle = setTimeout(stop, restir ? 45000 : 12000, child)
    const bytes = await new Promise((resolve, reject) => {
      pending = { resolve, reject, bytes: Buffer.allocUnsafe(w * h * 16), offset: 0 }
      child.stdin.write(prefix)
      child.stdin.write(scene)
    })
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': bytes.length,
      'Cache-Control': 'no-store',
      'X-Stage-Scene': token,
      ...(budget ? { 'X-Stage-Budget': budget } : {}),
      'X-Stage-GPU': mac ? 'Metal' : 'D3D12',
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
