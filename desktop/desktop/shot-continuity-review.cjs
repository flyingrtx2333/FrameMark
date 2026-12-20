const path = require('node:path')
const { shotReviewFrames } = require('./film.cjs')
const exec = require('node:util').promisify(require('node:child_process').execFile)
const { castDirectionImages, readStoryboardJson } = require('./storyboard.cjs')

// Use the originating user turn. Generated staging and earlier review notes
// must not turn into new requirements on subsequent attempts.
function reviewRequest(store, gate) {
  if (!gate) return
  const messages = store.get(gate.chatId)?.messages || []
  const index = messages.findIndex(m => m.actions?.some(a => a.id === gate.actionId))
  if (index > 0) return messages.slice(0,index).findLast(m => m.role === 'user')?.text?.slice(0,2000)
}

function continuityVerdict(result, { script, request, frames }) {
  const unknown = { status:'uncertain', note:'缺少可核对的画面依据' }
  const note = typeof result?.note === 'string' && result.note.trim().slice(0,240)
  if (!note || !['consistent','mismatch','uncertain'].includes(result.status)) return unknown
  const {status, basis, quote, at, before} = result
  if (status !== 'mismatch') return {status, note}
  if (!frames.includes(at) || at.startsWith('A') || !['break','defect','story'].includes(basis)) return unknown
  if (basis === 'break' && (!frames.includes(before) || before === at)) return unknown
  if (basis === 'story' && !(typeof quote === 'string' && quote.trim()
    && [script, request].some(text => text?.includes(quote)))) return unknown
  return {status, note, basis, at, ...(basis === 'break' ? {before} : {}), ...(basis === 'story' ? {quote} : {}),
    ...(result.useSceneFaces === true ? {useSceneFaces:true} : {}),
    ...(typeof result.revision === 'string' ? {revision:result.revision.trim().slice(0,500)} : {})}
}

async function reviewShotContinuity({ video, previous, script, request, cast, directory, ffmpeg, writeDirection }) {
  const unknown = { status:'uncertain', note:'画面取样不足，需连看两镜确认。' }
  if (!ffmpeg || (video.continuity_source && !previous?.output_url) || !video.output_url) return unknown
  const sampleTimes = [], cutCandidates = []
  const samples = await Promise.all([previous, video].filter(Boolean).map(take => shotReviewFrames({
    ...(take === video && video.agent_review ? { sampleTimes, cutCandidates } : {}),
    filename:path.join(directory,'media',path.basename(take.output_url)), ffmpeg, detailed: Boolean(video.agent_review && take === video), cut:take === previous ? video.continuity_source.selectedCut : undefined,
  })))
  if (samples.some(sample => !sample)) return unknown
  const sampleIds = []
  const range = (prefix,count) => {
    for (let i = 1; i <= count; i++) sampleIds.push(prefix + i)
    return prefix + '1–' + prefix + count
  }
  const labels = [
    ...(previous ? [range('A',4) + ' 前镜采用版'] : []),
    range('B',sampleTimes.length || 4) + ' 待审新片，逐行从左到右'
  ]
  const images = samples.map((dataUrl,i) => ({ dataUrl,label:labels[i] }))
  let sound
  if (['RETIME_REGION', 'ALTERNATE_TAIL'].includes(video.edit?.mode)) {
    const filename = path.join(directory,'media',path.basename(video.output_url))
    const { timing, fps } = video.edit
    // Include the reaction leading up to the edit, not just the entrance itself.
    const first = Math.max(0, timing.toFrame - fps)
    const frames = new Set()
    for (let i = 0; i <= 8; i++) frames.add(first + Math.round((timing.toFrame - 1 - first) * i / 8))
    frames.add(timing.toFrame)
    frames.add(Math.floor((timing.toFrame + timing.endFrame) / 2))
    frames.add(timing.endFrame)
    const select = [...frames].map(n => 'eq(n,' + n + ')').join('+')
    const filter = "select='" + select + "',scale=480:540:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,tile=4x3:padding=2"
    const { stdout } = await exec(ffmpeg, ['-nostdin','-v','error','-i',filename,'-an','-vf',filter,
      '-frames:v','1','-c:v','mjpeg','-q:v','2','-f','image2pipe','pipe:1'],
    { encoding:'buffer', timeout:20000, maxBuffer:4*1024*1024, windowsHide:true })
    if (!stdout.length) return unknown
    const label = range('C',frames.size) + ' 局部连续取样（秒）' + [...frames].map(n => (n/fps).toFixed(3)).join('、')
    labels.push(label)
    images.push({dataUrl:'data:image/jpeg;base64,' + stdout.toString('base64'), label})
    if (video.generate_audio) {
      const { stderr } = await exec(ffmpeg, ['-nostdin','-hide_banner','-nostats','-i',filename,'-vn',
        '-af','silencedetect=n=-36dB:d=0.09','-f','null','-'], { timeout:15000, windowsHide:true })
      sound = stderr.split('\n').filter(line => line.includes('silence_')).slice(-6).map(line => line.split('] ').pop())
    }
  }
  const prompt = [
    '你是场记。仅核对影响观众理解的穿帮和剧情。以用户要求和剧本为准，按取样检查人物、动作和道具归属。前镜现场优先于定装图。允许有意换场、换机位和取样间的合理动作。',
    '人物画面位置和所用肢体侧别分开判断。未明确规定的用手、视线、动作幅度、微小时差等调度差异，若前后连贯且剧情成立则通过。静帧不能确定对白或声音起止。',
    '返回 JSON {"status":"consistent|mismatch|uncertain","note":"一句可见依据"}。仅在明确穿帮或关键剧情被破坏时判 mismatch，另填 at（新片格号如B5）、revision 和 basis。basis 选 break（跨切跳变，另填 before 为此前格号）、defect（清晰可见的多肢、串袖、面部崩坏等）、story（关键剧情冲突，另填 quote 逐字引用剧本或用户要求）。关键证据不足用 uncertain。',
    sound && '下附原声静音检测的末几段（秒），仅用于核对声音时序，不能识别台词内容。',
    previous && '仅当造型穿帮且前镜最后取样是同场近景、能清晰辨认本镜全部定装人物时，加字段 useSceneFaces:true，用前镜近景统一人物造型。',
    JSON.stringify({ transition:video.continuity_source?.mode, 剧本:script, 用户要求:request, 场景参考:script?.trim() ? undefined : video.source_prompt, ...(sampleTimes.length ? {sampleTimes, cutCandidates, sound} : {}) }),
  ].join('\n')
  let sawBoth = false
  const result = readStoryboardJson(await writeDirection(prompt,[...images,...castDirectionImages(cast)], {
    stage:'镜头连贯性审片',onImageInput:seen => { sawBoth = labels.every(label => seen.includes(label)) }, signal:AbortSignal.timeout(120000),
  }))
  return sawBoth ? continuityVerdict(result,{script,request,frames:sampleIds}) : unknown
}

module.exports = { reviewShotContinuity, reviewRequest, continuityVerdict }
