const path=require('node:path')
const {filmResolutions,filmFrameRates,rifeRates,filmDimensions,filmTargetEdge,defaultFilmFps}=require('./film-target.mjs')
const {bypassedFilmShotIds,isFilmClipIncluded}=require('./film-shot-participation.mjs')
const {transitionWindows}=require('./film-transitions.cjs')
const {hardwareEncoder,onBattery}=require('./film-encoder.cjs')
const {visibleCaptions}=require('./film-tracks.mjs')
const {probeMedia,filmEncoding}=require('./film-media.cjs')
const {clipSubtitleCues}=require('./film-subtitle.cjs')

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
module.exports={planFilm,previewFilmExport,selectExportWindow}
