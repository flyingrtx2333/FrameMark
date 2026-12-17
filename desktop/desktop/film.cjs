const path=require('node:path')
const fs=require('node:fs/promises')
const {execFile,spawn}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const {promisify}=require('node:util')
const {Readable}=require('node:stream')
const {filmResolutions,filmFrameRates,rifeRates,filmDimensions,filmTargetEdge,defaultFilmFps}=require('./film-target.mjs')
const {postRender}=require('./film-post-render.cjs')
const {loadGradeMask}=require('./film-grade-render.cjs')
const {lightCutPlan}=require('./film-light-cut.cjs')
const {captionScript}=require('./film-caption-ass.cjs')
const {serializeSubRip}=require('./subtitle-cues.cjs')
const {transitionWindows,addTransitionAudio}=require('./film-transitions.cjs')
const {bypassedFilmShotIds,isFilmClipIncluded}=require('./film-shot-participation.mjs')
const {layoutCaptions}=require('./film-captions.mjs')
const {renderClips}=require('./film-export-clips.cjs')
const {openFilmCache}=require('./film-export-cache.cjs')
const {hardwareEncoder,onBattery,encoderArgs}=require('./film-encoder.cjs')
const {mixedAudio,visibleCaptions,stackCaptions}=require('./film-tracks.mjs')
const {interpolateClip,compareFrames}=require('./film-rife.cjs')
const children=new Set()
const exec=promisify(execFile)

function run(executable,args,onTime,cwd,frames,onLog) {
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,args,{cwd,windowsHide:true})
    children.add(child)
    if (frames) {
      const masks=Readable.from(frames(),{objectMode:false})
      child.stdin.on('error',()=>masks.destroy())
      child.once('close',()=>masks.destroy())
      masks.on('error',()=>child.kill())
      masks.pipe(child.stdin)
    }
    let tail=''
    child.stderr.on('data',chunk=>{
      const text=chunk.toString('utf8')
      tail=(tail+text).slice(-8000)
      onLog?.(text)
      if(onTime){
        const matches=[...text.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)]
        const last=matches.at(-1)
        if(last)onTime(Number(last[1])*3600+Number(last[2])*60+Number(last[3]))
      }
    })
    child.once('error',()=>{children.delete(child);reject(new Error('本地视频引擎无法启动，请重新安装桌面版'))})
    child.once('close',code=>{
      children.delete(child)
      if (code===0) return resolve()
      const error=new Error(onLog?'RIFE 补帧失败，请检查显卡驱动与可用显存':'本地视频导出失败；原素材与剪辑草稿未修改')
      if (code!==null && /h264_(videotoolbox|nvenc|qsv|amf)/.test(tail) &&
          /open.*encoder|initializ.*encoder|cannot create|compression session|encode failed|error submitting|device failed/i.test(tail))
        error.hardwareFailure=true
      reject(error)
    })
  })
}
function streamEncoding(videoLine, audioLine) {
  const codec = videoLine.split('Video: ')[1]?.split(' ')[0]
  const audio = audioLine.split('Audio: ')[1]?.split(' ')[0]
  const field = (line, unit) => Number.parseFloat(line.split(',').find(item => item.trim().endsWith(unit))) || null
  const transfer = ['iec61966-2-1','bt709'].find(name => videoLine.includes('bt709/bt709/'+name))
  return {
    ...(transfer ? {transfer} : {}),
    codec: codec === 'h264' ? 'H.264' : codec?.toUpperCase(),
    videoKbps: field(videoLine, ' kb/s'),
    audio: audio?.toUpperCase(),
    sampleRate: field(audioLine, ' Hz'),
  }
}

function readMediaHeader(executable,filename){
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,['-hide_banner','-i',filename],{windowsHide:true})
    let metadata=''
    child.stderr.on('data',chunk=>{metadata=(metadata+chunk).slice(-20000)})
    child.once('error',reject)
    // -i without an output normally exits with status 1. Wait for stderr to drain.
    child.once('close',(_code,signal)=>{
      if (signal) return reject(new Error('读取素材参数已中断'))
      const match=metadata.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
      const duration=match?(Number(match[1])*3600+Number(match[2])*60+Number(match[3])):0
      const streams = metadata.split('\n').filter(line => line.trimStart().startsWith('Stream #'))
      const videoLine = streams.find(line => line.includes('Video:')) || ''
      const audioLine = streams.find(line => line.includes('Audio:')) || ''
      const dimensions=videoLine.split(',').map(field=>field.trim().split(' ')[0].split('x').map(Number))
        .find(parts=>parts.length===2&&parts.every(value=>Number.isInteger(value)&&value>0)) || [0,0]
      const fpsField=videoLine.split(',').map(field=>field.trim()).find(field=>field.endsWith(' fps'))
      const fps=Number(fpsField?.slice(0,-4))
      const copyable=videoLine.includes('Video: h264 ') && videoLine.includes('yuv420p(')
        && !metadata.includes('displaymatrix') && (!videoLine.includes('SAR ') || videoLine.includes('SAR 1:1 '))
      resolve({copyable,encoding:streamEncoding(videoLine,audioLine),hasAudio:Boolean(audioLine),duration:Number.isFinite(duration)?Math.round(duration*1000)/1000:0,
        width:dimensions[0],height:dimensions[1],fps:Number.isFinite(fps)&&fps>0?fps:null})
    })
  })
}

