const fs = require('node:fs/promises')
const path = require('node:path')
const {randomInt,createHash} = require('node:crypto')
const {paragraphs,splitScript} = require('../../shared/contracts/voice.mjs')
const {pieceKey,render,cacheDirectory,writeWave,rate} = require('./render.cjs')

const identity = values=>'voice-clip-'+createHash('sha256').update(JSON.stringify(values)).digest('hex')
const clipId = (workId,block,signature)=>identity([workId,block,signature])

function takeFields(draft,config) {
  const {style,speed,direction} = draft
  const {voiceHost,voiceModel} = config
  return {style,speed,direction,voiceHost,voiceModel}
}

function forRow(draft,row) {
  return {...draft,speakerId:row.speakerId}
}

function blocks(work,config,only=null) {
  return paragraphs(work.script).map((text,index)=>{
    const block = work.blockIds?.[index] ?? 'line-'+index
    if (only!==null && block!==only) return null
    const parts = splitScript(text).map(part=>({...part,block}))
    const speakerId = work.blockSpeakers?.[block] || work.speakerId || 'xiaoy'
    const signature = pieceKey(config,{...work,speakerId},text)
    const id = clipId(work.id,block,signature)
    // Queue validation includes the synthesis settings. A take stays attached
    // to its paragraph and exact text when the defaults for new speech change.
    const sourceId = identity(['text',work.id,block,text])
    return {id,block,parts,index,sourceId,text,speakerId}
  }).filter(row=>row?.parts.length)
}

function mediaPath(directory,name) {
  if (!/^[a-f0-9-]{36}\.wav$/.test(name)) throw Error('段落音频无效')
  return path.join(directory,'media',name)
}

// Sample actual PCM peaks without decoding the entire long-form recording.
async function waveform(filename,size) {
  const peaks = Array(72).fill(0)
  const file = await fs.open(filename,'r')
  const buffer = Buffer.alloc(3*16384)
  try {
    for (let offset=0;offset<size;offset+=buffer.length) {
      const count = Math.min(buffer.length,size-offset)
      const {bytesRead} = await file.read(buffer,0,count,44+offset)
      if (bytesRead!==count) throw Error('段落音频不完整')
      for (let i=0;i<count;i+=12) {
        const slot = Math.floor((offset+i)*peaks.length/size)
        peaks[slot] = Math.max(peaks[slot],Math.abs(buffer.readIntLE(i,3)))
      }
    }
  } finally { await file.close() }
  const peak = Math.max(1,...peaks)
  return peaks.map(value=>Math.round(Math.sqrt(value/peak)*100))
}

// Older clips only have the settings-dependent ID. Recover associations
// only when the original ID matches, never by paragraph position alone.
function indexLegacy(context,rows,legacy) {
  const {store,workId,draft,config} = context
  const settings = new Map()
  const add = (work,host)=>{
    for (const style of ['calm','soft']) {
      const fields = {...takeFields(work,host),style}
      settings.set(JSON.stringify(fields),fields)
    }
  }
  add(draft,config)
  add({speed:1,direction:''},config)
  for (const version of store.list('voice-version',workId)) add(version,version)
  for (const row of rows) {
    for (const fields of settings.values()) {
      const find = version=>legacy.get(clipId(workId,row.block,pieceKey(fields,fields,row.text,undefined,version)))
      const clip = find('xiaoy-v1') || find('flyingrtx-v1')
      if (!clip) continue
      Object.assign(clip,fields,{sourceId:row.sourceId,selectedAt:clip.updated_at})
      store.put('voice-clip',clip,workId)
      legacy.delete(clip.id)
    }
    if (!legacy.size) break
  }
}

function recordings(context,rows) {
  const {store,workId} = context
  const all = store.list('voice-clip',workId)
  const legacy = new Map(all.filter(clip=>!clip.sourceId).map(clip=>[clip.id,clip]))
  if (legacy.size) store.transaction(()=>indexLegacy(context,rows,legacy))
  const bySource = new Map()
  for (const clip of all) {
    if (!clip.sourceId) continue
    if (!bySource.has(clip.sourceId)) bySource.set(clip.sourceId,[])
    bySource.get(clip.sourceId).push(clip)
  }
  return bySource
}

async function savedClips(context,rows,checkFiles=false) {
  const {directory,signal} = context
  const bySource = recordings(context,rows)
  const clips = {}
  for (const row of rows) {
    const takes = []
    for (const clip of bySource.get(row.sourceId) || []) {
      signal.throwIfAborted()
      if (checkFiles) {
        const stat = await fs.stat(mediaPath(directory,clip.name)).catch(()=>null)
        if (stat?.size!==clip.size) continue
      }
      takes.push(clip)
    }
    if (!takes.length) continue
    takes.sort((a,b)=>b.selectedAt.localeCompare(a.selectedAt))
    clips[row.block] = {...takes[0],takes:takes.map(({id,style,speed,direction,speakerId,speakerName,voiceVersion})=>({id,style,speed,direction,speakerId,speakerName,voiceVersion}))}
  }
  return clips
}

