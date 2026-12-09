const { splitScript } = require('./domain.cjs')
const { conciseShotGuidance } = require('./shot-prompt.cjs')

function storyboardRequest({script, cast, scenes, style, directorStyle, targetSeconds, shotCount, preferredSeconds, adaptive, adjustment}) {
  return [
    '你是短剧分镜导演。读完整剧本，按剧情变化划分独立镜头，为每镜写一条能执行的视频提示词。场次标题只用于确定地点和时间，空行不构成切点。对白和紧邻的表演放在同一镜。',
    `输出正好 ${shotCount} 个镜头，总计 ${targetSeconds} 秒，每镜 4–15 个整数秒。`,
    adaptive ? '根据对白长度、动作和反应调整单镜时长。' : `单镜时长接近 ${preferredSeconds} 秒，按整集时长分配。`,
    '相邻镜头衔接关键位置、动作和道具状态。同场共享空间与光线。按角色或指定造型的 hasReference 判断每镜是否已有可用设定图。',
    conciseShotGuidance,
    'videoPrompt 是可直接提交的完整提示词。原台词在 videoPrompt 的发声时刻出现一次，并在 dialogue 中以「发声主体：原台词」单独登记，供对白核对与后续制作。framing 和 camera 是供工作台显示的可选信息。',
    '只返回 JSON 对象 {"shots":[{"sceneNumber":1,"location":"地点","timeOfDay":"时间","seconds":6,"cast":["角色标准名称"],"framing":"景别与机位","camera":"运镜","videoPrompt":"按发生顺序写的完整画面和音频要求","dialogue":["发声主体：原台词"]}]}。sceneNumber 从 1 按剧本场次连续递增，同场地点时间一致。cast 仅填角色清单中本镜真正可见角色的标准名称。对白、出镜角色允许空数组。时间不明可留空。延续已有场景的地点名称与时间。',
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
    const dialogue = (Array.isArray(item.dialogue) ? item.dialogue : text(item.dialogue).split('\n')).map(text).filter(Boolean).join('\n')
    const videoPrompt = (text(item.videoPrompt) || text(item.video_prompt) || text(item.description) || dialogue).slice(0, 4000)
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
      description: videoPrompt, dialogue, video_prompt: videoPrompt,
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