// Share one FFmpeg read across the inspector, export preview and actual export.
// Keep metadata in memory only. The same path can be replaced or edited in place.
const mediaHeaders = new Map()
async function probeMedia(executable,filename,withEncoding = false,checkCopy = false){
  const {dev,ino,size,mtimeNs,ctimeNs} = await fs.stat(filename,{bigint:true}).catch(cause=>{
    mediaHeaders.delete(filename)
    throw new Error('无法读取素材文件，请检查文件是否存在',{cause})
  })
  const version = [executable,dev,ino,size,mtimeNs,ctimeNs].join('|')
  let entry = mediaHeaders.get(filename)
  mediaHeaders.delete(filename)
  if (entry?.version !== version) {
    entry = {version,pending:readMediaHeader(executable,filename)}
  }
  mediaHeaders.set(filename,entry)
  if (mediaHeaders.size > 512) mediaHeaders.delete(mediaHeaders.keys().next().value)
  let info
  try {
    info = await entry.pending
    const {copyable,encoding,...base} = info
    return {...base,...(checkCopy ? {copyable} : {}),...(withEncoding ? encoding : {})}
  } finally {
    const valid = (info?.width && info.height) || (info?.hasAudio && info.duration)
    if (!valid && mediaHeaders.get(filename) === entry) mediaHeaders.delete(filename)
  }
}
function hasAudio(executable,filename){return probeMedia(executable,filename).then(info=>info.hasAudio)}
const filmEncoding = { format:'MP4', codec:'H.264', fps:30, crf:20, subtitleCrf:17, audio:'AAC', sampleRate:48000 }

async function planFilm({episode,film,store,directory,ffmpeg,shortEdge}) {
  if(!ffmpeg)throw new Error('本地视频引擎未安装')
  if(film?.texts?.length||film?.text)throw new Error('导出前请移除文字图层。字幕轨可直接导出。')
  const explicitClips=Boolean(film?.clips)
  const draftClips=film?.clips||episode.segments.map(item=>({segmentId:item.id,start:0,end:item.video?.duration_seconds||item.duration_seconds,speed:1,volume:1,full:Boolean(item.video?.output_url),planned:!item.video?.output_url}))
  const bypassed=bypassedFilmShotIds(episode.segments)
  const clips=draftClips.filter(clip=>isFilmClipIncluded(clip,bypassed))
  if(!clips.length)throw new Error(draftClips.length?'没有参与剪辑的片段':'请先添加分镜或视频')
  if(clips.length>200)throw new Error('单次最多导出 200 个片段')
  const inputs=[]
  const assets = new Map(store.list('film-asset', episode.id).map(item => [item.id, item]))
  const mediaByUrl = new Map(store.list('media').map(item => [item.url, item]))
  const probes = new Map()
  for(const clip of clips){
    if(clip.kind&&!['video','color','image'].includes(clip.kind))throw new Error('不支持的片段类型')
    if(clip.transform&&Object.entries(clip.transform).some(([key,value])=>key==='keyframes'?Object.values(value||{}).some(frames=>frames?.length):['x','y','rotation'].includes(key)?Number(value)!==0:key==='scale'?Number(value)!==100:key==='opacity'?Number(value)!==100:key==='blend'?value!=='normal':Boolean(value)))throw new Error('此版本暂不支持导出变换或关键帧，请恢复默认变换后导出；草稿已保留')
    const segment=episode.segments.find(item=>item.id===clip.segmentId),asset=assets.get(clip.mediaId)
    const saved = clip.exportId && store.get(clip.exportId)
    const savedUrl = saved?.job_type === 'VIDEO_EXPORT' && saved.episode_id === episode.id && saved.status === 'DONE'
      ? saved.result_json?.output_url : null
    const image = clip.kind === 'image'
    const url = clip.mediaId ? asset?.url : clip.exportId ? savedUrl : image ? segment?.frame_url : segment?.video?.output_url
    if(clip.kind==='color'||(!image&&segment&&!url&&!clip.mediaId&&!clip.exportId)){
      inputs.push({clip,segment,probe:{duration:0,width:0,height:0,hasAudio:false}})
      continue
    }
    // Earlier imports stored the file only as a film-asset.
    const media = asset || mediaByUrl.get(url)
    if(!url || !media || (media.mime_type && !media.mime_type.startsWith(image ? 'image/' : 'video/')))throw new Error('片段素材不在本机工作区，请重新导入')
    const input=path.join(directory,'media',path.basename(media.url))
    if (!probes.has(input)) probes.set(input, await probeMedia(ffmpeg,input,false,true))
    const probe=probes.get(input)
    if(!probe.width||!probe.height)throw new Error('无法读取片段分辨率，请检查视频素材')
    inputs.push({clip,segment,asset,input,probe})
  }
  const shortSide = ({probe}) => Math.min(probe.width,probe.height)
  const sourceShortEdge=Math.max(0,...inputs.filter(item=>item.clip.kind!=='image').map(shortSide))
    || Math.min(1080,Math.max(480,...inputs.map(shortSide)))
  const target = film?.targetShortEdge == null ? null : filmTargetEdge(film.targetShortEdge)
  if (target != null && !Object.hasOwn(filmResolutions,target)) throw new Error('导出分辨率无效')
  const selectedShortEdge=shortEdge??target??sourceShortEdge
  if(!Number.isFinite(selectedShortEdge)||selectedShortEdge<=0)throw new Error('导出分辨率无效')
  const [width,height] = filmDimensions(selectedShortEdge,film?.ratio || episode.project.aspect_ratio)
  const editFps = film?.fps ?? (target == null ? filmEncoding.fps : defaultFilmFps)
  if (!filmFrameRates.includes(editFps)) throw new Error('导出帧率无效')
  const fps = film?.rifeFps ?? editFps
  if (film?.rifeFps != null && !rifeRates.includes(fps)) throw new Error('补帧仅支持 48 或 60 FPS')
  let frames = 0, editFrames = 0
  for (const item of inputs) {
    const { clip, segment, input, probe } = item
    const actualDuration=probe.duration||Number(segment?.video?.duration_seconds||segment?.duration_seconds)||5
    const start=Math.max(0,Number(clip.start)||0)
    const storedEnd=Number(segment?.video?.duration_seconds||segment?.duration_seconds||0)
    const image=clip.kind==='image'
    const planned=!input||image
    const margin=film?.fps == null ? .05 : .5 / editFps
    const isUntrimmedEnd=clip.full!==false&&!planned&&(clip.full||(!explicitClips)||(storedEnd>0&&Math.abs((Number(clip.end)||0)-storedEnd)<=margin&&actualDuration>storedEnd)||(Number(clip.end)>=actualDuration-margin))
    const effectiveEnd=planned?Number(clip.end):isUntrimmedEnd?actualDuration:Math.min(actualDuration,Math.max(start+(film?.fps == null ? .04 : 1/editFps),Number(clip.end)||actualDuration))
    const speed=Math.max(.25,Math.min(4,Number(clip.speed)||1))
    const expectedLength=(effectiveEnd-start)/speed
    if(!Number.isFinite(expectedLength)||expectedLength<=0||expectedLength>3600)throw new Error('片段时长无效')
    // Preserve the original edit clock, including its frame rounding at every cut.
    editFrames += Math.max(1, Math.round(expectedLength * editFps))
    const count = Math.max(1, Math.round(editFrames * fps / editFps) - frames)
    item.sourceRate = input && !image && start < actualDuration && probe.fps ? probe.fps * speed : 0
    item.interpolate = Boolean(film?.rifeFps && item.sourceRate > 0 && item.sourceRate < fps - .001)
    item.firstFrame = frames
    frames += count
    Object.assign(item, { actualDuration, start, image, planned, isUntrimmedEnd, effectiveEnd, speed, expectedLength, length: count / fps })
  }
  const duration = frames / fps
  const subtitleCount = clipSubtitleCues(visibleCaptions(film), duration).length
  const preview = {
    width, height, fps, duration, clipCount: clips.length, subtitleCount,
    baseCrf: filmEncoding.crf,
    clipIds: clips.map(clip=>clip.id),
    clipRates: inputs.map(item=>item.sourceRate),
    clipEnds: inputs.map(item => (item.firstFrame + Math.round(item.length * fps)) / fps),
    cueRanges: visibleCaptions(film).map(c => [c.start,c.end]),
    format: filmEncoding.format, codec: filmEncoding.codec,
    crf: subtitleCount ? filmEncoding.subtitleCrf : filmEncoding.crf,
    audio: filmEncoding.audio, sampleRate: filmEncoding.sampleRate,
  }
  return { inputs, clips, preview }
}

