const path=require('node:path')
const fs=require('node:fs/promises')
const {randomUUID}=require('node:crypto')
const {run}=require('./film-media.cjs')
const {writeSubtitles}=require('./film-subtitle.cjs')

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
module.exports={exportStoryboardPreview}
