// @ts-check
/** @import * as T from '../services/types' */
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { requireText } = require('../domain.cjs')
const { mediaName } = require('../workspace-archive.cjs')
const { probeMedia } = require('../film.cjs')

const kind = 'sound-asset'
const digest = /** @param {Uint8Array} bytes */ bytes => createHash('sha256').update(bytes).digest('hex')

/** @param {T.Input} input @param {string} name */
function fields(input, name) {
  return {
    name: requireText(input.name ?? name, '音效名', 180),
    category: requireText(input.category || '音效', '分类', 32),
    collection: input.collection ? requireText(input.collection, '分组', 80) : '',
    source: input.source ? requireText(input.source, '来源', 500) : '',
  }
}

/** @param {T.SoundLibraryDeps} deps */
function createSoundLibrary({ store, domain, directory, ffmpeg, upload, failure, filmAudioTypes }) {
  /** @param {T.Doc} item */
  function localAudio(item) {
    const filename = path.basename(item.url || '')
    if (!mediaName(filename) || item.url !== '/media/' + filename ||
        !Object.hasOwn(filmAudioTypes, path.extname(filename)) || item.kind !== 'audio') {
      throw failure('请选择音频素材', 422)
    }
    return path.join(directory, 'media', filename)
  }

  /** @param {T.Input} data */
  async function measure(data) {
    if (!ffmpeg) throw failure('本地媒体引擎未安装', 503)
    const temp = await fs.mkdtemp(path.join(directory, 'sound-import-'))
    try {
      const file = path.join(temp, 'input' + data.extension)
      await fs.writeFile(file, data.bytes)
      const info = await probeMedia(ffmpeg, file)
      if (!info.hasAudio || !(info.duration > 0 && info.duration <= 900)) {
        throw failure('请选择 15 分钟以内的有效音频', 422)
      }
      return info.duration
    } finally {
      await fs.rm(temp, { recursive: true, force: true })
    }
  }

  // Serialize competing uploads of the same content, including imports from other windows.
  const pending = new Map()
  /** @param {T.Input} data */
  async function publish(data) {
    const existing = data.mediaId ? domain.require(data.mediaId, 'film-asset') : null
    if (!existing && (!data.file || !Object.hasOwn(filmAudioTypes, data.extension))) {
      throw failure('请选择音频文件', 422)
    }
    const metadata = fields(data, existing?.name ?? data.file?.name)
    const bytes = existing ? await fs.readFile(localAudio(existing)) : data.bytes
    if (!bytes.length) throw failure('音频为空', 422)
    const sha256 = digest(bytes)
    if (pending.has(sha256)) return pending.get(sha256)
    const task = (async () => {
      const duplicate = store.list(kind).find(item => item.sha256 === sha256)
      if (duplicate && await fs.stat(localAudio(duplicate)).then(s => s.size === bytes.length, () => false)) return duplicate
      const duration = existing?.duration || await measure(data)
      const media = existing || await upload(data)
      return store.put(kind, {
        ...metadata, id: duplicate?.id, kind: 'audio', sha256, duration,
        asset_id: media.asset_id, url: media.url, mime_type: media.mime_type, size: bytes.length,
      })
    })()
    pending.set(sha256, task)
    try { return await task } finally { pending.delete(sha256) }
  }

  return /** @param {string} method @param {string[]} parts @param {T.Input} data */ async function handle(method, parts, data) {
    const [, , , id, action] = parts
    if (!id && method === 'GET') return { items: store.list(kind) }
    if (!id && method === 'POST') return publish(data)
    const item = domain.require(id, kind)
    if (parts.length === 4 && method === 'PUT') {
      return store.put(kind, { ...item, ...fields({ ...item, ...data }, item.name) })
    }
    if (parts.length === 4 && method === 'DELETE') {
      store.delete(item.id)
      return { id: item.id }
    }
    if (parts.length === 5 && action === 'use' && method === 'POST') {
      const stat = await fs.stat(localAudio(item)).catch(/** @returns {null} */ () => null)
      if (!stat?.isFile() || stat.size !== item.size) throw failure('原音频缺失或损坏，请重新导入', 410)
      const episode = domain.require(data.episodeId, 'episode')
      // Keep the film self-contained. Removing a library entry never removes an edit.
      const found = store.list('film-asset', episode.id).find(a => a.kind === 'audio' && a.url === item.url)
      return found || store.put('film-asset', {
        kind: 'audio', episode_id: episode.id, url: item.url, asset_id: item.asset_id,
        name: item.name, filename: item.name, duration: item.duration, mime_type: item.mime_type,
        size: item.size, sha256: item.sha256,
      }, episode.id)
    }
    throw failure('不支持此音效操作', 405)
  }
}

module.exports = { createSoundLibrary }