async function previewFilmExport(options) {
  const {preview}=await planFilm(options)
  const hardware=await hardwareEncoder(options.ffmpeg,preview)
  return {...preview,hardware,exportMode:hardware && onBattery() ? 'fast' : 'quality'}
}

// Render whole boundary clips so their motion, grading and transitions keep the original clock.
function selectExportWindow(plan, film) {
  if (!film?.exportRange) return plan
  const { start, end } = film.exportRange
  const { fps, duration } = plan.preview
  const from = Math.round(start * fps), to = Math.round(end * fps)
  if (![start,end].every(Number.isFinite) || start < 0 || to > Math.round(duration * fps) || from >= to)
    throw new Error('导出范围无效，请重新选择起点和终点')
  if (!from && to === Math.round(duration * fps)) return plan
  let first = plan.inputs.findLastIndex(item => item.firstFrame <= from)
  let last = plan.inputs.findLastIndex(item => item.firstFrame < to)
  for (const cut of transitionWindows(plan.clips,plan.inputs.map(item=>item.length),film.transitions)) {
    if (cut.time - cut.half < to / fps && cut.time + cut.half > from / fps) {
      first = Math.min(first,cut.index)
      last = Math.max(last,cut.index+1)
    }
  }
  const inputs = plan.inputs.slice(first,last+1)
  const range = {start:from/fps,end:to/fps,origin:inputs[0].firstFrame/fps,length:(to-from)/fps}
  return {inputs,clips:inputs.map(item=>item.clip),preview:plan.preview,range}
}

