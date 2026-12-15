// @ts-check
import { jobPath, shareJobReads } from './jobPolling.js'

// Same-origin desktop GETs only. One short-lived reply port per observer,
// so closing a window never cancels a read another window is still awaiting.
const read = shareJobReads(async id => {
  const response = await fetch(jobPath(id))
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.detail || '读取任务失败'), {status:response.status})
  return result
})

self.addEventListener('connect', event => {
  const [client] = /** @type {MessageEvent} */ (event).ports
  client.onmessage = async ({data:id, ports:[reply]}) => {
    try { reply.postMessage({job:await read(id)}) }
    catch (error) { reply.postMessage({error:error.message,status:error.status}) }
    finally { reply.close() }
  }
})
