const { requireText } = require('./domain.cjs')
const { shotAppearanceGuidance, shotActionGuidance, conciseShotGuidance } = require('./shot-prompt.cjs')

function storyboardRequest({script, cast, scenes, style, directorStyle, targetSeconds, shotCount, preferredSeconds, adaptive, concise, adjustment}) {
  return [
    '你是短剧分镜导演。读完整剧本，按剧情变化划分独立镜头，为每镜写一条能执行的视频提示词。场次标题只用于确定地点和时间，空行不构成切点。对白和紧邻的表演放在同一镜。',
    `输出正好 ${shotCount} 个镜头，总计 ${targetSeconds} 秒，每镜 4–15 个整数秒。`,
    adaptive ? '根据对白长度、动作和反应调整单镜时长。' : `单镜时长接近 ${preferredSeconds} 秒，按整集时长分配。`,
    concise
      ? '用 action 写必要的画面和剧情动作。opening、ending、framing、camera、sound 只填写有必要单独交代的信息，其余留空。动作中已写出的声音不再填入 sound。相邻镜头衔接关键位置、动作和道具状态。'
      : '逐镜写明景别与机位、开场构图与人物站位、唯一主要动作及发生顺序、结束画面与本镜音效。相邻镜头衔接人物位置、动作和道具状态。同场共享空间与光线，按需要切换全景、近景、反应或细节。导演风格和项目画风体现在可见构图与光线中。',
    '保留剧本动作顺序、人物身份、服装状态和明确要求出现的可读文字。每句原台词和发声主体原样写在所属镜头的 dialogue 中且只出现一次，视觉字段写说话时的表演。sound 仅写实际音效与底声，无对白镜不要增添人声或配乐。',
    `按角色或指定造型的 hasReference 判断每镜是否有可用设定图。${concise ? '' : shotAppearanceGuidance}`,
    concise ? conciseShotGuidance : shotActionGuidance,
    '只返回 JSON 对象 {"shots":[{"sceneNumber":1,"location":"地点","timeOfDay":"时间","seconds":6,"cast":["角色标准名称"],"framing":"景别与机位","camera":"运镜","opening":"开场画面","action":"主体动作","ending":"收尾画面","sound":"环境声和音效","dialogue":["角色：原台词"]}]}。sceneNumber 从 1 按剧本场次连续递增，同场地点时间一致。cast 仅填角色清单中本镜真正可见角色的标准名称。对白、出镜角色允许空数组。时间不明可留空。延续已有场景的地点名称与时间。',
    JSON.stringify({script,cast,scenes,style,directorStyle,adjustment}),
  ].join('\n')
}

function parseStoryboard(content, {script, cast, targetSeconds, shotCount, concise}) {
  const invalid = reason => Object.assign(new Error(`分镜生成结果${reason}，请重试`), {status:422})
  let value
  try { value = JSON.parse(content) } catch { throw invalid('不是有效 JSON') }
  if (!Array.isArray(value?.shots) || value.shots.length !== shotCount) throw invalid(`需包含 ${shotCount} 个镜头`)
  const names = new Set(cast.map(character => character.name))
  const speakers = new Map(cast.flatMap(({name,aliases}) => [name,...(aliases || [])].map(alias => [alias,name])))
  for (const name of ['旁白','画外音','内心独白','对白']) speakers.set(name,name)
  const canonicalSpeaker = speaker => speakers.get(speaker)
    || speaker.split(/[、,，和与]/).map(name=>speakers.get(name.trim()) || name.trim()).join('、')
  const dialogueKey = (speaker, text) => JSON.stringify([canonicalSpeaker(speaker),text])
  const sourceDialogue = new Map()
  for (const line of script.split('\n')) {
    const match = line.trim().match(/^([^：:]{1,64})[：:]\s*(.+)$/)
    const speaker = match?.[1].trim()
    if (!speaker || !(speakers.has(speaker) || speaker.split(/[、,，和与]/).every(name=>speakers.has(name.trim())))) continue
    const text = match[2].trim()
    const key = dialogueKey(speaker,text)
    sourceDialogue.set(key, (sourceDialogue.get(key) || 0) + 1)
  }
  let priorScene
  const shots = value.shots.map((item, index) => {
    const scene = item?.sceneNumber
    const number = index + 1
    const field = (key, label, maximum = 1000, optional = false) => {
      const text = item?.[key]
      return optional && (text === undefined || typeof text === 'string' && !text.trim()) ? '' : requireText(text, `镜头 ${number} 的${label}`, maximum)
    }
    const location = field('location','地点',120)
    const time = typeof item.timeOfDay === 'string' ? item.timeOfDay.trim().slice(0,40) : ''
    if (!Number.isInteger(scene) || scene < (priorScene?.number || 1) || scene > (priorScene ? priorScene.number + 1 : 1)
      || (scene === priorScene?.number && (location !== priorScene.location || time !== priorScene.time))) {
      throw invalid(`中镜头 ${number} 的场次不连续`)
    }
    priorScene = {number:scene,location,time}
    if (!Array.isArray(item.cast) || item.cast.some(name => !names.has(name))) throw invalid(`中镜头 ${number} 有未知角色`)
    if (!Array.isArray(item.dialogue)) throw invalid(`中镜头 ${number} 缺少对白字段`)
    const lines = item.dialogue.map(line => {
      const match = requireText(line,`镜头 ${number} 的对白`,1500).match(/^([^：:\n]{1,64})[：:]\s*([^\n]+)$/)
      const text = match?.[2].trim()
      if (!text || !script.includes(text)) throw invalid(`中镜头 ${number} 含剧本以外的台词`)
      const speaker = match[1].trim()
      const key = dialogueKey(speaker,text)
      if (sourceDialogue.has(key)) sourceDialogue.set(key, sourceDialogue.get(key) - 1)
      return `${speaker}：${text}`
    })
    const opening = field('opening','开场画面',1000,concise)
    const action = field('action','动作')
    const ending = field('ending','收尾画面',1000,concise)
    const framing = field('framing','机位',300,concise)
    const camera = field('camera','运镜',300,concise)
    const sound = field('sound','声音',500,concise)
    const description = [opening,action,ending].filter(Boolean).join('\n')
    if (!Number.isInteger(item.seconds) || item.seconds < 4 || item.seconds > 15) throw invalid(`中镜头 ${number} 的时长需在 4–15 秒`)
    return {
      location,time_of_day:time,scene_key:`scene-${scene}`,scene_order:scene,
      segment_index:number,duration_seconds:item.seconds,framing,camera_angle:framing,movement:camera,
      cast_names:[...new Set(item.cast)],description,
      dialogue:lines.join('\n'),
      video_prompt:concise ? [
        description,
        framing && `机位：${framing}`, camera && `运镜：${camera}`, sound && `声音：${sound}`,
        ...lines,
      ].filter(Boolean).join('\n') : [
        `画面：${opening}`, `动作：${action}`, `收尾：${ending}`,
        `机位：${framing}`, `运镜：${camera}`, `声音：${sound}`,
        ...(lines.length ? lines : ['无对白、无旁白。']),
      ].join('\n'),
    }
  })
  if ([...sourceDialogue.values()].some(count => count !== 0)) throw invalid('遗漏或重复了原剧本对白')
  const total = shots.reduce((seconds, shot) => seconds + shot.duration_seconds, 0)
  if (total !== targetSeconds) throw invalid(`总时长为 ${total} 秒，目标为 ${targetSeconds} 秒`)
  return shots
}

module.exports = { storyboardRequest, parseStoryboard }
