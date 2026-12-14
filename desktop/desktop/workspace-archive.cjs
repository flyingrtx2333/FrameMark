// Keep large models and videos out of JSON and the renderer's JS heap.
const fs = require('node:fs/promises')
const path = require('node:path')
const { pipeline } = require('node:stream/promises')
const tar = require('tar')
const { randomUUID } = require('node:crypto')

const invalid = () => Object.assign(Error('备份文件损坏或缺少素材'), { status: 422 })
const mediaName = (name) =>
  typeof name === 'string' &&
  name.length < 128 &&
  name.split('.').length === 2 &&
  name.split('.')[0].length > 0 &&
  [...name.split('.')[0]].every((c) => '0123456789abcdef-'.includes(c)) &&
  [
    'glb',
    'exr',
    'hdr',
    'png',
    'jpg',
    'jpeg',
    'webp',
    'gif',
    'mp4',
    'webm',
    'mp3',
    'wav',
    'aac',
    'm4a',
    'flac',
    'ogg',
    'opus',
    'json',
    'txt',
    'md',
    'srt',
    'ass',
    'mov',
    'avif',
    'bmp',
    'vtt',
    'mkv',
    'avi',
    'm4v',
    'aiff',
  ].includes(name.split('.')[1])

// A portable project contains its descendants plus the exact library versions
// and media they reference. Never include account settings or other projects.
function snapshot(store, projectId) {
  const table = store.db.prepare('SELECT kind,parent,body FROM documents')
  if (!projectId) return table.all().map((row) => ({ ...row, body: JSON.parse(row.body) }))
  if (store.kindOf(projectId) !== 'project') throw invalid()
  const owned = new Set([
    'episode',
    'segment',
    'segment-archived',
    'retired-segment',
    'cast',
    'video',
    'job',
    'workbench',
    'revision',
    'film-asset',
    'cover',
    'stage',
    'stage-prefab',
    'stage-version',
    'stage-asset',
  ])
  const shared = new Set([
    'character',
    'scene',
    'style',
    'character-version',
    'scene-version',
    'style-version',
    'media',
  ])
  const children = new Map(),
    refs = new Map(),
    records = new Map()
  for (const row of table.iterate()) {
    if (owned.has(row.kind)) {
      if (!children.has(row.parent)) children.set(row.parent, [])
      children.get(row.parent).push(row)
    } else if (shared.has(row.kind)) {
      const body = JSON.parse(row.body)
      refs.set(body.id, row)
      if (row.kind === 'media' && body.url) refs.set(body.url, row)
    }
  }
  const visit = (value) => {
    if (typeof value === 'string' && refs.has(value)) add(refs.get(value))
    if (value && typeof value === 'object') for (const child of Object.values(value)) visit(child)
  }
  function add(row) {
    const { kind, parent } = row,
      body = JSON.parse(row.body)
    if (records.has(body.id)) return
    records.set(body.id, { kind, parent, body })
    if (refs.has(parent)) add(refs.get(parent))
    visit(body)
    for (const child of children.get(body.id) || []) add(child)
  }
  add({ kind: 'project', parent: null, body: JSON.stringify(store.get(projectId)) })
  return [...records.values()]
}

