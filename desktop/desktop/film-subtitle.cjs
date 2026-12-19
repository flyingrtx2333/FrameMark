const path=require('node:path')
const fs=require('node:fs/promises')
const {randomUUID}=require('node:crypto')
const {captionScript}=require('./film-caption-ass.cjs')
const {serializeSubRip}=require('./subtitle-cues.cjs')
const {layoutCaptions}=require('./film-captions.mjs')
const {visibleCaptions,stackCaptions}=require('./film-tracks.mjs')
const {hardwareEncoder,onBattery,encoderArgs}=require('./film-encoder.cjs')
const {run,probeMedia,filmEncoding}=require('./film-media.cjs')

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
module.exports={filmCaptionPlan,cueText,clipSubtitleCues,writeSubtitles,saveSubtitles,burnFilmSubtitles}
