const { Worker } = require('node:worker_threads')
const { createHash } = require('node:crypto')
const path = require('node:path')
const fs = require('node:fs/promises')

const { cacheAccess } = require('../storage.cjs')

const proxy = 'proxy.glb'
const maxDisk = 8 * 1024 ** 3
const manifest = async (dir) => JSON.parse(await fs.readFile(path.join(dir, 'index.json'), 'utf8'))

// A cache is disposable. It lives outside media, project archives and the
// source files used by the render farm. Publish complete generations only.
function geometryCache(directory) {
  const root = path.join(directory, 'stage-geometry')
  const pending = new Map()
  let worker,
    closed = false,
    queue = Promise.resolve()

  async function trim(keep) {
    const entries = []
    for (const name of await fs.readdir(root)) {
      if (!/^v[12]-[a-f0-9]{64}$/.test(name)) continue
      const dir = path.join(root, name)
      const { mtimeMs } = await fs.stat(dir)
      const { size } = await manifest(dir).catch(() => ({ size: 0 }))
      if (Number.isFinite(size)) entries.push({ dir, mtimeMs, size })
    }
    let bytes = 0
    for (const entry of entries.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      bytes += entry.size
      if (bytes > maxDisk && entry.dir !== keep && !pending.has(entry.dir))
        await fs.rm(entry.dir, { recursive: true, force: true })
    }
  }

  async function build(dir, file, source) {
    if (closed) return
    await fs.mkdir(root, { recursive: true })
    const output = await fs.mkdtemp(path.join(root, 'building-'))
    try {
      if (closed) return
      const index = await new Promise((resolve, reject) => {
        worker = new Worker(path.join(__dirname, 'geometry-worker.cjs'), { workerData: { file, output, source } })
        worker.once('message', resolve)
        worker.once('error', reject)
        worker.once('exit', () => resolve(false))
      })
      if (closed) return
      if (!index) {
        await fs.rm(output, { recursive: true, force: true })
        await fs.mkdir(output)
      }
      await fs.writeFile(path.join(output, 'index.json'), JSON.stringify(index || { size: 0 }))
      await fs.rm(dir, { recursive: true, force: true })
      await fs.rename(output, dir)
      await trim(dir).catch(() => {})
    } finally {
      worker = undefined
      await fs.rm(output, { recursive: true, force: true })
    }
  }

  async function get(file, name = proxy, verify = false) {
    const stat = await fs.stat(file)
    if (closed || stat.size < 360000 || stat.size > 1024 ** 3) return
    const key = createHash('sha256')
      .update(JSON.stringify([path.basename(file), stat.size, stat.mtimeMs]))
      .digest('hex')
    // The full pages retain their v1 layout. Intermediate pages can be
    // produced and evicted independently without holding up the first frame.
    const middle = name === 'levels.json' || name.endsWith('.mid')
    const head = middle ? 'levels.json' : proxy
    if (name.endsWith('.mid')) name = name.slice(0, -4) + '.bin'
    const dir = path.join(root, (middle ? 'v2-' : 'v1-') + key)
    const target = path.join(dir, name)
    if (!pending.has(dir) && (name === head || verify)) {
      const index = await manifest(dir).catch(() => null)
      if (index?.size === 0) return
      if (name === head && index && (await fs.stat(target).catch(() => null))?.size === index.proxySize) {
        const now = new Date()
        await fs.utimes(dir, now, now)
        return target
      }
      if (index && name !== head) {
        const expected = index.hashes[Number.parseInt(name, 10)]
        if (!expected) return
        const data = await fs.readFile(target).catch(() => null)
        if (data && createHash('sha256').update(data).digest('hex') === expected) return target
      }
      const source = middle ? await get(file, proxy) : undefined
      if (middle && !source) return
      if (!pending.has(dir)) {
        // Serialize expensive builds and share one result across thumbnails,
        // scene copies, and edits made while a source is being processed.
        const task = queue.then(() => build(dir, file, source)).finally(() => pending.delete(dir))
        pending.set(dir, task)
        queue = task.catch(() => {})
      }
    }
    if (pending.has(dir)) {
      await pending.get(dir)
      if (closed || !(await fs.stat(target).catch(() => null))) return
    }
    return target
  }
  return {
    get: (...args) => cacheAccess(directory, () => get(...args)),
    async close() {
      closed = true
      await worker?.terminate()
      await queue
    },
  }
}
module.exports = { geometryCache }
