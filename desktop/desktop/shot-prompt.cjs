const quoteParts = /(「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*")/u
const withoutQuotes = source => source.split(quoteParts).filter((_, index) => index % 2 === 0).join(' ')
const namesFor = character => [character.extracted_name,...(character.aliases || [])].filter(Boolean)
function characterNameIndex(cast) {
  const byName = new Map(cast.flatMap(character => namesFor(character).map(name => [name, character])))
  for (const character of cast) if (character.extracted_name) byName.set(character.extracted_name, character)
  return byName
}
const shotAppearanceGuidance = '角色有本镜可用的设定图时，用角色名或素材引用指代，外貌、发型、常服、校徽和配饰沿用图中设定，省略这些固定特征的重复描写。写清站位、视线、表情、动作和本镜用到的道具。保留剧情或用户明确要求的换装、状态变化及必须入画的字样或细节。没有可用设定图的角色保留必要的外观描述。'
const shotActionGuidance = '一句写清一个可拍信息。只留下入画主体、动作、摄影机路径、声音与原台词，合并重复的构图、反应和收尾，省略参考素材的使用说明、画外人物解释和重复的静态设定。运镜写从什么景别出发、摄影机往哪走、最后看见什么。画面里已有后排人群时，给他们一个与当前事件相关、看得见的动作。明确要求固定机位、静止或空镜时按原设定。'
const conciseShotGuidance = [
  '镜头提示词用最短的自然句按顺序写清谁做了什么、发生了什么变化。每个动作和结果只写一次。保留原台词、说话人、剧情转折和用户指定的镜头要求。用户要求原样保留的文字照录。',
  '站位、反应、道具、机位、运镜和声音仅在影响剧情或用户明确要求时写。省略装饰性灯光和环境、已选画风、有参考图的固定造型、重复状态、素材使用说明、推断和防御性旁注。',
  '原台词照录，语气、重音和停顿只保留剧本或用户指定的内容。改写旧稿时删掉“保留路人的反应”这类未说明具体动作的要求，不改写成“路人有反应”。默认省略可删而不改变剧情和指定镜头的细节，不按固定栏目凑满一镜。',
].join('')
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
  const byName = characterNameIndex(cast)
  const visible = withoutQuotes(source.replace(/^\s*(?:对白|旁白|画外音|声音|音效)\s*[：:].*$/gmu,''))
  const names = byName.size ? Array.from(visible.matchAll(namesPattern([...byName.keys()])), match=>byName.get(match[0]).id) : []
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

module.exports = { shotPromptDialogue, shotPromptCharacterIds, applyShotAliases, namesFor, characterNameIndex, shotAppearanceGuidance, shotActionGuidance, conciseShotGuidance }
