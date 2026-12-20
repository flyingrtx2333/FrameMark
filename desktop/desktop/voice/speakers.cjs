const fs = require('node:fs/promises')
const path = require('node:path')
const {randomInt} = require('node:crypto')
const remote = require('./remote.cjs')
const {rate,waveHeader} = require('./render.cjs')

const builtin = {id:'xiaoy',name:'小Y',source:'builtin',duration:3.16}
const kind = 'voice-speaker'
const invalid = message=>Object.assign(Error(message),{status:422})

function voiceFields(input,blockIds,store) {
  const speakerId = input.speakerId ?? builtin.id
  const overrides = input.blockSpeakers ?? {}
  if (typeof overrides!=='object' || Array.isArray(overrides)) throw invalid('段落声线无效')
  const blockSpeakers = Object.fromEntries(blockIds.filter(id=>Object.hasOwn(overrides,id)).map(id=>[id,overrides[id]]))
  for (const id of new Set([speakerId,...Object.values(blockSpeakers)])) {
    if (id!==builtin.id && (typeof id!=='string' || !store.get(id,kind))) throw invalid('声线已不可用，请重新选择')
  }
  return {speakerId,blockSpeakers}
}

function wave(pcm) {
  return Buffer.concat([waveHeader(pcm.length),pcm,Buffer.alloc(pcm.length%2)])
}
function speakerRoutes({store,settings,mediaController,saveMedia,directory,domain,failure}) {
  function validateName(name,id) {
    name = typeof name==='string' ? name.trim() : ''
    if (!name || name.length>40) throw invalid('请填写 1 至 40 字的声线名称')
    if (name===builtin.name || store.list(kind).some(row=>row.id!==id && row.name===name)) throw invalid('声线名称已存在')
    return name
  }
  return async (method,id,data,response)=>{
    if (!id && method==='GET') return {items:[{...builtin},...store.list(kind)]}
    if (id==='sample' && method==='POST') {
      const stop = new AbortController()
      response?.once('close',()=>stop.abort())
      const signal = AbortSignal.any([stop.signal,mediaController.signal])
      const config = remote.connection(settings())
      if (data.builtin===true) return {wav:await remote.builtinSample(config,signal)}
      const description = descriptionOf(data)
      if (!description) throw invalid('请填写声线描述')
      const batch = {design:description,style:'calm',direction:'',speed:1,seeds:[randomInt(100,2147483647)],
        texts:['你好，很高兴认识你。今天的阳光很好，我们一起出去走走吧。']}
      let wav
      await remote.run(config,batch,signal,()=>{},async (_,pcm)=>{ wav = wave(pcm).toString('base64') })
      return {wav}
    }
    if (!id && method==='POST') {
      const name = validateName(data.name)
      const description = descriptionOf(data)
      if (typeof data.pcm!=='string' || data.pcm.length>rate*15*4) throw invalid('声线片段过长')
      const pcm = Buffer.from(data.pcm,'base64')
      const duration = pcm.length/(rate*3)
      if (pcm.length%3 || duration<3 || duration>15) throw invalid('请选择 3 至 15 秒的录音')
      const peaks = Array(64).fill(0)
      for (let i=0;i<pcm.length;i+=3) {
        const slot = Math.floor(i*peaks.length/pcm.length)
        peaks[slot] = Math.max(peaks[slot],Math.abs(pcm.readIntLE(i,3)))
      }
      const peak = Math.max(...peaks)
      if (peak<1000) throw invalid('未检测到有效声音')
      const media = await saveMedia(wave(pcm),'.wav','audio/wav')
      try {
        validateName(name)
        return store.put(kind,{name,source:description?'design':'import',description,duration,
          peaks:peaks.map(p=>Math.round(Math.sqrt(p/peak)*100)),mediaId:media.id,url:media.url})
      } catch (error) {
        store.delete(media.id)
        await fs.rm(path.join(directory,'media',media.name),{force:true})
        throw error
      }
    }
    if (id===builtin.id) throw failure('内置声线无法修改',409)
    const speaker = domain.require(id,kind)
    if (method==='PUT') return store.put(kind,{...speaker,name:validateName(data.name,id)})
    if (method==='DELETE') {
      if (store.list('voice-training',id).length || store.list('voice-material',id).length) {
        throw failure('声线含训练素材或训练记录，已保留',409)
      }
      const used = store.list('voice-work').find(w=>w.speakerId===id || Object.values(w.blockSpeakers||{}).includes(id))
      if (used) throw failure('《'+(used.title||'未命名音声')+'》正在使用此声线，请先切换声线',409)
      const media = store.get(speaker.mediaId,'media')
      store.transaction(()=>{
        store.delete(id)
        if (media) store.delete(media.id)
      })
      if (media && /^[a-f0-9-]{36}\.wav$/.test(media.name)) await fs.rm(path.join(directory,'media',media.name),{force:true})
      return {id}
    }
    throw failure('不支持的声线操作',405)
  }
}
function descriptionOf(data) {
  const value = data.description ?? ''
  if (typeof value!=='string' || value.length>120 || /[()（）\r\n]/.test(value)) throw invalid('声线描述限 120 字，请去掉括号和换行')
  return value.trim()
}
module.exports = {speakerRoutes,voiceFields}