async function exportFilm(options) {
  const {film,store,directory,ffmpeg,onProgress} = options
  const plan = await planFilm(options)
  const selected = selectExportWindow(plan,film)
  if (film?.rifeFps && !selected.inputs.some(item=>item.interpolate)) throw new Error('所选范围没有需要补帧的视频')
  if (!film?.compareRife) return renderFilm(options,selected)
  const { exportRange } = film
  const { fps, clipEnds } = plan.preview
  const first = clipEnds.findIndex(end => Math.round(end*fps) > Math.round(exportRange?.start*fps))
  if (!film.rifeFps || !exportRange || first < 0 || Math.round(exportRange.end*fps) > Math.round(clipEnds[first]*fps))
    throw new Error('请选择单个视频片段进行补帧对比')
  const step = (start,span) => patch => onProgress?.({...patch,progress:Math.round(start+patch.progress*span)})
  const baseline = {...options,film:{...film,rifeFps:null,compareRife:false},onProgress:step(0,.1)}
  const before = await renderFilm(baseline,selectExportWindow(await planFilm(baseline),baseline.film))
  const after = await renderFilm({...options,onProgress:step(10,.8)},selected)
  onProgress?.({progress:91,message:'正在合成补帧对比'})
  const temporary = await fs.mkdtemp(path.join(directory,'compare-'))
  try {
    const name = randomUUID()+'.mp4', output = path.join(temporary,name)
    const file = result => path.join(directory,'media',path.basename(result.output_url))
    await compareFrames({run,ffmpeg,before:file(before),after:file(after),output,temporary,
      width:after.width,height:after.height,editFps:before.fps,fps,
      encoder:encoderArgs(after.encoder==='copy'?'libx264':after.encoder,filmEncoding.subtitleCrf,after),duration:selected.range?.length ?? plan.preview.duration})
    const {size} = await fs.stat(output)
    await fs.rename(output,path.join(directory,'media',name))
    const url = '/media/'+name
    store.put('media',{url,name,mime_type:'video/mp4',size})
    return {...after,comparison:{output_url:url,before_url:before.output_url,before_fps:before.fps,clipId:plan.clips[first].id}}
  } finally {
    await fs.rm(temporary,{recursive:true,force:true})
  }
}

function rifeInput(result,fps) {
  return result.video ? ['-i',result.video] : ['-framerate',String(fps),'-start_number','1','-i',result.sequence]
}
function filmCaptionPlan(film,episode,range,duration) {
  const offset=range?.start || 0
  const visible=visibleCaptions(film)
  const cues=stackCaptions(clipSubtitleCues(visible.map(c=>({...c,start:c.start-offset,end:c.end-offset})),duration))
  if (!cues.length) return {cues}
  const styled=film.subtitleTracks?.some(track=>track.style && !track.hidden)
  const layout={...film,ratio:film.ratio || episode.project.aspect_ratio}
  // Layout all tracks once. Keep absolute cue times so writing and fades carry through edits.
  const rows=styled ? layoutCaptions(layout) : visible
  function captionFor(start,end) {
    const active=rows.filter(c=>c.start<end && c.end>start && c.text?.trim())
    if (!active.length) return null
    if (styled) return {file:'captions.ass',filter:'subtitles=filename=captions.ass',text:captionScript(layout,Infinity,active)}
    const text=cueText(stackCaptions(clipSubtitleCues(active,Infinity)))
    return text ? {file:'captions.srt',filter:filmSubtitleFilter,text} : null
  }
  return {cues,captionFor}
}

function cueText(cues) {
  return serializeSubRip(cues.map(cue=>({startSeconds:cue.start_ms/1000,endSeconds:cue.end_ms/1000,text:cue.text})))
}

async function renderFilm(options,selection) {
  try {
    return await encodeFilm(options,selection)
  } catch (error) {
    if (!error.hardwareFailure || options.film?.exportMode!=='fast') throw error
    // Restart with one codec for the whole timeline. Reuse the PCM and motion caches.
    options.onProgress?.({progress:1,message:'硬件编码中断，切换高画质'})
    return encodeFilm({...options,film:{...options.film,exportMode:'quality'}},selection)
  }
}

async function encodeFilm({film,store,directory,episode,ffmpeg,onProgress,remote}, {inputs,clips,preview,range}) {
  const {width,height,fps}=preview
  const duration=range?.length ?? preview.duration
  const {cues,captionFor}=filmCaptionPlan(film,episode,range,duration)
  const fast=film?.exportMode==='fast'
  const hardware=fast && await hardwareEncoder(ffmpeg,preview)
  const codec=hardware || 'libx264'
  const temporary=await fs.mkdtemp(path.join(directory,'render-'))
  const cache=await openFilmCache(directory)
  let lastProgress=0, lastMessage
  function report(progress,message) {
    const next=Math.max(lastProgress,Math.min(99,Math.round(progress)))
    if (next===lastProgress && message===lastMessage) return
    lastProgress=next
    lastMessage=message
    onProgress?.({progress:lastProgress,message})
  }
  function progress(index,fraction,rife) {
    const label=rife!=null ? `RIFE 补帧 ${index+1}/${clips.length} · ${rife}%` : `正在处理片段 ${index+1}/${clips.length}`
    report(2+86*(index+fraction)/clips.length,label)
  }
  try {
    report(2,fast && !hardware ? '硬件编码不可用，已切换高画质' : `准备合并 ${clips.length} 个视频片段`)
    const windows=transitionWindows(clips,inputs.map(i=>i.length),film?.transitions)
    const parts=await renderClips({ffmpeg,run,remote,inputs,preview,range,windows,temporary,codec,cache,progress,captionFor})
    const skip=range ? range.start-range.origin : 0
    const sounds=windows.filter(w=>w.sound && w.time+w.half>skip && w.time-w.half<skip+duration)
      .map(w=>({...w,time:w.time-skip}))
    const timeline=inputs.flatMap(({asset,segment,clip,image,length,firstFrame})=>{
      const at=firstFrame/fps
      const included=range ? Math.min(at+length,range.end)-Math.max(at,range.start) : length
      return included>1e-7 ? [{segment_id:asset ? null : segment?.id ?? null,duration_seconds:included,
        label:asset?.name || (clip.kind==='color' ? '纯黑' : image ? '分镜图' : '')}] : []
    })
    report(90,parts.stats.cached ? '正在合并音画 · 已复用 '+parts.stats.cached+' 个片段' : '正在合并音画')
    const clean=path.join(temporary,'master.mp4')
    await composeFilmTracks({ffmpeg,store,directory,episode,film,sounds,parts,output:clean,temporary,duration,range})
    async function publish(file) {
      const name=randomUUID()+'.mp4', url='/media/'+name
      const {size}=await fs.stat(file)
      await fs.rename(file,path.join(directory,'media',name))
      store.put('media',{url,name,mime_type:'video/mp4',size})
      return url
    }
    const output=parts.title ? path.join(temporary,'titled.mp4') : clean
    if (parts.title) {
      report(95,'正在封装字幕版')
      await run(ffmpeg,['-nostdin','-f','concat','-safe','0','-i',parts.title,'-i',clean,
        '-map','0:v:0','-map','1:a:0','-c','copy','-movflags','+faststart',output])
    }
    const result=await probeMedia(ffmpeg,output)
    if (result.width!==width || result.height!==height || !result.hasAudio || Math.abs(result.duration-duration)>.04+1/fps)
      throw new Error('成片参数与剪辑不符，原素材与剪辑已保留')
    let captions
    if (parts.title) {
      const saved=await saveSubtitles(cueText(cues),directory,store)
      captions={...saved,burned_subtitle_url:saved.subtitle_url,subtitle_base_url:await publish(clean),
        subtitle_cues:cues,subtitle_cue_count:cues.length,subtitle_source:'edited',subtitle_status:'READY'}
    }
    return {output_url:await publish(output),duration_seconds:Math.round(result.duration*100)/100,width,height,fps,timeline,
      encoder:parts.stats.copied?'copy':codec,render_stats:parts.stats,
      ...(film?.rifeFps ? {interpolation:{model:'RIFE 4.6',clips:parts.interpolated}} : {}),
      ...(range ? {export_range:{start:range.start,end:range.end}} : {}),...captions}
  } finally {
    await fs.rm(temporary,{recursive:true,force:true})
    await cache.prune()
  }
}
const filmSubtitleStyle = `FontName=${process.platform === 'win32' ? 'Microsoft YaHei' : 'Hiragino Sans GB'},FontSize=15,Bold=1,Outline=1.5,Shadow=0,MarginV=18,Alignment=2`
const filmSubtitleFilter = `subtitles=filename=captions.srt:force_style='${filmSubtitleStyle}'`

