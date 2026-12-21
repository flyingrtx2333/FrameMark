const { splitScript } = require('./domain.cjs')
const { characterReferenceUrl } = require('./character-reference.mjs')
const { conciseShotGuidance, cutGuidance, shotAppearanceGuidance, formatStoryboardPrompt, shotPromptDialogue, shotPromptMentionedCharacterIds } = require('./shot-prompt.cjs')

function castDirectionImages(cast) {
  return cast.flatMap(person => {
    const url = characterReferenceUrl(person)
    return url ? [{ url, label: [person.extracted_name, person.look_name, '角色定装'].filter(Boolean).join(' · ') }] : []
  })
}

function storyboardRequest({script, sourceBrief, cast, scenes, style, aspectRatio, resolution, directorStyle, targetSeconds, shotCount, preferredSeconds, adaptive, adjustment}) {
  return [
    '你是短剧分镜导演。读完整集，按观众获得信息的顺序设计画面。剧情和原话以 script、当次 adjustment 为准，保留 sourceBrief 指定的调度、机位、笑点和视听要求。',
    `输出正好 ${shotCount} 段视频，总计 ${targetSeconds} 秒，每段 4–15 个整数秒。一个 shot 是一次视频生成，段内可以切镜。指定一镜到底时用走位或移焦揭示变化。`,
    adaptive ? '各段按实际表演分配秒数。' : `每段以 ${preferredSeconds} 秒为参考，优先给对白密集和关键动作的段落留足时间。`,
    '先在整集秒数内排原话和关键动作。开场直入变化，动作、反应和对白同步推进，声音可跨切。结果看清即切，省掉重复起势和句间空等。停顿只留给指定节拍或改变理解的瞬间。',
    '先写 staging，再写 shots。每场用一句话固定 style 指定的角色画法、环境质感和主光来向，多人加左右、前后及辨识特征。沿用到每段及局部特写，换位拍出移动过程。',
    '视频模型只看本段 videoPrompt。每段开头写景别、地点、人物方位和正在做的事。接住前段姿势和光向，从牵握到分开要拍到松手。只写画面与声音。',
    cutGuidance,
    '同步动作合写一句，按原稿的信号同时到位。切特写时只写最终定格的唯一形态，省去中间姿势。按 staging 标明各自的袖口或道具，手势写清哪几指弯曲、哪几指伸直及指间夹角。需要比较的结果并列同框停一拍，再拍结果落在谁身上、谁先有反应。',
    '正文按发生顺序写短句。用 @项目角色名 定位每个入画角色，仅引用已有素材。按 hasReference 使用角色或造型定装图，保留原稿指定的共同装束与换装。',
    shotAppearanceGuidance,
    '原对白含标点、拖音按顺序逐字照录一次，严格独占一行：@角色名（语气）：「原话」。@ 后只填角色标准名，紧跟左括号。举手、走位等动作另写一行。口型指令省略。按原稿保留画外音、打断、跨切和同期声。画内文字注明载体、原字样和可读时机，字幕、花字和配乐仅按原稿添加。',
    '只返回 JSON。sceneNumber 按场次从 1 连续编号，cast 只列本段可见角色的标准名。framing 概括景别，具体机位写入 videoPrompt。以下只示范一段的写法：',
    '{"staging":["场次1：左小林蓝袖，右阿青灰袖，站台在两人身后。"],"shots":[{"sceneNumber":1,"location":"车站","timeOfDay":"夜","seconds":5,"cast":["小林","阿青"],"framing":"双人近景切票面特写再切反应","videoPrompt":"站台双人近景，左侧@小林 和右侧@阿青 各捏一张车票。\\n@小林（轻声）：「挨着坐吧。」\\n@阿青 低头。顺视线切俯拍特写，两人把票并在一起，拇指移开露出目的地，左边蓝袖@小林 的票写「北京」，右边灰袖@阿青 的票写「上海」，停一拍。切回@小林 近景，捏皱了票角，抬眼望向右侧。"}]}',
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
  const pick = context.previousShot?.reviewFrame
  const chooseFrame = !pick && context.previousShot?.samples?.length
  return [
    context.previousShot && 'previousShot 是用来接戏的前镜，currentPrompt 是本镜已定稿的剧情。看标为「前镜已选成片」的实图，区分前镜收尾、本镜起幅和本镜自己的上一版。同场延续视线、持物和动作进度；换场按剧本承接人物状态、环境音与光线，尽早用新地点的实物建立空间。正文直接从本镜起幅写起，只点名本镜实际出镜或发声的人，照录本镜原台词。取样提供画面，声音依据剧本和提示词。',
    context.previousShot?.plate && '前镜候选场景图单独核对，不计入取样编号。沿用环境时，若该图是与实拍吻合的无人场景照片，优先返回 useLocationPhoto:true，参考其地形、材质、色彩和光向，按新镜重构机位。人物图或无关图禁用。',
    context.previousShot?.matchEnvironment && '必须延续指定前镜实景，保留可辨认的地貌、空间关系、自然光和色彩，写入画面正文，替换旧版冲突布景。保留本镜剧情、角色画法和对白。选用核实的场景照片或不带离场人物的前镜取样。',
    pick && (pick.sample ? '前镜取样为审片已选的同场参考图，沿用可见的空间、光线、造型和道具。按本镜剧情另选机位和动作。' : '上镜没有合适的接戏参考，末帧仅供理解剪点。'),
    chooseFrame && '返回整数 referenceSample，选择接戏生成要使用的前镜取样。先找两镜共有且定装图没有的信息。同场会再入画的道具，优先选能认出其外形、尺度、落点和手部接触的一帧，把可见特征落实到本镜。上一刻的人物姿态仍按实际收尾承接。换场按需选共用人物或光色。取样都无助时填 0。matchTail 为 true 时用实际末帧。正文只写画面与声音。',
    chooseFrame && '逐张看取样里能认出的人，返回 referenceContent：environment 表示空景或单独的物件，returning 表示可辨认的人都在本镜出场，outgoing 表示画面里有本镜已离场的人。换人物时可按前镜画面写环境、光线和方向，切到本镜特有的动作或道具起幅。前镜人物占画面时选 0，以免生成器把已离场的人带进来。',
    '你是为这一镜定稿的摄影指导。本镜旧成片的拼图只供审片。逐幅看空间、遮挡与表演，结合 currentShotLastTake 的上一版拍法核对得失。有证据才写入 observation。取景和道具以创作者要求与项目实图为准。',
    '按本轮要求和 style 定人物画法与环境质感，定装图定五官、比例和造型，imageStyle 仅补缺。用一句话落实现场光线：光从哪里来、人物哪面亮、背光面受什么反射、接触处落影。同场特写保持环境曝光，发光事件按剧情改变受光。',
    context.sceneLook === '' && 'sceneLook 用一句话概括本场跨镜共用的人物画法、环境材质、常态光向与曝光。只写稳定特征，临时光效与动作放入 videoPrompt。',
    context.sceneLook && '沿用 sceneLook 的画法和受光逻辑，按本镜变化写明光影落点。',
    '先找最可能误读情绪的瞬间，用视线、嘴角和呼吸的具体变化给出演法。遇到连续抓握或变身，用同一运动方向和可见交接点安排切镜，保留动作完成时的构图空间。',
    context.currentShotLastTake && '旧片 cutCandidates 是画面突变的候选秒数。对照取样辨认切前后主体、景别与视角，区分硬切、运镜和光效。observation 写最影响观感的实际画面。旧片把动作、反应挤在同一构图时，拆出关键接触或反应特写并设计新的切入第一帧。保留已成立的表演、画法和光向。',
    (context.previousShot?.selectedCut || context.currentShotLastTake?.selectedCut) && 'selectedCut 是短片采用的原视频入出点（秒）。前镜只看剪入段，按实际剪出动作接戏。本镜旧版取样来自整个原片，区分已剪掉的动作与实际采用段。',
    context.videoReference && 'videoReference 的取样来自本次真正要提交的参考视频。逐一对应视频里的人物与当前定装图，将同一人物写成在原位置继续行动的同一实体，明确现有道具的位置和谁操作它。参考中的人物、轮椅、屏幕等与本镜相同的实体只保留一份。写清这段视频用于空间、身份还是动作，按本镜新动作重新调度；取样拼图本身不进入生成。',
    context.videoReference?.allowChoice && '本次可以调整参考输入。返回 referenceInput:{mode:"video|still|none",seconds:0}。需要原片动作或连续运动用 video；只需场地与物件外观时用 still 并选视频内秒数，该帧作为普通参考而非首帧；已有定装、场景及接戏参考足够且原片构图持续妨碍新机位时用 none。结合失败实拍作选择，明确沿用的空间和新机位；定装图仍决定角色身份。用户明确要求引用整段动作或续拍时保留视频。',
    context.videoReference?.allowChoice && 'still 可加 crop:[左,上,宽,高]，坐标是原画幅的0至1比例。原片人物的朝向、站姿或重复实体干扰新拍法时，从实际取样选能保留关键场地或道具的纯环境裁幅，把无关人物裁掉。只有参考视频提供场地实图时，优先保留有用裁幅；直接移除全部环境参考会失去场地外观约束。',
    'currentPrompt 给本镜剧情，framing 供参考，优先执行本轮改动。先排台词，动作与反应同步推进。framing 和 videoPrompt 依次写出相同的机位及切点。旧稿的连续运镜可按本轮要求拆开。保留明确指定的停顿与一镜到底。',
    '同场先看前镜落幅里观众正注视谁，再决定本镜何时给出更大的空间。如果旧稿的一句景别把几次信息变化全挤在一起，可以重新取景。成片已有的审片记录是待核对的线索，以实图为准。为 nextShot 留出它自己的动作；本镜可收在触发那个动作的方向或反应上。',
    conciseShotGuidance,
    '提示词从第一幅画面直接开始。把发声者、语言、开口时机和整句台词放在一起，需要跨切时交代声音连续及谁在听。以本轮明确的改动为准，照录原话、指定画内文字和素材标记，守住相邻镜头的剧情边界。每句原对白只写一次，清掉旧稿中混入对白的表演指令和无关道具。',
    format || 'videoPrompt 用中文自然分段。出镜角色用 @项目名。对白另起一行，按 角色名（表演）：「原话」 写，之后的动作另起一行。',
    `只返回 JSON：{${context.previousShot?.plate ? '"useLocationPhoto":false,' : ''}${context.sceneLook === '' ? '"sceneLook":"同场画法与基础光线",' : ''}"observation":"本镜旧成片取样可见的现象，没有则留空",${chooseFrame ? '"referenceSample":0,"referenceContent":"environment|returning|outgoing",' : ''}"framing":"起幅到落幅的景别摘要","videoPrompt":"可直接生成的完整正文"}。正文只含拍摄和声音内容。`,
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
