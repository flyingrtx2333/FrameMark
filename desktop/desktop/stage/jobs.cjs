const path = require('node:path')
const { mediaName } = require('../workspace-archive.cjs')
const { frames } = require('./timeline.mjs')
const { executor } = require('./executors.cjs')
const masters = require('./masters.cjs')
const { frameCount, estimateBytes } = require('./delivery.mjs')
const { validUpscaleHost } = require('../video-upscale.cjs')
const { check, idOk, color, checkSettings, validate } = require('./validate.cjs')

function stageJobs({
  store, domain, directory, ffmpeg, saveMedia, nextVideoVersion, host, notify,
  mediaDir, mime, assets, current, sourceItem, previousMasters,
}) {
  let queue = Promise.resolve(),
    closing = false
  const controllers = new Map()
  function followUp(eid, key, type, data) {
    const { job, item, target } = sourceItem(eid, key)
    check(['repair', 'grade'].includes(type))
    check(
      !store
        .list('job', eid)
        .some((j) => j.payload_json?.operation?.master === key && ['PENDING', 'RUNNING'].includes(j.status)),
      '该母版正在处理',
    )
    const { version, ratio, settings, locks } = job.payload_json
    const operation = { master: key, type }
    if (type === 'grade' && data.layer !== undefined) {
      check(item.master.layout === 'cinema41' && ['ViewLayer','Spatial','Temporal','Composite'].includes(data.layer))
      if (data.refineTransmission !== undefined) {
        check(typeof data.refineTransmission === 'boolean' && data.layer === 'Composite')
        operation.refineTransmission = data.refineTransmission
      }
      check((operation.refineTransmission && data.frame === undefined) ||
        (Number.isInteger(data.frame) && data.frame >= 0 && data.frame < item.master.count))
      Object.assign(operation,{layer:data.layer,frame:data.frame})
    } else if (type === 'grade') {
      check(
        typeof data.object === 'string' && idOk(data.object) && item.master.passes.includes('matte'),
        '请选择遮罩对象',
      )
      check(Number.isFinite(data.ev) && Math.abs(data.ev) <= 6 && color(data.tint), '调色参数无效')
      check(data.frame == null || (Number.isInteger(data.frame) && data.frame >= 0 && data.frame < item.master.count))
      check(data.material == null || (Number.isInteger(data.material) && data.material >= 0))
      Object.assign(operation, {
        object: data.object,
        material: data.material,
        ev: data.ev,
        tint: data.tint,
        frame: data.frame,
      })
    }
    const device = type === 'grade' ? 'auto' : item.device === 'OPTIX' && process.platform !== 'win32' ? 'remote' : 'local'
    return enqueue(
      store.put(
        'job',
        {
          job_type: 'STAGE_RENDER',
          episode_id: eid,
          status: 'PENDING',
          progress: 0,
          message: type === 'repair' ? '等待校验' : '等待合成',
          payload_json: {
            operation,
            version,
            ratio,
            locks: { [target.id]: locks?.[target.id] },
            targets: [target],
            settings: { ...settings, adopt: false, device },
          },
        },
        eid,
      ),
    )
  }
  // Capture an immutable shot version. A late result must never replace an
  // edit, timing change or a newer take selected while it was rendering.
  function enqueue(job) {
    const control = new AbortController()
    controllers.set(job.id, control)
    const eid = job.episode_id
    const update = (patch) => {
      if (closing || controllers.get(job.id) !== control || !store.get(job.id)) return
      store.put('job', { ...store.get(job.id), ...patch }, eid)
    }
    queue = queue.then(async () => {
      const signal = control.signal
      try {
        signal.throwIfAborted()
        const { version, targets, settings, ratio, operation } = job.payload_json
        const renderer = executor(settings.backend)
        const locks = (job.payload_json.locks ??= {})
        const source = operation && sourceItem(eid, operation.master).item
        if (operation)
          check(
            targets.length === 1 && targets[0].id === source.segment_id && ['repair', 'grade'].includes(operation.type),
          )
        const doc = domain.require(version, 'stage-version')
        const episode = domain.require(eid, 'episode')
        check(idOk(job.id) && doc.episode_id === eid)
        checkSettings(settings, targets)
        const library = assets(episode.project_id)
        const files = Object.fromEntries(
          library.map((a) => {
            const name = path.basename(a.url)
            check(
              mediaName(name) && Object.hasOwn(mime, path.extname(name)) && a.url === '/media/' + name && idOk(a.id),
              '三维素材路径无效',
            )
            return [a.id, path.join(mediaDir, name)]
          }),
        )
        const results = [...(job.result_json?.items || [])]
        update({ status: 'RUNNING', message: '加载三维场景', error_message: '' })
        const pending = targets
          .map((target, i) => i)
          .filter((i) => !results.some((r) => r.segment_id === targets[i].id))
        const order = new Map(targets.map((t, i) => [t.id, i]))
        const portions = targets.map((t, i) => (pending.includes(i) ? 0 : 1))
        const parallel = settings.device === 'together'
        const active = new Map()
        let failed
        async function take(i, machine) {
          const target = targets[i]
          signal.throwIfAborted()
          const segment = domain.require(target.id, 'segment')
          const shot = doc.shots[target.id]
          check(segment.episode_id === eid && frames(target) <= 18000)
          validate(shot, library)
          const nodeHost = host()
          const progress = (portion, detail) => {
            portions[i] = Math.max(portions[i], portion)
            active.set(i, i + 1 + ' / ' + targets.length + ' · ' + detail)
            update({
              current_segment_id: target.id,
              progress: Math.max(
                job.progress || 0,
                Math.floor((100 * portions.reduce((a, b) => a + b, 0)) / targets.length),
              ),
              message: [...active.values()].join('　'),
            })
          }
          const context = {
            directory,
            ffmpeg,
            host: validUpscaleHost(nodeHost) ? nodeHost : '',
            shot,
            segment: target,
            files,
            ratio,
            settings: { ...settings, device: machine },
            signal,
            progress,
            token: 'shot-' + job.id + '-' + i,
          }
          let result
          if (operation?.type === 'grade') {
            const { grade } = require('./grade.cjs')
            result = await grade(context, source.master, operation)
          } else {
            let repair
            if (operation?.type === 'repair') {
              progress(0.01, '校验母版')
              const only = await masters.audit(directory, source.master, signal)
              if (!only.length) {
                update({ result_json: { items: [], repaired: 0 } })
                return
              }
              repair = { only, source: source.master }
            }
            const lock = locks[target.id]
            const engineVersion = renderer.resolveVersion?.(lock?.executor?.version, settings, shot) ?? renderer.version
            const snapshot = await masters.freeze(
              shot,
              files,
              target,
              ratio,
              settings,
              version,
              { id: renderer.id, version: engineVersion },
              signal,
            )
            check(!lock || snapshot.fingerprint === lock.fingerprint, '场景、素材或执行端版本已变化，请重新拍摄')
            if (!lock) {
              locks[target.id] = snapshot
              update({ payload_json: job.payload_json })
            }
            const backend = await renderer.preflight(context)
            if (settings.master) {
              const count = repair ? repair.only.length : frameCount(target, settings)
              const estimate = repair ? { ...settings, masterRange: undefined } : settings
              check(backend.available > Math.max(256 * 1024 ** 2, estimateBytes(estimate, ratio, count)), '母版空间不足')
            }
            const previous = !repair && backend.machine && settings.masterLayout === 'cinema41' &&
              !Number.isInteger(settings.frame) ? previousMasters(eid, target.id, snapshot) : []
            result = await renderer.render({ ...context, snapshot, backend, repair, previous })
            if (repair) {
              update({ result_json: { items: [], repaired: repair.only.length } })
              return
            }
          }
          signal.throwIfAborted()
          const { bytes, still, resolution, device, master, duration } = result
          const mezzanine = result.prores && await saveMedia(result.prores, '.mov', 'video/quicktime')
          const media = await saveMedia(bytes, still ? '.png' : '.mp4', still ? 'image/png' : 'video/mp4')
          signal.throwIfAborted()
          store.transaction(() => {
            const live = domain.require(segment.id, 'segment')
            const item = {
              segment_id: segment.id,
              output_url: media.url,
              prores_url: mezzanine?.url,
              device,
              resolution,
              master,
              still,
              stats: result.stats,
            }
            if (!still) {
              const video = store.put(
                'video',
                {
                  episode_id: eid,
                  project_id: episode.project_id,
                  segment_id: segment.id,
                  version_no: nextVideoVersion(segment.id),
                  model_name: operation?.refineTransmission ? '三维演播厅 · 透射降噪'
                    : operation?.type === 'grade' ? '三维演播厅 · 母版调色' : '三维演播厅 · ' + renderer.name,
                  stage_master: master,
                  stage_prores: mezzanine?.url,
                  stage_render_stats: result.stats,
                  stage_grade: operation?.type === 'grade' ? operation : undefined,
                  stage_rate: settings.rate || '30',
                  billing_mode: 'LOCAL',
                  stage_version: version,
                  stage_job_id: job.id,
                  status: 'SUCCEEDED',
                  output_url: media.url,
                  prompt: target.description,
                  duration_seconds: duration,
                  aspect_ratio: ratio,
                  resolution: settings.height + 'p',
                },
                segment.id,
              )
              item.video_id = video.id
              if (
                !operation &&
                settings.adopt &&
                live.current_video_id === target.current_video_id &&
                live.duration_seconds === target.duration_seconds &&
                JSON.stringify(current(eid).shots[segment.id]) === JSON.stringify(shot)
              ) {
                domain.saveSegment(segment.id, { currentVideoId: video.id, status: 'READY' })
                item.adopted = true
              }
            }
            results.push(item)
            results.sort((a, b) => order.get(a.segment_id) - order.get(b.segment_id))
            update({ result_json: { items: results, ...item } })
          })
          portions[i] = 1
          active.delete(i)
        }
        // Each GPU finishes a whole shot before claiming the next. Preserve
        // completed output on failure and wait for both workers before resume.
        async function drain(machine) {
          while (pending.length && !failed && !signal.aborted) {
            const i = pending.shift()
            try {
              await take(i, machine)
            } catch (error) {
              failed ||= error
              active.delete(i)
            }
          }
        }
        await Promise.all((parallel ? ['remote', 'local'] : [settings.device]).map(drain))
        signal.throwIfAborted()
        if (failed) throw failed
        const repaired = store.get(job.id)?.result_json?.repaired
        update({
          status: 'DONE',
          progress: 100,
          message:
            operation?.type === 'repair'
              ? repaired
                ? '已补算 ' + repaired + ' 帧'
                : '母版完整'
              : operation?.type === 'grade'
                ? '合成完成'
                : '渲染完成',
        })
        notify(job.id, 'DONE')
      } catch (e) {
        if (!closing) {
          const offline = e.code === 'STAGE_GPU_UNAVAILABLE'
          const paused = offline || e.code === 'ENOSPC' || /空间不足|No space left|insufficient disk space|disk full/i.test(e.message)
          update({
            status: control.signal.aborted ? 'CANCELLED' : paused ? 'PAUSED' : 'FAILED',
            error_message: e.message,
            message: control.signal.aborted ? '已取消' : offline ? 'RTX 4080 不可用，已暂停' : paused ? '空间不足，已暂停' : '渲染中断',
          })
          if (!control.signal.aborted) notify(job.id, paused ? 'PAUSED' : 'FAILED', e.message)
        }
      } finally {
        if (controllers.get(job.id) === control) controllers.delete(job.id)
      }
    })
    return job
  }
  function cancel(jobId, job, episodeId) {
    const control = controllers.get(jobId)
    if (control) {
      control.abort()
      if (job.status === 'PENDING') {
        controllers.delete(jobId)
        store.put('job', { ...job, status: 'CANCELLED', message: '已取消' }, episodeId)
      }
    }
    return { cancelled: !!control }
  }
  function resume() {
    // Progress updates continually change updated_at. Restore the active
    // render first, followed by pending submissions (including retries).
    const jobs = store.list('job')
      .filter(j => j.job_type === 'STAGE_RENDER' && ['PENDING', 'RUNNING'].includes(j.status))
      .sort((a, b) => Number(b.status === 'RUNNING') - Number(a.status === 'RUNNING')
        || a.updated_at.localeCompare(b.updated_at))
    for (const [i, job] of jobs.entries()) {
      if (i && job.status === 'RUNNING') {
        enqueue(store.put('job', { ...job, status: 'PENDING', message: '等待续渲' }, job.episode_id))
      } else enqueue(job)
    }
  }
  async function close() {
    closing = true
    for (const controller of controllers.values()) controller.abort()
    await queue
  }
  return { enqueue, followUp, cancel, active: (jobId) => controllers.has(jobId), resume, close }
}
module.exports = { stageJobs }
