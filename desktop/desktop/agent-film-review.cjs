const path = require('node:path')
const { probeMedia, shotReviewFrames } = require('./film.cjs')
const { castDirectionImages, readStoryboardJson } = require('./storyboard.cjs')
const { takePortrait } = require('./agent-shot-looks.cjs')
const { readStoredShotDialogue, shotPromptDialogue } = require('./shot-prompt.cjs')

async function reviewFilmTake({ shot, video, previous, nextPrompt, nextShotId, cutNote, progress, cast, instruction, userRequest, directory, ffmpeg, writeDirection, inspectAppearance, signal }) {
  const local = take => path.join(directory,'media',path.basename(take.output_url))
  const file = local(video)
  const uncertain = note => ({verdict:'uncertain',note})
  const info = await probeMedia(ffmpeg,file)
  if (!info.duration) return uncertain('无法读取本镜的实际视频')
  progress?.('核对人物、场景和光线')
  const appearance = await inspectAppearance(shot,video,signal,true,userRequest)
  if (appearance.verdict !== 'accept') return {verdict:appearance.verdict,note:appearance.note,revision:appearance.revision,appearance}
  const source = shot.video_prompt || shot.description || ''
  const speakers = readStoredShotDialogue(shot.dialogue).map(item => item.speaker)
  const dialogue = shotPromptDialogue(source,cast,speakers)
  const sampleTimes = nextShotId ? [] : undefined
  const cutCandidates = []
  const [sample,preceding] = await Promise.all([
    shotReviewFrames({filename:file,ffmpeg,detailed:true,sampleTimes,cutCandidates}),
    previous?.output_url && shotReviewFrames({filename:local(previous),ffmpeg}),
  ])
  if (!sample || (previous?.output_url && !preceding)) return uncertain('缺少当前或前一镜的画面取样')
  const label = '待审的本镜，按时间自左至右、从上到下排列的八帧'
  const images = [{dataUrl:sample,label}]
  if (preceding) images.push({dataUrl:preceding,label:'前镜选用版本，右下是剪出画面'})
  if (shot.arrival) images.push({url:shot.arrival.url,label:'本镜场景参考 · 来源视频的实际画面'})
  if (video.edit?.mode==='PICKUP' && video.edit.clips?.length===2) {
    const head = video.edit.clips[0]
    const cut = head.end-head.start
    for (const t of [Math.max(0,cut*0.35),Math.max(0,cut-0.4)]) {
      images.push({label:'保留原片在 '+t.toFixed(2)+' 秒前后六帧，请追踪动作剪点',
        dataUrl:await shotReviewFrames({filename:file,ffmpeg,centerSeconds:t})})
    }
  }
  if (dialogue.length && !info.hasAudio) return {verdict:'retake',note:'原片没有音轨，剧本有对白。',revision:'生成有声版本，让指定人物在镜内说完原话。'}
  const beats = (video.shot_preflight?.lines || []).filter(line=>Number.isFinite(line.at) && line.at<info.duration)
  if (new Set(beats.map(line=>line.speaker)).size>1) {
    const selected = new Set([beats[0],beats[Math.floor(beats.length/2)],beats.at(-1)])
    for (const beat of selected) {
      images.push({label:'预计 '+beat.speaker+' 表演时段 · '+beat.at+' 秒附近六帧，按时间顺序',
        dataUrl:await shotReviewFrames({filename:file,ffmpeg,centerSeconds:beat.at})})
    }
  }
  const evidenceLabels = images.map(image => image.label)
  const prompt = [
    '你是剪辑审片员。核对实际分镜视频是否能剪进这段戏。用本镜原稿确定这几秒负责的情节，制作要求只在与本镜有关时适用。定装图用于认人。',
    '用户原话和本镜原稿决定必须达到的结果；助手拍摄方案是实现方式，不自动成为新的验收硬条件。逐项区分原作要求与助手自行补出的首帧站位、逐人露面、指定机位或细微响应时序。功能等价、人物身份稳定、主要动作可读且因果不被误解时可以采用；不能以忽略人物复制、换脸、漏掉主动作或提前出现结果来放宽验收。用户明确指定的细节仍须遵守。',
    '本镜画面突变候选秒数 '+JSON.stringify(cutCandidates)+'。逐幅确认切前后主体与景别，排除摇移、遮挡与闪光。原稿或用户要求切镜时，在 note 写出实拍切到了什么。指定的切镜缺失、关键动作或反应挤在远景看不清时判 retake，指出具体剪点和切后构图。尊重指定的长镜头，候选数量只供定位。',
    '按八帧找主动作起止、结果与停顿。空等或重复起势拖慢节奏时，安排动作与台词并行。前后镜允许有意反打和换场，检查人物、受力和去向。',
    '用下镜剧本判断切点，区分本镜要交代的事和留给下镜的动作。身份、布景、主动作与本镜明确指定的结果须由实拍证实。步数、先伸哪只手、站位微调等导演设计以实际叙事功能衡量，功能等价且能顺剪时记录差异并采用。群戏明确指定人数和落点时，逐人核对行动和最终去向。',
    '只审核实际画面。多人对白按衣着、脸和相对位置逐次追踪开口动作、受话人、视线与手势，尤其检查跨切后是否换错人。错人表演或错误对象接话属于情节错误。预计秒数仅定位，结合前后画面判断。没有提供音频，不能推断实际语音内容、音色或音画同步。',
    '若有明确妨碍理解或违反本镜剧情的缺陷，返回 retake，写出一个可执行的画面调度修正，让下一版改变出错处；同场动作必须达到原稿规定的落点。满足故事且能剪入则 accept，不因镜头小差异要求重拍。缺少判断必要的实拍证据时用 uncertain。',
    cutNote ? '剪辑复核一条已有实拍。结合实际取样和紧邻镜头的分工，独立判断上次指出的差异会不会造成观众理解困难或违反创作者要求。写清剪出时的主动作与下镜能否接上。人物、地点及明确要求的情节落点仍逐项核实。上次的意见：'+cutNote : '',
    '返回 JSON {"verdict":"accept|retake|uncertain","issue":"picture|none","focusSeconds":[],"note":"画面取样中的具体依据","revision":"仅重拍时填写下一版如何拍摄"}。怀疑快速动作或短暂反应没拍到时，在 focusSeconds 写一至两个需要加密取样的中心秒数。',
    nextShotId && '通过时另填 nextFrame:{"sample":1,"content":"returning|environment"}。按下镜剧本选本镜八帧中的一格（左上至右下编号1–8），作普通参考图。接动作优先临近结尾的清晰姿势，换机位选场地、光向、道具关系清楚的帧。returning 表示画面中可辨认的人下镜都还在，environment 表示空景或物件。排除离场人物、错形、遮挡、模糊及闪光；无合适帧填 sample:0。只从第一张拼图选。',
    '若无对白、开场身份和主要动作已拍对，唯一的实质问题发生在尾段，retake 时可另给 tailPickup:{"start":已拍可用段入点秒,"cut":其动作剪出秒,"prompt":"单独拍摄尾段的角色名、环境、道具、动作和落幅"}，供剪辑保留正确的前段。同场延续原空间，跨场按镜稿指定地点。',
    JSON.stringify({本镜原稿:shot.reviewSource || source,下镜剧本:nextPrompt?.slice(0,800),用户原话:userRequest,助手拍摄方案:instruction,摄影审片:appearance.picture,落幅地点:shot.arrival?.description,
      地点实图比对:shot.arrival ? appearance.location?.observed : undefined,本镜原对白:dialogue,音轨存在:info.hasAudio,实际时长:info.duration}),
  ].filter(Boolean).join('\n')
  const portraits = castDirectionImages(cast.map(person=>{
    const ref = takePortrait(video,person)
    return ref ? {...person,face_url:ref.url,look_name:ref.look} : person
  }))
  async function grade(request, extra = []) {
    let seen = []
    const result = readStoryboardJson(await writeDirection(request,[...images,...extra,...portraits],{
      task:'film',stage:'镜头成片审片',onImageInput:labels => {seen = labels},signal:AbortSignal.any([signal,AbortSignal.timeout(160000)]),
    }))
    const needed = [...evidenceLabels,...extra.map(image => image.label)]
    return needed.every(item => seen.includes(item)) ? result : uncertain('审片模型未收到完整画面')
  }
  progress?.(nextShotId ? '审看动作并选取下镜参考' : '审看动作和剪点')
  let response = await grade(prompt)
  let focusSeconds = []
  if (['retake','uncertain'].includes(response?.verdict) && response.issue) {
    if (Array.isArray(response.focusSeconds)) {
      focusSeconds = [...new Set(response.focusSeconds.filter(s => Number.isFinite(s) && s >= 0 && s <= info.duration))].slice(0,2)
    }
    if (!focusSeconds.length && response.verdict === 'uncertain' && response.issue === 'picture') {
      focusSeconds = [info.duration/8,info.duration*7/8]
    }
    const extra = await Promise.all(focusSeconds.map(async seconds => ({
      label:'本镜约 '+seconds.toFixed(1)+' 秒附近连续六帧，由左至右、从上到下',
      dataUrl:await shotReviewFrames({filename:file,ffmpeg,centerSeconds:seconds}),
    })))
    if (extra.length) {
      progress?.('复核动作细节')
      response = await grade([prompt,'现在复核初审疑点。逐拍核实加密画面中的动作、位置和先后；已出现的动作按实拍记载。现有镜头已把情节和反应交代清楚时可采用，把细微表演差异留在 note。关键情节实际丢失则说明怎样重拍。',
        JSON.stringify({待核对问题:response.note})].join('\n'),extra)
    }
  }
  const note = typeof response?.note === 'string' && response.note.trim()
  const revision = typeof response?.revision === 'string' && response.revision.trim()
  if (!['accept','retake','uncertain'].includes(response?.verdict) || !note || (response.verdict === 'retake' && !revision)) return uncertain('审片模型未返回有效结论')
  const pick = response.nextFrame
  const seconds = sampleTimes?.[pick?.sample - 1]
  const valid = Number.isInteger(pick?.sample) && pick.sample >= 1 && pick.sample <= 8
    && Number.isFinite(seconds) && seconds >= 0 && seconds < info.duration && ['returning','environment'].includes(pick.content)
  const nextFrame = nextShotId && response.verdict === 'accept' && {
    targetId:nextShotId, videoId:video.id, sample:valid ? pick.sample : 0,
    ...(valid ? {seconds,content:pick.content} : {}),
  }
  return {verdict:response.verdict,note:note.slice(0,800),revision:revision ? revision.slice(0,1000) : '',...(nextFrame ? {nextFrame} : {}),
    appearance,issue:response.issue,...(response.verdict==='retake' && response.tailPickup ? {tailPickup:response.tailPickup} : {}),
    duration:info.duration,focus_seconds:focusSeconds}
}

function createTakeReviewer(deps) {
  return (shot, video, previous, spec, signal, nextPrompt, cutNote, nextShotId, progress) => reviewFilmTake({
    ...deps, shot, video, previous, signal, progress, nextPrompt, cutNote, nextShotId, cast:shot.characters,
    instruction:spec.instruction, userRequest:spec.userRequest,
  })
}

module.exports = { reviewFilmTake, createTakeReviewer }
