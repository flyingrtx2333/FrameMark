const { AsyncLocalStorage } = require('node:async_hooks')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { renderHost } = require('../machine-defaults.cjs')
const { validUpscaleHost } = require('../video-upscale.cjs')
const { withSpeech } = require('./resident.cjs')
const { reference16, audio24 } = require('./speech-pcm.cjs')

const credentials = new AsyncLocalStorage()
const endpoint = 'https://api.flyingrtx.com/v1/audio/'
const trainingHost = renderHost || 'xjs4080'
const voiceModels = ['VoxCPM2']

function connection(settings) {
  const voiceHost = settings.voiceHost || trainingHost
  const voiceModel = settings.voiceModel ?? voiceModels[0]
  if (!validUpscaleHost(voiceHost)) throw Object.assign(new Error('请填写有效的训练 SSH 主机名'), {status:422})
  if (!voiceModels.includes(voiceModel)) throw Object.assign(new Error('请选择有效的音声模型'), {status:422})
  return { voiceHost, voiceModel }
}

async function options(settings) {
  const aliases = new Set([trainingHost])
  const config = await fs.readFile(path.join(os.homedir(), '.ssh', 'config'), 'utf8').catch(() => '')
  for (const line of config.split('\n')) {
    const [key,...names] = line.split('#')[0].trim().split(/[\s=]+/)
    if (key.toLowerCase() === 'host') for (const name of names.filter(validUpscaleHost)) aliases.add(name)
  }
  return { voiceHost:settings.voiceHost || trainingHost, voiceModel:settings.voiceModel ?? voiceModels[0],
    voiceHosts:[...aliases], voiceModels }
}

// Credentials follow the request and its background job, never a saved draft or job payload.
function withVault(vault,route) {
  return (...args)=>credentials.run(vault,route,...args)
}

function failure(message,status=502) {
  return Object.assign(Error(message),{status})
}

async function keyForRequest() {
  const keys = await credentials.getStore()?.load()
  const key = keys?.voiceApiKey || process.env.FLYINGRTX_TTS_API_KEY ||
    await fs.readFile(path.join(os.homedir(),'.config','flyingrtx','tts','framemark.key'),'utf8').catch(()=>'')
  if (!key.trim()) throw failure('请在 AI 接口中设置 Flyingrtx 语音密钥',422)
  return key.trim()
}

async function request(signal,payload,probeKey) {
  signal.throwIfAborted()
  const key = probeKey || await keyForRequest()
  const timeout = AbortSignal.timeout(payload ? 180000 : 15000)
  try {
    const response = await fetch(endpoint+(payload?'speech':'voices'),{
      method:payload?'POST':'GET',redirect:'error',signal:AbortSignal.any([signal,timeout]),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:payload ? JSON.stringify(payload) : undefined,
    })
    if (!response.ok) {
      await response.body?.cancel()
      const messages = {401:'Flyingrtx 语音密钥无效',403:'密钥缺少私有声线权限',429:'语音队列已满，请稍后重试',
        400:'请检查声线、参考录音和版本',422:'合成参数不符合语音接口要求'}
      throw failure(messages[response.status] || 'Flyingrtx 语音服务不可用，请稍后重试',response.status)
    }
    if (!payload) return await response.json()
    if (response.headers.get('content-type')?.split(';')[0]!=='audio/wav' ||
        Number(response.headers.get('content-length'))>9000000) {
      await response.body?.cancel()
      throw failure('语音接口返回的音频无效')
    }
    return Buffer.from(await response.arrayBuffer())
  } catch (error) {
    signal.throwIfAborted()
    if (timeout.aborted) throw failure('Flyingrtx 语音请求超时',504)
    if (error.status) throw error
    throw failure('无法连接 Flyingrtx 语音接口')
  }
}

async function modelState(signal,key) {
  const info = await request(signal,null,key)
  if (!info.studio) throw failure('请检查密钥的私有声线权限和服务状态',403)
  if (info.status!=='ready' || info.sample_rate!==48000 || !info.data?.some(v=>v.id==='xiaoyan')) {
    throw failure('VoxCPM2 暂未就绪',503)
  }
  return {voiceModel:'VoxCPM2',state:info.busy?'rendering':'loaded',queued:info.queued}
}

async function run(settings,batch,signal,report,receive) {
  connection(settings)
  const {adapter,reference,design,style,direction,texts,seeds,speed} = batch
  const studio = {profile:design?'design':style}
  if (reference) studio.reference_pcm16 = reference16(reference)
  if (adapter) {
    if (!adapter.id || !adapter.digest) throw failure('声线版本不可用，请重新选择',422)
    studio.adapter = {id:adapter.id,digest:adapter.digest}
  }
  report('ready',0)
  for (const [index,input] of texts.entries()) {
    signal.throwIfAborted()
    const payload = {
      model:'voxcpm2',voice:'xiaoyan',response_format:'wav',studio,input,
      instructions:design || direction || '',speed,seed:seeds[index] || (style==='soft'?73:42),
      steps:12,limit:Math.max(48,Math.min(300,Array.from(input).length*5)),
    }
    const wav = await withSpeech(trainingHost,signal,stage=>report(stage,index),()=>{
      report('rendering',index)
      return request(signal,payload)
    })
    signal.throwIfAborted()
    await receive(index,audio24(wav))
  }
}

module.exports = { options, connection, withVault, run, modelState }
