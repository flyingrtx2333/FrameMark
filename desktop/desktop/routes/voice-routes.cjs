// @ts-check
/** @import * as T from '../services/types' */
const fs = require('node:fs/promises')
const path = require('node:path')
const remote = require('../voice/remote.cjs')
const {render,splitScript,cacheDirectory} = require('../voice/render.cjs')
const {paragraphs} = require('../../shared/contracts/voice.mjs')
const {blocks,resolveClips,savedClips,produce} = require('../voice/paragraphs.cjs')
const {editQueue,consume} = require('../voice/queue.cjs')
const {cancelVoice} = require('../local-jobs.cjs')

/** @param {T.Input} input */
function draftFields(input) {
  const { title = '', script = '', direction = '', speed = 1, pause = 0.65, style = 'calm' } = input
  const invalid = (/** @type {string} */ message) => Object.assign(new Error(message),{status:422})
  if (typeof title !== 'string' || title.length > 80) throw invalid('标题最多 80 字')
  if (typeof script !== 'string' || script.length > 50000) throw invalid('剧本最多 50000 字')
  if (typeof direction !== 'string' || direction.length > 120) throw invalid('语气最多 120 字')
  if (!['calm','soft'].includes(style)) throw invalid('请选择小Y声线')
  if (!Number.isFinite(speed) || speed < 0.75 || speed > 1.2 ||
      !Number.isFinite(pause) || pause < 0 || pause > 2) throw invalid('语速或停顿超出范围')
  const lines = paragraphs(script)
  const blockIds = input.blockIds ?? lines.map((_,index)=>'line-'+index)
  if (!Array.isArray(blockIds) || blockIds.length!==lines.length || new Set(blockIds).size!==lines.length ||
      blockIds.some(id=>typeof id!=='string' || !/^(?:line-\d+|[a-f0-9-]{36})$/.test(id))) throw invalid('段落编号无效')
  return {title,script,direction,speed,pause,style,blockIds}
}

/** @param {T.VoiceRoutesDeps} deps */
function createVoiceRoutes({store,domain,directory,settings,failure,job,mediaController}) {
  mediaController.signal.addEventListener('abort',require('../voice/resident.cjs').close,{once:true})
  /** @param {T.Doc} work */
  function lastJob(work) {
    const task = store.get(work.jobId,'job')
    return task?.job_type === 'VOICE_GENERATE' && task.payload_json?.workId === work.id ? task : null
  }
  /** @param {T.Doc} work */
  function summary(work) {
    const task = lastJob(work)
    const status = task?.status !== 'DONE' ? task?.status : task.payload_json.revision !== work.revision
      ? 'DRAFT' : task.result_json.preview ? 'PREVIEW' : 'DONE'
    return {id:work.id,title:work.title,updated_at:work.updated_at,status,jobId:task?.id}
  }
  /** @param {string} method @param {string[]} parts @param {T.Input} data */
  return async function voiceRoute(method,parts,data) {
    const [,,,id,action] = parts
    if (id === 'probe' && method === 'POST') return remote.probe(data)
    if (!id && method === 'GET') return {items:store.list('voice-work').map(summary)}
    if (!id && method === 'POST') return store.put('voice-work',{...draftFields(data),revision:1})
    const work = domain.require(id,'voice-work')
    const task = lastJob(work)
    const busy = ['PENDING','RUNNING'].includes(task?.status)
    if (!action && method === 'GET') {
      const versions = store.list('voice-version',id).reverse().map(({script,...version})=>version)
      return {work,task,versions}
    }
    if (method === 'POST' && action === 'cancel') {
      if (!busy || data.jobId !== task.id) throw failure('音声任务已结束',409)
      return cancelVoice(store,task)
    }
    if (data.revision !== work.revision) throw failure('剧本已更新，请重新打开',409)
    if (!action && method === 'PUT') {
      return store.put('voice-work',{...work,...draftFields(data),revision:work.revision+1})
    }
    if (method==='POST' && action==='clips') {
      const config = remote.connection(settings())
      const rows = blocks(work,config)
      const clips = busy ? savedClips(store,rows) : await resolveClips({
        store,directory,workId:id,draft:work,config,signal:mediaController.signal,
      },rows)
      return {clips}
    }
    if (method==='POST' && action==='dequeue') {
      if (!busy || !task.queue || task.id!==data.jobId) throw failure('音声队列已结束',409)
      return editQueue(store,task,{block:data.block},true,failure)
    }
    const append = method==='POST' && action==='generate' && data.preview==='paragraph' && task?.queue
    if (busy && !append) throw failure('音声正在生成',409)
    if (!action && method === 'DELETE') {
      store.transaction(()=>{
        for (const row of store.list('voice-clip',id)) store.delete(row.id)
        for (const row of store.list('voice-version',id)) store.delete(row.id)
        for (const row of store.list('job',id)) if (row.job_type === 'VOICE_GENERATE') store.delete(row.id)
        store.delete(id)
      })
      await fs.rm(cacheDirectory(directory,id),{recursive:true,force:true}).catch(()=>{})
      return {id}
    }
    if (method !== 'POST' || action !== 'generate') throw failure('不支持此音声操作',405)
    const config = remote.connection(settings())
    const draft = draftFields(work)
    const preview = data.preview ?? ''
    const single = preview==='paragraph'
    const rows = blocks(work,config,single ? data.block ?? '' : null)
    if (single && !rows.length) throw failure('请选择可朗读的段落',422)
    const entry = {block:data.block,redo:data.redo===true,clipId:rows[0]?.id}
    if (busy) {
      const source = task.payload_json
      if (source.voiceHost!==config.voiceHost || source.voiceModel!==config.voiceModel) {
        throw failure('音声接口已切换，请等待当前队列完成',409)
      }
      return editQueue(store,task,entry,false,failure)
    }
    if (preview === 'selection') {
      const {start,end} = data
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > draft.script.length || start >= end) {
        throw failure('请先选中一段台词',422)
      }
      draft.script = draft.script.slice(start,end)
    } else if (preview === 'sample') {
      draft.script = '雨已经小了。你把书放在床头，留一盏灯就好。'
    } else if (preview !== '' && !single) throw failure('无效的试听方式',422)
    const cues = single ? rows[0].parts : splitScript(draft.script)
    if (!cues.length) throw failure('请填写可朗读的台词',422)
    const started = job(id,'VOICE_GENERATE',async (current,update,localSignal)=>{
      const signal = AbortSignal.any([localSignal,mediaController.signal])
      update({message:'正在准备音声'})
      const context = {store,directory,workId:id,config,draft,signal,update}
      if (single) return consume(context,current.id)
      const output = !preview ? await produce(context,rows,false) : await render({...context,parts:cues})
      if (signal.aborted) {
        await fs.rm(path.join(directory,'media',output.name),{force:true})
        signal.throwIfAborted()
      }
      return store.transaction(()=>{
        const media = store.put('media',{name:output.name,url:output.url,size:output.size,mime_type:'audio/wav'})
        const result = {...output,mediaId:media.id,preview,jobId:current.id}
        if (!preview) store.put('voice-version',{...result,...draft,...config,revision:work.revision},id)
        return result
      })
    },{workId:id,revision:work.revision,preview,start:data.start,end:data.end,block:single?data.block:undefined,redo:single && data.redo===true,...config})
    store.put('voice-work',{...work,jobId:started.id})
    if (!single) return started
    return store.put('job',{...started,queue:[entry],completed:0,total:1,activeBlock:entry.block},id)
  }
}
module.exports = {createVoiceRoutes}
