// Serialize local encoders. An export takes the next slot after the current operation.
function mediaScheduler() {
  const queue = []
  const priority = ['export', 'proxy', 'thumbnail']
  let active, closed = false
  function pump() {
    if (active || closed || !queue.length) return
    active = queue.shift()
    const {run,resolve,reject,signal,cancel} = active
    signal?.removeEventListener('abort',cancel)
    Promise.resolve().then(run).then(resolve,reject).finally(() => {
      active = null
      pump()
    })
  }
  function schedule(kind,run,signal) {
    return new Promise((resolve,reject) => {
      if (closed) return reject(Error('帧章正在退出'))
      signal?.throwIfAborted()
      const cancel = () => {
        queue.splice(queue.indexOf(item),1)
        reject(signal.reason)
      }
      const item = {kind,run,resolve,reject,signal,cancel}
      signal?.addEventListener('abort',cancel,{once:true})
      queue.push(item)
      queue.sort((a,b) => priority.indexOf(a.kind)-priority.indexOf(b.kind))
      pump()
    })
  }
  return {
    schedule,
    status: () => ({active:active?.kind || null, waiting:queue.length}),
    close() {
      closed = true
      for (const item of queue.splice(0)) {
        item.signal?.removeEventListener('abort',item.cancel)
        item.reject(Error('帧章正在退出'))
      }
    },
  }
}
module.exports = {mediaScheduler}