function clipSubtitleCues(captions, duration) {
  if (captions.length > 240) throw new Error('字幕最多 240 条')
  return captions.flatMap(cue => {
    const start = Math.max(0, Math.round(Number(cue.start) * 1000))
    const end = Math.min(Math.round(Number(cue.end) * 1000), Math.round(duration * 1000))
    const text = String(cue.text || '').trim()
    return Number.isFinite(start) && Number.isFinite(end) && start < end && text
      ? [{ start_ms:start, end_ms:end, text:text.slice(0,500) }] : []
  })
}

async function composeFilmTracks({ffmpeg,store,directory,episode,film,sounds,parts,output,temporary,duration,range}) {
  const args=['-nostdin','-f','concat','-safe','0',...(parts.stats.copied?['-auto_convert','0']:[]),'-i',parts.clean,'-f','concat','-safe','0','-i',parts.audio]
  const filters=[], labels=['[1:a]']
  const tracks=mixedAudio(film)
  if(tracks.length>30)throw new Error('附加音轨最多 30 段')
  const assets=new Map(store.list('film-asset',episode.id).map(asset=>[asset.id,asset]))
  let inputIndex=2
  for(const track of tracks){
    if(track.muted)continue
    const asset=assets.get(track.mediaId)
    if(asset?.kind!=='audio')throw new Error('音频素材不存在，请重新导入')
    const start=Number(track.start),end=Number(track.end),offset=Number(track.offset ?? 0)
    const volume=Number(track.volume ?? 1)
    if(![start,end,offset,volume].every(Number.isFinite)||start<0||end<=start||end>900||offset<0||offset>3600||volume<0||volume>1)throw new Error('附加音轨参数无效')
    const origin = range?.start || 0
    if (range && (offset >= range.end || offset + end - start <= range.start)) continue
    args.push('-i',path.join(directory,'media',path.basename(asset.url)))
    const length=end-start
    const fadeIn=Math.min(length,Math.max(0,Number(track.fadeIn)||0))
    const fadeOut=Math.min(length,Math.max(0,Number(track.fadeOut)||0))
    const label=`[track${inputIndex}]`
    const chain=[`atrim=start=${start}:end=${end}`,'asetpts=PTS-STARTPTS',`volume=${volume}`]
    if(fadeIn)chain.push(`afade=t=in:d=${fadeIn}`)
    if(fadeOut)chain.push(`afade=t=out:st=${length-fadeOut}:d=${fadeOut}`)
    if (offset < origin) chain.push(`atrim=start=${origin-offset}`,'asetpts=PTS-STARTPTS')
    chain.push('aresample=48000',`adelay=${Math.round(Math.max(0,offset-origin)*48000)}S:all=1`)
    filters.push(`[${inputIndex}:a]${chain.join(',')}${label}`)
    labels.push(label)
    inputIndex++
  }
  if(sounds.length)labels.push(...await addTransitionAudio(args,filters,inputIndex,sounds,temporary))
  let audioMap='1:a:0'
  if(labels.length>1){
    // Mix through the last stem before matching the picture's exact sample count.
    // Ending amix on the first AAC input can discard the tail of a music track.
    const samples=Math.round(duration*filmEncoding.sampleRate)
    filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:normalize=0,apad=whole_len=${samples},atrim=end_sample=${samples},alimiter=limit=0.95:level=0:latency=1[a]`)
    args.push('-filter_complex_threads','1','-filter_complex',filters.join(';'))
    audioMap='[a]'
  }
  await run(ffmpeg,[...args,'-map','0:v:0','-map',audioMap,'-c:v','copy','-c:a','aac','-ar','48000','-ac','2',
    '-t',String(duration),'-movflags','+faststart',output],null,temporary)
}

async function exportStoryboardPreview({episode,settings,images,subtitles,store,directory,ffmpeg,onProgress}) {
  if (!ffmpeg) throw new Error('本地视频引擎未安装')
  const [width,height] = episode.project.aspect_ratio === '9:16' ? [480,854] : episode.project.aspect_ratio === '1:1' ? [480,480] : [854,480]
  const fps = 24
  const shotSettings = settings?.shots || {}
  const media = new Map(store.list('media').map(item => [item.url,item.mime_type]))
  function localMedia(url,kind) {
    if (!url) return null
    if (!/^\/media\/[a-f0-9-]+\.(png|jpe?g|webp|mp3|wav)$/i.test(url) || !media.get(url)?.startsWith(kind + '/')) {
      throw new Error('预演素材不在本机工作区，请重新导入')
    }
    return path.join(directory,'media',path.basename(url))
  }
  const clips = episode.segments.map(shot => {
    const edit = shotSettings[shot.id] || {}
    const seconds = Math.max(0.25, Number(shot.duration_seconds) || 5)
    const frames = Math.round(seconds * fps)
    if (!Number.isFinite(frames) || frames > 60 * 60 * fps) throw new Error('分镜时长无效')
    const cut = Math.min(frames - 3, Math.max(3, Math.round((edit.cut ?? seconds / 2) * fps) || 3))
    return {segmentId:shot.id, start:0, end:frames / fps, cut,
      image:localMedia(shot.frame_url || images?.[`storyboard:${shot.id}`]?.url,'image'),
      insert:localMedia(edit.insert?.url,'image'), audio:localMedia(edit.audio?.url,'audio')}
  })
  if (settings?.whiteout) clips.push({start:0,end:0.5,whiteout:true})
  const temporary = await fs.mkdtemp(path.join(directory,'preview-'))
  const outputName = randomUUID() + '.mp4'
  const output = path.join(directory,'media',outputName)
  const paths = []
  try {
    for (const [index,clip] of clips.entries()) {
      onProgress?.({ progress: Math.max(2, Math.round((index / Math.max(1, clips.length)) * 88)), message: `正在生成预演 ${index + 1}/${clips.length}` })
      const frames = Math.round(clip.end * fps)
      const picture = (input,length,color) => input
        ? ['-protocol_whitelist','file','-f','image2','-loop','1','-framerate',String(fps),'-t',String(length / fps),'-i',input]
        : ['-f','lavfi','-i',`color=c=${color}:s=${width}x${height}:r=${fps}:d=${length / fps}`]
      const scale = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`
      const input = picture(clip.image, clip.insert ? clip.cut : frames, clip.whiteout ? 'white' : 'black')
      if (clip.insert) input.push(...picture(clip.insert,frames - clip.cut,'black'))
      const audioIndex = clip.insert ? '2:a:0' : '1:a:0'
      const video = clip.insert
        ? ['-filter_complex',`[0:v]${scale}[base];[1:v]${scale}[insert];[base][insert]concat=n=2:v=1:a=0[picture]`,'-map','[picture]']
        : ['-vf',scale,'-map','0:v:0']
      const audio = clip.audio
        ? ['-protocol_whitelist','file','-f',path.extname(clip.audio).slice(1).toLowerCase(),'-i',clip.audio]
        : ['-f','lavfi','-i','anullsrc=channel_layout=stereo:sample_rate=48000']
      const file = path.join(temporary,`${index}.mp4`)
      await run(ffmpeg,['-nostdin','-filter_threads','1','-filter_complex_threads','1',...input,...audio,...video,'-map',audioIndex,'-af','apad',
        '-t',String(clip.end),'-r',String(fps),'-c:v','libx264','-threads','2','-preset','fast','-crf','20','-c:a','aac','-ac','2','-ar','48000',file])
      paths.push(file)
    }
    const list = path.join(temporary,'clips.txt')
    await fs.writeFile(list,paths.map((_,index)=>`file '${index}.mp4'`).join('\n'))
    await run(ffmpeg,['-nostdin','-f','concat','-safe','1','-i',list,'-c','copy','-movflags','+faststart',output])
    const stat = await fs.stat(output)
    const subtitle = subtitles ? await writeSubtitles({episode,film:{clips},store,directory}) : {}
    store.put('media',{url:'/media/'+outputName,name:'分镜预演.mp4',mime_type:'video/mp4',size:stat.size})
    return {output_url:'/media/'+outputName,...subtitle}
  } catch (error) {
    await fs.rm(output,{force:true})
    throw error
  } finally {
    await fs.rm(temporary,{recursive:true,force:true})
  }
}
async function writeSubtitles({episode,film,store,directory}){
  const clips = film?.clips || episode.segments.filter(item=>item.video?.output_url).map(item=>({segmentId:item.id,start:0,end:item.video.duration_seconds||item.duration_seconds,speed:1}))
  const lines=[]
  const stamp=value=>{const ms=Math.round(value*1000);return `${String(Math.floor(ms/3600000)).padStart(2,'0')}:${String(Math.floor(ms/60000)%60).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')},${String(ms%1000).padStart(3,'0')}`}
  let offset=0
  for(const clip of clips){const segment=episode.segments.find(item=>item.id===clip.segmentId),duration=(Number(clip.end)-Number(clip.start||0))/Number(clip.speed||1),text=segment?.dialogue?.trim();if(text)lines.push(`${lines.length+1}\n${stamp(offset)} --> ${stamp(offset+duration)}\n${text}\n`);offset+=duration}
  return lines.length ? saveSubtitles(lines.join('\n'), directory, store) : {}
}

