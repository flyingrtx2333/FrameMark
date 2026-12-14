const fs = require('node:fs/promises')
const path = require('node:path')
const { valid, names } = require('./masters.cjs')
const { frameLabel } = require('./delivery.mjs')

// Only committed pairs are announced. Never take a path from Blender's
// stdout. The final inventory and publish() remain authoritative.
function masterReceiver({ dir, directory, previous = [], target, download, signal, count, first, fingerprint }) {
  const folder = path.join(dir, 'exr')
  const files = new Map()
  const queued = new Set()
  let chain = Promise.resolve()
  let stopped = false
  let received = 0, reused = 0, transferred = 0
  let matchedFiles = 0

  function entryOK(f) {
    return Number.isSafeInteger(f?.bytes) && f.bytes > 0 && /^[0-9a-f]{64}$/.test(f.sha256)
  }

  // Use only a private copy. A hard link here would change an adopted take.
  // Even if a candidate has the same size and frame, only the new checksum
  // can authorize it. Missing, damaged or different masters fall back to SCP.
  async function fromLibrary(temp, entry, index, aux, prefix) {
    if (!prefix || !previous.length || entry.bytes < 256) return false
    const bytes = Buffer.from(prefix, 'base64')
    if (bytes.length !== 256) return false
    for (const master of previous) {
      signal.throwIfAborted()
      const offset = first + index - master.first
      if (offset < 0 || offset >= master.count) continue
      try {
        const source = path.join(directory, 'media', names(master.id, offset, aux))
        const stat = await fs.lstat(source)
        if (!stat.isFile() || stat.size !== entry.bytes) continue
        await fs.copyFile(source, temp, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
        const file = await fs.open(temp, 'r+')
        try {
          await file.write(bytes, 0, bytes.length, 0)
        } finally {
          await file.close()
        }
        return await valid(temp, entry, signal)
      } catch (error) {
        signal.throwIfAborted()
        if (error.code === 'ENOENT') continue
        return false
      }
    }
    return false
  }

  async function receive(file, entry, index, aux, prefix) {
    signal.throwIfAborted()
    const dest = path.join(folder, file)
    if (files.get(file) === entry.sha256) return
    if (await valid(dest, entry, signal)) {
      reused += entry.bytes
    } else {
      const disk = await fs.statfs(folder)
      if (entry.bytes + 256 * 1024 ** 2 > disk.bavail * disk.bsize)
        throw Object.assign(Error('本机母版空间不足，远程帧已保留'), { code: 'ENOSPC' })
      const temp = dest + '.download'
      try {
        if (await fromLibrary(temp, entry, index, aux, prefix)) {
          matchedFiles++
          reused += entry.bytes
        } else {
          await fs.rm(temp, { force: true })
          await download(target + '/exr/' + file, temp)
          if (!(await valid(temp, entry, signal))) throw Error('回传母版校验失败 · ' + file)
          transferred += entry.bytes
        }
        await fs.rename(temp, dest)
      } finally {
        await fs.rm(temp, { force: true })
      }
    }
    files.set(file, entry.sha256)
  }

  async function pair(f, mainPrefix, auxPrefix) {
    const suffix = '-' + frameLabel(f.index) + '.exr'
    await fs.mkdir(folder, { recursive: true })
    await receive('frame' + suffix, f, f.index, false, mainPrefix)
    await receive('aux' + suffix, f.aux, f.index, true, auxPrefix)
  }

  function offer(row) {
    const match = /^FM_PAIR (\d+) (\d+) ([a-f0-9]{64}) (\d+) ([a-f0-9]{64})(?: (\S{344}) (\S{344}))?$/.exec(row)
    if (!match || stopped) return
    const index = Number(match[1])
    const f = { index, bytes: Number(match[2]), sha256: match[3], aux: { bytes: Number(match[4]), sha256: match[5] } }
    if (index >= count || queued.has(index) || !entryOK(f) || !entryOK(f.aux)) return
    queued.add(index)
    // One in-flight file per shot. A failed speculative copy is retried
    // from the final manifest without interrupting the path tracer.
    chain = chain.then(async () => {
      if (stopped || signal.aborted) return
      await pair(f, match[6], match[7])
      received++
    }).catch(() => { stopped = true })
  }

  async function finish(inventory) {
    await chain
    const { frames, delivery } = JSON.parse(await fs.readFile(inventory, 'utf8'))
    if (delivery?.fingerprint !== fingerprint || !Array.isArray(frames) || frames.length !== count ||
        frames.some((f, i) => f?.index !== i || f.sourceIndex !== first + i || !entryOK(f) || !entryOK(f.aux)))
      throw Error('母版清单与拍摄版本不匹配')
    for (const f of frames) await pair(f)
    await fs.rename(inventory, path.join(folder, 'manifest.json'))
    return { streamedPairs: received, transferredBytes: transferred, reusedBytes: reused, matchedFiles }
  }
  return {
    offer, finish,
    progress: () => received,
    stop() {
      stopped = true
      return chain
    },
  }
}

module.exports = { masterReceiver }
