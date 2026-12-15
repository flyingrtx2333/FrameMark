// A joint report can touch millions of weights. Keep parsing off the HTTP
// event loop, and never write back to shared library records.
const {Worker, isMainThread, parentPort, workerData} = require('node:worker_threads')
const {readFile} = require('node:fs/promises')
const {parseAsset} = require('./glb.cjs')

async function analyze(file) {
  const {rig} = await import('./bake.mjs')
  const {inspectRig} = await import('./rig-report.mjs')
  const data=parseAsset(await readFile(file))
  return inspectRig(await rig(data),data[0])
}
if (!isMainThread && workerData?.inspectStageRig) {
  analyze(workerData.inspectStageRig).then(report=>parentPort.postMessage(report))
    .catch(error=>parentPort.postMessage({error:error.message}))
}

const pending = new Map()
function inspectRig(file) {
  if (!pending.has(file)) {
    const task=new Promise((resolve,reject)=>{
      const worker=new Worker(__filename,{workerData:{inspectStageRig:file},resourceLimits:{maxOldGenerationSizeMb:768}})
      const timeout=setTimeout(()=>void worker.terminate(),30000)
      worker.once('message',row=>row.error ? reject(Error(row.error)) : resolve(row))
      worker.once('error',reject)
      worker.once('exit',()=>{clearTimeout(timeout);reject(Error('角色物理检查中断'))})
    }).finally(()=>pending.delete(file))
    pending.set(file,task)
  }
  return pending.get(file)
}
module.exports={inspectRig}
