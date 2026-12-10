const quoteParts = /(「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*")/u
const withoutQuotes = source => source.split(quoteParts).filter((_, index) => index % 2 === 0).join(' ')
const namesFor = character => [character.extracted_name,...(character.aliases || [])].filter(Boolean)
function characterNameIndex(cast) {
  const byName = new Map(cast.flatMap(character => namesFor(character).map(name => [name, character])))
  for (const character of cast) if (character.extracted_name) byName.set(character.extracted_name, character)
  return byName
}
const shotAppearanceGuidance = '角色用名字或已绑定的素材指代，造型由角色设定负责。分镜和视频提示词一律省略常服、发色、五官、体型和配饰的静态清单，即使剧本开头列了全员外观也不抄入分镜。只写与本镜表演直接相关的变化和道具互动，例如风扇减速、热风吹动头发、抬手推眼镜或剧情要求的换装。'
const storyboardFieldsGuidance = '逐镜使用 framing（景别/运镜）、action（画面与动作）、dialogue（台词数组，格式为角色名（指定配音）：原台词）、effects（配乐、同期声及非文字特效）、screenText（花字、字卡、字幕等屏幕文字及出现时机）。照录原稿逐镜信息，不从全局角色设定补写服装或外貌。明确指定的配乐、声音、特效和屏幕文字必须写在对应镜头。没有要求的字段留空，勿自行添加“无 BGM”“无字幕”或淹没原声的通用约束。'
const conciseShotGuidance = [
  '视频提示词只写精简的剧情画面与必要声音：按发生顺序用简短自然句直接写人物动作、神态、关键道具/画面文字、原台词和同期声。',
  shotAppearanceGuidance,
  '按原稿保留明确指定的景别、运镜、音效、配乐、字幕、花字和字卡，其余镜头只补必要动作。音效、配乐或字幕没有要求时留空。',
  '每个动作和结果只写一次，省略不影响剧情的修辞、重复设定与解释。原台词照录，写清说话人；没有对白或特殊音效时不要硬凑音频说明。',
].join('\n')

function formatStoryboardPrompt({framing, action, dialogue, effects, screenText}) {
  const spoken = Array.isArray(dialogue) ? dialogue.filter(line => typeof line === 'string').map(line => {
    const separator = line.indexOf('：')
    if (separator < 0) return line
    const speech = line.slice(separator + 1).trim()
    return speech && !['「','『','“','"'].includes(speech[0])
      ? `${line.slice(0, separator + 1)}「${speech}」` : line
  }).join('\n') : dialogue
  const entries = [
    ['景别/运镜', framing], ['画面与动作', action],
    ['台词/旁白', spoken],
    ['音效/特效', effects], ['字幕', screenText],
  ]
  return entries.filter(([, value]) => typeof value === 'string' && value.trim())
    .map(([label, value]) => `${label}：${value.trim()}`).join('\n')
}

function readStoredShotDialogue(value) {
  return (value || '').split('\n').flatMap(text => {
    const field = text.indexOf('：')
    if (field < 1) return []
    const speaker = text.slice(0, field).trim()
    const line = text.slice(field + 1).trim()
    return speaker && line ? [{ speaker, line }] : []
  })
}
const namesPattern = names => new RegExp([...new Set(names)].sort((a,b)=>b.length-a.length)
  .map(name=>name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'gu')

function shotPromptDialogue(source, cast) {
  const lines = source.split('\n')
  const opening = lines.findIndex(line => line.startsWith('台词/旁白：'))
  if (opening >= 0) {
    const end = lines.findIndex((line, index) => index > opening && (line.startsWith('音效/特效：') || line.startsWith('字幕：')))
    const spoken = lines.slice(opening, end < 0 ? undefined : end)
    spoken[0] = spoken[0].slice('台词/旁白：'.length)
    return readStoredShotDialogue(spoken.join('\n')).map(({speaker, line}) => ({
      speaker: speaker.split('（', 1)[0].trim(), line: line.replace(/^[「『“"]|[」』”"]$/gu,''),
    })).filter(item => item.speaker && item.line)
  }
  if (/(?:无对白|无台词|没有对白|\bno (?:dialogue|speech)\b)/i.test(source)) return []
  const speakers = new Set([...cast.flatMap(namesFor),'旁白','画外音','内心独白','对白'])
  return lines.flatMap(line => {
    const text = line.trim().replace(/^对白\s*[：:]\s*(?=[^：:]{1,32}[：:])/u,'')
    const match = text.match(/^@?([^：:]{1,32})[：:]\s*(.+)$/u)
    if (match) {
      const speaker = match[1].trim().replace(/[（(][^）)]*[）)]$/u,'').trim()
      if (speakers.has(speaker) || speaker.split(/[、，,]/).every(name=>speakers.has(name.trim()))) {
        return [{speaker,line:match[2].trim().replace(/^[「『“"]|[」』”"]$/gu,'')}]
      }
    }
    const names = [...speakers].sort((a,b)=>b.length-a.length)
    const spoken = text.match(/(说|问|答|喊|低语|嘀咕|吼)(?:道)?\s*[：:]?\s*[「『“"]([^」』”"]+)[」』”"]/u)
    const speaker = spoken && names.find(name=>withoutQuotes(text.slice(0,spoken.index)).includes(name))
    return speaker ? [{speaker,line:spoken[2].trim()}] : []
  }).filter(item=>item.line)
}

function shotPromptMentionedCharacterIds(source, cast) {
  const byName = characterNameIndex(cast)
  if (!byName.size || typeof source !== 'string' || !source.trim()) return []
  const visible = withoutQuotes(source.replace(/^\s*(?:对白|旁白|画外音|声音|音效)\s*[：:].*$/gmu,''))
  return [...new Set(Array.from(visible.matchAll(namesPattern([...byName.keys()])), match=>byName.get(match[0]).id))]
}

function shotPromptCharacterIds(source, segment, cast, excluded = []) {
  const names = shotPromptMentionedCharacterIds(source, cast)
  const visible = withoutQuotes(String(source || '').replace(/^\s*(?:对白|旁白|画外音|声音|音效)\s*[：:].*$/gmu,''))
  const manual = segment.manual_character_ids || []
  const existing = names.length || /(?:^|[：:\n])\s*(?:无人空镜|场景空镜|空镜)/u.test(visible)
    ? names
    : (segment.character_ids || [])
  return [...new Set([...existing,...manual])].filter(id=>manual.includes(id) || !excluded.includes(id))
}

function applyShotAliases(source, aliases, explicitOnly = false) {
  if (!aliases.size) return source
  const pattern = new RegExp(`${explicitOnly ? '@' : '@?'}(?:${namesPattern([...aliases.keys()]).source})`,'gu')
  return source.split(quoteParts).map((part,index)=>index % 2 ? part : part.replace(pattern,name=>aliases.get(name.replace(/^@/,'')))).join('')
}

module.exports = { shotPromptDialogue, readStoredShotDialogue, shotPromptMentionedCharacterIds, shotPromptCharacterIds, applyShotAliases, namesFor, characterNameIndex, shotAppearanceGuidance, conciseShotGuidance, storyboardFieldsGuidance, formatStoryboardPrompt }
