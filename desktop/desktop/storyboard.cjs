const { splitScript } = require('./domain.cjs')
const { characterReferenceUrl } = require('./character-reference.mjs')
const { conciseShotGuidance, formatStoryboardPrompt, shotPromptDialogue, shotPromptMentionedCharacterIds } = require('./shot-prompt.cjs')

function castDirectionImages(cast) {
  return cast.flatMap(person => {
    const url = characterReferenceUrl(person)
    return url ? [{ url, label: [person.extracted_name, person.look_name, '角色定装'].filter(Boolean).join(' · ') }] : []
  })
}

function storyboardRequest({script, sourceBrief, cast, scenes, style, aspectRatio, resolution, directorStyle, targetSeconds, shotCount, preferredSeconds, adaptive, adjustment}) {
  return [
    '你是短剧分镜导演。按场次读完当前剧本，每镜围绕一个观众要看懂的剧情节拍。先依序分配每位说话人的全部原话，再按可发声的时间安排动作。镜数少于对白轮次时，把同场相邻的应答编入同一镜，按轮次安排机位和各自的口型。空行不构成切点。',
    `输出正好 ${shotCount} 个镜头，总计 ${targetSeconds} 秒，每镜 4–15 个整数秒。`,
    adaptive ? '根据对白长度、动作和反应调整单镜时长。' : `单镜时长接近 ${preferredSeconds} 秒，按整集时长分配。`,
    '相邻镜头衔接关键位置、动作和道具状态。同场共享空间与光线。按角色或指定造型的 hasReference 判断每镜是否已有可用设定图。',
    conciseShotGuidance,
    '每条 videoPrompt 是单独交给视频模型的拍摄指令。它看不到场次表、cast 或前一镜。按照观众看见和听见的顺序直接写能拍到的内容。交代对剧情有用的空间、人物朝向、镜头起幅和落幅。机位变化要有具体的揭示对象或反应；静止更合适时就保持机位。',
    '对照 sourceBrief 中原有调度、机位和视觉笑点；对白和情节以当前 script 和本轮 adjustment 为准。多人同框时正文逐一用 cast 中的名字定位每个入画角色，写清谁开口、谁在听、朝向何处。集体动作可以合写，保留主次。按原稿在镜头中交代剧情指定的服装变化或共同装束，绑定图提供人物身份。',
    '剧中人物看到的碑刻、招牌、信件等文字，写清物体、字样和可读时机。只有原稿指定的屏幕叠字才作字幕或花字。将动作、对白、同期声落在对应的画面上。每句对白另起一行，格式为 角色名（表演）：「原台词」，续写动作另起一行。除非本轮明确要求删改，逐场核对每一句对白依次出现在成稿中一次。应答占时就缩短空镜或重分秒数，保留配角的原话。',
    '只返回 JSON 对象 {"shots":[{"sceneNumber":1,"location":"地点","timeOfDay":"时间","seconds":6,"cast":["小林","阿青"],"framing":"桌面近景拉至双人中景","videoPrompt":"信封从桌面左侧推入，镜头沿信封拉开。小林松手，桌对面的阿青按住信封。\\n小林（压低声音）：「你自己看。」\\n阿青拆信的手停在封口。"}]}。framing 是检索用的景别摘要，具体机位须在 videoPrompt 中可见。sceneNumber 从 1 按场次连续递增。cast 只填本镜可见角色的标准名称。',
    JSON.stringify({script,sourceBrief,cast,scenes,style,aspectRatio,resolution,directorStyle,adjustment}),
  ].join('\n')
}

const text = value => typeof value === 'string' ? value.trim() : ''

function fitDurations(shots, targetSeconds) {
  for (const shot of shots) {
    shot.duration_seconds = Math.max(4, Math.min(15, Math.round(shot.duration_seconds) || 8))
  }
  const total = Math.max(shots.length * 4, Math.min(Math.round(targetSeconds) || shots.length * 8, shots.length * 15))
  let delta = total - shots.reduce((sum, shot) => sum + shot.duration_seconds, 0)
  while (delta) {
    const step = Math.sign(delta)
    for (const shot of shots) {
      const duration = shot.duration_seconds + step
      if (duration < 4 || duration > 15) continue
      shot.duration_seconds = duration
      delta -= step
      if (!delta) break
    }
  }
  return shots
}

function readStoryboardJson(content) {
  const rendered = text(content)
  try { return JSON.parse(rendered) }
  catch {
    try { return JSON.parse(rendered.slice(rendered.indexOf('{'), rendered.lastIndexOf('}') + 1)) }
    catch { throw new Error('AI 返回的分镜无法读取') }
  }
}

