const path=require('node:path')
const fs=require('node:fs/promises')
const os=require('node:os')
const {execFile,spawn}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const {promisify}=require('node:util')
const {Readable}=require('node:stream')
const {postRender}=require('./film-post-render.cjs')
const {lightCutPlan}=require('./film-light-cut.cjs')
const {sshArgs}=require('./local-h3.cjs')
const {validUpscaleHost}=require('./video-upscale.cjs')
const {serializeSubRip}=require('./subtitle-cues.cjs')
const {transitionWindows,renderTransitions,addTransitionAudio}=require('./film-transitions.cjs')
const {bypassedFilmShotIds,isFilmClipIncluded}=require('./film-shot-participation.mjs')
const {filmLookFilters}=require('./film-look.mjs')
const {mixedAudio,visibleCaptions,stackCaptions}=require('./film-tracks.mjs')
const {rifeRates}=require('./film-target.mjs')
const {interpolateClip}=require('./film-rife.cjs')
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
    child.once('exit',code=>{children.delete(child);code===0?resolve():reject(new Error('本地视频导出失败；原素材与剪辑草稿未修改'))})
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
    if (!probes.has(input)) probes.set(input, await probeMedia(ffmpeg,input))
    const probe=probes.get(input)
    if(!probe.width||!probe.height)throw new Error('无法读取片段分辨率，请检查视频素材')
    inputs.push({clip,segment,asset,input,probe})
  }
  const shortSide = ({probe}) => Math.min(probe.width,probe.height)
  const sourceShortEdge=Math.max(0,...inputs.filter(item=>item.clip.kind!=='image').map(shortSide))
    || Math.min(1080,Math.max(480,...inputs.map(shortSide)))
  const selectedShortEdge=shortEdge??sourceShortEdge
  if(!Number.isFinite(selectedShortEdge)||selectedShortEdge<=0)throw new Error('导出分辨率无效')
  const evenShortEdge=Math.ceil(selectedShortEdge/2)*2
  const ratio=film?.ratio||episode.project.aspect_ratio,longEdge=Math.ceil(evenShortEdge*16/9/16)*16
  const [width,height]=ratio==='9:16'?[evenShortEdge,longEdge]:ratio==='1:1'?[evenShortEdge,evenShortEdge]:[longEdge,evenShortEdge]
  const { fps } = filmEncoding
  let frames = 0
  for (const item of inputs) {
    const { clip, segment, input, probe } = item
    const actualDuration=probe.duration||Number(segment?.video?.duration_seconds||segment?.duration_seconds)||5
    const start=Math.max(0,Number(clip.start)||0)
    const storedEnd=Number(segment?.video?.duration_seconds||segment?.duration_seconds||0)
    const image=clip.kind==='image'
    const planned=clip.planned||!input||image
    const isUntrimmedEnd=clip.full!==false&&!planned&&(clip.full||(!explicitClips)||(storedEnd>0&&Math.abs((Number(clip.end)||0)-storedEnd)<=0.05&&actualDuration>storedEnd)||(Number(clip.end)>=actualDuration-0.05))
    const effectiveEnd=planned?Number(clip.end):isUntrimmedEnd?actualDuration:Math.min(actualDuration,Math.max(start+0.04,Number(clip.end)||actualDuration))
    const speed=Math.max(.25,Math.min(4,Number(clip.speed)||1))
    const expectedLength=(effectiveEnd-start)/speed
    if(!Number.isFinite(expectedLength)||expectedLength<=0||expectedLength>3600)throw new Error('片段时长无效')
    const count = Math.max(1, Math.round(expectedLength * fps))
    frames += count
    Object.assign(item, { actualDuration, start, image, planned, isUntrimmedEnd, effectiveEnd, speed, expectedLength, length: count / fps })
  }
  const duration = frames / fps
  const subtitleCount = clipSubtitleCues(visibleCaptions(film), duration).length
  const preview = {
    width, height, fps, duration, clipCount: clips.length, subtitleCount,
    format: filmEncoding.format, codec: filmEncoding.codec,
    crf: subtitleCount ? filmEncoding.subtitleCrf : filmEncoding.crf,
    audio: filmEncoding.audio, sampleRate: filmEncoding.sampleRate,
  }
  return { inputs, clips, preview }
}