async function download(directory, store, res, projectId) {
  const dir = await fs.mkdtemp(path.join(directory, 'archive-'))
  try {
    const documents = snapshot(store, projectId)
    const files = new Set(
      documents
        .filter((d) => ['stage-asset', 'media', 'film-asset'].includes(d.kind))
        .map((d) => path.basename(d.body.url)),
    )
    const { names, inventory } = require('./stage/masters.cjs')
    const expected = new Map()
    for (const { kind, body } of documents) {
      if (kind !== 'job' || body.job_type !== 'STAGE_RENDER') continue
      for (const { master } of body.result_json?.items || []) {
        if (!master || expected.has(names(master.id))) continue
        if (!Number.isInteger(master.count) || master.count < 1 || master.count > 18000) throw invalid()
        for (const [name, size] of await inventory(directory, master)) {
          expected.set(name, size)
          files.add(name)
        }
        if (files.size > 99999) break
      }
      if (files.size > 99999) break
    }
    if (files.size > 99999) throw Object.assign(Error('素材超过 99999 个，请按项目分开打包'), { status: 422 })
    const media = [],
      missing = []
    for (const name of files) {
      if (!mediaName(name)) throw invalid()
      const src = path.join(directory, 'media', name)
      const stat = await fs.lstat(src).catch((error) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (expected.has(name) && expected.get(name) !== stat?.size)
        throw Object.assign(Error('母版缺帧或大小异常，请校验修复后再打包'), { status: 422 })
      if (!stat) {
        missing.push(name)
        continue
      }
      if (!stat.isFile()) throw invalid()
      await fs.link(src, path.join(dir, name))
      media.push({ name, size: stat.size })
    }
    await fs.writeFile(
      path.join(dir, 'manifest.json'),
      JSON.stringify({
        format: 'framemark-desktop',
        version: 2,
        createdAt: new Date().toISOString(),
        documents,
        media,
        missing,
      }),
      { mode: 0o600 },
    )
    res.writeHead(200, {
      'Content-Type': 'application/x-tar',
      'Content-Disposition': 'attachment; filename="FrameMark-' + new Date().toISOString().slice(0, 10) + '.framemark"',
    })
    await pipeline(
      tar.c({ cwd: dir, portable: true, noMtime: true }, ['manifest.json', ...media.map((m) => m.name)]),
      res,
    )
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function restore(directory, req, apply) {
  const dir = await fs.mkdtemp(path.join(directory, 'restore-'))
  const entries = new Map()
  let bad = false
  try {
    const filter = (name, item) => {
      if (
        bad ||
        item.type !== 'File' ||
        entries.has(name) ||
        entries.size > 100000 ||
        (name === 'manifest.json' ? item.size > 512 * 1024 * 1024 : !mediaName(name))
      ) {
        bad = true
        return false
      }
      entries.set(name, item.size)
      return true
    }
    await pipeline(req, tar.x({ cwd: dir, filter, strict: true, preserveOwner: false }))
    if (bad || !entries.has('manifest.json')) throw invalid()
    const backup = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'))
    if (backup.version !== 2 || !Array.isArray(backup.media) || backup.media.length !== entries.size - 1)
      throw invalid()
    const files = new Set()
    for (const { name, size } of backup.media) {
      if (!mediaName(name) || files.has(name) || entries.get(name) !== size) throw invalid()
      files.add(name)
    }
    const missing = new Set(backup.missing || [])
    for (const name of missing) if (!mediaName(name) || files.has(name)) throw invalid()
    for (const d of backup.documents) {
      if (['media', 'stage-asset', 'film-asset'].includes(d.kind)) {
        const name = path.basename(d.body.url)
        if (d.body.url !== '/media/' + name || (!files.has(name) && !missing.has(name))) throw invalid()
      }
      if (d.kind === 'job' && d.body.job_type === 'STAGE_RENDER' && ['PENDING', 'RUNNING'].includes(d.body.status)) {
        d.body.status = 'FAILED'
        d.body.error_message = '备份中的任务尚未完成'
      }
    }
    const result = await apply({ ...backup, version: 1, media: [] }, async () => {
      const rollback = []
      try {
        for (const name of files) {
          const to = path.join(directory, 'media', name)
          const saved = path.join(dir, randomUUID())
          const existed = await fs.rename(to, saved).then(
            () => true,
            (e) => {
              if (e.code !== 'ENOENT') throw e
              return false
            },
          )
          rollback.push({ to, saved, existed })
          await fs.rename(path.join(dir, name), to)
        }
        return async () => {
          for (const { to, saved, existed } of rollback) {
            await fs.rm(to, { force: true })
            if (existed) await fs.rename(saved, to)
          }
        }
      } catch (e) {
        for (const { to, saved, existed } of rollback) {
          await fs.rm(to, { force: true })
          if (existed) await fs.rename(saved, to)
        }
        throw e
      }
    })
    return { ...result, missing: missing.size }
  } catch (e) {
    if (e.status) throw e
    if (e.code === 'ENOSPC') throw Object.assign(Error('本机磁盘空间不足'), { status: 507 })
    throw invalid()
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
// Legacy clients still use JSON. A separate read transaction keeps the snapshot
// consistent across awaits without holding the application's write connection.
async function downloadJson(directory, response) {
  const { DatabaseSync } = require('node:sqlite')
  const { createReadStream } = require('node:fs')
  async function* chunks() {
    const db = new DatabaseSync(path.join(directory,'story.sqlite'), {readOnly:true})
    try {
      db.exec('BEGIN')
      yield '{"format":"framemark-desktop","version":1,"createdAt":' + JSON.stringify(new Date()) + ',"documents":['
      let separator = ''
      for (const {kind,parent,body} of db.prepare('SELECT kind,parent,body FROM documents').iterate()) {
        yield separator + '{"kind":' + JSON.stringify(kind) + ',"parent":' + JSON.stringify(parent) + ',"body":' + body + '}'
        separator = ','
      }
      yield '],"media":['
      separator = ''
      for (const {url} of db.prepare("SELECT json_extract(body,'$.url') AS url FROM documents WHERE kind='media' ORDER BY updated DESC").iterate()) {
        const name = path.basename(url)
        if (!mediaName(name)) throw invalid()
        yield separator + '{"name":' + JSON.stringify(name) + ',"content":"'
        yield* createReadStream(path.join(directory,'media',name), {encoding:'base64'})
        yield '"}'
        separator = ','
      }
      yield ']}'
    } finally {
      db.close()
    }
  }
  response.setHeader('Content-Type','application/json; charset=utf-8')
  response.setHeader('Cache-Control','no-store')
  await pipeline(chunks(), response)
}
module.exports = { download, downloadJson, restore, mediaName }
