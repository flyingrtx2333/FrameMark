const fs = require('node:fs/promises')
const path = require('node:path')
const { run, probeMedia } = require('./film-media.cjs')
const { videoTailFrame } = require('./film.cjs')
const { heldRepairToken } = require('./agent-video-review.cjs')

// Delay an entrance across the upper edge of a locked shot. The other side
// of the feathered line keeps its original PTS, as do all audio streams.
function timingFilter({ fromFrame: start, toFrame: target, endFrame: end, edge, feather }, { fps, duration, height }) {
  if (!Array.isArray(edge) || edge.length !== 2 || ![start,target,end,...edge,feather,fps].every(Number.isSafeInteger)
    || fps < 1 || start < 0 || target <= start + 1 || target >= end || end >= Math.round(duration * fps)
    || end - start > 240 || feather < 1 || edge.some(y => y < feather || y > height)) throw new Error('局部调时范围无效')
  const count = end - target + 1
  const select = ['lte(n,' + start + ')', 'gt(n,' + end + ')']
  for (let i = 1; i <= count; i++) select.push('eq(n,' + (start + Math.round(i * (end - start) / count)) + ')')
  const mask = 'clip((' + edge[0] + '+(' + (edge[1] - edge[0]) + ')*X/W-' + height + '*Y/H)/' + feather + ',0,1)'
  return '[0:v:0]split[base][region];[region]select=\'' + select.join('+') + '\',loop=loop=' + (target-start-1)
    + ':size=1:start=' + start + ',setpts=N/(' + fps + '*TB)[late];[base][late]blend=all_expr=\'A+(B-A)*'
    + mask + '\':enable=\'between(t,' + start/fps + ',' + end/fps + ')\'[out]'
}

// Replace a tail with the same time range from an alternate take. Reframe
// the insert and the reaction independently. Audio follows the take cut.
function alternateTailFilter(timing, {width, height, fps, duration, hasAudio}) {
  const {fromFrame, cutFrame, toFrame, endFrame, detail, close, panY} = timing
  const valid = rect => Array.isArray(rect) && rect.length === 4 && rect.every(Number.isSafeInteger)
    && rect[0] >= 0 && rect[1] >= 0 && rect[2] > 0 && rect[3] > 0 && rect[0]+rect[2] <= width
    && rect[1]+rect[3] <= height && Math.abs(rect[2]*height/width - rect[3]) <= 2
  if (![fromFrame, cutFrame, toFrame, endFrame, panY, fps].every(Number.isSafeInteger)
    || fps < 1 || fromFrame < 1 || cutFrame <= fromFrame || toFrame <= cutFrame || endFrame <= toFrame
    || endFrame >= Math.round(duration*fps) || !valid(detail) || !valid(close)
    || panY < 0 || panY + close[3] > height) throw new Error('补剪范围无效')
  const crop = ([x,y,w,h], move = false) => {
    const ease = '(1-cos(PI*clip((n-' + (toFrame-cutFrame) + ')/' + (endFrame-toFrame) + ',0,1)))/2'
    const top = move ? y + '+(' + (panY-y) + ')*' + ease : y
    return "setpts=PTS-STARTPTS,crop=" + w + ':' + h + ':' + x + ":'" + top + "',scale=" + width + ':' + height + ':flags=lanczos,setsar=1'
  }
  const cut = fromFrame/fps
  return [
    '[0:v:0]trim=end_frame=' + fromFrame + ',setpts=PTS-STARTPTS,setsar=1[a]',
    '[1:v:0]trim=start_frame=' + fromFrame + ':end_frame=' + cutFrame + ',' + crop(detail) + '[b]',
    '[1:v:0]trim=start_frame=' + cutFrame + ',' + crop(close,true) + '[c]',
    '[a][b][c]concat=n=3:v=1:a=0[out]',
    hasAudio && '[0:a:0]atrim=end=' + cut + ',asetpts=PTS-STARTPTS[first]',
    hasAudio && '[1:a:0]atrim=start=' + cut + ':end=' + duration + ',asetpts=PTS-STARTPTS[last]',
    hasAudio && '[first][last]concat=n=2:v=0:a=1[audio]',
  ].filter(Boolean).join(';')
}