function shotDirectionRequest(context, format) {
  return [
    context.previousShot && 'previousShot 是用来接戏的前镜，currentPrompt 是本镜已定稿的剧情。看标为「前镜已选成片」的实图，区分前镜收尾、本镜起幅和本镜自己的上一版。同场延续视线、持物和动作进度；换场按剧本承接人物状态、环境音与光线，尽早用新地点的实物建立空间。正文直接从本镜起幅写起，只点名本镜实际出镜或发声的人，照录本镜原台词。取样提供画面，声音依据剧本和提示词。',
    context.previousShot?.samples?.length && '返回整数 referenceSample，选择接戏生成要使用的前镜取样。先找两镜共有且定装图没有的信息。同场会再入画的道具，优先选能认出其外形、尺度、落点和手部接触的一帧，把可见特征落实到本镜。上一刻的人物姿态仍按实际收尾承接。换场按需选共用人物或光色。取样都无助时填 0。matchTail 为 true 时用实际末帧。正文只写画面与声音。',
    context.previousShot?.samples?.length && '逐张看取样里能认出的人，返回 referenceContent：environment 表示空景或单独的物件，returning 表示可辨认的人都在本镜出场，outgoing 表示画面里有本镜已离场的人。换人物时可按前镜画面写环境、光线和方向，切到本镜特有的动作或道具起幅。前镜人物占画面时选 0，以免生成器把已离场的人带进来。',
    '你是为这一镜定稿的摄影指导。本镜旧成片的拼图只供审片。逐幅看空间、遮挡与表演，结合 currentShotLastTake 的上一版拍法核对得失。有证据才写入 observation。取景和道具以创作者要求与项目实图为准。',
    '逐人结合本镜要求、cast 中的演员设定和 imageStyle 确认真人、动画或混合拍法。定装照提供身份，表情、服饰和道具按剧情此刻的状态安排。与定装照有冲突时，直接写清镜头要拍到的状态和细节。',
    '先找最可能误读情绪的瞬间，用视线、嘴角和呼吸的具体变化给出演法。遇到连续抓握或变身，用同一运动方向和可见交接点安排切镜，保留动作完成时的构图空间。',
    context.currentShotLastTake && '比较旧片起幅、动作转折和落幅。分别看实际最清楚、最亮的地方和戏剧焦点，追踪视线、接触点与受力，核对人物是否仍保持棚拍的光线、发型或表情，是否重复入画。对照摄影审片逐项复核。observation 写最影响观感的可见证据。若旧稿写了变化而画面没有实现，换成能看见结果的调度或剪点，保留已成立的动作和明确指定的拍法。',
    (context.previousShot?.selectedCut || context.currentShotLastTake?.selectedCut) && 'selectedCut 是短片采用的原视频入出点（秒）。前镜只看剪入段，按实际剪出动作接戏。本镜旧版取样来自整个原片，区分已剪掉的动作与实际采用段。',
    context.videoReference && 'videoReference 的取样来自本次真正要提交的参考视频。逐一对应视频里的人物与当前定装图，将同一人物写成在原位置继续行动的同一实体，明确现有道具的位置和谁操作它。参考中的人物、轮椅、屏幕等与本镜相同的实体只保留一份。写清这段视频用于空间、身份还是动作，按本镜新动作重新调度；取样拼图本身不进入生成。',
    context.videoReference?.allowChoice && '本次可以调整参考输入。返回 referenceInput:{mode:"video|still|none",seconds:0}。需要原片动作或连续运动用 video；只需场地与物件外观时用 still 并选视频内秒数，该帧作为普通参考而非首帧；已有定装、场景及接戏参考足够且原片构图持续妨碍新机位时用 none。结合失败实拍作选择，明确沿用的空间和新机位；定装图仍决定角色身份。用户明确要求引用整段动作或续拍时保留视频。',
    context.videoReference?.allowChoice && 'still 可加 crop:[左,上,宽,高]，坐标是原画幅的0至1比例。原片人物的朝向、站姿或重复实体干扰新拍法时，从实际取样选能保留关键场地或道具的纯环境裁幅，把无关人物裁掉。只有参考视频提供场地实图时，优先保留有用裁幅；直接移除全部环境参考会失去场地外观约束。',
    'currentPrompt 是工作台为这一镜分配的剧情，本轮明确的改动优先；creativeBrief 有内容时是助手的初步提案。长剧本用来理解动机与空间。保留本镜的对白、主动作与剪出点，前后镜已承担的戏留在原镜。短镜先为需看清的动作留足时间，群体移动可用一个机位和共同路径交代全员的去向。只把创作者指定的连续镜头当作约束。如果群体动作和单人反应互相挤占，重新分配取景和秒数。逐个核对开场、主要动作、落幅在最终分辨率下能否辨认。',
    '同场先看前镜落幅里观众正注视谁，再决定本镜何时给出更大的空间。如果旧稿的一句景别把几次信息变化全挤在一起，可以重新取景。成片已有的审片记录是待核对的线索，以实图为准。为 nextShot 留出它自己的动作；本镜可收在触发那个动作的方向或反应上。',
    conciseShotGuidance,
    '提示词从第一幅画面直接开始。把发声者、语言、开口时机和整句台词放在一起，需要跨切时交代声音连续及谁在听。以本轮明确的改动为准，照录原话、指定画内文字和素材标记，守住相邻镜头的剧情边界。每句原对白只写一次，清掉旧稿中混入对白的表演指令和无关道具。',
    format || 'videoPrompt 用中文自然分段。出镜角色用 @项目名。对白另起一行，按 角色名（表演）：「原话」 写，之后的动作另起一行。',
    `只返回 JSON：{"observation":"本镜旧成片取样可见的现象，没有则留空",${context.previousShot?.samples?.length ? '"referenceSample":0,"referenceContent":"environment|returning|outgoing",' : ''}"framing":"起幅到落幅的景别摘要","videoPrompt":"可直接生成的完整正文"}。正文只含拍摄和声音内容。`,
    JSON.stringify(context),
  ].filter(Boolean).join('\n')
}

