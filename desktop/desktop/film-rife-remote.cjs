const { execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { promisify } = require('node:util')
const { sshArgs } = require('./local-h3.cjs')
const { validUpscaleHost } = require('./video-upscale.cjs')

const exec = promisify(execFile)

// Stage only the compressed picture stream. Audio, project data and the edit stay here.
async function interpolateRemote({remote, engine, input, directory, ffmpeg, run, progress, sceneSpans, plan}) {
  const {host,signal} = remote
  if (!validUpscaleHost(host)) throw new Error('请在 AI 接口中填写补帧机器的 SSH 主机名')
  const root = path.dirname(engine.model)
  const windows = process.platform === 'win32' ? root : path.join(root,'windows')
  const folder = 'framemark-rife-' + randomUUID()
  const upload = path.join(directory,'upload')
  const video = path.join(directory,'remote.mp4')
  const args = sshArgs(host)
  const ssh = [...args,'-T','--',host]
  const options = {timeout:30*60*1000,windowsHide:true,signal}
  signal?.throwIfAborted()
  await fs.mkdir(upload)
  await fs.mkdir(path.join(upload,'rife-v4.6'))
  for (const file of ['rife-ncnn-vulkan.exe','vcomp140.dll','rife-v4.6/flownet.param','rife-v4.6/flownet.bin','LICENSE-rife']) {
    await fs.copyFile(path.join(/\.(exe|dll)$/.test(file) ? windows : root,file),path.join(upload,file))
  }
  await fs.writeFile(path.join(upload,'worker.py'),await fs.readFile(path.join(__dirname,'film-rife-worker.py')))
  await fs.writeFile(path.join(upload,'plan.json'),JSON.stringify(plan))
  await run(ffmpeg,['-nostdin','-i',input,'-map','0:v:0','-c:v','copy','-map_metadata','-1','-an',path.join(upload,'input.mkv')])
  let cuts, gpu, failure
  try {
    progress(.02)
    await exec('scp',[...args,'-r','--',upload,host+':'+folder],options)
    progress(.06)
    await require('./voice/resident.cjs').withVideo(host, async () => {
      const task = exec('ssh',[...ssh,'python','-u',folder+'/worker.py'],options)
      const { stdin,stdout } = task.child
      stdin.on('error',()=>{}) // A closed SSH pipe is reported by the child exit status.
      createInterface({input:stdout}).on('line',line=>{
        let message
        try { message = JSON.parse(line) } catch { return }
        if (message?.error) failure = message.error
        if (message?.gpu) gpu = message.gpu
        if (Number.isInteger(message?.sourceCount) && message.sourceCount>0 && cuts == null) {
          const spans = sceneSpans(String(message.metadata),message.sourceCount,plan.frames)
          cuts = spans.length-1
          stdin.end(JSON.stringify(spans)+'\n')
        }
        if (Number.isFinite(message?.progress)) progress(.06+.9*message.progress)
      })
      await task
    })
    if (cuts == null || failure) throw new Error('Incomplete RIFE response')
    await exec('scp',[...args,'--',host+':'+folder+'/output.mp4',video],options)
    progress(1)
    return { video, cuts, frames:plan.frames, gpu }
  } catch {
    throw new Error(`远程补帧失败（${host}）${failure || '，请检查 SSH、Python、FFmpeg 和显卡驱动'}`)
  } finally {
    await exec('ssh',[...ssh,'cmd','/d','/c','rmdir','/s','/q',folder],{windowsHide:true,timeout:10000}).catch(()=>{})
  }
}
module.exports = { interpolateRemote }
