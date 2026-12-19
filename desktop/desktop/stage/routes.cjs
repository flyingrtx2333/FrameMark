const fs = require('node:fs/promises')
const path = require('node:path')
const { mediaName } = require('../workspace-archive.cjs')
const { subtree, frames, renderProfiles } = require('./timeline.mjs')
const { availableAssets, stageLibrary } = require('./model-library.cjs')
const masters = require('./masters.cjs')
const { executor, capabilities } = require('./executors.cjs')
const { usesHdr } = require('./delivery.mjs')
const { failure, check } = require('./validate.cjs')

function stageRoutes({
  store, domain, directory, mediaDir, assets, current, save, sourceItem, followUp, enqueue, cancel, active,
  corneaCopy, sharedLibrary, inspect, characterReport, proposeLook,
}) {
  function route(method, parts, data) {
    const [, , section, id, , action, jobId, op] = parts
    if (section === 'projects' && method === 'POST' && jobId === 'cornea' && !op)
      return corneaCopy(id, action, data)
    if (section === 'projects' && method === 'GET') {
      domain.require(id, 'project')
      if (action && ['character','physics'].includes(jobId) && !op) {
        const model = assets(id).find(a => a.id === action && a.type === 'model')
        check(model && !model.motionOnly, '找不到角色模型')
        const name = path.basename(model.url)
        check(mediaName(name) && model.url === '/media/' + name && name.endsWith('.glb'), '模型地址无效')
        const file = path.join(mediaDir, name)
        if (jobId === 'physics') {
          check(model.size <= 256 * 1024 ** 2, '角色模型超过 256 MB')
          return require('./rig-inspect.cjs').inspectRig(file).catch(e=>{throw failure(e.message)})
        }
        return inspect(file, model.size).then(doc => {
          const report = characterReport(doc)
          return { report, ...proposeLook(report, model.sha) }
        })
      }
      return { items: availableAssets(store, id) }
    }
    const episode = domain.require(id, 'episode'),
      doc = current(id)
    if (action === 'masters') {
      check(typeof jobId === 'string')
      const { item } = sourceItem(id, jobId)
      if (method === 'GET' && !op)
        return masters.manifest(directory, item.master).then((m) => ({ ...m, proxy: item.output_url }))
      if (method === 'POST') return followUp(id, jobId, op, data)
      throw failure('母版操作不存在', 404)
    }
    if (action === 'backends' && method === 'GET')
      return fs.statfs(directory).then((stat) => ({ items: capabilities(), available: stat.bavail * stat.bsize }))
    if (action === 'library') return sharedLibrary(method, episode.project_id, jobId, data.itemId)
    if (action === 'prefabs' && method === 'POST') {
      if (doc.revision !== data.revision) throw failure('请先保存最新工程', 409)
      const shot = doc.shots[data.segmentId]
      const root = shot?.nodes.find((n) => n.id === data.nodeId)
      check(root, '请选择要保存的对象')
      return store.put(
        'stage-prefab',
        { type: 'prefab', name: root.name, project_id: episode.project_id, nodes: subtree(shot.nodes, root.id) },
        episode.project_id,
      )
    }
    if (action === 'prefabs' && method === 'DELETE') {
      const item = domain.require(jobId, 'stage-prefab')
      check(item.project_id === episode.project_id)
      store.delete(jobId)
      return { deleted: true }
    }
    if (!action && method === 'GET')
      return {
        ...doc,
        backends: capabilities(),
        ...stageLibrary(store, episode.project_id, doc),
        jobs: store
          .list('job', id)
          .filter((j) => j.job_type === 'STAGE_RENDER')
          .reverse()
          .filter((j, i) => i < 30 || ['RUNNING', 'PENDING'].includes(j.status)),
      }
    if (!action && method === 'PUT') return save(episode, data)
    if (action === 'history') {
      if (method === 'GET')
        return {
          items: store
            .list('stage-version', id)
            .map(({ id, label, revision, created_at }) => ({ id, label, revision, created_at }))
            .reverse(),
        }
      check(method === 'POST' && jobId)
      const old = domain.require(jobId, 'stage-version')
      check(old.episode_id === id)
      const shots = Object.fromEntries(
        Object.entries(old.shots).filter(
          ([sid]) => store.get(sid)?.episode_id === id && (!data.segmentId || sid === data.segmentId),
        ),
      )
      check(Object.keys(shots).length, '此版本没有对应的镜头')
      return save(episode, { revision: data.revision, shots, label: '恢复 V' + old.revision })
    }
    if (action === 'edits' && method === 'POST') {
      const rendering = ['frame', 'shot'].includes(data.render)
      const profile = data.profile === undefined ? 'standard' : data.profile
      const options = {
        profile,
        samples: data.samples === undefined ? renderProfiles[profile]?.samples : data.samples,
        frame: data.render === 'frame' ? data.frame : undefined,
        sampling: data.sampling,
        lightSampling: data.lightSampling,
        filmFilter: data.filmFilter,
        sceneVersion: data.sceneVersion, masterLayout: data.masterLayout, temporalMode: data.temporalMode,
        master: !!data.masterLayout, outputRange: data.outputRange, masterRange: data.masterRange, indirectClamp: data.indirectClamp, prores: data.prores, rate: data.rate,
        temporal: data.temporal === undefined ? data.sampling === 'neural' : data.temporal,
      }
      if (rendering) {
        check(data.render !== 'frame' || Number.isInteger(data.frame))
        checkSettings({ ...options, height: 1080, device: 'auto' }, [domain.require(data.segmentId, 'segment')])
        check(!(options.temporal || usesHdr(options.filmFilter)) || !data.shot?.blur, '时域降噪需要关闭运动模糊')
      }
      const saved = save(episode, {
        revision: data.revision,
        shots: { [data.segmentId]: data.shot },
        label: '创作助手',
      })
      const job = rendering
        ? route('POST', [...parts.slice(0, 5), 'renders'], {
            revision: saved.revision,
            segmentIds: [data.segmentId],
            ...options,
            adopt: !options.outputRange,
          })
        : null
      return { revision: saved.revision, job }
    }
    if (action === 'renders' && method === 'POST') {
      if (jobId) {
        const job = domain.require(jobId, 'job')
        check(job.episode_id === id && job.job_type === 'STAGE_RENDER')
        if (op === 'cancel') return cancel(jobId, job, id)
        check(op === 'resume' && !active(jobId) && ['CANCELLED', 'FAILED', 'PAUSED'].includes(job.status))
        return enqueue(store.put('job', { ...job, status: 'PENDING', message: '等待续渲', error_message:'' }, id))
      }
      if (data.revision !== doc.revision) throw failure('请先保存最新工程', 409)
      const ids = data.segmentIds
      check(Array.isArray(ids) && ids.length > 0 && ids.length <= 200 && new Set(ids).size === ids.length, '请选择镜头')
      const targets = ids.map((sid) => {
        const seg = domain.require(sid, 'segment')
        check(seg.episode_id === id && Object.hasOwn(doc.shots, sid) && frames(seg) <= 18000, '请先搭建所选镜头')
        return {
          id: sid,
          duration_seconds: seg.duration_seconds,
          current_video_id: seg.current_video_id,
          description: seg.description,
        }
      })
      const {
        height = 1080,
        profile = 'standard',
        sampling = 'profile',
        filmFilter = 'default',
        temporal = sampling === 'neural',
        samples = renderProfiles[profile]?.samples,
        device = 'auto',
        frame,
        adopt = false,
      } = data
      const {
        backend = 'cycles',
        master = false,
        rate = '30',
        view = 'AgX',
        passes = ['geometry', 'matte', 'light'],
      } = data
      const settings = {
        backend,
        master,
        rate: frame == null ? rate : '30',
        view,
        passes: master ? passes : [],
        height,
        profile,
        sampling,
        filmFilter,
        sceneVersion: data.sceneVersion ?? executor(backend).capabilities.sceneVersion,
        masterLayout: data.masterLayout ?? (master && filmFilter === 'transport' ? 'cinema41' : undefined),
        temporalMode: data.temporalMode, outputRange: data.outputRange, masterRange: data.masterRange,
        prores: data.prores, indirectClamp: data.indirectClamp,
        lightSampling: data.lightSampling,
        temporal,
        samples,
        device,
        frame,
        adopt,
      }
      checkSettings(settings, targets)
      check(!settings.outputRange || !adopt, '帧区间仅保存为候选')
      if (usesHdr(filmFilter)) {
        check(targets.every(t => !doc.shots[t.id].blur), 'HDR 需关闭运动模糊')
        if (master) settings.passes = [...new Set([...passes,'geometry','motion','light'])]
      }
      if (temporal && master) settings.passes = [...new Set([...passes, 'geometry', 'motion'])]
      const ratio = domain.require(episode.project_id, 'project').aspect_ratio
      check(
        (!temporal && !settings.passes.includes('motion')) || targets.every((t) => !doc.shots[t.id].blur),
        '运动矢量需要关闭镜头运动模糊',
      )
      return enqueue(
        store.put(
          'job',
          {
            job_type: 'STAGE_RENDER',
            episode_id: id,
            status: 'PENDING',
            progress: 0,
            message: '等待渲染',
            payload_json: { version: doc.version, targets, ratio, settings },
          },
          id,
        ),
      )
    }
    throw failure('演播厅操作不存在', 404)
  }
  return route
}
module.exports = { stageRoutes }
