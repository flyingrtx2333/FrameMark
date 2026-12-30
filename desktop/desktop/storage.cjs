const path = require('node:path')
const fs = require('node:fs')
const { Worker } = require('node:worker_threads')
const { randomUUID } = require('node:crypto')
const defaults = { enabled: false, limitMiB: 8192, days: 30 }
const invalid = (message, status = 422) => Object.assign(Error(message), { status })
const locks = new Map()

function lockFor(directory) {
  if (!locks.has(directory)) locks.set(directory, { readers: 0, sweep: null })
  return locks.get(directory)
}

// Hold through response.close, including the gap before the file stream opens.
async function cacheAccess(directory, action, response) {
  const lock = lockFor(directory)
  while (lock.sweep) await lock.sweep.catch(() => {})
  lock.readers++
  try {
    return await action()
  } finally {
    if (response && !response.closed) response.once('close', () => lock.readers--)
    else lock.readers--
  }
}

function validate({ enabled, limitMiB, days } = {}) {
  if (typeof enabled !== 'boolean' || !Number.isInteger(limitMiB) || limitMiB < 16 || limitMiB > 1048576 ||
      !Number.isInteger(days) || days < 1 || days > 365) throw invalid('缓存上限或保留天数无效')
  return { enabled, limitMiB, days }
}

function storageCenter(directory) {
  const lock = lockFor(directory)
  const config = path.join(directory, 'storage-policy.json')
  let policy = defaults, scan, timer, closed = false
  try {
    if (fs.lstatSync(config, { throwIfNoEntry: false })?.isFile())
      policy = validate(JSON.parse(fs.readFileSync(config, 'utf8')))
  } catch { policy = defaults }

  function work(clean, extra = {}) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, 'storage-worker.cjs'), { workerData: { directory, clean, policy, ...extra } })
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(invalid('存储扫描中断', 500)))
    })
  }

  function sweep(mode) {
    if (closed || lock.sweep || lock.readers || scan) throw invalid('缓存正在使用，请稍后重试', 409)
    lock.sweep = work(mode).finally(() => { lock.sweep = null })
    return lock.sweep
  }

  function schedule(delay) {
    clearTimeout(timer)
    if (!policy.enabled || closed) return
    timer = setTimeout(async () => {
      try {
        await sweep('auto')
        schedule(86400000)
      } catch { schedule(3600000) }
    }, delay)
    timer.unref()
  }
  schedule(60000)
  let proxyTimer
  function proxyWritten(delay = 60000) {
    if (closed || proxyTimer) return
    proxyTimer = setTimeout(async () => {
      proxyTimer = null
      try {
        if ((await sweep('proxy')).overLimit) proxyWritten(3600000)
      } catch { proxyWritten(300000) }
    },delay)
    proxyTimer.unref()
  }

  return {
    proxyWritten,
    async report() {
      if (closed) throw invalid('帧章正在退出', 503)
      if (lock.sweep) await lock.sweep
      scan ||= work().finally(() => { scan = null })
      return { ...await scan, policy }
    },
    clean(data) {
      if (data?.confirm !== true) throw invalid('请确认清理缓存')
      return sweep('manual')
    },
    cleanProject(data, removeProject) {
      if (data?.confirm !== true) throw invalid('请确认清理项目素材')
      if (typeof data.projectId !== 'string' || !data.projectId) throw invalid('请选择要清理的项目')
      if (closed) throw invalid('帧章正在退出', 503)
      if (lock.sweep || lock.readers || scan) throw invalid('存储正在使用，请稍后重试', 409)
      const task = (async () => {
        const plan = await work('project-plan', { projectId: data.projectId })
        if (plan?.missing) throw invalid('项目不存在或已删除', 404)
        await removeProject(data.projectId)
        const result = await work('project-purge', { names: plan.names })
        return { project: plan.project, ...result }
      })().finally(() => { lock.sweep = null })
      lock.sweep = task
      return task
    },
    save(data) {
      if (closed || lock.sweep) throw invalid('正在清理，请稍后重试', 409)
      const value = validate(data || {})
      const temp = config + '.' + randomUUID()
      try {
        fs.writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
        fs.renameSync(temp, config)
      } finally { fs.rmSync(temp, { force: true }) }
      policy = value
      schedule(60000)
      return value
    },
    async close() {
      closed = true
      clearTimeout(proxyTimer)
      clearTimeout(timer)
      await Promise.allSettled([scan, lock.sweep])
      locks.delete(directory)
    },
  }
}
module.exports = { storageCenter, cacheAccess }