async function retimeShot({ store, directory, ffmpeg, h3Asset, saveMedia, nextVideoVersion, completeGeneratedVideo, failure }, shot, context, actionId) {
  const { timing, ...gate } = context
  const source = store.get(gate.repairOf)
  const alternate = timing.takeId && store.get(timing.takeId)
  function verify() {
    const take = store.get(gate.repairOf)
    if (timing.takeId && (alternate?.segment_id !== shot.id || alternate.status !== 'SUCCEEDED'
      || alternate.id === take?.id || store.get(alternate.id)?.output_url !== alternate.output_url)) throw failure('备选版本已改变', 409)
    if (!take || take.segment_id !== shot.id || take.status !== 'SUCCEEDED' || take.output_url !== source?.output_url
      || take.agent_review?.chatId !== gate.chatId || take.agent_review?.actionId !== gate.actionId
      || !heldRepairToken(store, take)) throw failure('待调整版本已改变', 409)
  }
  verify()
  const { file } = h3Asset(source.output_url, 'video')
  const info = await probeMedia(ffmpeg, file)
  const inputs = ['-i',file]
  if (alternate) {
    const other = h3Asset(alternate.output_url, 'video').file
    const spec = await probeMedia(ffmpeg, other)
    if (['width','height','fps','duration','hasAudio'].some(k => spec[k] !== info[k])) throw failure('两版音画规格不同', 422)
    inputs.push('-i',other)
  }
  const filter = alternate ? alternateTailFilter(timing, info) : timingFilter(timing, info)
  const audio = alternate ? (info.hasAudio ? ['-map','[audio]','-c:a','aac','-b:a','192k'] : []) : ['-map','0:a?','-c:a','copy']
  const temp = await fs.mkdtemp(path.join(directory, 'shot-timing-'))
  try {
    const output = path.join(temp, 'out.mp4')
    const frame = path.join(temp, 'tail.jpg')
    await run(ffmpeg, ['-nostdin','-v','error',...inputs,'-filter_complex',filter,'-map','[out]',...audio,
      '-c:v','libx264','-preset','fast','-crf','14','-pix_fmt','yuv420p','-movflags','+faststart',output])
    const result = await probeMedia(ffmpeg, output)
    if (result.fps !== info.fps || result.duration !== info.duration || result.hasAudio !== info.hasAudio) throw failure('调时后音画长度改变', 422)
    await videoTailFrame({ filename: output, output: frame, ffmpeg })
    verify()
    const media = await saveMedia(await fs.readFile(output), '.mp4', 'video/mp4')
    const tail = await saveMedia(await fs.readFile(frame), '.jpg', 'image/jpeg')
    verify()
    const take = store.put('video', {
      segment_id: shot.id, episode_id: shot.episode_id, project_id: shot.project_id, version_no: nextVideoVersion(shot.id),
      status: 'RUNNING', billing_mode: 'LOCAL', model_name: source.model_name, duration_seconds: source.duration_seconds,
      actual_duration_seconds: result.duration, aspect_ratio: source.aspect_ratio, resolution: source.resolution,
      generate_audio: result.hasAudio, prompt: source.prompt, source_prompt: source.source_prompt, continuity_source: source.continuity_source,
      agent_action_id: actionId, agent_review: { ...gate, baseId: shot.current_video_id || null, changedAt: shot.updated_at },
      edit: { mode: alternate ? 'ALTERNATE_TAIL' : 'RETIME_REGION', source_video_id: source.id, timing, fps: result.fps },
    }, shot.id)
    return completeGeneratedVideo(take.id, { output_url: media.url, last_frame_url: tail.url, phase: 'done' })
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}

module.exports = { retimeShot, timingFilter, alternateTailFilter }
