const path=require('node:path')
const fs=require('node:fs/promises')
const {rifeRates}=require('./film-target.mjs')
const {postRender}=require('./film-post-render.cjs')
const {loadGradeMask}=require('./film-grade-render.cjs')
const {lightCutPlan}=require('./film-light-cut.cjs')
const {interpolateClip}=require('./film-rife.cjs')
const {run,probeMedia}=require('./film-media.cjs')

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
module.exports={renderRifeTake,renderPostTake,editVideoClip}
