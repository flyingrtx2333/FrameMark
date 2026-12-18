const { spawn, execFile } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { promisify } = require('node:util')
const { createInterface } = require('node:readline')
const { sshArgs } = require('../local-h3.cjs')
const { renderHost } = require('../machine-defaults.cjs')
const { validUpscaleHost } = require('../video-upscale.cjs')

const resident = require('./resident.cjs')
const exec = promisify(execFile)
const python = 'D:/ASMR/_xiaoyan_clean/.venv/Scripts/python.exe'
const root = 'D:/ASMR/_voice_studio'
const worker = path.join(__dirname, 'voxcpm.py')
const voiceModels = ['VoxCPM2']

function connection(settings) {
  const voiceHost = settings.voiceHost ?? renderHost
  const voiceModel = settings.voiceModel ?? voiceModels[0]
  if (!validUpscaleHost(voiceHost)) throw Object.assign(new Error('请填写有效的音声 SSH 主机名'), {status:422})
  if (!voiceModels.includes(voiceModel)) throw Object.assign(new Error('请选择有效的音声模型'), {status:422})
  return { voiceHost, voiceModel }
}

async function options(settings) {
  const aliases = new Set([renderHost].filter(Boolean))
  const config = await fs.readFile(path.join(os.homedir(), '.ssh', 'config'), 'utf8').catch(() => '')
  for (const line of config.split('\n')) {
    const [key,...names] = line.split('#')[0].trim().split(/[\s=]+/)
    if (key.toLowerCase() === 'host') for (const name of names.filter(validUpscaleHost)) aliases.add(name)
  }
  return { voiceHost:settings.voiceHost ?? renderHost, voiceModel:settings.voiceModel ?? voiceModels[0],
    voiceHosts:[...aliases], voiceModels }
}

const connect = config => (lifetime,first,onClose)=>exchange(config.voiceHost,lifetime,first,onClose)

function modelState(settings,action,signal) {
  const config = connection(settings)
  if (action==='preload') return resident.preload(config,signal,connect(config))
  if (action==='unload') return resident.unload(config)
  return resident.status(config)
}

async function run(settings,batch,signal,report,receive) {
  const config = connection(settings)
  return resident.run(config,signal,batch,report,receive,connect(config))
}

async function* exchange(host,signal,request,onClose) {
  let {batch,report,receive} = request || {}
  request = null
  const flags = sshArgs(host)
  const name = 'framemark-' + randomUUID()
  const remote = root + '/' + name
  const command = (...args) => ['ssh', [...flags,'-T','--',host,...args]]
  const shell = (script, config) => exec(...command('powershell','-NoProfile','-NonInteractive','-EncodedCommand',
    Buffer.from("$ErrorActionPreference='Stop'; "+script,'utf16le').toString('base64')), config)
  let local, uploaded = false, child, closed, killTimer
  const stop = ()=>{
    child.stdin.end()
    killTimer = setTimeout(()=>child.kill(),5000)
    killTimer.unref()
  }
  try {
    if (batch) {
      local = await fs.mkdtemp(path.join(os.tmpdir(),'framemark-voice-'))
      const source = path.join(local,'worker.py')
      await fs.copyFile(worker,source)
      const setup = { signal,timeout:25000,windowsHide:true }
      await shell("New-Item -ItemType Directory -Path '"+remote+"' | Out-Null",setup)
      uploaded = true
      await exec('scp',[...flags,'-q','--',source,host+':'+remote+'/worker.py'],setup)
    }
    signal.throwIfAborted()
    const args = batch ? [remote+'/worker.py'] : ['-','--probe']
    child = spawn(...command(python,'-X','utf8','-B','-u',...args),{windowsHide:true})
    closed = new Promise(resolve => {
      child.on('error', () => resolve(-1))
      child.on('close', resolve)
    })
    if (onClose) child.once('close',onClose)
    signal.addEventListener('abort',stop,{once:true})
    child.stderr.resume()
    child.stdin.on('error',()=>{})
    if (batch) child.stdin.write(JSON.stringify(batch)+'\n')
    else child.stdin.end(await fs.readFile(worker))
    let ready, current = 0, buffers = [], length = 0
    for await (const line of createInterface({input:child.stdout,crlfDelay:Infinity})) {
      signal.throwIfAborted()
      if (!line.startsWith('FMVOICE ')) continue
      const msg = JSON.parse(line.slice(8))
      if (msg.stage === 'error') throw Object.assign(new Error(msg.message),{status:502})
      if (msg.stage === 'ready') ready = { gpu:msg.gpu, free:msg.free }
      if (msg.stage === 'data') {
        const chunk = Buffer.from(msg.chunk,'base64')
        length += chunk.length
        if (length > 64*1024*1024) throw Error('音声片段过大')
        buffers.push(chunk)
      } else if (msg.stage === 'piece') {
        const pcm = Buffer.concat(buffers)
        if (msg.index !== current || !length || length % 3 || createHash('sha256').update(pcm).digest('hex') !== msg.digest) {
          throw Error('音频传输不完整')
        }
        await receive(current++,pcm)
        buffers = []
        length = 0
      } else if (msg.stage === 'next') {
        if (current !== batch.texts.length || length) throw Error('SSH')
        batch = report = receive = null
        const next = yield
        signal.throwIfAborted()
        batch = next.batch
        report = next.report
        receive = next.receive
        current = 0
        child.stdin.write(JSON.stringify(batch)+'\n')
      } else report?.(msg.stage,current)
    }
    signal.throwIfAborted()
    if (await closed !== 0 || !ready || batch) throw Error('SSH')
    return ready
  } catch (error) {
    signal.throwIfAborted()
    if (error.status || error.code === 'ENOSPC') throw error
    throw Object.assign(new Error('无法完成音声任务，请检查 '+host+' 的 SSH 连接和 VoxCPM2 环境'), {status:502,disconnected:error.message==='SSH'})
  } finally {
    signal.removeEventListener('abort',stop)
    if (child && !killTimer) child.kill()
    await closed
    clearTimeout(killTimer)
    if (local) await fs.rm(local,{recursive:true,force:true}).catch(()=>{})
    if (uploaded) await shell("Remove-Item -LiteralPath '"+remote+"' -Force -Recurse",{timeout:8000,windowsHide:true}).catch(()=>{})
  }
}

const probe = async settings => exchange(connection(settings).voiceHost,AbortSignal.timeout(25000)).next().then(step=>step.value).catch(error => {
  if (error.name === 'TimeoutError') throw Object.assign(new Error('音声连接超时'),{status:504})
  throw error
})
async function builtinSample(config,signal) {
  const host = config.voiceHost
  const script = "[Convert]::ToBase64String([IO.File]::ReadAllBytes('D:/ASMR/_xiaoyan_clean/frontdesk.wav'))"
  const args = [...sshArgs(host),'-T','--',host,'powershell','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')]
  const {stdout} = await exec('ssh',args,{signal,timeout:20000,windowsHide:true}).catch(()=>{throw Error('无法读取小Y录音，请检查音声接口')})
  const wav = Buffer.from(stdout.trim(),'base64')
  if (createHash('sha256').update(wav).digest('hex')!=='2c184d5fdcda169462e964ef4c7a1d8f88b6542ce853309b9d81be4f2b906992') throw Error('小Y参考音频版本不一致')
  return wav.toString('base64')
}
module.exports = { builtinSample, options, connection, probe, run, modelState }
