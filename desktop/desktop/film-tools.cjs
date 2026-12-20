const path=require('node:path')
const fs=require('node:fs/promises')
const {execFile}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const {promisify}=require('node:util')
const {run,probeMedia}=require('./film-media.cjs')
const exec=promisify(execFile)

async function extractAudio({url,store,directory,ffmpeg}){
  if(!ffmpeg)throw new Error('本地音频引擎未安装')
  const media=store.mediaForUrl(url)
  if(!media)throw new Error('素材不在本机工作区')
  const name=randomUUID()+'.mp3',output=path.join(directory,'media',name)
  await run(ffmpeg,['-y','-nostdin','-i',path.join(directory,'media',path.basename(media.url)),'-t','5','-vn','-c:a','libmp3lame','-b:a','128k',output])
  const stat=await fs.stat(output);return store.put('media',{url:'/media/'+name,name,mime_type:'audio/mpeg',size:stat.size})
}
async function referenceVideo({filename,start=0,duration,directory,ffmpeg,cloud=false,mute=false}) {
  if (!ffmpeg) throw new Error('本地视频引擎未安装')
  const output = path.join(directory, 'h3-reference-' + randomUUID() + '.mp4')
  try {
    const scale = cloud
      ? "scale='ceil(iw*clip(min(iw,ih),256,720)/min(iw,ih)/2)*2':'ceil(ih*clip(min(iw,ih),256,720)/min(iw,ih)/2)*2'"
      : 'scale=416:416:force_original_aspect_ratio=decrease:force_divisible_by=2'
    await run(ffmpeg, ['-y','-nostdin','-ss',String(start),'-i',filename,
      ...(duration == null ? [] : ['-t',String(duration)]), '-map','0:v:0',
      ...(cloud && !mute ? ['-map','0:a:0?','-c:a','aac'] : ['-an']),
      '-vf',`fps=24,${scale},setsar=1`,
      '-c:v','libx264','-preset','fast','-pix_fmt','yuv420p','-movflags','+faststart',output])
    return await fs.readFile(output)
  } finally {
    await fs.rm(output, { force: true })
  }
}
async function videoThumbnail({ filename, output, ffmpeg }) {
  await run(ffmpeg, ['-y', '-nostdin', '-i', filename, '-map', '0:v:0', '-an',
    '-vf', 'scale=720:720:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,thumbnail=12',
    '-frames:v', '1', '-threads', '1', '-q:v', '2', '-update', '1', output])
}
async function shotReviewFrames({ filename, ffmpeg, detailed = false, centerSeconds = undefined, cut = undefined, sampleTimes = undefined, cutCandidates = undefined }) {
  const { duration } = await probeMedia(ffmpeg, filename)
  if (!duration) return null
  const windowed = Number.isFinite(centerSeconds)
  const end = Math.min(duration,cut?.end ?? duration)
  const span = windowed ? Math.min(3,duration) : end - (cut?.start || 0)
  if (span <= 0) return null
  const start = windowed ? Math.min(duration-span,Math.max(0,centerSeconds-span/2)) : cut?.start || 0
  const slots = windowed ? 6 : detailed ? 8 : 4
  const interval = (span - Math.min(cut ? 0.15 : 0.4,span / 8)) / (slots-1)
  // Measure the incoming frames before sampling. Flashes and fast moves need visual confirmation.
  const detect = cutCandidates ? 'scdet=threshold=6,' : ''
  const filter = detect + `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${interval})',${sampleTimes ? 'showinfo,' : ''}scale=512:384:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,tile=${slots/2}x2:padding=4`
  const { stdout, stderr } = await exec(ffmpeg, ['-nostdin','-hide_banner','-nostats','-loglevel',sampleTimes || detect ? 'info' : 'error','-protocol_whitelist','file',...(start ? ['-ss',String(start)] : []),'-i',filename,
    '-map','0:v:0','-an','-vf',cut ? 'trim=duration='+span+','+filter : filter,'-frames:v','1','-c:v','mjpeg','-q:v','3','-f','image2pipe','pipe:1'],
  { encoding:'buffer', maxBuffer:4 * 1024 * 1024, timeout:20000, windowsHide:true })
  // Use the decoded timestamps, not the nominal interval (especially for VFR footage).
  if (sampleTimes || cutCandidates) for (const line of stderr.toString().split('\n')) {
    if (cutCandidates && line.includes('lavfi.scd.time:')) {
      const time = Number.parseFloat(line.split('lavfi.scd.time:')[1])
      if (Number.isFinite(time) && cutCandidates.length < 16) cutCandidates.push(Number((start+time).toFixed(3)))
    }
    if (!sampleTimes || !line.includes('Parsed_showinfo') || !line.includes('pts_time:')) continue
    const t = Number.parseFloat(line.split('pts_time:')[1])
    sampleTimes.push(Number.isFinite(t) ? Math.floor((start+t)*1000)/1000 : null)
  }
  return stdout.length ? 'data:image/jpeg;base64,' + stdout.toString('base64') : null
}
// Inspect contiguous frames at a cut. A whole-shot contact sheet skips short
// overlaps, and seeking in seconds can round to the wrong side of a cut.
async function shotCutFrames({filename,ffmpeg,fps,duration,limit=2,lightCut}) {
  const total = Math.round(fps*duration)
  if (!fps || total<12 || !limit) return []
  const input = ['-nostdin','-loglevel','error','-protocol_whitelist','file','-i',filename,'-map','0:v:0','-an']
  const options = {timeout:20000,windowsHide:true,maxBuffer:4*1024*1024}
  const cuts = lightCut ? [lightCut.startFrame] : []
  if (cuts.length<limit) {
    const {stdout} = await exec(ffmpeg,[...input,'-vf','scale=192:-2,scdet=threshold=6,metadata=print:key=lavfi.scd.time:file=-','-f','null','-'],options)
    for (const line of stdout.split('\n')) {
      if (!line.startsWith('frame:')) continue
      const n = Number(line.slice(6).split(' ')[0])
      if (Number.isInteger(n) && n>0 && n<total && cuts.every(k=>Math.abs(k-n)>=12)) cuts.push(n)
      if (cuts.length>=limit) break
    }
  }
  const images = []
  for (const cut of cuts) {
    const start = Math.min(total-12,Math.max(0,cut-3))
    const filter = 'trim=start_frame='+start+':end_frame='+(start+12)+',scale=360:288:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,tile=4x3:padding=2'
    const {stdout} = await exec(ffmpeg,[...input,'-vf',filter,'-frames:v','1','-c:v','mjpeg','-q:v','3','-f','image2pipe','pipe:1'],{...options,encoding:'buffer'})
    if (stdout.length) images.push({label:'本次成片 · 切点连拍 '+start+'–'+(start+11)+' 帧（从 0 起，逐行从左至右，'+fps+' FPS）',
      dataUrl:'data:image/jpeg;base64,'+stdout.toString('base64')})
  }
  return images
}
async function shotStill({ filename, seconds, ffmpeg, crop = undefined }) {
  const filters = []
  if (crop) {
    const [x,y,w,h] = crop
    if (![x,y,w,h].every(Number.isFinite) || x<0 || y<0 || w<=0 || h<=0 || x+w>1.001 || y+h>1.001) throw new Error('取景范围无效')
    filters.push(`crop=iw*${w}:ih*${h}:iw*${x}:ih*${y}`)
  }
  filters.push('scale=960:720:force_original_aspect_ratio=decrease:force_divisible_by=2','setsar=1')
  const { stdout } = await exec(ffmpeg, ['-nostdin','-loglevel','error','-protocol_whitelist','file',
    '-ss',String(seconds),'-i',filename,'-map','0:v:0','-an','-frames:v','1',
    '-vf',filters.join(','),
    '-c:v','mjpeg','-q:v','3','-f','image2pipe','pipe:1'],
  { encoding:'buffer', maxBuffer:4 * 1024 * 1024, timeout:20000, windowsHide:true })
  if (!stdout.length) throw new Error('未能读取所选成片画面')
  return stdout
}
async function muteVideo({ bytes, directory, ffmpeg }) {
  const temporary = await fs.mkdtemp(path.join(directory, 'mute-video-'))
  try {
    const input = path.join(temporary, 'source.mp4')
    const output = path.join(temporary, 'muted.mp4')
    await fs.writeFile(input, bytes)
    await run(ffmpeg, ['-y','-nostdin','-i',input,'-map','0:v:0','-c:v','copy','-an','-movflags','+faststart',output])
    return await fs.readFile(output)
  } finally {
    await fs.rm(temporary, { recursive: true, force: true })
  }
}
async function videoTailFrame({filename,output,ffmpeg}) {
  await run(ffmpeg,['-y','-nostdin','-sseof','-0.2','-i',filename,'-map','0:v:0','-an','-update','1','-q:v','2',output])
}
async function continuityStills({filename, ffmpeg, tail, cut, pick}) {
  const samples = []
  if (ffmpeg && (!pick || pick.sample)) {
    const info = await probeMedia(ffmpeg, filename).catch(/** @returns {null} */ () => null)
    if (info?.duration > 0) {
      const finish = Math.min(cut?.end ?? info.duration, info.duration)
      const start = cut?.start < finish ? cut.start : 0
      if (finish < info.duration) tail = ''
      const end = Math.max(start, finish - 0.05)
      const times = pick ? [pick.seconds] : [Math.min(start + (finish - start) * 0.08, end), Math.min((start + finish) / 2, end)]
      if (!pick && !tail) times.push(end)
      for (const time of times) {
        const seconds = Math.round(time * 1000) / 1000
        const bytes = await shotStill({ filename, seconds, ffmpeg }).catch(/** @returns {null} */ () => null)
        if (bytes) samples.push({ seconds, dataUrl: 'data:image/jpeg;base64,' + bytes.toString('base64') })
      }
    }
  }
  if (tail && !pick?.sample) samples.push({ url: tail })
  return samples.map((sample, i) => ({
    ...sample,
    label: `前镜已选成片 · ${cut ? '剪辑区间 · ' : ''}取样 ${i + 1} · ${sample.url ? '末帧' : sample.seconds.toFixed(2) + ' 秒'}`,
  }))
}

module.exports={continuityStills,extractAudio,referenceVideo,videoThumbnail,shotReviewFrames,shotCutFrames,shotStill,muteVideo,videoTailFrame}