async function previewFilmExport(options) {
  return (await planFilm(options)).preview
}

async function exportFilm({episode,film,store,directory,ffmpeg,onProgress,shortEdge}) {
  const { inputs, clips, preview } = await planFilm({episode,film,store,directory,ffmpeg,shortEdge})
  const { width, height, fps } = preview
  const temporary=path.join(directory,'render-'+randomUUID());await fs.mkdir(temporary,{recursive:true})
  const paths=[],timeline=[];let duration=0,lastProgress=0
  const report=(progress,message)=>{
    const next=Math.max(lastProgress,Math.min(99,Math.round(progress)))
    lastProgress=next
    onProgress?.({progress:next,message})
  }
  report(2,`准备合并 ${clips.length} 个视频片段`)
  try {
    for(const [index,item] of inputs.entries()){
      const { clip, segment, asset, input, probe, actualDuration, start, image, planned,
        isUntrimmedEnd, effectiveEnd, speed, expectedLength, length } = item
      const output = path.join(temporary,`${index}.mp4`)
      const clipLabel=`正在处理片段 ${index+1}/${clips.length}`
      report(2+(index/clips.length)*86,clipLabel)
      const audio=probe.hasAudio,tempo=[];let factor=speed
      while(factor<.5){tempo.push('atempo=0.5');factor/=.5}while(factor>2){tempo.push('atempo=2');factor/=2}tempo.push('atempo='+factor)
      tempo.push('volume='+(clip.muted?0:Math.max(0,Math.min(2,Number(clip.volume??1)))))
      // Anchor PTS at 0 and pad audio to video EOF so trailing frames are never truncated by metadata duration or A/V drift.
      const empty=!input||(!image&&start>=actualDuration)
      const inputArgs=image?['-f','image2','-framerate',String(fps),'-i',input]
        :empty?['-f','lavfi','-i',`color=c=black:s=${width}x${height}:r=${fps}:d=${expectedLength}`]:[...(start>0?['-ss',String(start)]:[]),...(!isUntrimmedEnd?['-t',String(effectiveEnd-start)]:[]),'-i',input]
      const tail=!empty?`,tpad=stop_mode=${planned&&!image?'add:color=black':'clone'}:stop_duration=${length}`:''
      const lookFilters=filmLookFilters(clip.look,width,height,start,speed)
      const post=postRender(empty?null:clip.look?.post,{width,height,start,speed,length,fps,input:audio&&!empty?1:2})
      lookFilters.unshift(...post.filters)
      const mirror=!empty&&clip.mirrorX===true?',hflip':''
      const videoFilter=`[0:v:0]setpts=(PTS-STARTPTS)/${empty?1:speed}${mirror},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p${tail}${lookFilters.length?','+lookFilters.join(','):''}[v]`
      const padDuration=(expectedLength+0.5).toFixed(3)
      const filterComplex=audio&&!empty?`${videoFilter};[0:a:0]asetpts=PTS-STARTPTS,${tempo.join(',')},apad=whole_dur=${padDuration}[a]`:videoFilter
      const extraInputs=audio&&!empty?[]:['-f','lavfi','-i','anullsrc=channel_layout=stereo:sample_rate=48000']
      const mapArgs=audio&&!empty?['-map','[v]','-map','[a]']:['-map','[v]','-map','1:a:0']
      await run(ffmpeg,['-y','-nostdin',...inputArgs,...extraInputs,...post.args,'-filter_complex',filterComplex,...mapArgs,'-r',String(fps),'-t',String(length),'-c:v','libx264','-preset','fast','-crf',String(filmEncoding.crf),'-c:a','aac','-ar',String(filmEncoding.sampleRate),'-ac','2','-movflags','+faststart',output],seconds=>{
        const fraction=Math.max(0,Math.min(0.96,seconds/Math.max(0.1,expectedLength)))
        report(2+((index+fraction)/clips.length)*86,clipLabel)
      },undefined,post.frames)
      report(2+((index+1)/clips.length)*86,clipLabel)
      // Use video frame boundaries, not AAC/container padding, for the edit clock.
      const clippedDuration=length
      duration+=clippedDuration
      paths.push(output)
      timeline.push({
        segment_id: asset ? null : segment?.id ?? null,
        duration_seconds: clippedDuration,
        label: asset?.name || (clip.kind==='color' ? '纯黑' : image ? '分镜图' : ''),
      })
    }
    const durations=timeline.map(item=>item.duration_seconds)
    const windows=transitionWindows(clips,durations,film?.transitions)
    if(windows.length){
      report(89,'正在渲染转场')
      await renderTransitions(run,ffmpeg,paths,durations,windows,width,height,fps)
    }
    const sounds=windows.filter(item=>item.sound)
    report(90,'正在拼接成片')
    const outputName=randomUUID()+'.mp4',output=path.join(directory,'media',outputName),list=path.join(temporary,'clips.txt')
    await fs.writeFile(list,paths.map((filename,index)=>`file '${filename.replace(/'/g,"'\\''")}'\nduration ${durations[index]}`).join('\n'))
    const layers=Boolean(sounds.length||film?.audio?.length||film?.subtitles?.length)
    const merged=layers?path.join(temporary,'merged.mp4'):output
    await run(ffmpeg,['-y','-nostdin','-copyts','-f','concat','-safe','0','-i',list,'-c:v','copy','-af','aresample=async=1:first_pts=0','-c:a','aac','-t',String(duration),'-movflags','+faststart',merged])
    if (film?.subtitles?.length) report(94,'正在添加字幕与混合音轨')
    const captions=layers?await composeFilmTracks({ffmpeg,store,directory,episode,film,sounds,source:merged,output,temporary,duration:preview.duration}):null
    const finalProbe=await probeMedia(ffmpeg,output)
    const stat=await fs.stat(output);store.put('media',{url:'/media/'+outputName,name:outputName,mime_type:'video/mp4',size:stat.size})
    return {output_url:'/media/'+outputName,duration_seconds:Math.round((finalProbe.duration||duration)*100)/100,width,height,timeline,...captions}
  }finally{await fs.rm(temporary,{recursive:true,force:true})}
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

async function composeFilmTracks({ffmpeg,store,directory,episode,film,sounds,source,output,temporary,duration}) {
  const args=['-y','-nostdin','-i',source]
  const filters=[], labels=['[0:a]']
  const tracks=mixedAudio(film)
  if(tracks.length>30)throw new Error('附加音轨最多 30 段')
  const assets=new Map(store.list('film-asset',episode.id).map(asset=>[asset.id,asset]))
  let inputIndex=1
  for(const track of tracks){
    if(track.muted)continue
    const asset=assets.get(track.mediaId)
    if(asset?.kind!=='audio')throw new Error('音频素材不存在，请重新导入')
    const start=Number(track.start),end=Number(track.end),offset=Number(track.offset ?? 0)
    const volume=Number(track.volume ?? 1)
    if(![start,end,offset,volume].every(Number.isFinite)||start<0||end<=start||end>900||offset<0||offset>3600||volume<0||volume>1)throw new Error('附加音轨参数无效')
    args.push('-i',path.join(directory,'media',path.basename(asset.url)))
    const length=end-start
    const fadeIn=Math.min(length,Math.max(0,Number(track.fadeIn)||0))
    const fadeOut=Math.min(length,Math.max(0,Number(track.fadeOut)||0))
    const label=`[track${inputIndex}]`
    const chain=[`atrim=start=${start}:end=${end}`,'asetpts=PTS-STARTPTS',`volume=${volume}`]
    if(fadeIn)chain.push(`afade=t=in:d=${fadeIn}`)
    if(fadeOut)chain.push(`afade=t=out:st=${length-fadeOut}:d=${fadeOut}`)
    chain.push('aresample=48000',`adelay=${Math.round(offset*48000)}S:all=1`)
    filters.push(`[${inputIndex}:a]${chain.join(',')}${label}`)
    labels.push(label)
    inputIndex++
  }
  if(sounds.length)labels.push(...await addTransitionAudio(args,filters,inputIndex,sounds,temporary))
  let audioMap='0:a:0'
  if(labels.length>1){
    // Mix through the last stem before matching the picture's exact sample count.
    // Ending amix on the first AAC input can discard the tail of a music track.
    const samples=Math.round(duration*filmEncoding.sampleRate)
    filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:normalize=0,apad=whole_len=${samples},atrim=end_sample=${samples},alimiter=limit=0.95:level=0:latency=1[a]`)
    args.push('-filter_complex_threads','1','-filter_complex',filters.join(';'))
    audioMap='[a]'
  }
  const cues=stackCaptions(clipSubtitleCues(visibleCaptions(film),duration))
  await run(ffmpeg,[...args,'-map','0:v:0','-map',audioMap,'-c:v','copy',
    '-c:a',labels.length>1?'aac':'copy','-movflags','+faststart',output],null,temporary)
  if(!cues.length)return null
  const srt=serializeSubRip(cues.map(cue=>({startSeconds:cue.start_ms/1000,endSeconds:cue.end_ms/1000,text:cue.text})))
  const saved=await saveSubtitles(srt,directory,store)
  const burned=await burnFilmSubtitles({source:output,subtitle:saved.subtitle_url,duration,directory,store,ffmpeg})
  return {...saved,...burned,subtitle_base_url:'/media/'+path.basename(output),subtitle_cues:cues,
    subtitle_cue_count:cues.length,subtitle_source:'edited',subtitle_status:'READY'}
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

async function recognizeFilmSubtitles({ host, source, directory, store, ffmpeg, onProgress, signal, allowEmpty = false, speechOnly = false }) {
  if (!ffmpeg) throw new Error('本地视频引擎未安装')
  if (!await hasAudio(ffmpeg, source)) throw new Error('成片没有音轨')
  if (host && !validUpscaleHost(host)) throw new Error('请在 AI 接口中填写语音识别机器的 SSH 主机名')
  const temporary = await fs.mkdtemp(path.join(directory, 'speech-'))
  const remoteRoot = 'D:/ComfyUI-H3'
  const remote = host ? remoteRoot + '/framemark-speech-' + randomUUID() : ''
  const copyOptions = host ? sshArgs(host) : []
  const shell = (script, options) => exec('ssh', [...copyOptions, '-T', '--', host,
    'powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], options)
  try {
    const audio = path.join(temporary, 'audio.wav')
    const subtitle = path.join(temporary, 'captions.srt')
    onProgress?.({ progress: 5, message: '正在提取成片音轨' })
    await run(ffmpeg, [
      '-y', '-nostdin', '-i', source, '-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0',
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', audio,
    ])
    if (host) {
      const worker = path.join(temporary, 'video-transcribe.py')
      await fs.copyFile(path.join(__dirname,'video-transcribe.py'),worker)
      const remoteRun = { signal, timeout: 30 * 60 * 1000, windowsHide: true }
      const remoteAudio = remote + '/audio.wav'
      const remoteScript = remote + '/video-transcribe.py'
      const remoteSubtitle = remote + '/captions.srt'
      try {
        onProgress?.({ progress: 15, message: `正在上传音轨到 ${host}` })
        await shell(`$ErrorActionPreference='Stop'; New-Item -ItemType Directory '${remote}' | Out-Null`, remoteRun)
        await exec('scp', [...copyOptions, '--', audio, `${host}:${remoteAudio}`], remoteRun)
        await exec('scp', [...copyOptions, '--', worker, `${host}:${remoteScript}`], remoteRun)
        onProgress?.({ progress: 30, message: `正在 ${host} 上识别音轨对白` })
        await shell(
          `$ErrorActionPreference='Stop'; $env:UV_NO_PROGRESS='1'; $env:PYTHONUTF8='1'; $env:HF_HUB_DISABLE_TELEMETRY='1'; ` +
          `$uv=(Get-Command uv -ErrorAction SilentlyContinue).Source; if(-not $uv){$uv="$env:USERPROFILE\\.local\\bin\\uv.exe"}; ` +
          `& $uv run --no-project --python 3.12 --with faster-whisper==1.2.1 --with opencc-python-reimplemented==0.1.7 --with nvidia-cublas-cu12 --with nvidia-cudnn-cu12 python '${remoteScript}' '${remoteAudio}' '${remoteSubtitle}' --gpu${speechOnly ? ' --speech-only' : ''}; exit $LASTEXITCODE`,
          remoteRun,
        )
        onProgress?.({ progress: 90, message: '正在取回字幕文件' })
        await exec('scp', [...copyOptions, '--', `${host}:${remoteSubtitle}`, subtitle], remoteRun)
      } catch (error) {
        if (signal?.aborted) throw error
        const detail = error.stderr?.trim().split(/\r?\n/).at(-1)
        throw new Error(detail ? `远程语音识别失败（${detail}）` : `远程语音识别失败，请检查 ${host} 的 SSH 连接和环境`, { cause: error })
      }
    } else {
      const uvName = process.platform === 'win32' ? 'uv.exe' : 'uv'
      const paths = [
        process.resourcesPath && path.join(process.resourcesPath, uvName),
        ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(directory => path.join(directory, uvName)),
        path.join(os.homedir(), '.local', 'bin', uvName),
        ...(process.platform === 'darwin' ? ['/opt/homebrew/bin/uv', '/usr/local/bin/uv'] : []),
      ].filter(Boolean)
      const available = await Promise.all(paths.map(file => fs.access(file, fs.constants.X_OK).then(() => file, () => null)))
      const uv = available.find(Boolean)
      if (!uv) throw new Error('找不到本机语音识别所需的 uv')
      onProgress?.({ progress: 15, message: '正在识别音轨对白' })
      const script = await fs.readFile(path.join(__dirname, 'video-transcribe.py'), 'utf8')
      try {
        await exec(uv, [
          'run', '--no-project', '--python', '3.12', '--with', 'faster-whisper==1.2.1',
          '--with', 'opencc-python-reimplemented==0.1.7', 'python', '-c', script, audio, subtitle, ...(speechOnly ? ['--speech-only'] : []),
        ], {
          signal, timeout: 30 * 60 * 1000, windowsHide: true,
          env: { ...process.env, UV_NO_PROGRESS: '1', PYTHONUTF8: '1', HF_HUB_DISABLE_TELEMETRY: '1' },
        })
      } catch (error) {
        if (signal?.aborted) throw error
        throw new Error('语音识别失败，请检查本机识别环境和模型下载后重试', { cause: error })
      }
    }
    signal?.throwIfAborted()
    const text = (await fs.readFile(subtitle, 'utf8')).trim()
    if (!text && allowEmpty) return { subtitle_url:null, subtitle_source:'audio', subtitle_cue_count:0 }
    if (!text) throw new Error('成片音轨中未识别到对白')
    const saved = await saveSubtitles(text + '\n', directory, store)
    return { ...saved, subtitle_source: 'audio', subtitle_status: 'READY', subtitle_cue_count: text.split('\n\n').length }
  } finally {
    if (host && remote) {
      await shell(`Remove-Item -LiteralPath '${remote}' -Recurse -Force -ErrorAction SilentlyContinue`, { timeout: 5000, windowsHide: true }).catch(() => {})
    }
    await fs.rm(temporary, { recursive: true, force: true })
  }
}

async function burnFilmSubtitles({ source, subtitle, duration, directory, store, ffmpeg, onProgress }) {
  if (!ffmpeg) throw new Error('本地视频引擎未安装')
  const temporary = await fs.mkdtemp(path.join(directory, 'subtitles-'))
  try {
    await fs.copyFile(path.join(directory, 'media', path.basename(subtitle)), path.join(temporary, 'captions.srt'))
    const output = path.join(temporary, 'output.mp4')
    onProgress?.({ progress: 1, message: '正在添加字幕' })
    await run(ffmpeg, [
      '-y', '-nostdin', '-i', source, '-vf', filmSubtitleFilter,
      '-map', '0:v:0', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'fast', '-crf', String(filmEncoding.subtitleCrf),
      '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough', '-enc_time_base', '-1',
      '-c:a', 'copy', '-movflags', '+faststart', output,
    ], seconds => {
      if (duration > 0) onProgress?.({ progress: Math.min(99, Math.round(seconds / duration * 98) + 1) })
    }, temporary)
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
    return { output_url: url, burned_subtitle_url: subtitle }
  } finally {
    await fs.rm(temporary, { recursive: true, force: true })
  }
}

async function extractAudio({url,store,directory,ffmpeg}){
  if(!ffmpeg)throw new Error('本地音频引擎未安装')
  const media=store.list('media').find(item=>item.url===url)
  if(!media)throw new Error('素材不在本机工作区')
  const name=randomUUID()+'.mp3',output=path.join(directory,'media',name)
  await run(ffmpeg,['-y','-nostdin','-i',path.join(directory,'media',path.basename(media.url)),'-t','5','-vn','-c:a','libmp3lame','-b:a','128k',output])
  const stat=await fs.stat(output);return store.put('media',{url:'/media/'+name,name,mime_type:'audio/mpeg',size:stat.size})
}
async function referenceVideo({filename,start=0,duration,directory,ffmpeg,cloud=false}) {
  if (!ffmpeg) throw new Error('本地视频引擎未安装')
  const output = path.join(directory, 'h3-reference-' + randomUUID() + '.mp4')
  try {
    const scale = cloud
      ? "scale='ceil(iw*clip(min(iw,ih),256,720)/min(iw,ih)/2)*2':'ceil(ih*clip(min(iw,ih),256,720)/min(iw,ih)/2)*2'"
      : 'scale=416:416:force_original_aspect_ratio=decrease:force_divisible_by=2'
    await run(ffmpeg, ['-y','-nostdin','-ss',String(start),'-i',filename,
      ...(duration == null ? [] : ['-t',String(duration)]), '-map','0:v:0',
      ...(cloud ? ['-map','0:a:0?','-c:a','aac'] : ['-an']),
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
async function shotReviewFrames({ filename, ffmpeg, detailed = false, centerSeconds, cut }) {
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
async function shotStill({ filename, seconds, ffmpeg, crop }) {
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
function rifeInput(result,fps) {
  return result.video ? ['-i',result.video] : ['-framerate',String(fps),'-start_number','1','-i',result.sequence]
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
  const plan=lightCut ? lightCutPlan(lightCut,info) : postRender(post,{width,height,fps,length:duration,bt709:!!transfer})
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
module.exports={renderRifeTake,renderPostTake,exportFilm,previewFilmExport,exportStoryboardPreview,recognizeFilmSubtitles,burnFilmSubtitles,saveSubtitles,extractAudio,referenceVideo,editVideoClip,probeMedia,videoThumbnail,shotReviewFrames,shotCutFrames,shotStill,videoTailFrame,muteVideo,cancelAll:()=>{for(const child of children)child.kill()}}
