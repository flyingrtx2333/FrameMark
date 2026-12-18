import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, mkdir, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import remote from '../desktop/voice/remote.cjs'
import {render,splitScript} from '../desktop/voice/render.cjs'

test('Voice scripts preserve spoken text and paragraph boundaries across long lines',()=>{
  const line = '夜'.repeat(91)+'。'+'星'.repeat(3110)
  const parts = splitScript('（远处传来脚步声）\n'+line+'\r\n\r\n[停顿]\n天亮了。')
  assert.equal(parts.map(p=>p.text).join(''),line+'天亮了。')
  assert.ok(parts.every(p=>p.text.length<=140))
  assert.equal(parts[0].text.length,92)
  assert.equal(parts.filter(p=>p.paragraph).length,2)
  assert.deepEqual(splitScript('（只写了动作）\n【过场】'),[])
  assert.throws(()=>remote.connection({voiceHost:'-oProxyCommand=invalid'}))
})

test('Voice resume retains completed pieces and can change pause without SSH',async t=>{
  const directory = await mkdtemp(path.join(tmpdir(),'voice-cache-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  await mkdir(path.join(directory,'media'))
  const options = {directory,workId:'work',draft:{style:'calm',speed:1,pause:0,direction:''},
    config:{voiceHost:'studio',voiceModel:'VoxCPM2'},parts:splitScript('你好。\n\n晚安。'),
    signal:new AbortController().signal,update(){}}
  const batches = []
  t.mock.method(remote,'run',async (_,batch,signal,report,receive)=>{
    batches.push(batch.texts)
    await receive(0,Buffer.alloc(3,batches.length))
    if (batches.length===1) throw Error('interrupted')
  })
  await assert.rejects(render(options),/interrupted/)
  const resumed = await render(options)
  assert.equal(resumed.reused,1)
  options.draft.pause = 0.5
  const result = await render(options)
  assert.deepEqual(batches,[['你好。','晚安。'],['晚安。']])
  const wav = await readFile(path.join(directory,'media',result.name))
  assert.equal(wav.readUInt32LE(40),72006)
  assert.equal(wav[44],1)
  assert.equal(wav.at(-1),2)
})

test('Paragraphs recover earlier audio, follow reordered text and survive editing another line', async t=>{
  const {Store} = await import('../desktop/store.cjs')
  const {blocks,resolveClips,produce} = await import('../desktop/voice/paragraphs.cjs')
  const {cacheDirectory,pieceKey} = await import('../desktop/voice/render.cjs')
  const {writeFile} = await import('node:fs/promises')
  const directory = await mkdtemp(path.join(tmpdir(),'voice-lines-'))
  const store = new Store(directory)
  t.after(async()=>{ store.close(); await rm(directory,{recursive:true,force:true}) })
  const draft = store.put('voice-work',{script:'你好啊\n\n今天天气怎么样',style:'calm',speed:1,direction:'',pause:0.5})
  const config = {voiceHost:'studio',voiceModel:'VoxCPM2'}
  const context = {store,directory,workId:draft.id,draft,config,signal:new AbortController().signal,update(){}}
  const cache = cacheDirectory(directory,draft.id)
  await mkdir(cache,{recursive:true})
  for (const row of blocks(draft,config)) {
    const key = pieceKey(config,draft,row.parts[0].text)
    await writeFile(path.join(cache,key+'.pcm'),Buffer.alloc(48,row.index+1))
  }
  const clips = await resolveClips(context,blocks(draft,config))
  assert.equal(Object.keys(clips).length,2)
  draft.script = '今天天气怎么样\n\n你好啊'
  draft.blockIds = ['line-1','line-0']
  const result = await produce(context,blocks(draft,config),false)
  const wav = await readFile(path.join(directory,'media',result.name))
  assert.equal(result.generated,0)
  assert.equal(wav[44],2)
  assert.equal(wav.at(-1),1)
  draft.script = '今天天气怎么样\n\n晚安'
  const changed = await resolveClips(context,blocks(draft,config))
  assert.deepEqual(Object.keys(changed),['line-1'])
  assert.equal(changed['line-1'].url,clips['line-1'].url)
})

test('Paragraph queue accepts clicks during synthesis, skips duplicates and removes only waiting rows',async t=>{
  const {Store} = await import('../desktop/store.cjs')
  const {createJobs} = await import('../desktop/local-jobs.cjs')
  const {createVoiceRoutes} = await import('../desktop/routes/voice-routes.cjs')
  const directory = await mkdtemp(path.join(tmpdir(),'voice-queue-'))
  const store = new Store(directory)
  t.after(async()=>{ store.close(); await rm(directory,{recursive:true,force:true}) })
  const done = Promise.withResolvers()
  const route = createVoiceRoutes({store,directory,domain:{require:(id,kind)=>store.get(id,kind)},
    settings:()=>({voiceHost:'studio'}),mediaController:new AbortController(),failure:message=>Error(message),
    job:createJobs(store,()=>false,(id,status)=>done.resolve(status))})
  const base = ['api','story','voice']
  const work = await route('POST',base,{script:'第一段。\n\n第二段。\n\n第三段。'})
  const submit = (n,redo=false)=>route('POST',[...base,work.id,'generate'],{preview:'paragraph',block:'line-'+n,revision:1,redo})
  const calls = []
  t.mock.method(remote,'run',async (_,batch,signal,report,receive)=>{
    calls.push(batch)
    if (calls.length===1) {
      const task = await submit(0,true)
      const remove = n=>route('POST',[...base,work.id,'dequeue'],{block:'line-'+n,jobId:task.id,revision:1})
      assert.equal((await submit(0)).total,2)
      assert.equal((await submit(1)).total,3)
      await assert.rejects(remove(2),/已不在等待队列/)
      assert.equal((await remove(1)).total,2)
    }
    await receive(0,Buffer.alloc(48,calls.length))
  })
  const job = await submit(2)
  assert.equal(await done.promise,'DONE')
  const task = store.get(job.id,'job')
  assert.equal(task.completed,2)
  assert.deepEqual(task.queue,[])
  assert.deepEqual(calls.map(c=>c.texts[0]),['第三段。','第一段。'])
  assert.ok(calls[1].seeds[0])
})

test('Voice residency spans jobs and expires ten minutes after the last response',async t=>{
  const pool = await import('../desktop/voice/resident.cjs').then(m=>m.default)
  t.mock.timers.enable({apis:['setTimeout']})
  t.after(()=>pool.close())
  let loads = 0, exits = 0
  async function* worker(signal,request) {
    loads++
    try {
      while (request) {
        await request.receive(0,Buffer.alloc(3))
        request = yield
      }
    } finally { exits++ }
  }
  const submit = ()=>pool.run({voiceHost:'studio'},new AbortController().signal,
    {texts:['你好'],seeds:[42]},()=>{},()=>{},worker)
  await submit()
  t.mock.timers.tick(599999)
  await submit()
  t.mock.timers.tick(599999)
  assert.equal(loads,1)
  assert.equal(exits,0)
  t.mock.timers.tick(1)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(exits,1)
})

test('Same-host video preempts speech and resumes only unfinished audio after video ends',async t=>{
  const pool = await import('../desktop/voice/resident.cjs').then(m=>m.default)
  t.after(()=>pool.close())
  const started = Promise.withResolvers()
  const events = []
  async function* worker(signal,request) {
    const {texts} = request.batch
    events.push(texts.join(''))
    await request.receive(0,texts[0])
    if (texts.length>1) {
      started.resolve()
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
      events.push('released')
      signal.throwIfAborted()
    }
    yield
  }
  const results = []
  const work = pool.run({voiceHost:'studio'},new AbortController().signal,
    {texts:['甲','乙'],seeds:[42,73]},()=>{},(i,v)=>results.push([i,v]),worker)
  await started.promise
  await pool.withVideo('other',async()=>events.push('other'))
  await pool.withVideo('studio',async()=>{
    events.push('video')
    await new Promise(resolve=>setImmediate(resolve))
    events.push('done')
  })
  await work
  assert.deepEqual(events,['甲乙','other','released','video','done','乙'])
  assert.deepEqual(results,[[0,'甲'],[1,'乙']])
})

test('Voice settings preserve verified legacy takes and a mix uses each chosen recording',async t=>{
  const {Store} = await import('../desktop/store.cjs')
  const {blocks,resolveClips,produce,selectTake} = await import('../desktop/voice/paragraphs.cjs')
  const directory = await mkdtemp(path.join(tmpdir(),'voice-takes-'))
  const store = new Store(directory)
  t.after(async()=>{store.close(); await rm(directory,{recursive:true,force:true})})
  const draft = store.put('voice-work',{script:'你好。\n\n晚安。',style:'calm',speed:1,direction:'',pause:0})
  const config = {voiceHost:'studio',voiceModel:'VoxCPM2'}
  const context = {store,directory,workId:draft.id,draft,config,signal:new AbortController().signal,update(){}}
  let calls = 0
  t.mock.method(remote,'run',async (_,batch,signal,report,receive)=>{
    for (let i=0;i<batch.texts.length;i++) await receive(i,Buffer.alloc(48,++calls))
  })
  const rows = ()=>blocks(draft,config)
  const record = i=>produce({...context,single:true},[rows()[i]],true)
  const first = await record(0)
  const {sourceId,selectedAt,style,speed,direction,voiceHost,voiceModel,...legacy} = first
  store.put('voice-clip',legacy,draft.id)
  Object.assign(draft,{style:'soft',speed:0.9,direction:'温柔'})
  const soft = await record(1)
  const clips = await resolveClips(context,rows())
  assert.equal(clips['line-0'].url,first.url)
  assert.equal(clips['line-0'].style,'calm')
  const alternate = await record(0)
  assert.equal((await resolveClips(context,rows()))['line-0'].url,alternate.url)
  assert.equal(selectTake(context,rows()[0],soft.id),false)
  assert.equal(selectTake(context,rows()[0],first.id),true)
  draft.direction = ''
  const mixed = await produce(context,rows(),false)
  const wav = await readFile(path.join(directory,'media',mixed.name))
  assert.equal(calls,3)
  assert.equal(wav[44],1)
  assert.equal(wav[92],2)
  draft.script = '换一句。\n\n晚安。'
  assert.deepEqual(Object.keys(await resolveClips(context,rows())),['line-1'])
})

test('Preload waits for model readiness, shares the first generation and clears a disconnected session',async t=>{
  const pool = await import('../desktop/voice/resident.cjs').then(m=>m.default)
  t.after(()=>pool.close())
  const config = {voiceHost:'warm-studio',voiceModel:'VoxCPM2'}
  const signal = new AbortController().signal
  const loaded = Promise.withResolvers()
  let loads = 0, disconnect
  async function* worker(lifetime,request,onClose) {
    loads++
    disconnect = onClose
    assert.deepEqual(request.batch.texts,[])
    request.report('ready',0)
    assert.equal(pool.status(config).state,'connecting')
    request.report('loading',0)
    await loaded.promise
    const speech = yield
    speech.report('rendering',0)
    await speech.receive(0,'sample')
    yield
  }
  pool.preload(config,signal,worker)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(pool.preload(config,signal,worker).state,'loading')
  const data = []
  const queued = pool.run(config,signal,{texts:['你好'],seeds:[42]},()=>{},(i,v)=>data.push(v),worker)
  loaded.resolve()
  await queued
  assert.equal(loads,1)
  assert.deepEqual(data,['sample'])
  assert.equal(pool.status(config).state,'loaded')
  disconnect()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(pool.status(config).state,'unloaded')
})