function parseStoryboard(content, { cast, targetSeconds, preferredSeconds = 8 }) {
  const value = readStoryboardJson(content)
  const rawShots = Array.isArray(value) ? value : value?.shots
  const names = new Map(cast.flatMap(({ name, aliases }) => [name, ...(aliases || [])].map(alias => [alias, name])))
  const promptCast = cast.map(person => ({ id: person.name, extracted_name: person.name, aliases: person.aliases }))
  const shots = []
  let priorScene
  for (const row of Array.isArray(rawShots) ? rawShots : []) {
    const item = typeof row === 'string' ? { videoPrompt: row } : row
    if (!item || typeof item !== 'object') continue
    const action = text(item.action)
    const storyboardPrompt = action && formatStoryboardPrompt(item)
    const directPrompt = text(item.videoPrompt) || text(item.video_prompt)
    const dialogue = storyboardPrompt
      ? shotPromptDialogue(storyboardPrompt, []).map(({speaker, line}) => `${speaker}：${line}`).join('\n')
      : (Array.isArray(item.dialogue) ? item.dialogue : text(item.dialogue).split('\n')).map(text).filter(Boolean).join('\n')
    const body = storyboardPrompt || directPrompt || text(item.description) || dialogue
    if (!body) continue
    const rawCast = Array.isArray(item.cast) ? item.cast : text(item.cast).split('、')
    const castNames = [...new Set(rawCast.map(name => names.get(text(name))).filter(Boolean))]
    const mentioned = shotPromptMentionedCharacterIds(body, promptCast)
    const missing = castNames.filter(name => !mentioned.includes(name))
    const videoPrompt = (missing.length ? `本镜出镜：${castNames.join('、')}。\n${body}` : body).slice(0, 4000)
    const spoken = dialogue || shotPromptDialogue(videoPrompt, promptCast).map(({speaker, line}) => `${speaker}：${line}`).join('\n')
    const sceneId = item.sceneNumber ?? priorScene?.id
    const location = text(item.location).slice(0, 120) || priorScene?.location || '场次 1'
    const time = text(item.timeOfDay).slice(0, 40) || (sceneId === priorScene?.id ? priorScene?.time || '' : '')
    const changed = !priorScene || sceneId !== priorScene.id || location !== priorScene.location || time !== priorScene.time
    const scene = (priorScene?.number || 0) + Number(changed)
    priorScene = { id: sceneId, number: scene, location, time }
    const framing = text(item.framing).slice(0, 300)
    const seconds = Number(item.seconds)
    shots.push({
      location, time_of_day: time, scene_key: `scene-${scene}`, scene_order: scene,
      segment_index: shots.length + 1, duration_seconds: seconds || preferredSeconds,
      framing, camera_angle: framing, movement: text(item.camera).slice(0, 300),
      cast_names: castNames,
      description: videoPrompt, action_text:action, dialogue:spoken, video_prompt: videoPrompt,
    })
  }
  if (!shots.length) throw new Error('AI 未返回可用分镜')
  return fitDurations(shots, targetSeconds)
}

function draftStoryboard({ script, cast, targetSeconds, preferredSeconds }) {
  const promptCast = cast.map(person => ({ id: person.name, extracted_name: person.name, aliases: person.aliases }))
  const shots = splitScript(script, preferredSeconds).map(shot => ({
    ...shot,
    cast_names: shotPromptMentionedCharacterIds(shot.video_prompt, promptCast),
    video_prompt: shot.video_prompt.slice(0, 4000),
  }))
  return fitDurations(shots, targetSeconds)
}

module.exports = { storyboardRequest, parseStoryboard, draftStoryboard, castDirectionImages, shotDirectionRequest, readStoryboardJson }
