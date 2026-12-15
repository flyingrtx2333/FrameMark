const quoteParts = /(「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*")/u
const withoutQuotes = source => source.split(quoteParts).filter((_, index) => index % 2 === 0).join(' ')
const quotedShotText = source => source.split(quoteParts).filter((_, index) => index % 2).map(part => part.slice(1,-1))
function removeShotReferenceIds(source, isReferenceId) {
  if (typeof source !== 'string' || !source.includes('-') || !(source.includes('（') || source.includes('('))) return source
  function cleanProse(part) {
    for (const [open, close] of [['（','）'], ['(',')']]) {
      const chunks = part.split(open)
      for (let i = 1; i < chunks.length; i++) {
        const end = chunks[i].indexOf(close)
        const id = end < 0 ? '' : chunks[i].slice(0,end).trim()
        if (id.length === 36 && isReferenceId(id.toLowerCase())) {
          chunks[i] = chunks[i].slice(end + 1)
          if (chunks[i - 1].endsWith(' ') && chunks[i].startsWith(' ')) chunks[i] = chunks[i].slice(1)
        } else {
          chunks[i] = open + chunks[i]
        }
      }
      part = chunks.join('')
    }
    return part
  }
  return source.split('</d>').map(section => {
    const speech = section.indexOf('<d>')
    const prose = speech < 0 ? section : section.slice(0, speech)
    const cleaned = prose.split(quoteParts).map((part, i) => i % 2 ? part : cleanProse(part)).join('')
    return speech < 0 ? cleaned : cleaned + section.slice(speech)
  }).join('</d>')
}
const namesFor = character => [character.extracted_name,...(character.aliases || [])].filter(Boolean)
function characterNameIndex(cast) {
  const byName = new Map()
  const owners = new Map()
  for (const character of cast) {
    // An original cast_name survives a rename. It can conflict with an alias
    // but should not become a new alias on its own.
    for (const name of [character.cast_name, ...(character.aliases || [])]) {
      if (!name) continue
      if (!owners.has(name)) owners.set(name, character)
      else if (owners.get(name) !== character) owners.set(name, null)
    }
  }
  for (const [name, owner] of owners) {
    if (owner?.aliases?.includes(name)) byName.set(name, owner)
  }
  for (const character of cast) if (character.extracted_name) byName.set(character.extracted_name, character)
  return byName
}
const shotAppearanceGuidance = '出镜人物用项目名或绑定标记。沿用定装的角色让绑定图提供原服，正文只写剧情用到的动作和道具，不把图里其他服装配件写成新设定。群戏需要辨认人物时，可用一个脸部或发型特征定位。若剧本明确换装，再写新衣覆盖或替换了哪层原服、现场的材质与轮廓。'
const storyboardFieldsGuidance = '逐镜使用 framing（景别/运镜）、action（画面与动作）、dialogue（台词数组，格式为角色名（指定配音）：原台词）、effects（配乐、同期声及非文字特效）、screenText（花字、字卡、字幕等屏幕文字及出现时机）。照录原稿逐镜信息，不从全局角色设定补写服装或外貌。明确指定的配乐、声音、特效和屏幕文字必须写在对应镜头。没有要求的字段留空，勿自行添加“无 BGM”“无字幕”或淹没原声的通用约束。'
const conciseShotGuidance = [
  '视频提示词只写精简的剧情画面与必要声音：按发生顺序用简短自然句直接写人物动作、神态、关键道具/画面文字、原台词和同期声。',
  shotAppearanceGuidance,
  '分镜正文里的素材引用写成 @角色名、@分镜图 或 @分镜图2 等已有标记。素材库编号只填到工具的对应字段，角色名后只写画面动作。对白和画内指定文字照录。',
  '只把素材表中可用的准确名称写成 @引用。给同阵营的不同发言者各用一个稳定身份，以服饰明暗、位置和视线明确说话人与受话人。背景群演写可见特征。换景别后重新指明谁面向谁，画外听者不参与对口型。按台词所需时间安排同步动作。',
  '真人实拍按参考中的真实面孔重建。用侧光下细碎发丝、肤色起伏、布料随动作受力等可见细节表现质地。连续运镜写出前景遮挡与背景视差，时长紧时把准备动作放在切点或遮挡中，拍清接触和结果。',
  '从观众上一刻正在看的人或物起拍。选择本镜真正改变局势的一下，写出观众如何发现它，以及它对人物造成的可见后果。用目光、声音、动作或遮挡带出新的信息，落幅给下一镜留下具体人物、视线或动势。日常一问一答、静候等节拍可守住一个构图；指定连续镜头时可让前后景或演员走位完成揭示。',
  '群戏先选叙事视点，再按动作分配前、中、后景与朝向。可以贴着一个人看，让其余人暂时在画外；观众需要弄清合围、散开或共同目标时，再用能读出距离与出路的构图。惊变要留出揭晓时机，关键反应要看得见。按给定时长取舍过程，优先留下引发变化的一下和它造成的结果。左右关系和视线在换机位后应接得上。',
  '群体关系要能从距离和动作变化看出来。谁先发现变化，谁挡住或让出了位置，谁最后才反应，按剧情取舍。短镜只给改变局面的人单独动作。除非剧情需要列队，按人物各自离事件的远近和反应先后安排站位。',
  '两人轮流说话时，让当前说话人在自己的画面里整句说完、收口，再把近景交给接话人；接话人的叹气和开口放在交接之后。同框可用视线或焦点交接，时间紧时让动作伴随各自的台词。原稿明确安排画外音、声音跨切或打断时保留该安排：点名声音来源，用目光或手势表现听者反应，只让当下的发声者对口型。动作段用“说完收口”等可见动作标切点，原话只写在对应人物的对白行。',
  '每个节拍只留一个视觉中心。要从眼神交到动作，写视线落点、动作何时占满画面、原主体如何退到暗部、虚焦或画外。按原稿选择连续移焦或顺动作切入局部。低分辨率和短镜优先让关键反应或接触点占足画幅。保留情节需要的全景与同框关系。',
  '以现场可见光源决定亮面、暗面与轮廓，让同一处光影变化落到环境、脸和衣料上。选一种能看清的现场作用，交代它怎样改变发丝、衣料、皮肤或道具，动作停下后仍有什么在动。定装仅定身份与造型，神态、受力和受光按此刻处境重建。服从作品画风，省去画质标签。',
  '动作戏跟住同一接触点。先拍发力处，再让衣料或道具受力，身体随后移动，留出运动方向上的空间和判断位移的环境参照。换景别时接住同一侧肢体、握点和动作进度。短镜优先把这一下拍清。',
  '人物变身时沿同一条运动轨迹拍一个主体。给出旧形态最后可见的细节、消失的瞬间和新形态最先出现的局部。若借遮挡切镜，旧形态在遮挡前收尽，新形态从遮挡后接出。',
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

/** @param {string} value @returns {Array<{speaker: string, line: string}>} */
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

/** @returns {Array<{speaker: string, line: string}>} */
function shotPromptDialogue(source, cast, additionalSpeakers = []) {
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
  const speakers = new Set([...cast.flatMap(namesFor),...additionalSpeakers,'旁白','画外音','内心独白','对白'])
  return lines.flatMap(line => {
    const text = line.trim().replace(/^对白\s*[：:]\s*(?=[^：:]{1,32}[：:])/u,'')
    const body = text.startsWith('@') ? text.slice(1).trimStart() : text
    const speaker = body.split('：', 1)[0].split(':', 1)[0].split('（', 1)[0].split('(', 1)[0].trim()
    // A standard 角色（表演）：「原话」 line may predate the cast record.
    const cue = body.slice(speaker.length).trimStart()
    const namedCue = speaker && (cue.startsWith('（') || cue.startsWith('(')) && quotedShotText(cue).length === 1
    if (namedCue || speakers.has(speaker) || speaker.split(/[、，,]/).every(name => speakers.has(name.trim()))) {
      let rest = body.slice(speaker.length).trimStart()
      if (rest.startsWith('（') || rest.startsWith('(')) {
        const end = rest.indexOf(rest[0] === '（' ? '）' : ')')
        if (end >= 0) rest = rest.slice(end + 1).trimStart()
      }
      if ((rest[0] === '：' || rest[0] === ':') && rest.slice(1).trim()) {
        return [{speaker,line:rest.slice(1).trim().replace(/^[「『“"]|[」』”"]$/gu,'')}]
      }
    }
    const names = [...speakers].sort((a,b)=>b.length-a.length)
    const spoken = text.match(/(说|问|答|喊|低语|嘀咕|吼)(?:道)?\s*[：:]?\s*[「『“"]([^」』”"]+)[」』”"]/u)
    const speakingCharacter = spoken && names.find(name=>withoutQuotes(text.slice(0,spoken.index)).includes(name))
    return speakingCharacter ? [{speaker:speakingCharacter,line:spoken[2].trim()}] : []
  }).filter(item=>item.line)
}

function shotPromptMentions(source, cast) {
  const byName = characterNameIndex(cast)
  if (!byName.size || typeof source !== 'string' || !source.trim()) return []
  const visible = withoutQuotes(source.replace(/^\s*(?:对白|旁白|画外音|声音|音效)\s*[：:].*$/gmu,''))
  return Array.from(visible.matchAll(namesPattern([...byName.keys()])), match => ({
    character: byName.get(match[0]), explicit: visible[match.index - 1] === '@',
  }))
}

function shotPromptMentionedCharacterIds(source, cast) {
  return [...new Set(shotPromptMentions(source, cast).map(({ character }) => character.id))]
}

function applyPromptCast(current, patch, cast, excluded) {
  const mentions = shotPromptMentions(patch.video_prompt, cast)
  const ids = new Set(mentions.map(({ character }) => character.id))
  patch.manual_character_ids ??= (current.manual_character_ids || []).filter(id => ids.has(id))
  patch.character_ids ??= [...ids].filter(id => !excluded.includes(id))

  // Pasted and typed @mentions bypass the editor's reference picker.
  // Keep explicit input choices when a settings edit also strips a storyboard image token.
  const previous = patch.video_settings_json && shotPromptMentions(current.video_prompt, cast)
  const settings = patch.video_settings_json ?? current.video_settings_json ?? current.video_settings ?? {}
  if ((settings.continuity_mode ?? settings.continuityMode) === 'STRICT_FIRST_FRAME') return
  if (mentions.some(({ explicit, character }) => explicit && character.role_type !== 'EXTRA'
      && patch.character_ids.includes(character.id) && !excluded.includes(character.id)
      && !previous?.some(item => item.explicit && item.character.id === character.id))) {
    patch.video_settings_json = { ...settings, useCharacterReferences: true, use_character_references: true }
  }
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

module.exports = { removeShotReferenceIds, withoutQuotes, quotedShotText, shotPromptDialogue, readStoredShotDialogue, shotPromptMentionedCharacterIds, shotPromptCharacterIds, applyPromptCast, applyShotAliases, namesFor, characterNameIndex, shotAppearanceGuidance, conciseShotGuidance, storyboardFieldsGuidance, formatStoryboardPrompt }
