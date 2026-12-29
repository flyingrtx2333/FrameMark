const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {promisify} = require('node:util')
const exec = promisify(require('node:child_process').execFile)
const {sshArgs} = require('../local-h3.cjs')
const {createHash} = require('node:crypto')
const root = 'D:/ASMR/_voice_studio'
const python = 'D:/ASMR/_xiaoyan_clean/.venv/Scripts/python.exe'

function session(task) {
  if (!/^[a-f0-9-]{36}$/.test(task.id)) throw Error('训练编号无效')
  const {voiceHost:host} = require('./remote.cjs').connection(task)
  const flags = sshArgs(host)
  const dir = root+'/train-'+task.id
  const command = async (script,timeout=16000)=>{
    const encoded = Buffer.from("$ErrorActionPreference='Stop'; $dir='"+dir+"'; "+script,'utf16le').toString('base64')
    const {stdout} = await exec('ssh',[...flags,'-T','--',host,'powershell','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{timeout,windowsHide:true})
    return stdout.trim()
  }
  return {command,dir,host,flags}
}

async function submit(task,input) {
  const {command,dir,host,flags} = session(task)
  let created = false, scheduling = false
  const local = await fs.mkdtemp(path.join(os.tmpdir(),'fm-training-'))
  try {
    await fs.copyFile(path.join(__dirname,'train.py'),path.join(local,'train.py'))
    await fs.writeFile(path.join(local,'job.json'),JSON.stringify(input),{mode:0o600})
    await command("New-Item -ItemType Directory -Path $dir | Out-Null")
    created = true
    await exec('scp',[...flags,'-q','--',path.join(local,'train.py'),path.join(local,'job.json'),host+':'+dir+'/'],{timeout:300000,windowsHide:true})
    scheduling = true
    // No boot trigger or elevated account. The task removes its registration on exit.
    await command(`
      if (!(Test-Path '${python}')) { throw 'VoxCPM2 environment missing' }
      $taskName='FrameMark-train-${task.id}'
      $user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
      $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
      $action=New-ScheduledTaskAction -Execute '${python}' -Argument '-X utf8 -B -u ${dir}/train.py' -WorkingDirectory $dir
      $options=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
      Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $options | Out-Null
      Start-ScheduledTask -TaskName $taskName
    `,30000)
  } catch (error) {
    if (!scheduling) {
      error.notSubmitted = true
      if (created) await command("Remove-Item -LiteralPath ($dir+'/job.json') -Force -ErrorAction SilentlyContinue").catch(()=>{})
    }
    throw error
  } finally { await fs.rm(local,{recursive:true,force:true}) }
}

async function state(task,control='') {
  const {command} = session(task)
  const action = {
    pause:"New-Item -Path ($dir+'/pause') -ItemType File -Force | Out-Null",
    resume:"Remove-Item -LiteralPath ($dir+'/pause') -Force -ErrorAction SilentlyContinue",
    video:"New-Item -Path ($dir+'/video') -ItemType File -Force | Out-Null",
    release:"Remove-Item -LiteralPath ($dir+'/video') -Force -ErrorAction SilentlyContinue",
    cancel:"New-Item -Path ($dir+'/cancel') -ItemType File -Force | Out-Null",
  }[control] || ''
  const raw = await command(`
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    ${action}
    if (Test-Path ($dir+'/state.json')) {
      $file=Get-Item -LiteralPath ($dir+'/state.json')
      $raw=Get-Content -Encoding UTF8 -Raw $file.FullName
      $state=($raw | ConvertFrom-Json).state
      if (($state -notin 'done','cancelled','failed') -and ((Get-Date)-$file.LastWriteTime).TotalSeconds -gt 180 -and
          (Get-ScheduledTask -TaskName 'FrameMark-train-${task.id}' -ErrorAction SilentlyContinue).State -ne 'Running') {
        Write-Output '{"state":"failed","error":"远程训练已中断"}'
      } else { Write-Output $raw }
    }
    else { Write-Output '{"state":"submitting"}' }
  `)
  return JSON.parse(raw)
}
async function download(task,digest,directory) {
  const {dir,host,flags} = session(task)
  const dest = path.join(directory,'voice-models',task.id)
  await fs.mkdir(dest,{recursive:true,mode:0o700})
  const file = path.join(dest,'lora_weights.safetensors')
  if (await fs.readFile(file).then(bytes=>createHash('sha256').update(bytes).digest('hex')===digest,()=>false)) return
  for (const name of ['lora_config.json','lora_weights.safetensors']) {
    const local = path.join(dest,name)
    await exec('scp',[...flags,'-q','--',host+':'+dir+'/checkpoints/latest/'+name,local+'.part'],{timeout:120000,windowsHide:true})
    if (local===file && createHash('sha256').update(await fs.readFile(local+'.part')).digest('hex')!==digest) {
      throw Error('训练权重校验失败')
    }
    await fs.rename(local+'.part',local)
  }
}

const tracked = new Map()
const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms))
function track(task) {
  tracked.set(task.id,task)
  return ()=>tracked.delete(task.id)
}

async function reserveVideo(host) {
  const tasks = [...tracked.values()].filter(t=>t.voiceHost.toLowerCase()===host.toLowerCase())
  if (!tasks.length) return
  const hold = ()=>Promise.all(tasks.map(t=>state(t,'video')))
  const timer = setInterval(()=>hold().catch(()=>{}),30000)
  timer.unref()
  const release = async ()=>{
    clearInterval(timer)
    await Promise.allSettled(tasks.map(t=>state(t,'release')))
  }
  try {
    const start = Date.now()
    while ((await hold()).some(s=>['training','loading'].includes(s.state))) {
      if (Date.now()-start>150000) throw Error('训练尚未释放显存')
      await sleep(1000)
    }
    return release
  } catch (error) {
    await release()
    throw error
  }
}
async function builtinSample(config,signal) {
  const host = config.voiceHost
  const script = "[Convert]::ToBase64String([IO.File]::ReadAllBytes('D:/ASMR/_xiaoyan_clean/frontdesk.wav'))"
  const args = [...sshArgs(host),'-T','--',host,'powershell','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')]
  const {stdout} = await exec('ssh',args,{signal,timeout:20000,windowsHide:true}).catch(()=>{throw Error('无法读取小Y录音，请检查音声接口')})
  const wav = Buffer.from(stdout.trim(),'base64')
  if (createHash('sha256').update(wav).digest('hex')!=='2c184d5fdcda169462e964ef4c7a1d8f88b6542ce853309b9d81be4f2b906992') throw Error('小Y参考音频版本不一致')
  return wav.toString('base64')
}
module.exports={builtinSample,submit,state,track,download,reserveVideo}
