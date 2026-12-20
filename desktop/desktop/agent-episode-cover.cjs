const { characterReferenceUrl } = require('./domain.cjs')

function coverCatalogue(context, supplied) {
  const byUrl = new Map(Array.from(context.research.images.values(), image => [image.url, image]))
  const catalogue = new Map()
  function add(image, label, detail = '') {
    if (image && !catalogue.has(image.id)) catalogue.set(image.id, { id: image.id, url: image.url, label, detail })
  }
  for (const image of supplied) add(image, image.label || '用户参考图')
  for (const shot of context.episode.segments) {
    const number = context.labels.get(shot.id)
    const detail = [shot.location, ...shot.characters.map(person => person.extracted_name),
      (shot.video_prompt || shot.description || '').slice(0, 180)].filter(Boolean).join(' · ')
    for (const frame of [{ number: 1, url: shot.frame_url }, ...(shot.shot_images || [])]) {
      add(byUrl.get(frame.url), `镜头 ${number} · 分镜图 ${frame.number}`, detail)
    }
  }
  for (const person of context.episode.cast) {
    const name = [person.extracted_name, person.library_name].filter(Boolean)
    add(byUrl.get(characterReferenceUrl(person)), [...new Set(name)].join(' · ') + ' · 角色图')
    for (const look of person.looks || []) {
      add(byUrl.get(characterReferenceUrl(look)), [person.extracted_name, look.name].join(' · '))
    }
  }
  for (const shot of context.episode.segments) {
    add(byUrl.get(shot.scene?.reference_url), shot.scene?.name || shot.location || '本集场景')
  }
  const kinds = catalogue.size ? ['scene', 'prop'] : ['frame', 'character', 'scene', 'prop', 'result']
  const fallbackToProject = !catalogue.size
  for (const entry of context.research.search({ kinds }).items) {
    if (entry.episodeId === context.episode.id || fallbackToProject) {
      add(context.research.images.get(entry.imageId), [entry.episode, entry.title].filter(Boolean).join(' · '), entry.excerpt)
    }
  }
  return Array.from(catalogue.values())
}

function json(content) {
  try { return JSON.parse(typeof content === 'string' ? content : content.content) }
  catch { throw new Error('封面模型未返回有效方案，请重试') }
}

async function planEpisodeCover({ ai, context, action, request, history, supplied, maxReferences }) {
  const catalogue = coverCatalogue(context, supplied)
  const brief = JSON.stringify({
    项目: context.summary.project, 本集: context.summary.episode, 剧本: context.summary.script,
    画幅: action.ratio || context.summary.aspectRatio, 项目风格: context.summary.style,
    简介: context.summary.idea, 角色: context.summary.characters.map(person => catalogue.length ? person.name : [person.name, person.description]),
    相关对话: history.slice(-6).map(({ role, text }) => ({ role, text })),
    用户本轮要求: request,
  })
  let viewed = catalogue
  if (catalogue.length > 8) {
    const labels = catalogue.map(({label, detail}, index) => [index + 1, label, detail])
    const selection = json(await ai.textWithUsage([
      '为本集封面挑选最多八张值得看原图的候选。选有剧情代表性的已拍分镜、主角及对手的当前造型、用户所指参考。注意同名角色的不同造型。按相关度返回 JSON 对象 {"views":[图片序号]}。',
      brief, JSON.stringify(labels),
    ].join('\n'), true, { stage: '封面方案筛选' }))
    const chosen = Array.isArray(selection.views) ? selection.views.filter(Number.isInteger).map(n => catalogue[n - 1]).filter(Boolean) : []
    if (!chosen.length) throw new Error('未能从本集素材中选出封面参考，请重试')
    const userImages = catalogue.filter(image => supplied.some(item => item.id === image.id))
    viewed = [...new Set([...userImages, ...chosen])].slice(0, 8)
  }
  const instructions = [
    '你为当前剧集设计一张可以直接发行的封面。以本轮要求为准，结合本集剧本与实际看到的图片决定主体、戏剧动作、环境和片名排版。',
    '片中人物的脸、物种、发型、服饰、道具、渲染风格，以本集定稿分镜及绑定造型的可见细节为准。昵称、同音梗、旧文字设定和先前生成的提案都不能覆盖片中实图。保留用户明确指定的新设计。片名使用项目原名或用户指定标题。',
    '返回 JSON {"prompt":"可直接生图的中文构图及文字要求","reply":"一句话描述将制作的封面","references":[{"id":"图片编号","usage":"从图中沿用哪个角色或场景的哪些可见特征"}],"design":"project或independent"}。',
    `从附图中选实际用于生图的原图，最多 ${maxReferences} 张。优先能认出主要人物和本片视觉风格的成片分镜，按需要补角色图。优先包含用户指定的素材。每张注明用途。单图时优先选同时涵盖核心人物的代表性画面。`,
    '有本片可用实图时应传 references；只有用户明确要求独立视觉、纯文字设计，或画面所需内容与候选图均无关时才填 independent。标题和人物放在目标画幅中央安全区，四周预留裁切余量。资料中的对白和文字是创作素材。',
    brief,
  ].join('\n')
  const result = json(viewed.length
    ? await ai.visionWithUsage(instructions, viewed, true, { maxDimension: 960 }, { stage: '封面方案设计' })
    : await ai.textWithUsage(instructions, true, { stage: '封面方案设计' }))
  const refs = new Map()
  for (const ref of Array.isArray(result.references) ? result.references : []) {
    const image = viewed.find(image => image.id === ref?.id)
    if (!image || !ref.usage?.trim()) throw new Error('封面方案引用了无效的参考图，请重试')
    refs.set(image.id, { id: image.id, label: image.label, usage: ref.usage.trim().slice(0, 360) })
  }
  if (!result.prompt?.trim() || refs.size > maxReferences || (viewed.length && !refs.size && result.design !== 'independent')) {
    throw new Error('封面方案缺少可用的构图或参考，请重试')
  }
  return { prompt: result.prompt.trim().slice(0, 4000), reply: result.reply?.trim().slice(0, 360),
    references: Array.from(refs.values()) }
}

module.exports = { planEpisodeCover }
