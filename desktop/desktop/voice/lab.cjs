// A voice owns reusable materials and independent training runs. The approved
// version is a pointer: changing it never overwrites a recording or checkpoint.
const {randomUUID} = require('node:crypto')
const remote = require('./remote.cjs')
const resident = require('./resident.cjs')
const ssh = require('./training-ssh.cjs')
const {referenceAudio,waveHeader} = require('./render.cjs')
const dataset = require('./samples.cjs')
const base = {id:'base',label:'原版克隆'}
const historical = [
  {id:'xy44',label:'小Y · 44 步',digest:'f86b7d65f32b8c7191c21eb0cf275d259ee5acfd66e414fc811f0d206c7b1a03'},
  {id:'xy88',label:'小Y · 88 步',digest:'2849a953274ee58fae9204c26ae740ea6dee93cf07224b522a788f0fce4b2d80'},
]
const active = task=>!['done','cancelled','failed'].includes(task.state)
const onMachine = (task,config)=>task.voiceHost===config.voiceHost && task.voiceModel===config.voiceModel
const hasHistory = (id,config)=>id==='xiaoy' && config.voiceHost==='xjs4080'
const choiceId = (id,config)=>'voice-choice-'+id+'-'+config.voiceHost+'-'+config.voiceModel

function versions(store,id,config) {
  const result = [base]
  if (hasHistory(id,config)) result.push(...historical)
  for (const t of store.list('voice-training',id)) {
    if (t.state==='done' && onMachine(t,config)) {
      result.push({id:t.id,label:t.label,digest:t.digest,steps:t.steps,created_at:t.created_at})
    }
  }
  return result
}

function synthesisConfig(store,settings) {
  const config = remote.connection(settings)
  /** @type {Record<string,{id:string,label:string,digest?:string}>} */
  const adapters = {}
  for (const row of store.list('voice-choice')) {
    if (!onMachine(row,config) || row.version==='base') continue
    const selected = versions(store,row.speakerId,config).find(v=>v.id===row.version)
    if (selected) adapters[row.speakerId] = selected
  }
  return {...config,adapters}
}

