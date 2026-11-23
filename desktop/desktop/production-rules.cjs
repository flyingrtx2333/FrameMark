const { requireText } = require('./domain.cjs')

const libraryId = 'desktop-production-rules'
const stages = ['storyboard', 'video']
const defaultRules = [
  {
    id: 'dialogue-performance', title: '对白情绪与重音', match: 'dialogue',
    instruction: '按角色的处境和对方上一句设计语气，写清情绪触发、视线、停顿、音调和重音。意外时可先停手抬眼，再扬调反问。态度转硬时压低声音，把重音落在关键字。用自然口语说出完整台词，保持原话和说话人。',
  },
  {
    id: 'dialogue-rhythm', title: '接话与反应节奏', match: 'dialogue',
    instruction: '开口利落，咬字清楚，接话紧凑。把停顿留给能读懂的表情变化、等待回答或动作转折。对话用视线和动作接上，重要反应可在同轴近景里看清。',
  },
  {
    id: 'continuity', title: '人物、空间与道具连贯', match: 'all',
    instruction: '沿用已建立的人物造型、场景方位和道具尺寸。写清道具在谁手里、怎么拿，交接时先抓稳再松手，画面中始终是同一个道具。沿相邻镜头的视线和出入方向衔接，保留本镜需要发生的动作。',
  },
  {
    id: 'running', title: '跑动与跟拍', match: 'keywords',
    keywords: ['跑步','奔跑','快跑','跑出','跑走','跑远','跑路','冲出','逃跑','逃走','跟跑','冲刺','追逐','sprint','running','chase'],
    instruction: '写清跑动方向、机位和真实位移。用门框、立柱与橱窗的连续掠过表现速度。拍喊话时让镜头从前方跟退，看清正脸和口型。需要拍离开的背影时，另切一个机位，让人物沿走廊跑远。',
  },
  {
    id: 'on-screen-text', title: '价签与画面文字', match: 'keywords',
    keywords: ['价签','价码','标价','价格牌','价牌','画面文字','¥','price tag','price card'],
    instruction: '按本镜指定的文字、货币符号和金额布置价签或字牌。给文字留出完整可读的位置，方便逐帧核对与后期校正。',
  },
  {
    id: 'music-timing', title: '配乐入点与对白避让', stages: ['storyboard'], match: 'keywords',
    keywords: ['配乐','背景音乐','bgm','入乐','起乐','soundtrack'],
    instruction: '写明配乐的入点和退出时机。要求开场有音乐时，从第一帧起乐。根据全场节奏延续乐句，在关键对白和反应处压低音乐或短暂停住。',
  },
  {
    id: 'reviewable-actions', title: '分镜动作要看得见', stages: ['storyboard'], match: 'all',
    instruction: '写出能在成片里核对的起点、动作和落点。重要反应交代触发、视线和表情，重要道具标出手的位置与交接状态，转场交代谁往哪个方向走。',
  },
].map(rule => ({ enabled: true, stages, keywords: [], ...rule }))

function readProductionRules(store) {
  return store.get(libraryId) || { revision: 0, rules: defaultRules }
}

function normalizeProductionRules(rules) {
  const invalid = message => Object.assign(new Error(message), { status: 422 })
  if (!Array.isArray(rules) || rules.length > 100) throw invalid('规则库最多保存 100 条规则')
  const ids = new Set()
  return rules.map(rule => {
    const id = requireText(rule?.id, '规则编号', 100)
    if (ids.has(id)) throw invalid('规则编号重复')
    ids.add(id)
    const selected = rule.stages
    if (!Array.isArray(selected) || !selected.length || selected.length > stages.length || selected.some(stage => !stages.includes(stage))) {
      throw invalid('请选择分镜或视频生成')
    }
    if (!['all','dialogue','keywords'].includes(rule.match)) throw invalid('请选择适用镜头')
    if (!Array.isArray(rule.keywords) || rule.keywords.length > 24) throw invalid('每条规则最多使用 24 个关键词')
    const keywords = [...new Set(rule.keywords.map(term => requireText(term, '关键词', 40)))]
    if (rule.match === 'keywords' && !keywords.length) throw invalid('请填写至少一个关键词')
    return { id, title: requireText(rule.title, '规则名称', 80), instruction: requireText(rule.instruction, '规则内容', 600),
      stages: [...new Set(selected)], enabled: rule.enabled === true, match: rule.match, keywords }
  })
}

function applicableRules(rules, stage, prompt, segment) {
  const text = [prompt, segment?.description, segment?.dialogue].filter(Boolean).join('\n').toLowerCase()
  const hasDialogue = (typeof segment?.dialogue === 'string' && Boolean(segment.dialogue.trim())) ||
    /<d>|(?:对白|台词|旁白|独白|画外音)\s*[:：]|(?:说|问|喊|答|嘀咕|开口)(?:道)?\s*[:：]?\s*[「“『"]|\b(?:says|asks|replies|shouts)\s*[:,]?\s*["“]/iu.test(text)
  return rules.filter(rule => rule.enabled && rule.stages.includes(stage) &&
    (rule.match === 'all' || (rule.match === 'dialogue' && hasDialogue) ||
      (rule.match === 'keywords' && rule.keywords.some(term => text.includes(term.toLowerCase())))))
}

function appendProductionRules(prompt, rules) {
  if (!rules.length) return prompt
  const instructions = rules.map(rule => `- ${rule.title}：${rule.instruction}`).join('\n')
  return `${prompt}\n\n制作规则（按本镜的剧情、原台词和具体动作应用）\n${instructions}`
}

module.exports = { libraryId, readProductionRules, normalizeProductionRules, applicableRules, appendProductionRules }
