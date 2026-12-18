const mediaTypes = new Set(['STORYBOARD_FIRST_FRAME','MEDIA_AUDIO','MEDIA_REGION','SCENE_IMAGE','CHARACTER_IMAGE','PROP_IMAGE'])
const active = new WeakMap()

function createJobs(store,isClosing,notify) {
  const controllers = new Map()
  active.set(store,controllers)
  return (episodeId,type,action,payload)=>{
    const initial = store.put('job', {episode_id:episodeId,job_type:type,status:'PENDING',
      progress:0,message:'等待处理',payload_json:payload},episodeId || null)
    const controller = new AbortController()
    controllers.set(initial.id,controller)
    const update = fields=>{
      const current = !isClosing() && store.get(initial.id,'job')
      if (current && current.status !== 'CANCELLED') return store.put('job',{...current,...fields},episodeId || null)
    }
    setImmediate(async()=>{
      try {
        if (!update({status:'RUNNING',message:'正在处理'})) return
        const result = await action(initial,update,controller.signal)
        if (update({status:'DONE',progress:100,message:'处理完成',result_json:result})) notify(initial.id,'DONE')
      } catch(error) {
        const failed = update({status:'FAILED',error_message:error.message,message:error.message,
          ...(error.providerError ? {provider_error:error.providerError} : {})})
        if (failed) notify(initial.id,'FAILED',error.message)
      } finally { controllers.delete(initial.id) }
    })
    return initial
  }
}

// Stop the local consumer. Never claim provider cancellation for a running image request.
function cancelMedia({store,domain,failure},episodeId,id) {
  const job = domain.require(id,'job')
  if (job.episode_id !== episodeId || !mediaTypes.has(job.job_type)) throw failure('无法取消此素材任务',422)
  if (job.status==='CANCELLED') return job
  if (!['PENDING','RUNNING'].includes(job.status)) throw failure('任务已结束',409)
  const controller = active.get(store)?.get(id)
  if (!controller) throw failure('任务不在当前执行器，无法停止',409)
  const localOnly = job.status==='RUNNING' && job.job_type!=='MEDIA_REGION'
  const message = localOnly ? '已停止接收结果，后台处理可能继续' : '已取消本地任务'
  const saved = store.put('job',{...job,status:'CANCELLED',message,local_only:localOnly},episodeId)
  controller.abort()
  return saved
}
function cancelVoice(store,task) {
  const stopped = store.put('job',{...task,status:'CANCELLED',message:'已取消'},task.payload_json.workId)
  active.get(store)?.get(task.id)?.abort()
  return stopped
}

module.exports = {createJobs,cancelMedia,cancelVoice}
