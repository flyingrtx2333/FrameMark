const {execFile} = require('node:child_process')
const {promisify} = require('node:util')
const fs = require('node:fs/promises')
const path = require('node:path')
const {randomUUID} = require('node:crypto')
const run = promisify(execFile)

function processRegion({store,domain,failure,job,ffmpeg,directory,h3Asset},episode,data) {
  const source = domain.require(data.videoId,'video')
  const shot = domain.require(data.segmentId,'segment')
  if (source.segment_id !== shot.id || source.episode_id !== episode.id || shot.episode_id !== episode.id ||
      source.id !== shot.current_video_id || !source.output_url) throw failure('当前视频已变化，请重新选择',409)
  if (!ffmpeg) throw failure('本地视频引擎未安装',503)
  if (!data.confirm || !Array.isArray(data.rectangle) || data.rectangle.length!==4 ||
      !data.rectangle.every(Number.isSafeInteger)) throw failure('请选择字幕区域',422)
  const [x,y,w,h] = data.rectangle
  const {file} = h3Asset(source.output_url,'video')
  return job(episode.id,'MEDIA_REGION',async(initial,update,signal)=>{
    const info = await require('./film.cjs').probeMedia(ffmpeg,file)
    if (x<1 || y<1 || w<2 || h<2 || x+w>=info.width || y+h>=info.height) throw Error('选区需完整位于画面内')
    signal.throwIfAborted()
    const name = randomUUID()+'.mp4', output=path.join(directory,'media',name)
    try {
      await run(ffmpeg,['-nostdin','-loglevel','error','-i',file,'-map','0:v:0','-map','0:a?',
        '-vf',`delogo=x=${x}:y=${y}:w=${w}:h=${h}`,'-c:v','libx264','-crf','16','-preset','fast',
        '-c:a','aac','-b:a','256k','-movflags','+faststart',output],{windowsHide:true,signal})
      const {size} = await fs.stat(output)
      signal.throwIfAborted()
      return store.put('media',{name,url:'/media/'+name,size,kind:'video',mime_type:'video/mp4',
        episode_id:episode.id,segment_id:shot.id,job_id:initial.id,source_video_id:source.id,
        duration_seconds:info.duration,rectangle:data.rectangle},episode.id)
    } catch(error) {
      await fs.rm(output,{force:true})
      throw error
    }
  })
}

function applyMedia({store,domain,failure,nextVideoVersion},episodeId,id) {
  return store.transaction(()=>{
    const media = domain.require(id,'media')
    if (media.episode_id!==episodeId || media.kind!=='video' || !media.job_id) throw failure('请选择本集的处理结果',422)
    const job = domain.require(media.job_id,'job')
    const source = domain.require(media.source_video_id,'video')
    const shot = domain.require(media.segment_id,'segment')
    if (job.episode_id!==episodeId || job.job_type!=='MEDIA_REGION' || job.status!=='DONE' || job.result_json?.id!==id ||
        shot.episode_id!==episodeId || source.segment_id!==shot.id || source.episode_id!==episodeId) throw failure('素材和镜头不匹配',422)
    if (media.applied_video_id === shot.current_video_id && media.applied_video_id) return {id:media.applied_video_id}
    if (shot.current_video_id!==source.id) throw failure('采用版本已变化，请重新处理',409)
    const video = store.put('video',{project_id:shot.project_id,episode_id:episodeId,segment_id:shot.id,
      version_no:nextVideoVersion(shot.id),
      output_url:media.url,status:'SUCCEEDED',duration_seconds:media.duration_seconds || source.duration_seconds,
      prompt:source.prompt,model_name:source.model_name,aspect_ratio:source.aspect_ratio,resolution:source.resolution,
      billing_mode:'LOCAL',edit:{mode:'REMOVE_SUBTITLES',source_video_id:source.id,rectangle:media.rectangle}},shot.id)
    domain.saveSegment(shot.id,{currentVideoId:video.id,status:'READY'})
    store.put('media',{...media,applied_video_id:video.id},episodeId)
    return {id:video.id}
  })
}
module.exports = {processRegion,applyMedia}
