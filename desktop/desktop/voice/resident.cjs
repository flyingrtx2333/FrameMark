// The site owns the model. Let an accepted request finish once, then give
// FrameMark video work priority before submitting another piece.
const hosts = new Map()

function laneFor(host) {
  const key = host.toLowerCase()
  if (!hosts.has(key)) hosts.set(key,{videos:0})
  return hosts.get(key)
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
    await Promise.all([lane.reservation,lane.speech?.promise])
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

async function withSpeech(host,signal,waiting,action) {
  const lane = laneFor(host)
  while (lane.video || lane.speech) {
    waiting(lane.video ? 'video' : 'waiting')
    await until((lane.video || lane.speech).promise,signal)
  }
  signal.throwIfAborted()
  lane.speech = Promise.withResolvers()
  try {
    return await action()
  } finally {
    lane.speech.resolve()
    lane.speech = null
  }
}

const hasVideo = host=>Boolean(laneFor(host).video)
module.exports = {withSpeech,withVideo,hasVideo}
