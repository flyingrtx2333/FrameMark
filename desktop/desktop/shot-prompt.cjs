const quoteParts = /(「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*")/u
const withoutQuotes = source => source.split(quoteParts).filter((_, index) => index % 2 === 0).join(' ')
const namesFor = character => [character.extracted_name,...(character.aliases || [])].filter(Boolean)
const shotAppearanceGuidance = '角色有本镜可用的设定图时，用角色名或素材引用指代，外貌、发型、常服、校徽和配饰沿用图中设定，省略这些固定特征的重复描写。写清站位、视线、表情、动作和本镜用到的道具。保留剧情或用户明确要求的换装、状态变化及必须入画的字样或细节。没有可用设定图的角色保留必要的外观描述。'
const shotActionGuidance = '一句写清一个可拍信息。只留下入画主体、动作、摄影机路径、声音与原台词，合并重复的构图、反应和收尾，省略参考素材的使用说明、画外人物解释和重复的静态设定。运镜写从什么景别出发、摄影机往哪走、最后看见什么。画面里已有后排人群时，给他们一个与当前事件相关、看得见的动作。明确要求固定机位、静止或空镜时按原设定。'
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

function shotPromptCharacterIds(source, segment, cast, excluded = []) {
  const byName = new Map(cast.flatMap(character=>namesFor(character).map(name=>[name,character.id])))
  const visible = withoutQuotes(source.replace(/^\s*(?:对白|旁白|画外音|声音|音效)\s*[：:].*$/gmu,''))
  const names = byName.size ? Array.from(visible.matchAll(namesPattern([...byName.keys()])), match=>byName.get(match[0])) : []
  const manual = segment.manual_character_ids || []
  const existing = names.length || /(?:^|[：:\n])\s*(?:无人空镜|场景空镜|空镜)/u.test(visible)
    ? names
    : (segment.character_ids || [])
  return [...new Set([...existing,...manual])].filter(id=>manual.includes(id) || !excluded.includes(id))
}

function applyShotAliases(source, aliases) {
  if (!aliases.size) return source
  const pattern = new RegExp(`@?(?:${namesPattern([...aliases.keys()]).source})`,'gu')
  return source.split(quoteParts).map((part,index)=>index % 2 ? part : part.replace(pattern,name=>aliases.get(name.replace(/^@/,'')))).join('')
}

module.exports = { shotPromptDialogue, shotPromptCharacterIds, applyShotAliases, namesFor, shotAppearanceGuidance, shotActionGuidance }
