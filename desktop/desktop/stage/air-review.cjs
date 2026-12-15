const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { cacheAccess } = require('../storage.cjs')

const limit = 256 * 1024 ** 2
const maxItem = limit / 4
const hash = bytes => createHash('sha256').update(bytes).digest()

function eligible(shot, settings) {
  return !settings.master && !settings.prores && !settings.temporal && !settings.temporalMode &&
    (!settings.filmFilter || settings.filmFilter === 'default') && settings.sampling !== 'neural' &&
    (shot.volume || shot.nodes.some(n => !n.hidden && (n.air || n.kind === 'smoke')))
}

// Only complete, byte-identical delivery requests can share a review. Never
// splice frames across ranges: rig baking and shutter neighbours can differ.
function airReview(directory, snapshot, runtime) {
  return stageBinary(directory,'volume-reviews',JSON.stringify([snapshot.fingerprint,runtime]),'.review')
}

function stageBinary(directory, folder, signature, extension) {
  const key = hash(signature).toString('hex')
  const dir = path.join(directory, 'stage-cache', folder)
  const file = path.join(dir, key + extension)
  const checksum = data => createHash('sha256').update(key).update(data).digest()
  async function read() {
    const info = await fs.lstat(file)
    if (!info.isFile() || info.size <= 32 || info.size > maxItem + 32) return
    const entry = await fs.readFile(file)
    const bytes = entry.subarray(32)
    if (entry.length !== info.size || !checksum(bytes).equals(entry.subarray(0, 32))) return
    const now = new Date()
    await fs.utimes(file, now, now).catch(() => {})
    return bytes
  }
  async function write(bytes) {
    if (!bytes.length || bytes.length > maxItem) return
    const disk = await fs.statfs(directory)
    if (disk.bavail * disk.bsize < bytes.length + 4 * limit) return
    await fs.mkdir(dir, { recursive: true })
    const temp = path.join(dir, randomUUID() + '.part')
    try {
      await fs.writeFile(temp, [checksum(bytes), bytes], { flag: 'wx' })
      await fs.rename(temp, file)
    } finally {
      await fs.unlink(temp).catch(() => {})
    }
    const items = []
    for (const name of await fs.readdir(dir)) {
      const location = path.join(dir, name)
      const meta = await fs.lstat(location).catch(() => null)
      if (!meta?.isFile()) continue
      if (name.endsWith(extension)) items.push({ location, meta })
      else if (name.endsWith('.part') && Date.now() - meta.mtimeMs > 86400000)
        await fs.unlink(location).catch(() => {})
    }
    let size = 0
    for (const { location, meta } of items.sort((a, b) => b.meta.mtimeMs - a.meta.mtimeMs)) {
      size += meta.size
      if (size > limit) await fs.unlink(location).catch(() => {})
    }
  }
  return {
    read: () => cacheAccess(directory, read).catch(() => undefined),
    write: bytes => cacheAccess(directory, () => write(bytes)).catch(() => {}),
  }
}
module.exports = { airReview, eligible, stageBinary }
