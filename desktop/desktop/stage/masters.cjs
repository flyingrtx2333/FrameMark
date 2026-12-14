const fs = require('node:fs/promises')
const { createReadStream } = require('node:fs')
const { createHash, randomUUID } = require('node:crypto')
const path = require('node:path')
const { frameLabel } = require('./delivery.mjs')
const { textureSlots } = require('./timeline.mjs')

const digest = (data) => createHash('sha256').update(data).digest('hex')
async function hashFile(file, signal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
  return hash.digest('hex')
}

// Referenced bytes are hashed after GLB conversion, not at upload time. Only
// files belonging to this shot participate in the render identity.
async function freeze(shot, files, segment, ratio, settings, version, executor, signal) {
  const refs = new Set([shot.environment])
  for (const n of shot.nodes) {
    for (const k of ['asset', 'scatterAsset', ...textureSlots]) refs.add(n[k])
    for (const finish of n.finishes || []) for (const k of textureSlots) refs.add(finish[k])
    for (const act of n.actions || []) refs.add(act.asset)
  }
  const assets = {}
  for (const id of [...refs].filter(Boolean).sort()) {
    if (!Object.hasOwn(files, id)) throw Error('三维素材已丢失')
    assets[id] = await hashFile(files[id], signal)
  }
  const { id, duration_seconds } = segment
  const { height, samples, profile, rate, view, master, passes, frame, sampling, filmFilter, temporal } = settings
  const snapshot = {
    id,
    duration_seconds,
    version,
    ratio,
    assets,
    executor,
    settings: {
      height,
      samples,
      profile,
      rate,
      view,
      master,
      passes,
      frame,
      sampling,
      filmFilter,
      temporal,
      ...Object.fromEntries(
        [
          'sceneVersion',
          'masterLayout',
          'temporalMode',
          'outputRange',
          'masterRange',
          'prores',
          'indirectClamp',
          'lightSampling',
        ].map((k) => [k, settings[k]]),
      ),
    },
    shotHash: digest(JSON.stringify(shot)),
  }
  const looks = shot.nodes.filter(n => n.characterLook && !n.color)
  if (looks.length) snapshot.characterLooks = looks.map(n => ({
    id: n.id, asset: n.asset, look: n.characterLook, finishes: n.finishes || [],
  }))
  // Timeline versions are retained as provenance. A change in a sibling
  // shot does not invalidate this shot's dependency closure.
  return { ...snapshot, fingerprint: digest(JSON.stringify({ ...snapshot, version: undefined })) }
}

