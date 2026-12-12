const path = require('node:path')
const { probeMedia, shotReviewFrames, shotStill } = require('./film.cjs')
const { castDirectionImages, readStoryboardJson } = require('./storyboard.cjs')
const { takePortrait } = require('./agent-shot-looks.cjs')
const { readStoredShotDialogue, shotPromptDialogue } = require('./shot-prompt.cjs')

async function reviewFilmTake({ shot, video, previous, nextPrompt, cutNote, cast, instruction, userRequest, directory, ffmpeg, writeDirection, transcribe, inspectAppearance, signal }) {
  const local = take => path.join(directory,'media',path.basename(take.output_url))
  const file = local(video)
  const uncertain = note => ({verdict:'uncertain',note})
  const info = await probeMedia(ffmpeg,file)
  if (!info.duration) return uncertain('无法读取本镜的实际视频')
  const appearance = await inspectAppearance(shot,video,signal,true,userRequest)
  if (appearance.verdict !== 'accept') return {verdict:appearance.verdict,note:appearance.note,revision:appearance.revision,appearance}
  const source = shot.video_prompt || shot.description || ''
  const speakers = readStoredShotDialogue(shot.dialogue).map(item => item.speaker)
  const dialogue = shotPromptDialogue(source,cast,speakers)
  const [sample,preceding,transcript] = await Promise.all([
    shotReviewFrames({filename:file,ffmpeg,detailed:true}),
    previous?.output_url && shotReviewFrames({filename:local(previous),ffmpeg}),
    info.hasAudio ? transcribe(file,signal,true) : {cues:[],url:null},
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
  for (const cue of transcript.cues.slice(0,3)) {
    const seconds = Math.min((cue.startSeconds + cue.endSeconds) / 2,info.duration - 0.05)
    const bytes = await shotStill({filename:file,ffmpeg,seconds:Math.max(0,seconds)})
    images.push({label:'对白中段 '+seconds.toFixed(2)+' 秒',dataUrl:'data:image/jpeg;base64,'+bytes.toString('base64')})
  }
  const evidenceLabels = images.map(image => image.label)
  if (dialogue.length && !info.hasAudio) return {verdict:'retake',note:'原片没有音轨，剧本有对白。',revision:'生成有声版本，让指定人物在镜内说完原话。'}
  const prompt = [
    '你是剪辑审片员。核对实际分镜视频是否能剪进这段戏。用本镜原稿确定这几秒负责的情节，制作要求只在与本镜有关时适用。定装图用于认人。',
    '用户原话和本镜原稿决定必须达到的结果；助手拍摄方案是实现方式，不自动成为新的验收硬条件。逐项区分原作要求与助手自行补出的首帧站位、逐人露面、指定机位或细微响应时序。功能等价、人物身份稳定、主要动作可读且因果不被误解时可以采用；不能以忽略人物复制、换脸、漏掉主动作或提前出现结果来放宽验收。用户明确指定的细节仍须遵守。',
    '依次读八帧，指出镜头中谁做了什么，开头与结尾发生了什么变化。有前镜时看两镜切点，允许有意反打、视点跳转和换场。检查人物身份、主体动作、物理关系和应交代的去向。',
    '用下镜剧本判断切点，区分本镜要交代的事和留给下镜的动作。身份、布景、对白、主动作与本镜明确指定的结果须由实拍证实。步数、先伸哪只手、站位微调等导演设计以实际叙事功能衡量，功能等价且能顺剪时记录差异并采用。群戏明确指定人数和落点时，逐人核对行动和最终去向。',
    '对白按本镜原话、音轨识别的顺序与时刻、同一时刻的画面一起判断。重视漏整句、换人、明显错词或凭空说话。识别同音、断句、数字写法视为同一句；单帧不能确定口型同步。环境声、呼喊和喘息不当作对白。无对白的镜头以行动为主。',
    '若有明确妨碍理解或违反本镜剧情的缺陷，返回 retake，写出一个可执行的调度或对白修正，让下一版改变出错处；同场动作必须达到原稿规定的落点。满足故事且能剪入则 accept，不因镜头小差异要求重拍。缺少判断必要的实拍证据时用 uncertain。',
    cutNote ? '剪辑复核一条已有实拍。结合实际取样、音轨和紧邻镜头的分工，独立判断上次指出的差异会不会造成观众理解困难或违反创作者要求。写清剪出时的主动作与下镜能否接上。人物、地点、对白及明确要求的情节落点仍逐项核实。上次的意见：'+cutNote : '',
    '返回 JSON {"verdict":"accept|retake|uncertain","issue":"picture|speech|both|none","focusSeconds":[],"note":"实际取样与音轨中的具体依据","revision":"仅重拍时填写下一版如何拍摄"}。怀疑快速动作或短暂反应没拍到时，在 focusSeconds 写一至两个需要加密取样的中心秒数。仅对白有疑点时 issue 选 speech。',
    '若无对白、开场身份和主要动作已拍对，唯一的实质问题发生在尾段，retake 时可另给 tailPickup:{"start":已拍可用段入点秒,"cut":其动作剪出秒,"prompt":"单独拍摄尾段的角色名、环境、道具、动作和落幅"}，供剪辑保留正确的前段。同场延续原空间，跨场按镜稿指定地点。',
    JSON.stringify({本镜原稿:source,下镜剧本:nextPrompt?.slice(0,800),用户原话:userRequest,助手拍摄方案:instruction,摄影审片:appearance.picture,落幅地点:shot.arrival?.description,
      地点实图比对:shot.arrival ? appearance.location?.observed : undefined,本镜原对白:dialogue,音轨存在:info.hasAudio,实际时长:info.duration,音轨识别:transcript.cues}),
  ].join('\n')
  const portraits = castDirectionImages(cast.map(person=>{
    const ref = takePortrait(video,person)
    return ref ? {...person,face_url:ref.url,look_name:ref.look} : person
  }))
  async function grade(request, extra = []) {
    let seen = []
    const result = readStoryboardJson(await writeDirection(request,[...images,...extra,...portraits],{
      onImageInput:labels => {seen = labels},signal:AbortSignal.any([signal,AbortSignal.timeout(160000)]),
    }))
    const needed = [...evidenceLabels,...extra.map(image => image.label)]
    return needed.every(item => seen.includes(item)) ? result : uncertain('审片模型未收到完整画面')
  }
  let response = await grade(prompt)
  let second
  let focusSeconds = []
  if (['retake','uncertain'].includes(response?.verdict) && response.issue) {
    if (info.hasAudio && response.issue !== 'picture') second = await transcribe(file,signal,false)
    if (response.issue !== 'speech' && Array.isArray(response.focusSeconds)) {
      focusSeconds = [...new Set(response.focusSeconds.filter(s => Number.isFinite(s) && s >= 0 && s <= info.duration))].slice(0,2)
    }
    if (!focusSeconds.length && response.verdict === 'uncertain' && ['picture','both'].includes(response.issue)) {
      focusSeconds = [info.duration/8,info.duration*7/8]
    }
    const extra = await Promise.all(focusSeconds.map(async seconds => ({
      label:'本镜约 '+seconds.toFixed(1)+' 秒附近连续六帧，由左至右、从上到下',
      dataUrl:await shotReviewFrames({filename:file,ffmpeg,centerSeconds:seconds}),
    })))
    if (extra.length || second) {
      response = await grade([prompt,'现在复核初审疑点。逐拍核实加密画面中的动作、位置和先后；已出现的动作按实拍记载。人声与完整声轨两种转写有出入时，只有一种转写在停顿或噪声中出现的短句和同音专名，不能证明演员说错。现有镜头已把情节和反应交代清楚时可采用，把细微表演差异留在 note。关键情节实际丢失则说明怎样重拍。',
        JSON.stringify({完整声轨:second?.cues,待核对问题:response.note})].join('\n'),extra)
    }
  }
  const note = typeof response?.note === 'string' && response.note.trim()
  const revision = typeof response?.revision === 'string' && response.revision.trim()
  if (!['accept','retake','uncertain'].includes(response?.verdict) || !note || (response.verdict === 'retake' && !revision)) return uncertain('审片模型未返回有效结论')
  return {verdict:response.verdict,note:note.slice(0,800),revision:revision ? revision.slice(0,1000) : '',
    appearance,issue:response.issue,...(response.verdict==='retake' && response.tailPickup ? {tailPickup:response.tailPickup} : {}),
    transcript_url:transcript.url,cues:transcript.cues,duration:info.duration,focus_seconds:focusSeconds,
    ...(second ? {second_transcript_url:second.url,second_cues:second.cues} : {})}
}

module.exports = { reviewFilmTake }
