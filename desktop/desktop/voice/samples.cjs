const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const {randomUUID,createHash} = require('node:crypto')
const exec = require('node:util').promisify(require('node:child_process').execFile)
const {referenceAudio} = require('./render.cjs')
const remote = require('./remote.cjs')
const kind = 'voice-material'
const invalid = message=>Object.assign(Error(message),{status:422})
const hash = bytes=>createHash('sha256').update(bytes).digest('hex')
const folder = path.join(os.homedir(),'.local','share','FrameMark','speech')
const list = (store,id)=>store.list(kind,id).sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.index-b.index)
const safeWave = name=>/^[a-f0-9-]{36}\.wav$/.test(name)

async function prepare(deps,id,data,response,music) {
  const {ffmpeg,store,directory,settings,saveMedia,domain,mediaController} = deps
  if (!data.file || !Buffer.isBuffer(data.bytes)) throw invalid('请选择音频或视频')
  const stop = new AbortController()
  response?.once('close',()=>stop.abort())
  const signal = AbortSignal.any([mediaController.signal,stop.signal])
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'fm-speech-'))
  const staged = []
  try {
    const ref = await referenceAudio(store,directory,id) || await require('./training-ssh.cjs').builtinSample(remote.connection(settings()),signal)
    await fs.writeFile(path.join(cwd,'reference.wav'),ref,'base64')
    await fs.writeFile(path.join(cwd,'input'),data.bytes)
    await exec(ffmpeg,['-nostdin','-v','error','-protocol_whitelist','file,pipe','-i','input',
      '-t','1801','-vn','-af',music?'highpass=f=65':'highpass=f=65,afftdn=nf=-32',
      '-ar','16000','-ac','1','-c:a','pcm_s16le','source.wav'],{cwd,signal,timeout:120000})
      .catch(()=>{throw invalid('未读到音频，请检查文件')})
    const size = (await fs.stat(path.join(cwd,'source.wav'))).size
    if (size>1800*32000+1024) throw invalid('每个文件限 30 分钟')
    if (size<32000) throw invalid('录音不足 1 秒')
    await fs.copyFile(path.join(__dirname,'prepare.py'),path.join(cwd,'prepare.py'))
    const python = path.join(folder,'venv','bin','python')
    const env = {...process.env,PATH:'/opt/homebrew/bin:/usr/local/bin:'+process.env.PATH}
    await exec(python,['-B','prepare.py',folder,music?'music':'speech'],{cwd,env,signal,timeout:3600000,maxBuffer:8388608})
      .catch(e=>{throw invalid(e.code==='ENOENT'?'请先安装本机语音处理环境':'人声分析失败，请检查录音和本机语音模型')})
    const clips = JSON.parse(await fs.readFile(path.join(cwd,'clips.json'),'utf8'))
    if (!clips.length) throw invalid('未检测到清晰的单人语音')
    const batch = randomUUID()
    const previous = list(store,id)
    const known = new Set(previous.map(row=>row.digest))
    const matched = previous.some(row=>row.enabled)
    for (const [index,clip] of clips.entries()) {
      signal.throwIfAborted()
      const wav = await fs.readFile(path.join(cwd,index+'.wav'))
      const digest = hash(wav)
      if (known.has(digest)) continue
      known.add(digest)
      const media = await saveMedia(wav,'.wav','audio/wav')
      staged.push({...clip,index,batch,filename:data.file.name.slice(0,120),speakerId:id,
        enabled:matched && clip.match>=0.55 && Boolean(clip.text),mediaId:media.id,url:media.url,digest})
    }
    signal.throwIfAborted()
    if (!staged.length) throw invalid('素材已存在')
    if (id!=='xiaoy') domain.require(id,'voice-speaker')
    store.transaction(()=>{for (const row of staged) store.put(kind,row,id)})
  } catch (error) {
    await discard(deps,staged)
    throw error
  } finally {
    await fs.rm(cwd,{recursive:true,force:true})
  }
}

async function discard({store,directory},rows) {
  const media = rows.map(row=>store.get(row.mediaId,'media')).filter(item=>item && safeWave(item.name))
  store.transaction(()=>{
    for (const item of media) store.delete(item.id)
    for (const row of rows) if (row.id) store.delete(row.id)
  })
  await Promise.all(media.map(item=>fs.rm(path.join(directory,'media',item.name),{force:true})))
}

async function review(deps,id,data) {
  const {store} = deps
  const lookup = new Map(list(store,id).map(row=>[row.id,row]))
  if (!Array.isArray(data.rows)) throw invalid('素材列表无效')
  const removed = []
  store.transaction(()=>{
    for (const edit of data.rows) {
      const row = lookup.get(edit.id)
      if (!row) throw invalid('素材已变更，请重新打开')
      if (edit.remove===true) removed.push(row)
      else {
        if (typeof edit.text!=='string' || edit.text.length>200 || typeof edit.enabled!=='boolean') throw invalid('每段限 200 字')
        store.put(kind,{...row,text:edit.text.trim(),enabled:edit.enabled},id)
      }
    }
  })
  if (removed.length) await discard(deps,removed)
}

async function trainingInput(store,directory,id) {
  const rows = list(store,id).filter(row=>row.enabled)
  if (new Set(rows.map(row=>row.digest)).size<3) throw invalid('请至少选中 3 段不同录音')
  if (rows.reduce((n,row)=>n+row.duration,0)>3600) throw invalid('单次训练限 60 分钟')
  const samples = []
  for (const {mediaId,duration,digest,text} of rows) {
    const media = store.get(mediaId,'media')
    if (!text.trim()) throw invalid('请补齐选中片段的台词')
    if (!media || !safeWave(media.name)) throw invalid('素材文件不可用')
    const bytes = await fs.readFile(path.join(directory,'media',media.name))
    if (hash(bytes)!==digest) throw invalid('素材校验失败，请重新导入')
    samples.push({mediaId,duration,digest,text,audio:bytes.toString('base64')})
  }
  return samples
}
module.exports = {list,prepare,review,trainingInput}
