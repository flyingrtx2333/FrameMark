const path=require('node:path')
const fs=require('node:fs/promises')
const {randomUUID}=require('node:crypto')
const {transitionWindows,addTransitionAudio}=require('./film-transitions.cjs')
const {renderClips}=require('./film-export-clips.cjs')
const {openFilmCache}=require('./film-export-cache.cjs')
const {hardwareEncoder,encoderArgs}=require('./film-encoder.cjs')
const {mixedAudio}=require('./film-tracks.mjs')
const {compareFrames}=require('./film-rife.cjs')
const {run,probeMedia,filmEncoding}=require('./film-media.cjs')
const {planFilm,selectExportWindow}=require('./film-plan.cjs')
const {filmCaptionPlan,cueText,saveSubtitles}=require('./film-subtitle.cjs')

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
    const parts=await renderClips({adjustment:film?.adjustment,ffmpeg,run,remote,inputs,preview,range,windows,temporary,codec,cache,progress,captionFor})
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
module.exports={exportFilm}
