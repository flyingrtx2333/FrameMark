const { splitScript } = require('./domain.cjs')
const { conciseShotGuidance, storyboardFieldsGuidance, formatStoryboardPrompt, shotPromptDialogue } = require('./shot-prompt.cjs')

function storyboardRequest({script, cast, scenes, style, directorStyle, targetSeconds, shotCount, preferredSeconds, adaptive, adjustment}) {
  return [
    '你是短剧分镜导演。读完整剧本，按剧情节拍拆镜，每镜只写一个主要动作或一轮短对白。场次标题用于确定地点和时间，空行不构成切点。',
    `输出正好 ${shotCount} 个镜头，总计 ${targetSeconds} 秒，每镜 4–15 个整数秒。`,
    adaptive ? '根据对白长度、动作和反应调整单镜时长。' : `单镜时长接近 ${preferredSeconds} 秒，按整集时长分配。`,
    '相邻镜头衔接关键位置、动作和道具状态。同场共享空间与光线。按角色或指定造型的 hasReference 判断每镜是否已有可用设定图。',
    conciseShotGuidance,
    'action 通常只用一两句，约 25–55 个汉字。起因、动作、反应直接写。全项目画风和场次表已有的光线布景不必重说。正文只写姓名，不写 @、图片链接或素材说明。',
    '写出说话人和原台词，单条台词只在本镜出现一次，并另存 dialogue。按实际朗读时长分配对白与动作。长台词优先在完整句之间拆镜，勿靠擅加跳剪、字幕或音效塞进一镜。剧本明确指定的跳剪、字幕、字卡或其他后期画面，只在实际发生的镜头简写一次。framing 和 camera 可留空。',
    storyboardFieldsGuidance,
    '只返回 JSON 对象 {"shots":[{"sceneNumber":1,"location":"地点","timeOfDay":"时间","seconds":6,"cast":["小林","阿青"],"framing":"近景","action":"小林把信推给阿青。阿青展开信，手指一顿。","dialogue":["小林（低声）：你自己看。"],"effects":"","screenText":""}]}。sceneNumber 从 1 按剧本场次连续递增，同场地点时间一致。cast 仅填角色清单中本镜真正可见角色的标准名称。对白、出镜角色允许空数组。时间不明可留空。延续已有场景的地点名称与时间。',
    JSON.stringify({script,cast,scenes,style,directorStyle,adjustment}),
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

function parseStoryboard(content, { cast, targetSeconds, preferredSeconds = 8 }) {
  const rendered = text(content)
  let value
  try { value = JSON.parse(rendered) }
  catch {
    try { value = JSON.parse(rendered.slice(rendered.indexOf('{'), rendered.lastIndexOf('}') + 1)) }
    catch { throw new Error('AI 返回的分镜无法读取') }
  }
  const rawShots = Array.isArray(value) ? value : value?.shots
  const names = new Map(cast.flatMap(({ name, aliases }) => [name, ...(aliases || [])].map(alias => [alias, name])))
  const shots = []
  let priorScene
  for (const row of Array.isArray(rawShots) ? rawShots : []) {
    const item = typeof row === 'string' ? { videoPrompt: row } : row
    if (!item || typeof item !== 'object') continue
    const action = text(item.action)
    const storyboardPrompt = action && formatStoryboardPrompt(item)
    const dialogue = storyboardPrompt
      ? shotPromptDialogue(storyboardPrompt, []).map(({speaker, line}) => `${speaker}：${line}`).join('\n')
      : (Array.isArray(item.dialogue) ? item.dialogue : text(item.dialogue).split('\n')).map(text).filter(Boolean).join('\n')
    const videoPrompt = (storyboardPrompt || text(item.videoPrompt) || text(item.video_prompt) || text(item.description) || dialogue).slice(0, 4000)
    if (!videoPrompt) continue
    const sceneId = item.sceneNumber ?? priorScene?.id
    const location = text(item.location).slice(0, 120) || priorScene?.location || '场次 1'
    const time = text(item.timeOfDay).slice(0, 40) || (sceneId === priorScene?.id ? priorScene?.time || '' : '')
    const changed = !priorScene || sceneId !== priorScene.id || location !== priorScene.location || time !== priorScene.time
    const scene = (priorScene?.number || 0) + Number(changed)
    priorScene = { id: sceneId, number: scene, location, time }
    const rawCast = Array.isArray(item.cast) ? item.cast : text(item.cast).split('、')
    const framing = text(item.framing).slice(0, 300)
    const seconds = Number(item.seconds)
    shots.push({
      location, time_of_day: time, scene_key: `scene-${scene}`, scene_order: scene,
      segment_index: shots.length + 1, duration_seconds: seconds || preferredSeconds,
      framing, camera_angle: framing, movement: text(item.camera).slice(0, 300),
      cast_names: [...new Set(rawCast.map(name => names.get(text(name))).filter(Boolean))],
      description: videoPrompt, action_text:action, dialogue, video_prompt: videoPrompt,
    })
  }
  if (!shots.length) throw new Error('AI 未返回可用分镜')
  return fitDurations(shots, targetSeconds)
}

function draftStoryboard({ script, cast, targetSeconds, preferredSeconds }) {
  const shots = splitScript(script, preferredSeconds).map(shot => ({
    ...shot,
    cast_names: cast.filter(({ name, aliases }) => [name, ...(aliases || [])].some(value => shot.video_prompt.includes(value))).map(({name}) => name),
    video_prompt: shot.video_prompt.slice(0, 4000),
  }))
  return fitDurations(shots, targetSeconds)
}

module.exports = { storyboardRequest, parseStoryboard, draftStoryboard }
