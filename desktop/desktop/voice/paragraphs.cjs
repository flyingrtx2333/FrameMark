const fs = require('node:fs/promises')
const path = require('node:path')
const {randomInt,createHash} = require('node:crypto')
const {paragraphs,splitScript} = require('../../shared/contracts/voice.mjs')
const {pieceKey,render,cacheDirectory,writeWave,rate} = require('./render.cjs')

function blocks(work,config,only=null) {
  return paragraphs(work.script).map((text,index)=>{
    const block = work.blockIds?.[index] ?? 'line-'+index
    if (only!==null && block!==only) return null
    const parts = splitScript(text).map(part=>({...part,block}))
    const signature = pieceKey(config,work,text)
    const id = 'voice-clip-'+createHash('sha256').update(JSON.stringify([work.id,block,signature])).digest('hex')
    return {id,block,parts,index}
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

function savedClips(store,rows) {
  const clips = {}
  for (const row of rows) {
    const clip = store.get(row.id,'voice-clip')
    if (clip) clips[row.block] = clip
  }
  return clips
}

async function saveClip(context,row) {
  const {store,directory,signal,workId} = context
  const output = await render({...context,parts:row.parts,update:()=>{},cacheOnly:true})
  if (!output) return null
  const filename = mediaPath(directory,output.name)
  try {
    const peaks = await waveform(filename,output.pcmBytes)
    signal.throwIfAborted()
    if (!store.get(workId,'voice-work')) throw Error('作品已删除')
    return store.transaction(()=>{
      const media = store.put('media',{name:output.name,url:output.url,size:output.size,mime_type:'audio/wav'})
      return store.put('voice-clip',{...output,id:row.id,mediaId:media.id,peaks},workId)
    })
  } catch (error) {
    await fs.rm(filename,{force:true}).catch(()=>{})
    throw error
  }
}

// Old works and interrupted batches may have only raw chunks. Rebuild finished
// paragraphs from those chunks without starting the model.
async function resolveClips(context,rows) {
  const {store,directory,workId,config,draft,signal} = context
  const clips = savedClips(store,rows)
  const cache = cacheDirectory(directory,workId)
  const available = new Set(await fs.readdir(cache).catch(()=>[]))
  for (const row of rows) {
    signal.throwIfAborted()
    const prior = clips[row.block]
    if (prior) {
      const stat = await fs.stat(mediaPath(directory,prior.name)).catch(()=>null)
      if (stat?.size===prior.size) continue
      delete clips[row.block]
    }
    if (!row.parts.every(part=>available.has(pieceKey(config,draft,part.text)+'.pcm'))) continue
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
    await render({...context,parts:missing.flatMap(row=>row.parts),
      update:({progress,...fields})=>update(fields),
      onPiece:async block=>publish(byId.get(block))})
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
module.exports = {blocks,savedClips,resolveClips,produce}
