const { characterReferenceUrl } = require('./domain.cjs')

function readPlan(result) {
  try { return JSON.parse(typeof result === 'string' ? result : result.content) }
  catch { throw new Error('分镜图导演未返回有效方案，请重试') }
}

async function planShotImage({ ai, context, action, request, history, supplied, sampleVideo }) {
  const shot = context.episode.segments.find(item => item.id === action.segmentId)
  const images = context.research.images
  const byUrl = new Map(Array.from(images.values(), image => [image.url, image]))
  const candidates = new Map()
  const add = (image, label, detail) => {
    if (image && !candidates.has(image.id)) candidates.set(image.id, { ...image, label, detail })
  }
  for (const image of supplied) add(image, image.label || '本轮附图', '本轮参考资料，按指定用途核对')
  for (const id of [action.attachmentId, action.sceneReferenceId]) add(images.get(id), '初选参考', '尚待核对用途及是否偏离本片')
  for (const item of context.episode.segments) {
    const label = `镜头 ${context.labels.get(item.id)}`
    const detail = [item.location, item.time_of_day, (item.video_prompt || '').slice(0, 700)].filter(Boolean).join('\n')
    for (const frame of [{ number: 1, url: item.frame_url }, ...(item.shot_images || [])]) {
      add(byUrl.get(frame.url), `${label} · 分镜图 ${frame.number}`, detail)
    }
    add(byUrl.get(item.scene?.reference_url), `${label} · 场景`, detail)
    if (item.video?.output_url) candidates.set(`video:${item.video.id}`, {
      id: `video:${item.video.id}`, video: item.video, label: `${label} · 当前采用的视频`, detail,
    })
  }
  for (const row of context.research.search({ kinds: ['scene'] }).items) {
    add(images.get(row.imageId), row.title, row.excerpt)
  }
  const cast = (action.characterIds ? context.episode.cast.filter(person => action.characterIds.includes(person.id)) : shot.characters)
    .filter(person => person.role_type !== 'EXTRA' && characterReferenceUrl(person))
  const portraits = cast.map(person => ({ id: person.id, url: characterReferenceUrl(person), label: `${person.extracted_name} · 当前绑定定装` }))
  const brief = JSON.stringify({
    项目: context.summary.project, 项目风格: context.summary.style, 项目要求: context.episode.project.ai_writer_instruction,
    剧本: context.summary.script, 目标镜头: action.shotNumber, 当前镜稿: action.sourcePrompt || shot.video_prompt,
    初稿: action.text, 用户要求: request, 最近对话: history.slice(-10).map(({ role, text }) => ({ role, text })),
  })
  const catalogue = [...candidates.values()]
  let selection = catalogue.length ? readPlan(await ai.textWithUsage([
    '为本镜的静态分镜图选择最多四个需要看实图的环境或画面参考，返回 JSON {"views":[候选编号]}。角色定装会另行提供，无需选择。',
    '先核对当前剧情发生地点和此前已采用的场景。优先查看建立该地点的成片或定稿场景，而非仅取最近一张生成图。沿用地点不等于沿用机位。用户指出坏图时需查看坏图并与来源对照，不能把坏图当成正确风格。全新地点且没有相关素材时可返回空数组。',
    brief, JSON.stringify(catalogue.map(({ id, label, detail }) => ({ id, label, detail }))),
  ].join('\n'), true, { stage: '分镜图方案筛选' })) : { views: [] }
  const selectionValid = value => Array.isArray(value?.views) && value.views.every(id => candidates.has(id))
  if (!selectionValid(selection)) selection = readPlan(await ai.textWithUsage([
    '上次的 views 格式或编号无效。保持原本选择意图，仅修正编号，返回 JSON {"views":[最多四个候选 id]}。逐字复制候选 id，不用历史素材编号或镜头号代替。',
    brief, JSON.stringify({ previous: selection, candidates: catalogue.map(({ id, label, detail }) => ({ id, label, detail })) }),
  ].join('\n'), true, { stage: '分镜图方案筛选' }))
  if (!selectionValid(selection)) throw new Error('未能选出有效的分镜环境参考，请重试')
  const selectedIds = selection.views.slice(0, 4)
  const chosen = [...new Set([...supplied.map(image => image.id), ...selectedIds])].map(id => candidates.get(id))
  if (chosen.some(item => !item)) throw new Error('未能选出有效的分镜环境参考，请重试')
  const viewed = await Promise.all(chosen.map(async item => item.video
    ? { ...await sampleVideo(item.video), label: item.label } : item))
  if (viewed.some(item => !item.id || !item.url)) throw new Error('分镜环境参考无法读取，请重试')
  const instruction = [
    '你是本片的分镜图导演。逐张检查下面的实图，把初稿修成可直接生图的中文静帧要求。只做本轮目标镜头，不改剧本。',
    '将角色身份、各角色的画法、环境材质和摄影质感分别判断。定装图锁定身份、外形和服装设计；画法按用户当前要求，未另行指定时沿用定装。摄影要求下，皮肤、衣料与环境按实拍参考的受光、曝光和景深呈现，不继承定装图中的棚拍光、锐化纹理或渲染材质。混合画风中某个动漫角色不能带着真人和背景一起变成插画或CG。当前没有全局风格时，从用户已确认要求、角色实图和本片已采用画面恢复风格，不能当成无约束自由设计。',
    '被用户否决质感的生成图不能继续充当风格或材质依据。用户明确要保留它的构图或局部时，只沿用指定部分；否则另选已认可的画面或实拍参考。不要用全画面锐化、逐颗雨滴和遍布细纹等要求替代真实摄影。',
    '核对场景的建筑尺度、立面材料、门窗关系、道路与人行道、光源及天气。新机位仍应是同一地点；不能用常见高楼街景或华丽招牌替换已有场景。对比候选是否已发生风格或环境漂移，只选符合当前要求的素材作为依据。',
    '保留用户要求的方向、景别、远近距离、动作瞬间和主体；不要为匹配旧图把新机位改回去。长镜头只定格一个明确瞬间。正文写可见要求，不写审查过程、不写内部编号、不堆抽象质量词。',
    '输出 JSON {"prompt":"完整静帧要求，最多2000字","sourceId":"环境、构图或质感附图编号或null","sourcePurpose":"scene、composition或appearance","sceneId":"另需沿用的地点附图编号或null","observation":"实图依据与本次修正，简短"}。',
    'sourceId 和 sceneId 只从环境附图中选，不能填角色编号。新角度沿用同一环境时用 scene；只借构图时用 composition；借实拍的曝光、反光、材质与光学表现时用 appearance，并通过 sceneId 提供本片真正的地点依据。实拍质感参考不能改掉项目建筑或动漫角色的自身画风。用户提供的实拍图须实际核对；用作质感依据时填写 sourceId，不能只把照片描述成文字。没有相关环境图可不选，不借错误地点凑参考。角色定装自动按人物附上，不要在正文编号。',
    brief,
  ].join('\n')
  const visual = [...portraits, ...viewed]
  const plan = readPlan(await (visual.length
    ? ai.visionWithUsage(instruction, visual, true, { maxDimension: 960 }, { stage: '分镜图方案设计' }) : ai.textWithUsage(instruction, true, { stage: '分镜图方案设计' })))
  const source = plan.sourceId ? viewed.find(image => image.id === plan.sourceId) : null
  const scene = plan.sceneId ? viewed.find(image => image.id === plan.sceneId) : null
  if ((plan.sourceId && !source) || (plan.sceneId && !scene)
    || (source && !['scene', 'composition', 'appearance'].includes(plan.sourcePurpose))
    || typeof plan.prompt !== 'string' || !plan.prompt.trim() || plan.prompt.length > 2000) {
    throw new Error('分镜图方案的画面要求或参考图无效，请重试')
  }
  return { prompt: plan.prompt.trim(), source, scene, purpose: source ? plan.sourcePurpose : undefined,
    observation: typeof plan.observation === 'string' ? plan.observation.slice(0, 600) : '' }
}

module.exports = { planShotImage }
