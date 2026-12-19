const fs = require('node:fs/promises')
const { pipeline } = require('node:stream/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { mediaName } = require('../workspace-archive.cjs')
const { inspectSurfaces } = require('./finish.mjs')
const { characterReport, proposeLook } = require('./character.mjs')
const { library } = require('./library.cjs')
const { restoreAsset } = require('./model-library.cjs')
const { inspect } = require('./glb.cjs')
const { geometryCache } = require('./geometry-cache.cjs')
const { convert } = require('./worker.cjs')
const masters = require('./masters.cjs')
const { masterCount } = require('./delivery.mjs')
const { failure, check, validate } = require('./validate.cjs')
const { stageJobs } = require('./jobs.cjs')
const { stageRoutes } = require('./routes.cjs')

const mime = {
  '.glb': 'model/gltf-binary',
  '.hdr': 'image/vnd.radiance',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}
function stageService({ store, domain, directory, ffmpeg, saveMedia, nextVideoVersion, host, notify }) {
  const native = require('./native.cjs').nativeRenderer()
  const mediaDir = path.join(directory, 'media')
  const geometry = geometryCache(directory)
  const sharedLibrary = library({ store, domain, mediaDir, check })
  const assets = (pid) => store.list('stage-asset', pid)
  const current = (eid) => store.get('stage-' + eid) || { id: 'stage-' + eid, episode_id: eid, revision: 0, shots: {} }
  async function upload(req, url, pid) {
    domain.require(pid, 'project')
    const name = path.basename(url.searchParams.get('name') || '').slice(-200)
    let ext = path.extname(name).toLowerCase()
    check(Object.hasOwn(mime, ext) || ['.fbx', '.obj', '.gltf', '.bvh'].includes(ext), '不支持的三维素材格式')
    const temp = await fs.mkdtemp(path.join(directory, 'stage-upload-'))
    try {
      const hash = createHash('sha256')
      let size = 0,
        src = path.join(temp, 'source' + ext)
      await pipeline(
        req,
        async function* (chunks) {
          for await (const chunk of chunks) {
            size += chunk.length
            check(size <= 1024 ** 3, '三维素材超过 1 GB')
            hash.update(chunk)
            yield chunk
          }
        },
        createWriteStream(src, { mode: 0o600 }),
      )
      check(size > 0, '素材为空')
      const sha = hash.digest('hex')
      const found = assets(pid).find((a) => a.sha === sha)
      if (found) return restoreAsset(store, found)
      if (!mime[ext]) {
        if (ext === '.bvh') check(size <= 64 * 1024 ** 2, '动捕文件超过 64 MB')
        if (ext === '.gltf') {
          const doc = JSON.parse(await fs.readFile(src, 'utf8'))
          check(
            [...(doc.buffers || []), ...(doc.images || [])].every((a) => !a.uri || a.uri.startsWith('data:')),
            '请打包关联文件为 GLB 或内嵌 glTF',
          )
        }
        try {
          await convert(temp, 'source' + ext)
        } catch (e) {
          throw failure('模型转换失败，请检查本机 Blender 或改用 GLB。' + e.message.slice(-160))
        }
        ext = '.glb'
        src = path.join(temp, 'model.glb')
        size = (await fs.stat(src)).size
      }
      const type = ext === '.glb' ? 'model' : ext === '.hdr' ? 'environment' : 'texture'
      let meta = {}
      if (type === 'model') {
        try {
          const doc = await inspect(src, size)
          const counts = (doc.meshes || []).flatMap((m) =>
            m.primitives.map((p) => ((p.mode ?? 4) === 4 ? doc.accessors[p.indices ?? p.attributes.POSITION]?.count || 0 : 0)),
          )
          meta = {
            size,
            triangles: Math.floor(counts.reduce((sum, n) => sum + n, 0) / 3),
            streamable: !doc.animations?.length && !doc.skins?.length && counts.some((n) => n >= 360000),
            clips: (doc.animations || []).map((a, i) => a.name || 'animation_' + i),
            joints: doc.skins?.[0]?.joints?.map((i) => doc.nodes[i].name) || [],
            meshes: doc.meshes?.length || 0,
            materials: (doc.materials || []).map((m, i) => m.name || '材质 ' + (i + 1)),
            surfaces: inspectSurfaces(doc),
            character: characterReport(doc),
            shapes: [...new Set((doc.meshes || []).flatMap((m) => m.extras?.targetNames || []))],
            motionOnly: !doc.meshes?.length && !!doc.animations?.length,
          }
        } catch (e) {
          throw failure('无法导入模型。' + e.message)
        }
      }
      const filename = randomUUID() + ext
      await fs.rename(src, path.join(mediaDir, filename))
      if (meta.streamable) void geometry.get(path.join(mediaDir, filename)).catch(() => {})
      return store.transaction(() => {
        const media = store.put('media', { name: filename, url: '/media/' + filename, mime_type: mime[ext], size })
        return store.put(
          'stage-asset',
          {
            name,
            sha,
            project_id: pid,
            url: media.url,
            media_id: media.id,
            type,
            ...meta,
            source: (url.searchParams.get('source') || '').slice(0, 500),
          },
          pid,
        )
      })
    } finally {
      await fs.rm(temp, { recursive: true, force: true })
    }
  }
  function save(episode, data) {
    const eid = episode.id,
      prev = current(eid)
    if (data.revision !== prev.revision) throw failure('演播厅已更新，请重新载入后编辑', 409)
    check(data.shots && typeof data.shots === 'object' && !Array.isArray(data.shots))
    const library = assets(episode.project_id)
    for (const [id, shot] of Object.entries(data.shots)) {
      check(store.kindOf(id) === 'segment' && store.get(id).episode_id === eid, '该镜头已移出剧集')
      validate(shot, library)
    }
    const next = {
      ...prev,
      revision: prev.revision + 1,
      shots: { ...prev.shots, ...data.shots },
      label: String(data.label || '编辑').slice(0, 80),
    }
    return store.transaction(() => {
      const version = store.put('stage-version',
        { episode_id: eid, revision: next.revision, shots: next.shots, label: next.label },
        eid)
      return store.put('stage', { ...next, version: version.id }, eid)
    })
  }
  function sourceItem(eid, key) {
    check(typeof key === 'string' && key.length === 36, '母版编号无效')
    const job = store
      .list('job', eid)
      .find(
        (j) =>
          j.job_type === 'STAGE_RENDER' &&
          !j.payload_json.operation &&
          j.result_json?.items?.some((item) => item.master?.id === key),
      )
    check(job && job.episode_id === eid, '找不到母版任务')
    const item = job.result_json.items.find((item) => item.master?.id === key)
    const target = job.payload_json.targets.find((t) => t.id === item.segment_id)
    check(target && item.master.count === masterCount(target, job.payload_json.settings), '母版镜头不匹配')
    return { job, item, target }
  }
  function previousMasters(eid, segment, snapshot) {
    const matches = []
    for (const job of store.list('job', eid).reverse()) {
      if (job.job_type !== 'STAGE_RENDER' || job.status !== 'DONE' || job.episode_id !== eid ||
          job.payload_json?.operation || job.payload_json?.locks?.[segment]?.shotHash !== snapshot.shotHash) continue
      const master = job.result_json?.items?.find(item => item.segment_id === segment)?.master
      if (master?.layout === 'cinema41' && Number.isInteger(master.first)) matches.push(master)
      if (matches.length === 8) break
    }
    return matches
  }
  async function corneaCopy(pid, assetId, options) {
    domain.require(pid, 'project')
    const source = assets(pid).find(a => a.id === assetId && a.type === 'model' && !a.motionOnly)
    check(source, '找不到角色模型')
    const name = path.basename(source.url)
    check(mediaName(name) && source.url === '/media/' + name && name.endsWith('.glb'), '模型地址无效')
    check(source.size <= 256 * 1024 ** 2, '角色模型超过 256 MB')
    const { corneaVariant } = require('./cornea.mjs')
    const bytes = await fs.readFile(path.join(mediaDir, name))
    let variant
    try {
      variant = await corneaVariant(bytes, options)
    } catch (err) {
      throw failure('眼部建模失败 · ' + err.message.slice(0, 100))
    }
    const url = new URL('http://localhost/')
    url.searchParams.set('name', path.parse(source.name).name + ' · 光学眼.glb')
    url.searchParams.set('source', 'cornea:' + source.sha)
    return upload(require('node:stream').Readable.from([variant]), url, pid)
  }

  const jobs = stageJobs({
    store, domain, directory, ffmpeg, saveMedia, nextVideoVersion, host, notify,
    mediaDir, mime, assets, current, sourceItem, previousMasters,
  })
  const route = stageRoutes({
    store, domain, directory, mediaDir, assets, current, save, sourceItem,
    followUp: jobs.followUp, enqueue: jobs.enqueue, cancel: jobs.cancel, active: jobs.active,
    corneaCopy, sharedLibrary, inspect, characterReport, proposeLook,
  })
  return {
    upload,
    trace: native.trace,
    route,
    async geometry(pid, id, name, verify) {
      check(store.kindOf(pid) === 'project' && store.kindOf(id) === 'stage-asset')
      const asset = store.get(id)
      check(asset.project_id === pid && asset.type === 'model')
      check(name === 'proxy.glb' || name==='levels.json' || /^\d{1,6}\.(bin|mid)$/.test(name))
      const source = path.basename(asset.url)
      check(mediaName(source) && asset.url === '/media/' + source && source.endsWith('.glb'))
      if (asset.streamable === false) return
      return geometry.get(path.join(mediaDir, source), name, verify)
    },
    async archive(eid, key, res) {
      const { item } = sourceItem(eid, key)
      const master = item.master
      check(master.count > 0 && master.count <= 18000)
      const files = await masters.inventory(directory, master)
      for (const [file, size] of files)
        check(
          await fs.lstat(path.join(mediaDir, file)).then(
            (stat) => stat.isFile() && stat.size === size,
            () => false,
          ),
          '母版缺帧，请先校验修复',
        )
      res.writeHead(200, {
        'Content-Type': 'application/x-tar',
        'Content-Disposition': 'attachment; filename="FrameMark-' + master.id + '.tar"',
      })
      await pipeline(require('tar').c({ cwd: mediaDir, portable: true, noMtime: true }, [...files.keys()]), res)
    },
    resume: jobs.resume,
    async close() {
      native.close()
      await Promise.all([jobs.close(), geometry.close()])
    },
  }
}
module.exports = { stageService }