function createLab(deps) {
  const {store,settings,domain,directory,mediaController,failure} = deps
  const signal = mediaController.signal
  const observers = new Map()
  const controls = ['cancel','pause','resume']
  const save = task=>store.put('voice-training',task,task.speakerId)

  // On startup reconnect to the original host, even when the user changed settings.
  function observe(task) {
    if (observers.has(task.id) || signal.aborted) return
    const stop = ssh.track(task)
    let timer
    const close = ()=>{
      clearTimeout(timer)
      stop()
      observers.delete(task.id)
      signal.removeEventListener('abort',close)
    }
    signal.addEventListener('abort',close,{once:true})
    observers.set(task.id,close)
    async function poll() {
      if (signal.aborted) return
      let next
      try {
        const result = await ssh.state(task)
        const {state,step,total,digest,error} = result
        next = {...task,state,step:step??task.step,total:total??task.total,error,offline:false}
        if (state==='done') {
          if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('训练权重校验失败')
          await ssh.download(task,digest,directory)
          next.digest = digest
        } else if (state==='waiting' && resident.status(task).state==='loaded') {
          resident.unload(task)
        } else if (state==='submitting' && Date.now()-Date.parse(task.created_at)>120000) {
          next.state = 'failed'
          next.error = '远程机器未接收任务，请检查登录状态与训练环境'
        }
      } catch {
        next = {...task,offline:true}
      }
      if (signal.aborted) return
      if (JSON.stringify(task)!==JSON.stringify(next)) task = save(next)
      if (!active(task)) return close()
      timer = setTimeout(poll,task.offline?12000:3500)
      timer.unref()
    }
    void poll()
  }
  for (const task of store.list('voice-training').filter(active)) observe(task)

  function detail(id,config) {
    const runs = store.list('voice-training',id)
    const task = runs.find(active) || runs.at(-1)
    const {samples,...summary} = task||{}
    return {...config,versions:versions(store,id,config),
      selected:store.get(choiceId(id,config),'voice-choice')?.version || 'base',
      history:hasHistory(id,config),task:task?summary:null,materials:dataset.list(store,id)}
  }

  // Recover a completed run from the selected host using its original ID and digest.
  // Only metadata from the worker is imported. Adoption is a separate operation.
  async function recover(id,config,{taskId,digest}) {
    if (typeof taskId!=='string' || !/^[a-f0-9-]{36}$/.test(taskId) ||
        typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest)) throw failure('训练凭据无效',422)
    if (store.get(taskId)) throw failure('该训练记录已存在',409)
    const task = {id:taskId,speakerId:id,...config}
    const result = await ssh.state(task).catch(()=>{ throw failure('无法读取训练记录',502) })
    if (result.state!=='done' || result.digest!==digest || !Number.isInteger(result.total)
        || result.total!==result.step) throw failure('训练结果未通过校验',422)
    await ssh.download(task,digest,directory)
    if (id!=='xiaoy') domain.require(id,'voice-speaker')
    if (store.get(taskId)) throw failure('该训练记录已存在',409)
    const number = store.list('voice-training',id).length+1
    save({...task,state:'done',step:result.step,steps:result.total,total:result.total,digest,
      label:'V'+number+' · '+result.total+' 步',recovered:true})
  }

  async function start(id,config,data) {
    if (data.history===true && !hasHistory(id,config)) throw failure('当前机器没有小Y训练素材',422)
    const history = data.history===true
    const samples = history ? [] : await dataset.trainingInput(store,directory,id)
    const steps = data.steps ?? (history ? 88 : Math.max(20,Math.min(300,samples.length)))
    if (!Number.isInteger(steps) || steps<5 || steps>1000) throw failure('训练步数为 5 至 1000',422)
    if (store.list('voice-training').some(t=>active(t) && (t.speakerId===id || onMachine(t,config)))) {
      throw failure('已有训练任务，请等待完成',409)
    }
    if (resident.status(config).state==='video') throw failure('请等待视频任务完成',409)
    if (id!=='xiaoy') domain.require(id,'voice-speaker')
    const number = store.list('voice-training',id).length+1
    const task = save({id:randomUUID(),speakerId:id,...config,label:'V'+number+' · '+steps+' 步',
      state:'submitting',history,steps,total:steps,step:0,
      samples:samples.map(({audio,...row})=>row),count:history?88:samples.length-1})
    const untrack = ssh.track(task)
    try {
      resident.unload(config)
      await ssh.submit(task,{history,samples,steps})
    } catch (error) {
      if (error.notSubmitted && !signal.aborted) {
        task.state = 'failed'
        save({...task,error:'提交失败，请检查 SSH 连接和远程训练环境'})
        return
      }
      // The scheduler might have accepted the task just before SSH disconnected.
      // Resolve that uncertainty by checking the same ID instead of resubmitting.
    } finally {
      untrack()
      if (!signal.aborted && active(task)) observe(task)
    }
  }

  return async function lab(method,id,action,data,response) {
    const config = remote.connection(settings())
    if (id!=='xiaoy') domain.require(id,'voice-speaker')
    if (method==='GET' && !action) return detail(id,config)
    if (method!=='POST') throw failure('不支持此训练操作',405)
    if (action==='import' || action==='importMusic') await dataset.prepare(deps,id,data,response,action==='importMusic')
    else if (action==='materials') await dataset.review(deps,id,data)
    else if (action==='start') await start(id,config,data)
    else if (action==='recover') await recover(id,config,data)
    else if (controls.includes(action)) {
      const task = domain.require(data.taskId,'voice-training')
      if (task.speakerId!==id || !active(task)) throw failure('训练已结束',409)
      await ssh.state(task,action).catch(()=>{throw failure('无法连接训练机器',502)})
    } else {
      const version = versions(store,id,config).find(v=>v.id===data.version)
      if (!version) throw failure('声线版本不可用',404)
      if (action==='use') {
        store.put('voice-choice',{id:choiceId(id,config),speakerId:id,...config,version:version.id},id)
      } else if (action==='preview') {
        const text = typeof data.text==='string' && data.text.trim()
        if (!text || text.length>120 || !['calm','soft'].includes(data.style)) throw failure('请填写 1 至 120 字的台词',422)
        const stop = new AbortController()
        response?.once('close',()=>stop.abort())
        const reference = await referenceAudio(store,directory,id)
        let wav
        const batch = {adapter:version.id==='base'?null:version,reference,style:data.style,direction:'',speed:1,texts:[text],seeds:[null]}
        await remote.run(config,batch,AbortSignal.any([signal,stop.signal]),()=>{},async (_,pcm)=>{
          wav = Buffer.concat([waveHeader(pcm.length),pcm,Buffer.alloc(pcm.length%2)]).toString('base64')
        })
        return {wav}
      } else throw failure('不支持此版本操作',405)
    }
    return detail(id,config)
  }
}
module.exports={createLab,synthesisConfig}