async function saveSubtitles(text, directory, store) {
  const name = randomUUID() + '.srt'
  const url = '/media/' + name
  await fs.writeFile(path.join(directory, 'media', name), text, { encoding: 'utf8', mode: 0o600 })
  store.put('media', { url, name, mime_type: 'application/x-subrip', size: Buffer.byteLength(text) })
  return { subtitle_url: url }
}

async function burnFilmSubtitles({ source, subtitle, duration, directory, store, ffmpeg, onProgress, script = undefined, offset = 0, encoder }) {
  if (!ffmpeg) throw new Error('本地视频引擎未安装')
  const temporary = await fs.mkdtemp(path.join(directory, 'subtitles-'))
  try {
    if (script) await fs.writeFile(path.join(temporary,'captions.ass'),script)
    else await fs.copyFile(path.join(directory, 'media', path.basename(subtitle)), path.join(temporary, 'captions.srt'))
    const output = path.join(temporary, 'output.mp4')
    onProgress?.({ progress: 1, message: '正在添加字幕' })
    const preferHardware=encoder?.startsWith('h264_') || ((!encoder || encoder==='copy') && onBattery())
    const info=preferHardware ? await probeMedia(ffmpeg,source) : null
    let codec=(info?.fps && await hardwareEncoder(ffmpeg,info)) || 'libx264'
    const encode=()=>run(ffmpeg, [
      '-y', '-nostdin', '-i', source, '-vf', script ? (offset ? `setpts=PTS+${offset}/TB,subtitles=filename=captions.ass,setpts=PTS-STARTPTS` : 'subtitles=filename=captions.ass') : filmSubtitleFilter,
      '-map', '0:v:0', '-map', '0:a?', ...encoderArgs(codec,filmEncoding.subtitleCrf,info||{}),
      '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough', '-enc_time_base', '-1',
      '-c:a', 'copy', '-movflags', '+faststart', output,
    ], seconds => {
      if (duration > 0) onProgress?.({ progress: Math.min(99, Math.round(seconds / duration * 98) + 1) })
    }, temporary)
    try { await encode() } catch (error) {
      if (!error.hardwareFailure || codec==='libx264') throw error
      codec='libx264'
      await encode()
    }
    const name = randomUUID() + '.mp4'
    const url = '/media/' + name
    const { size } = await fs.stat(output)
    const destination = path.join(directory, 'media', name)
    await fs.rename(output, destination)
    try {
      store.put('media', { url, name, mime_type: 'video/mp4', size })
    } catch (error) {
      await fs.rm(destination, { force: true })
      throw error
    }
    return { output_url: url, burned_subtitle_url: subtitle, encoder:codec }
  } finally {
    await fs.rm(temporary, { recursive: true, force: true })
  }
}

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
async function shotReviewFrames({ filename, ffmpeg, detailed = false, centerSeconds = undefined, cut = undefined }) {
  const { duration } = await probeMedia(ffmpeg, filename)
  if (!duration) return null
  const windowed = Number.isFinite(centerSeconds)
  const end = Math.min(duration,cut?.end ?? duration)
  const span = windowed ? Math.min(3,duration) : end - (cut?.start || 0)
  if (span <= 0) return null
  const start = windowed ? Math.min(duration-span,Math.max(0,centerSeconds-span/2)) : cut?.start || 0
  const slots = windowed ? 6 : detailed ? 8 : 4
  const interval = (span - Math.min(cut ? 0.15 : 0.4,span / 8)) / (slots-1)
  const filter = `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${interval})',scale=512:384:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,tile=${slots/2}x2:padding=4`
  const { stdout } = await exec(ffmpeg, ['-nostdin','-loglevel','error','-protocol_whitelist','file',...(start ? ['-ss',String(start)] : []),'-i',filename,
    '-map','0:v:0','-an','-vf',cut ? 'trim=duration='+span+','+filter : filter,'-frames:v','1','-c:v','mjpeg','-q:v','3','-f','image2pipe','pipe:1'],
  { encoding:'buffer', maxBuffer:4 * 1024 * 1024, timeout:20000, windowsHide:true })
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
// A take is the full source. Trim, speed, captions and audio mixing belong to the timeline.
async function renderRifeTake({filename,output,fps,ffmpeg,onTime,remote,info}) {
  const probe=info || await probeMedia(ffmpeg,filename,true)
  const {width,height,duration,transfer}=probe
  if (!width || !height || !duration || !probe.fps) throw new Error('无法读取原视频参数')
  if (!rifeRates.includes(fps) || fps<=probe.fps) throw new Error('请选择高于源帧率的补帧档位')
  const item={input:filename,probe,start:0,actualDuration:duration,effectiveEnd:duration,speed:1,length:duration}
  const result=await interpolateClip({item,fps,directory:path.dirname(output),ffmpeg,run,remote,
    progress:value=>onTime?.(.9*value)})
  const color=transfer ? ['-colorspace','bt709','-color_trc',transfer,'-color_primaries','bt709','-color_range','tv'] : []
  const encoder=result.video ? ['-c:v','copy'] : ['-c:v','libx264','-crf','15','-preset','fast','-pix_fmt','yuv420p',...color]
  await run(ffmpeg,['-nostdin',...rifeInput(result,fps),'-i',filename,'-map','0:v:0','-map','1:a?',...encoder,
    '-c:a','copy','-movflags','+faststart',output],time=>onTime?.(.9+.1*time/duration))
  const rendered=await probeMedia(ffmpeg,output,true)
  if (rendered.fps!==fps || rendered.width!==width || rendered.height!==height || rendered.hasAudio!==probe.hasAudio
    || Math.abs(rendered.duration-duration)>.01+.5/fps) throw new Error('补帧版与原片参数不符')
  return {width,height,duration:rendered.duration,sourceFps:probe.fps,fps,cuts:result.cuts,frames:result.frames,
    device:remote?'remote':'local',...(remote && {host:remote.host,gpu:result.gpu})}
}
// Local candidate from an existing shot. Preserve its source dimensions, cadence and audio.
async function renderPostTake({filename,output,post,lightCut,ffmpeg,onTime}) {
  const info=await probeMedia(ffmpeg,filename,true)
  const {width,height,fps,duration,transfer}=info
  if (!width || !height || !fps || fps>240 || !duration) throw new Error('无法读取原视频参数')
  const atlas=lightCut ? null : await loadGradeMask(post,filename,ffmpeg)
  const plan=lightCut ? lightCutPlan(lightCut,info) : postRender(post,{width,height,fps,length:duration,bt709:!!transfer,atlas})
  if (!plan.filters.length) throw new Error('请选择后期效果')
  const color=transfer ? ['-colorspace','bt709','-color_trc',transfer,'-color_primaries','bt709','-color_range','tv'] : []
  await run(ffmpeg,['-nostdin','-i',filename,...plan.args,'-filter_complex','[0:v:0]'+plan.filters.join(',')+'[post]',
    '-map','[post]','-map','0:a?','-t',String(duration),...color,'-c:v','libx264','-crf','15','-preset','fast','-c:a','copy','-movflags','+faststart',output],
    time=>onTime?.(time/duration),undefined,plan.frames)
  const rendered=await probeMedia(ffmpeg,output,true)
  if ((transfer && rendered.transfer!==transfer) || rendered.width!==width || rendered.height!==height || rendered.hasAudio!==info.hasAudio
    || Math.abs(rendered.fps-fps)>.02 || Math.abs(rendered.duration-duration)>.01+.5/fps) throw new Error('后期片段与原片参数不符')
  return rendered
}
async function editVideoClip({ filename, mode, startSeconds, endSeconds, totalDuration, directory, ffmpeg }) {
  if (!ffmpeg) throw new Error('本地视频引擎未安装')
  const probe = await probeMedia(ffmpeg, filename)
  const start = Math.max(0, Number(startSeconds) || 0)
  const total = Math.max(start + 0.01, probe.duration || Number(totalDuration) || Number(endSeconds) || 1)
  const end = Math.min(total, Math.max(start + 0.01, Number(endSeconds) || total))
  const slices = mode === 'KEEP_RANGE'
    ? [{ start, duration: Math.max(0.05, end - start), toEnd: end >= total - 0.02 }]
    : [
        ...(start > 0.02 ? [{ start: 0, duration: start, toEnd: false }] : []),
        ...(total - end > 0.02 ? [{ start: end, duration: total - end, toEnd: true }] : []),
      ]
  if (!slices.length) throw new Error('剪辑后没有可保留的片段')
  const temporary = await fs.mkdtemp(path.join(directory, 'edit-'))
  try {
    const audio = probe.hasAudio
    const parts = []
    for (const [index, slice] of slices.entries()) {
      const partPath = path.join(temporary, `${index}.mp4`)
      const sliceDur = slice.toEnd ? Math.max(0.1, total - slice.start) : slice.duration
      const filterComplex = audio
        ? `[0:v:0]setpts=PTS-STARTPTS[v];[0:a:0]asetpts=PTS-STARTPTS,apad=whole_dur=${(sliceDur + 0.5).toFixed(3)}[a]`
        : '[0:v:0]setpts=PTS-STARTPTS[v]'
      await run(ffmpeg, [
        '-y', '-nostdin', ...(slice.start > 0 ? ['-ss', String(slice.start)] : []), '-i', filename,
        ...(slice.toEnd ? [] : ['-t', String(slice.duration)]),
        ...(audio ? ['-filter_complex', filterComplex, '-map', '[v]', '-map', '[a]', '-shortest', '-c:a', 'aac', '-ar', '48000'] : ['-vf', 'setpts=PTS-STARTPTS', '-an']),
        '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
        partPath,
      ])
      parts.push(partPath)
    }
    let output = parts[0]
    if (parts.length > 1) {
      const list = path.join(temporary, 'clips.txt')
      output = path.join(temporary, 'edited.mp4')
      await fs.writeFile(list, parts.map((_, index) => `file '${index}.mp4'`).join('\n'))
      await run(ffmpeg, ['-y', '-nostdin', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', output])
    }
    const editedProbe = await probeMedia(ffmpeg, output)
    return { bytes: await fs.readFile(output), durationSeconds: editedProbe.duration || 0 }
  } finally {
    await fs.rm(temporary, { recursive: true, force: true })
  }
}
module.exports={planFilm,renderRifeTake,renderPostTake,exportFilm,previewFilmExport,exportStoryboardPreview,burnFilmSubtitles,saveSubtitles,extractAudio,referenceVideo,editVideoClip,probeMedia,videoThumbnail,shotReviewFrames,shotCutFrames,shotStill,videoTailFrame,muteVideo,cancelAll:()=>{for(const child of children)child.kill()}}
