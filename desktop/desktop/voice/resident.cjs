// One SSH worker per GPU host. A video reservation wins over both running
// speech and new arrivals until the last overlapping video task finishes.
const idleMs = 10 * 60 * 1000
const videoPriority = new Error('视频任务优先')
const hosts = new Map()

function laneFor(host) {
  const key = host.toLowerCase()
  if (!hosts.has(key)) hosts.set(key,{tail:Promise.resolve(),videos:0})
  return hosts.get(key)
}

async function release(lane,reason) {
  const worker = lane.worker
  if (!worker) return
  if (!worker.closing) {
    clearTimeout(worker.timer)
    worker.controller.abort(reason)
    worker.closing = worker.stream.return().catch(()=>{}).finally(()=>{
      if (lane.worker===worker) lane.worker = null
    })
  }
  await worker.closing
}

async function withVideo(host,action) {
  const lane = laneFor(host)
  // Serialize a new reservation with teardown of the previous video lease.
  if (lane.video && !lane.videos) await lane.video.promise
  if (!lane.videos++) {
    lane.video = Promise.withResolvers()
    lane.reservation = require('./training-ssh.cjs').reserveVideo(host)
  }
  try {
    await Promise.all([lane.reservation,release(lane,videoPriority)])
    return await action()
  } finally {
    if (!--lane.videos) {
      const cleanup = await lane.reservation.catch(()=>null)
      await cleanup?.()
      lane.video.resolve()
      lane.video = null
    }
  }
}

async function until(promise,signal) {
  signal.throwIfAborted()
  const stop = Promise.withResolvers()
  const cancel = ()=>stop.reject(signal.reason)
  signal.addEventListener('abort',cancel,{once:true})
  try { return await Promise.race([promise,stop.promise]) }
  finally { signal.removeEventListener('abort',cancel) }
}

async function synthesize(lane,model,signal,batch,report,receive,connect) {
  let offset = 0
  while (batch.preload || offset<batch.texts.length) {
    signal.throwIfAborted()
    if (lane.video) {
      report('video',offset)
      await until(lane.video.promise,signal)
      continue
    }
    if (lane.worker && (lane.worker.closing || lane.worker.model!==model)) {
      await release(lane)
      continue
    }
    const start = offset
    const request = {
      batch:{...batch,texts:batch.texts.slice(start),seeds:batch.seeds.slice(start)},
      report:(stage,i)=>{
        // The SSH probe reports "ready" before the model has loaded.
        worker.state = stage==='ready' ? 'connecting' : stage
        report(stage,start+i)
      },
      receive:async (i,pcm)=>{
        await receive(start+i,pcm)
        offset++
      },
    }
    const warm = Boolean(lane.worker)
    if (!warm) {
      const controller = new AbortController()
      const session = {model,controller,state:'connecting'}
      session.stream = connect(controller.signal,request,()=>{
        if (lane.worker===session && session.timer) void release(lane)
      })
      lane.worker = session
    }
    const worker = lane.worker
    clearTimeout(worker.timer)
    worker.timer = null
    const cancel = ()=>worker.controller.abort(signal.reason)
    signal.addEventListener('abort',cancel,{once:true})
    try {
      const step = await worker.stream.next(request)
      if (step.done || offset!==batch.texts.length) throw Error('音声工作进程意外结束')
      worker.state = 'loaded'
      worker.expiresAt = Date.now()+idleMs
      worker.timer = setTimeout(()=>release(lane),idleMs)
      worker.timer.unref()
      return
    } catch (error) {
      await release(lane)
      signal.throwIfAborted()
      if (worker.controller.signal.reason===videoPriority) continue
      // Reconnect once if the SSH connection disappeared between requests.
      if (warm && error.disconnected && offset===start) continue
      throw error
    } finally {
      signal.removeEventListener('abort',cancel)
    }
  }
}

function run(config,signal,batch,report,receive,connect) {
  const lane = laneFor(config.voiceHost)
  lane.error = null
  if (lane.busy) report('waiting',0)
  lane.busy = true
  const work = lane.tail.then(()=>synthesize(lane,config.voiceModel,signal,batch,report,receive,connect))
  const tail = lane.tail = work.catch(()=>{}).then(()=>{
    if (lane.tail===tail) lane.busy = false
  })
  return until(work,signal)
}

function status(config) {
  const lane = laneFor(config.voiceHost)
  const worker = lane.worker?.model===config.voiceModel ? lane.worker : null
  let state = worker?.state || (lane.busy ? 'connecting' : 'unloaded')
  if (state==='unloaded' && lane.error) state = 'failed'
  if (worker?.controller.signal.aborted) state = 'releasing'
  if (lane.video) state = 'video'
  return {...config,state,preloading:Boolean(lane.preload),error:state==='failed'?lane.error:undefined,
    idleSeconds:state==='loaded'?Math.max(0,Math.ceil((worker.expiresAt-Date.now())/1000)):undefined}
}

function preload(config,shutdown,connect) {
  const lane = laneFor(config.voiceHost)
  if (lane.busy || lane.preload || lane.video || lane.worker) return status(config)
  const cancel = lane.preload = new AbortController()
  const signal = AbortSignal.any([shutdown,cancel.signal])
  const batch = {preload:true,texts:[],seeds:[]}
  run(config,signal,batch,()=>{},()=>{},connect).catch(error=>{
    if (!signal.aborted) lane.error = error.message
  }).finally(()=>{ lane.preload = null })
  return status(config)
}

function unload(config) {
  const lane = laneFor(config.voiceHost)
  if (lane.preload) lane.preload.abort()
  else if (!lane.busy && lane.worker?.model===config.voiceModel) void release(lane)
  return status(config)
}

const close = () => Promise.all([...hosts.values()].map(lane=>release(lane)))
module.exports = {run,withVideo,close,status,preload,unload}