function selectTake(context,row,id) {
  const {store,workId} = context
  const hits = recordings(context,[row]).get(row.sourceId)
  const clip = hits?.find(take=>take.id===id)
  if (!clip) return false
  store.put('voice-clip',{...clip,selectedAt:new Date().toISOString()},workId)
  return true
}

async function saveClip(context,row) {
  const {store,directory,signal,workId} = context
  const output = await render({...context,draft:forRow(context.draft,row),parts:row.parts,update:()=>{},cacheOnly:true})
  if (!output) return null
  const filename = mediaPath(directory,output.name)
  try {
    const peaks = await waveform(filename,output.pcmBytes)
    signal.throwIfAborted()
    if (!store.get(workId,'voice-work')) throw Error('作品已删除')
    return store.transaction(()=>{
      const media = store.put('media',{name:output.name,url:output.url,size:output.size,mime_type:'audio/wav'})
      return store.put('voice-clip',{...output,id:row.id,mediaId:media.id,peaks,
        voiceVersion:context.config.adapters?.[row.speakerId]?.label,
        adapterId:context.config.adapters?.[row.speakerId]?.id,
        speakerId:row.speakerId,speakerName:store.get(row.speakerId,'voice-speaker')?.name || '小Y',
        ...takeFields(context.draft,context.config),sourceId:row.sourceId,selectedAt:new Date().toISOString()},workId)
    })
  } catch (error) {
    await fs.rm(filename,{force:true}).catch(()=>{})
    throw error
  }
}

// Old works and interrupted batches may have only raw chunks. Rebuild finished
// paragraphs from those chunks without starting the model.
async function resolveClips(context,rows) {
  const {directory,workId,config,draft,signal} = context
  const clips = await savedClips(context,rows,true)
  if (Object.keys(clips).length===rows.length) return clips
  const cache = cacheDirectory(directory,workId)
  const available = new Set(await fs.readdir(cache).catch(()=>[]))
  for (const row of rows) {
    signal.throwIfAborted()
    if (clips[row.block]) continue
    if (!row.parts.every(part=>available.has(pieceKey(config,forRow(draft,row),part.text)+'.pcm'))) continue
    const clip = await saveClip(context,row)
    if (clip) clips[row.block] = clip
  }
  return clips
}

async function produce(context,rows,redo) {
  const {directory,workId,signal,update,draft} = context
  const clips = await resolveClips(context,rows)
  const missing = rows.filter(row=>redo || !clips[row.block])
  const reused = rows.length-missing.length
  let completed = reused
  const status = () => update({completed,total:rows.length,progress:Math.round(95*completed/rows.length)})
  status()
  if (missing.length) {
    const byId = new Map(missing.map(row=>[row.block,row]))
    if (redo) {
      const seed = randomInt(100,2147483647)
      for (const part of missing[0].parts) part.seed = seed
    }
    const publish = async row=>{
      if (!byId.has(row.block)) return
      const clip = await saveClip(context,row)
      if (!clip) return
      clips[row.block] = clip
      byId.delete(row.block)
      completed++
      status()
    }
    // Keep script order and send the reference once per run of the same speaker.
    for (let start=0;start<missing.length;) {
      const first = missing[start]
      let end = start+1
      while (missing[end]?.speakerId===first.speakerId) end++
      await render({...context,draft:forRow(draft,first),parts:missing.slice(start,end).flatMap(row=>row.parts),
        update:({progress,...fields})=>update(fields),
        onPiece:async block=>publish(byId.get(block))})
      start = end
    }
    // Identical lines share a single synthesis, but each keeps its own take.
    for (const row of byId.values()) await publish(row)
    if (byId.size) throw Error('有段落尚未生成，请重试')
  }
  signal.throwIfAborted()
  if (context.single) return clips[rows[0].block]
  update({message:'正在合成音声',stage:'mixing',activeBlock:null,progress:98})
  const cache = cacheDirectory(directory,workId)
  await fs.mkdir(cache,{recursive:true,mode:0o700})
  const entries = rows.map(({block},index)=>{
    const clip = clips[block]
    const file = {path:mediaPath(directory,clip.name),wav:true,size:clip.pcmBytes}
    const gap = index===rows.length-1 ? 0 : Math.round(rate*draft.pause)*3
    return {file,gap}
  })
  return writeWave({directory,cache,entries,signal,reused,generated:missing.length})
}
module.exports = {blocks,savedClips,resolveClips,produce,selectTake}
