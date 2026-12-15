// @ts-check
import { createJobPoller } from './jobPolling.js'
import { storyApi } from './story.js'
export { jobPending, requireCompleted } from './jobPolling.js'

/** @type {SharedWorker | undefined} */
let reader
const unavailable = new AbortController()

// Start only when a pending job needs observation. A missing or crashed worker
// falls back to the same read in this window, never to a new job submission.
/** @param {string} id @returns {Promise<import('../../shared/types/domain').JobRecord>} */
async function readJob(id) {
  if (unavailable.signal.aborted || typeof SharedWorker === 'undefined') return storyApi.job(id)
  return new Promise((resolve,reject) => {
    const {port1,port2} = new MessageChannel()
    const timer = setTimeout(() => unavailable.abort(), 10000)
    function close() {
      clearTimeout(timer)
      unavailable.signal.removeEventListener('abort',fallback)
      port1.close()
    }
    function fallback() {
      close()
      resolve(storyApi.job(id))
    }
    unavailable.signal.addEventListener('abort',fallback)
    port1.onmessage = ({data}) => {
      close()
      if (data.error) reject(Object.assign(new Error(data.error), {status:data.status}))
      else resolve(data.job)
    }
    try {
      if (!reader) {
        reader = new SharedWorker(new URL('./jobReader.worker.js',import.meta.url), {type:'module'})
        reader.onerror = () => unavailable.abort()
      }
      reader.port.postMessage(id,[port2])
    } catch { unavailable.abort() }
  })
}

export const { waitForJob, waitForJobs } = createJobPoller(readJob)
