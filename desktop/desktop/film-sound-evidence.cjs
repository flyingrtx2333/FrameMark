const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { shotStill } = require('./film.cjs')
const { hearClips } = require('./film-speech.cjs')
const { timedCues } = require('./film-speech-cues.cjs')
const { dialogueRows } = require('./film-subtitle-alignment.cjs')

const run = promisify(execFile)
const round = n => Math.round(n * 1000) / 1000
const db = rms => Math.round(20 * Math.log10(Math.max(.00001, rms)))

// Sample in edit time. Keep the final frame and visually strong changes along
// with regular samples so a quick flash or a reaction survives the contact sheet.
async function sampleWindow(ffmpeg, item, local, span, start, fps, signal) {
  const rate = Math.min(fps, 12)
  const sourceStart = item.start + local * item.speed
  const width = item.probe.width >= item.probe.height ? 320 : 180
  const height = width === 320 ? 180 : 320
  const frameBytes = width * height * 3
  const filter = ['fps=' + rate / item.speed + ':round=up',
    'scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease',
    'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2']
  if (item.clip.mirrorX) filter.push('hflip')
  const { stdout } = await run(ffmpeg, ['-v','error','-nostdin','-protocol_whitelist','file',
    '-ss',String(sourceStart),'-t',String(Math.min(span * item.speed, item.effectiveEnd - sourceStart)),
    '-i',item.input,'-an','-vf',filter.join(','),'-frames:v',String(Math.ceil(span*rate)),
    '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
  { encoding:'buffer', timeout:60000, maxBuffer:40*1024*1024, signal, windowsHide:true })
  const n = Math.floor(stdout.length/frameBytes)
  if (!n) throw new Error('无法读取剪辑画面，请检查片段入点')
  const frame = i => stdout.subarray(i*frameBytes,(i+1)*frameBytes)
  const time = i => round(Math.round((start+i/rate)*fps)/fps)
  const changes = []
  for (let i=1; i<n; i++) {
    const a = frame(i-1), b = frame(i)
    let change = 0, light = 0
    for (let p=1; p<frameBytes; p+=39) {
      const d = b[p]-a[p]
      change += Math.abs(d)
      light += d
    }
    changes.push({ i, at:time(i), change:Math.round(change*39/frameBytes), light:Math.round(light*39/frameBytes) })
  }
  const events = []
  for (const candidate of changes.sort((a,b)=>b.change-a.change)) {
    if (events.length >= 5 || candidate.change < 8) break
    if (events.every(other => Math.abs(candidate.at-other.at) > .28)) events.push(candidate)
  }
  const slots = Math.min(12,n)
  const selected = new Set([0,n-1])
  for (const {i} of events) if (selected.size < slots) selected.add(i)
  while (selected.size < slots) {
    const sorted = [...selected].sort((a,b)=>a-b)
    let gap = 0, middle
    for (let k=1;k<sorted.length;k++) {
      if (sorted[k]-sorted[k-1] <= gap) continue
      gap = sorted[k]-sorted[k-1]
      middle = sorted[k-1]+Math.floor(gap/2)
    }
    selected.add(middle)
  }
  const indices = [...selected].sort((a,b)=>a-b)
  const cols = Math.min(width > height ? 3 : 4,slots)
  const bytes = await new Promise((resolve,reject) => {
    const child = execFile(ffmpeg,['-v','error','-f','rawvideo','-pix_fmt','rgb24','-s',width+'x'+height,
      '-i','pipe:0','-vf','tile='+cols+'x'+Math.ceil(slots/cols)+':padding=2','-frames:v','1',
      '-c:v','mjpeg','-q:v','3','-f','image2pipe','pipe:1'],
    { encoding:'buffer', timeout:12000, maxBuffer:3*1024*1024, signal, windowsHide:true },
    (error,bytes) => error ? reject(error) : resolve(bytes))
    child.stdin.on('error',reject)
    child.stdin.end(Buffer.concat(indices.map(frame)))
  })
  if (!bytes.length) throw new Error('画面取样失败')
  return { dataUrl:'data:image/jpeg;base64,'+bytes.toString('base64'),
    times:indices.map(time), changes:events.sort((a,b)=>a.i-b.i).map(({at,change,light})=>[at,change,light]) }
}

async function evidence(deps, { inputs, preview }, recognized) {
  const {film,ffmpeg,update,signal,isClosing}=deps
  const { fps, duration } = preview
  const speech = [], windows = [], levels = []
  const audibleItems=inputs.filter(item=>item.input&&item.probe.hasAudio&&!item.image&&!item.clip.muted&&(item.clip.volume??1)>0)
  const transcripts=await hearClips(deps,audibleItems,'配乐原声听写',(item,samples,offset,rate)=>{
    const origin=item.firstFrame/fps,volume=item.clip.volume??1
    const step=Math.max(1,Math.round(rate*.1*item.speed))
    for(let j=0;j<samples.length;j+=step){
      const end=Math.min(samples.length,j+step)
      let sum=0
      for(let k=j;k<end;k++)sum+=samples[k]**2
      levels.push({at:round(origin+(offset+j/rate)/item.speed),level:db(volume*Math.sqrt(sum/(end-j)))})
    }
  })
  for (const [i,item] of inputs.entries()) {
    signal.throwIfAborted()
    if (isClosing()) throw new Error('配乐已中断')
    if (!item.input) continue
    update({ progress:5+Math.floor(37*i/inputs.length), message:'分析画面与原声 '+(i+1)+'/'+inputs.length })
    const origin = item.firstFrame/fps
    const volume = item.clip.muted ? 0 : item.clip.volume ?? 1
    if (item.probe.hasAudio && volume > 0 && !item.image) {
      const words = transcripts.get(item) || []
      recognized?.set(item, words)
      speech.push(...timedCues(words,item,fps))
    }
    const span = item.image ? item.length : Math.min(item.expectedLength,item.length)
    const count = Math.ceil(span/16)
    for (let w=0;w<count;w++) {
      const local = span*w/count, start = origin+local
      const end = w+1===count ? origin+item.length : start+span/count
      const sample = item.image
        ? { dataUrl:'data:image/jpeg;base64,'+(await shotStill({filename:item.input,seconds:0,ffmpeg})).toString('base64'),times:[round(start)],changes:[] }
        : await sampleWindow(ffmpeg,item,local,span/count,start,fps,signal)
      const from=item.start+local*item.speed
      const length=Math.min(6,span/count*item.speed,item.effectiveEnd-from)
      const original=item.probe.hasAudio&&volume>0&&!item.image&&length>.01
        ? {file:item.input,from,length,speed:item.speed,volume} : null
      windows.push({ ...sample, clip:i+1, start:round(start), end:round(end), original })
    }
  }
  if (!windows.length) throw new Error('剪辑中没有可分析的画面')
  const subs = dialogueRows(film).map(({start,end,text})=>({ start,end,text }))
  const audible = levels.map(x=>x.level).filter(n=>n > -60).sort((a,b)=>b-a)
  const reference = audible.length ? audible[Math.floor(audible.length*.25)] : -16
  const loud = levels.filter(x=>x.level >= reference).map(x=>({start:x.at,end:x.at+.1}))
  return { windows, speech, subs, duration, fps, reference, loud }
}

module.exports = { evidence }
