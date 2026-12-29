const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const { createWriteStream } = require('node:fs')
const path = require('node:path')
const { pipeline } = require('node:stream/promises')
const remote = require('./remote.cjs')

const rate = 48000
const bytesPerSecond = rate * 3
const digest = value => createHash('sha256').update(value).digest('hex')
const cacheDirectory = (directory,id) => path.join(directory,'voice-cache',digest(id))
const {splitScript} = require('../../shared/contracts/voice.mjs')

function pieceKey(config,draft,text,seed,version='flyingrtx-v1') {
  const values = [version,config.voiceHost,config.voiceModel,draft.style,draft.direction,draft.speed,text]
  if (draft.speakerId && draft.speakerId!=='xiaoy') values.push(draft.speakerId)
  const adapter = config.adapters?.[draft.speakerId || 'xiaoy']
  if (adapter) values.push(adapter.id,adapter.digest)
  if (seed) values.push(seed)
  return digest(JSON.stringify(values))
}

function waveHeader(size) {
  const header = Buffer.alloc(44)
  header.write('RIFF')
  header.writeUInt32LE(36+size+(size%2),4)
  header.write('WAVEfmt ',8)
  header.writeUInt32LE(16,16)
  header.writeUInt16LE(1,20)
  header.writeUInt16LE(1,22)
  header.writeUInt32LE(rate,24)
  header.writeUInt32LE(bytesPerSecond,28)
  header.writeUInt16LE(3,32)
  header.writeUInt16LE(24,34)
  header.write('data',36)
  header.writeUInt32LE(size,40)
  return header
}

async function referenceAudio(store,directory,speakerId) {
  let reference
  if (speakerId && speakerId!=='xiaoy') {
    const speaker = store.get(speakerId,'voice-speaker')
    const media = speaker && store.get(speaker.mediaId,'media')
    if (!media || !/^[a-f0-9-]{36}\.wav$/.test(media.name) || media.size>bytesPerSecond*15+44) throw Error('声线录音不可用')
    const wav = await fs.readFile(path.join(directory,'media',media.name))
    if (wav.length!==media.size || !wav.subarray(0,44).equals(waveHeader(wav.readUInt32LE(40)))) throw Error('声线录音损坏')
    reference = wav.toString('base64')
  }
  return reference
}

async function render({store,directory,workId,config,draft,parts,signal,update,cacheOnly=false,onPiece=null}) {
  const {style,direction,speed,pause} = draft
  const cache = cacheDirectory(directory,workId)
  await fs.mkdir(cache,{recursive:true,mode:0o700})
  const files = new Map()
  const entries = parts.map(({text,paragraph,seed,block},i) => {
    const key = pieceKey(config,draft,text,seed)
    if (!files.has(key)) files.set(key,{path:path.join(cache,key+'.pcm'),text,seed,block,size:0})
    const gap = i === parts.length-1 ? 0 : Math.round(rate*(paragraph ? pause : 0.24))*3
    return {file:files.get(key),gap}
  })
  const missing = []
  for (const file of files.values()) {
    signal.throwIfAborted()
    const stat = await fs.stat(file.path).catch(()=>null)
    if (stat?.size && stat.size%3 === 0) file.size = stat.size
    else missing.push(file)
  }
  const reused = entries.filter(item => item.file.size).length
  if (missing.length && cacheOnly) return null
  if (missing.length) {
    // A long paragraph can span many chunks. Publish only once its last missing chunk arrives.
    const finalPiece = new Map(missing.map((file,index)=>[file.block,index]))
    const labels = {video:'等待视频任务完成',waiting:'等待上一条音声完成',ready:'正在连接 Flyingrtx'}
    const reference = await referenceAudio(store,directory,draft.speakerId)
    const adapter = config.adapters?.[draft.speakerId || 'xiaoy']
    await remote.run(config,{adapter,reference,style,direction,speed,texts:missing.map(f=>f.text),seeds:missing.map(f=>f.seed)},signal,(stage,index)=>{
      const message = labels[stage] || '正在生成 '+(index+1)+' / '+missing.length
      const block = missing[index]?.block
      update({message,stage,activeBlock:block,progress:Math.round(index*92/missing.length)})
    },async (index,pcm)=>{
      const file = missing[index]
      const partial = file.path+'.partial'
      await fs.writeFile(partial,pcm,{mode:0o600})
      await fs.rename(partial,file.path)
      file.size = pcm.length
      if (onPiece && finalPiece.get(file.block)===index) await onPiece(file.block)
    })
  }
  signal.throwIfAborted()
  if (onPiece) return {generated:missing.length,reused}
  update({message:'正在合成音声',stage:'mixing',progress:95})
  return writeWave({directory,cache,entries,signal,generated:missing.length,reused})
}

async function writeWave({directory,cache,entries,signal,generated,reused}) {
  const size = entries.reduce((n,{file,gap})=>n+file.size+gap,0)
  if (size > 0xffffffff-37) throw Error('音声超过 WAV 容量，请分篇生成')
  async function* stream() {
    yield waveHeader(size)
    for (const {file,gap} of entries) {
      signal.throwIfAborted()
      if (file.wav) {
        const source = require('node:fs').createReadStream(file.path,{start:44,end:43+file.size})
        let bytes = 0
        for await (const data of source) {
          bytes += data.length
          yield data
        }
        if (bytes !== file.size) throw Error('段落音频不完整')
        if (gap) yield Buffer.alloc(gap)
        continue
      }
      const pcm = await fs.readFile(file.path)
      if (pcm.length !== file.size) throw Error('音声缓存不完整，请重新生成')
      yield pcm
      if (gap) yield Buffer.alloc(gap)
    }
    if (size%2) yield Buffer.alloc(1)
  }
  const name = randomUUID()+'.wav'
  const output = path.join(directory,'media',name)
  const partial = path.join(cache,name+'.partial')
  try {
    await pipeline(stream(),createWriteStream(partial,{mode:0o600}),{signal})
    signal.throwIfAborted()
    await fs.rename(partial,output)
    return {name,url:'/media/'+name,size:size+44+(size%2),duration:size/bytesPerSecond,
      parts:entries.length,reused,generated,pcmBytes:size}
  } finally {
    await fs.rm(partial,{force:true}).catch(()=>{})
  }
}
module.exports = { render, splitScript, cacheDirectory, pieceKey, writeWave, rate, waveHeader, referenceAudio }
