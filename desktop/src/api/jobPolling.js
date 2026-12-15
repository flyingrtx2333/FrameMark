// @ts-check
/** @typedef {import('../../shared/types/domain').JobRecord} Job */
/** @typedef {{interval?:number, signal?:AbortSignal, active?:()=>boolean}} WatchOptions */

/** @param {Job} job */
export function jobPending(job) {
  return job.status === 'PENDING' || job.status === 'RUNNING'
}

/** @param {Job} job @param {string} fallback */
export function requireCompleted(job, fallback) {
  if (job.status === 'CANCELLED') throw Object.assign(new Error(job.message || '用户已取消'), {code:'JOB_CANCELLED'})
  if (job.status !== 'DONE') throw new Error(job.error_message || fallback)
  return job
}

/** @param {number} interval @param {AbortSignal} [signal] @returns {Promise<void>} */
function sleep(interval, signal) {
  return new Promise(resolve => {
    function wake() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', wake)
      resolve()
    }
    const timer = setTimeout(wake, interval)
    signal?.addEventListener('abort', wake, {once:true})
  })
}

/** @param {(id: string) => Promise<Job>} read */
export function shareJobReads(read) {
  /** @type {Map<string, Promise<Job>>} */
  const pending = new Map()
  return (/** @type {string} */ id) => {
    if (!pending.has(id)) pending.set(id, read(id).finally(() => pending.delete(id)))
    return pending.get(id)
  }
}

/** @param {string} id */
export const jobPath = id => '/api/story/jobs/' + encodeURIComponent(id)

/** @param {(id: string) => Promise<Job>} read */
export function createJobPoller(read) {
  const shared = shareJobReads(read)
  // A view owns its timer, lifetime and mutable result.
  /** @param {Job} job */
  async function refresh(job) {
    return jobPending(job) ? structuredClone(await shared(job.id)) : job
  }

  /**
   * @param {Job[]} initial
   * @param {WatchOptions & {onUpdate?:(jobs: Job[], previous: Job[])=>void|Promise<void>}} options
   * @returns {Promise<Job[] | null>}
   */
  async function waitForJobs(initial, {interval=1200, signal, active, onUpdate} = {}) {
    const current = () => !signal?.aborted && (!active || active())
    let jobs = initial, previous = initial
    while (current()) {
      await onUpdate?.(jobs, previous)
      if (!current()) return null
      if (!jobs.some(jobPending)) return jobs
      await sleep(interval, signal)
      if (!current()) return null
      previous = jobs
      try {
        jobs = await Promise.all(jobs.map(refresh))
      } catch (error) {
        if (current()) throw error
        return null
      }
    }
    return null
  }

  /**
   * @param {Job} initial
   * @param {WatchOptions & {onUpdate?:(next:Job, previous:Job)=>void|Promise<void>}} options
   */
  async function waitForJob(initial, {onUpdate, ...options} = {}) {
    const jobs = await waitForJobs([initial], {
      ...options, onUpdate: ([next], [previous]) => onUpdate?.(next, previous),
    })
    return jobs?.[0] ?? null
  }

  return {waitForJob, waitForJobs}
}
