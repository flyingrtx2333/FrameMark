const quoteParts = /(「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*")/u
const withoutQuotes = source => source.split(quoteParts).filter((_, index) => index % 2 === 0).join(' ')
const namesFor = character => [character.extracted_name,...(character.aliases || [])].filter(Boolean)
function characterNameIndex(cast) {
  const byName = new Map(cast.flatMap(character => namesFor(character).map(name => [name, character])))
  for (const character of cast) if (character.extracted_name) byName.set(character.extracted_name, character)
  return byName
}
const shotAppearanceGuidance = '角色有本镜可用的设定图时，用角色名或素材引用指代，外貌、发型、常服、校徽和配饰沿用图中设定，省略这些固定特征的重复描写。写清站位、视线、表情、动作和本镜用到的道具。保留剧情或用户明确要求的换装、状态变化及必须入画的字样或细节。没有可用设定图的角色保留必要的外观描述。'
const conciseShotGuidance = [
  '视频提示词只写精简的剧情画面与必要声音：按发生顺序用简短自然句直接写人物动作、神态、关键道具/画面文字、原台词和同期声。',
  shotAppearanceGuidance,
  '不要冗余：默认不写运镜描述（如“推近/拉远/环绕/固定机位”）和空泛的场景环境铺陈，除非剧情本身需要切镜或特写；同一段内有明显切镜时可用 [镜头1]、[镜头2] 标记。',
  '每个动作和结果只写一次，省略不影响剧情的修辞、重复设定与解释。原台词照录，写清说话人；没有对白或特殊音效时不要硬凑音频说明。',
].join('\n')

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
  if (/(?:无对白|无台词|没有对白|\bno (?:dialogue|speech)\b)/i.test(source)) return []
  const speakers = new Set([...cast.flatMap(namesFor),'旁白','画外音','内心独白','对白'])
  return source.split('\n').flatMap(line => {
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

module.exports = { shotPromptDialogue, readStoredShotDialogue, shotPromptMentionedCharacterIds, shotPromptCharacterIds, applyShotAliases, namesFor, characterNameIndex, shotAppearanceGuidance, conciseShotGuidance }
