// @ts-check
/** @import * as T from '../services/types' */
const fs = require('node:fs/promises')
const path = require('node:path')
const remote = require('../voice/remote.cjs')
const {render,splitScript,cacheDirectory} = require('../voice/render.cjs')
const {paragraphs} = require('../../shared/contracts/voice.mjs')
const {blocks,resolveClips,savedClips,produce,selectTake} = require('../voice/paragraphs.cjs')
const {editQueue,consume} = require('../voice/queue.cjs')
const {createLab,synthesisConfig} = require('../voice/lab.cjs')
const {speakerRoutes,voiceFields} = require('../voice/speakers.cjs')
const {cancelVoice} = require('../local-jobs.cjs')

/** @param {T.Input} input @param {T.VoiceRoutesDeps['store']} store */
function draftFields(input,store) {
  const { title = '', script = '', direction = '', speed = 1, pause = 0.65, style = 'calm' } = input
  const invalid = (/** @type {string} */ message) => Object.assign(new Error(message),{status:422})
  if (typeof title !== 'string' || title.length > 80) throw invalid('标题最多 80 字')
  if (typeof script !== 'string' || script.length > 50000) throw invalid('剧本最多 50000 字')
  if (typeof direction !== 'string' || direction.length > 120) throw invalid('语气最多 120 字')
  if (!['calm','soft'].includes(style)) throw invalid('请选择语气')
  if (!Number.isFinite(speed) || speed < 0.75 || speed > 1.2 ||
      !Number.isFinite(pause) || pause < 0 || pause > 2) throw invalid('语速或停顿超出范围')
  const lines = paragraphs(script)
  const blockIds = input.blockIds ?? lines.map((_,index)=>'line-'+index)
  if (!Array.isArray(blockIds) || blockIds.length!==lines.length || new Set(blockIds).size!==lines.length ||
      blockIds.some(id=>typeof id!=='string' || !/^(?:line-\d+|[a-f0-9-]{36})$/.test(id))) throw invalid('段落编号无效')
  return {title,script,direction,speed,pause,style,blockIds,...voiceFields(input,blockIds,store)}
}

/** @param {T.VoiceRoutesDeps} deps */
function createVoiceRoutes(deps) {
  const {store,domain,directory,settings,failure,job,mediaController} = deps
  const speakers = speakerRoutes(deps)
  const lab = createLab(deps)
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
  /** @param {string} method @param {string[]} parts @param {T.Input} data @param {import("node:http").ServerResponse} [response] */
  return async function voiceRoute(method,parts,data,response) {
    const [,,,id,action] = parts
    if (id==='lab') return lab(method,action,parts[5],data,response)
    if (id==='speakers') {
      const result = await speakers(method,action,data,response)
      if (!action && method==='GET' && store.list('voice-choice').length) {
        const {adapters} = synthesisConfig(store,settings())
        for (const item of result.items) item.version = adapters[item.id]?.label
      }
      return result
    }
    if (id==='model' && !action) {
      const config = settings()
      if (method==='GET') return remote.modelState(config,null,mediaController.signal)
      if (method!=='POST' || !['preload','unload'].includes(data.action)) throw failure('不支持的模型操作',405)
      const target = remote.connection(config)
      if (target.voiceHost!==data.voiceHost || target.voiceModel!==data.voiceModel) throw failure('音声接口已切换，请重试',409)
      return remote.modelState(config,data.action,mediaController.signal)
    }
    if (id === 'probe' && method === 'POST') return remote.probe(data)
    if (!id && method === 'GET') return {items:store.list('voice-work').map(summary)}
    if (!id && method === 'POST') return store.put('voice-work',{...draftFields(data,store),revision:1})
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
      return store.put('voice-work',{...work,...draftFields(data,store),revision:work.revision+1})
    }
    if (method==='POST' && action==='clips') {
      const config = synthesisConfig(store,settings())
      const rows = blocks(work,config)
      const context = {store,directory,workId:id,draft:work,config,signal:mediaController.signal}
      return {clips:await (busy ? savedClips(context,rows) : resolveClips(context,rows))}
    }
    if (method==='POST' && action==='dequeue') {
      if (!busy || !task.queue || task.id!==data.jobId) throw failure('音声队列已结束',409)
      return editQueue(store,task,{block:data.block},true,failure)
    }
    const append = method==='POST' && action==='generate' && data.preview==='paragraph' && task?.queue
    if (busy && !append) throw failure('音声正在生成',409)
    if (method==='POST' && action==='take') {
      const config = synthesisConfig(store,settings())
      const [row] = blocks(work,config,data.block)
      if (!row || row.block!==data.block || !selectTake({store,workId:id,draft:work,config},row,data.clipId)) {
        throw failure('该段录音不可用',404)
      }
      return {id:data.clipId}
    }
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
    const config = synthesisConfig(store,settings())
    const draft = draftFields(work,store)
    const preview = data.preview ?? ''
    const single = preview==='paragraph'
    const rows = blocks(work,config,single ? data.block ?? '' : null)
    if (single && !rows.length) throw failure('请选择可朗读的段落',422)
    const entry = {block:data.block,adapters:config.adapters,redo:data.redo===true,clipId:rows[0]?.id}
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
      const index = paragraphs(draft.script.slice(0,start)).length-1
      draft.speakerId = draft.blockSpeakers[draft.blockIds[index]] || draft.speakerId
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