function names(id, i, aux = false) {
  if (typeof id !== 'string' || id.length !== 36 || ![...id].every((c) => '0123456789abcdef-'.includes(c)))
    throw Error('母版编号无效')
  return i == null ? id + '.json' : id + (aux ? '-a-' : '-') + frameLabel(i) + '.exr'
}
async function manifest(directory, master) {
  const file = path.join(directory, 'media', names(master.id))
  if (!(await fs.lstat(file).catch(() => null))?.isFile()) throw Error('找不到母版清单')
  const m = JSON.parse(await fs.readFile(file, 'utf8'))
  if (
    m.snapshot?.fingerprint !== master.fingerprint ||
    m.frames?.length !== master.count ||
    m.frames.some((item, i) => item.index !== i || !Number.isSafeInteger(item.bytes) || item.bytes <= 0)
  )
    throw Error('母版清单与拍摄版本不匹配')
  return m
}
async function inventory(directory, master) {
  const m = await manifest(directory, master)
  const file = names(master.id)
  const files = new Map([[file, (await fs.lstat(path.join(directory, 'media', file))).size]])
  for (const { index, bytes, aux } of m.frames) {
    files.set(names(master.id, index), bytes)
    if (aux) files.set(names(master.id, index, true), aux.bytes)
  }
  return files
}
async function valid(file, entry, signal) {
  try {
    const stat = await fs.lstat(file)
    return stat.isFile() && stat.size === entry.bytes && (await hashFile(file, signal)) === entry.sha256
  } catch (e) {
    if (e.code === 'ENOENT') return false
    throw e
  }
}
async function audit(directory, master, signal) {
  const m = await manifest(directory, master)
  const missing = []
  for (const item of m.frames) {
    if (
      !(await valid(path.join(directory, 'media', names(master.id, item.index)), item, signal)) ||
      (item.aux &&
        !(await valid(path.join(directory, 'media', names(master.id, item.index, true)), item.aux, signal)))
    )
      missing.push(item.index)
  }
  return missing
}
async function publish({ directory, dir, snapshot, signal, count, source, only }) {
  const base = path.join(directory, 'media')
  const id = source?.id || randomUUID()
  const data = JSON.parse(await fs.readFile(path.join(dir, 'exr', 'manifest.json'), 'utf8'))
  const previous = source && (await manifest(directory, source))
  if (
    data.delivery.fingerprint !== snapshot.fingerprint ||
    data.frames.length !== (only?.length ?? count) ||
    data.frames.some((f, i) => f.index !== (only?.[i] ?? i)) ||
    (snapshot.settings.masterLayout === 'cinema41' &&
      (data.channels.length !== 41 ||
        !data.auxiliary?.length ||
        data.frames.some(
          (f) =>
            !f.aux ||
            f.sourceIndex !==
              (snapshot.settings.masterRange?.[0] ?? snapshot.settings.outputRange?.[0] ?? 0) + f.index,
        )))
  )
    throw Error('帧序列不完整')
  if (
    previous &&
    (previous.snapshot.fingerprint !== snapshot.fingerprint ||
      previous.blender !== data.blender ||
      JSON.stringify(previous.auxiliary) !== JSON.stringify(data.auxiliary) ||
      JSON.stringify(previous.channels) !== JSON.stringify(data.channels) ||
      JSON.stringify(previous.objects) !== JSON.stringify(data.objects))
  )
    throw Error('渲染器或通道已变化，请重新拍摄')
  // Publish a frame only after the transferred file matches the worker's
  // receipt. Hard links keep large sequences out of the JS heap.
  const staged = []
  const published = []
  const manifestPath = path.join(base, names(id))
  const temp = manifestPath + '.' + randomUUID() + '.part'
  try {
    for (const item of data.frames) {
      signal.throwIfAborted()
      for (const aux of item.aux ? [false, true] : [false]) {
        const src = path.join(dir, 'exr', (aux ? 'aux-' : 'frame-') + frameLabel(item.index) + '.exr')
        if (!(await valid(src, aux ? item.aux : item, signal)))
          throw Error('母版校验失败 · 帧 ' + (item.index + 1))
        const dest = path.join(base, names(id, item.index, aux))
        const next = dest + '.' + randomUUID() + '.part'
        await fs.link(src, next)
        staged.push({ next, dest })
      }
      if (previous) previous.frames[item.index] = item
    }
    const result = previous || { ...data, snapshot }
    await fs.writeFile(temp, JSON.stringify(result), { mode: 0o600 })
    signal.throwIfAborted()
    for (const { next, dest } of staged) {
      await fs.rename(next, dest)
      published.push(dest)
    }
    await fs.rename(temp, manifestPath)
    return {
      id,
      count,
      fingerprint: snapshot.fingerprint,
      rate: snapshot.settings.rate,
      passes: snapshot.settings.passes,
      view: data.view,
      layout: snapshot.settings.masterLayout,
      first: result.frames[0]?.sourceIndex ?? 0,
      offset: (result.frames[0]?.sourceIndex ?? 0) - (snapshot.settings.outputRange?.[0] ?? 0),
      bytes: result.frames.reduce((sum, f) => sum + f.bytes + (f.aux?.bytes || 0), 0),
    }
  } catch (error) {
    if (!source) for (const file of published) await fs.unlink(file).catch(() => {})
    for (const { next } of staged) await fs.unlink(next).catch(() => {})
    await fs.unlink(temp).catch(() => {})
    throw error
  }
}

module.exports = { freeze, names, manifest, inventory, audit, publish, digest, hashFile, valid }
