const rosterGuide = [
  'characters 为角色数组。每项包含 name（剧本中的固定称呼）、aliases（剧本中的其他称呼数组）、description（具体外貌、年龄、服装和辨识细节）、role（PROTAGONIST 或 SUPPORTING）。',
  '列出每个有独立行动、特写或推动剧情的角色，包括无对白角色和共同说话的每个角色。群体背景人物不用单独建档。人物性别、身份、衣着及剧情变化按原要求保留。',
  '每个角色都填写 referenceName。创作者明确要求沿用已有设定图时填要查找的角色库名称，未单独指定库名就填原称呼。按原始名单顺序和指代逐人展开，只有指定来源项目时另填 referenceProject（准确片名）。其余角色填 null，同名也不自动沿用。',
  '沿用角色的外形由设定图提供，description 只写本次明确指定的特征、服装变化和道具。查图要求只写入结构化字段。',
].join('\n')
const projectTitleGuidance = '项目名称使用片名。大纲或剧本已有明确片名时沿用，保留片名内的引号，去掉外层书名号及版本、时长等说明。其余按故事核心冲突拟一个简洁、能辨识的片名。片名为单行，最多 48 字。'

function creativeScriptRequest({idea, currentScript, adjustment, targetSeconds, cast, nameProject, referenceVersions}) {
  return [
    `根据原始想法编写中文短剧。只返回 JSON 对象，包含 script（剧本文本）、characters${nameProject ? ' 和 title（项目片名）' : ''}。`,
    nameProject && projectTitleGuidance,
    rosterGuide,
    referenceVersions?.length && 'referenceVersions 是创作者手选的角色图版本，优先使用。对应角色必须填写 referenceVersionId，取对应 id。其余角色省略此字段。',
    `剧本需适合约 ${targetSeconds} 秒的演出。用「场次1：地点 时间」标明场次。对白单独一行，使用「角色名：台词」。`,
    '保持原想法中指定的角色、动作、叙事顺序和对白。已有剧本时按调整要求修订相关内容。',
    JSON.stringify({idea, currentScript, adjustment, cast, referenceVersions}),
  ].filter(Boolean).join('\n')
}

function parseProjectTitle(value) {
  const title = typeof value === 'string' ? value.trim() : ''
  if (!title || title.length > 48 || title.includes('\n') || title.includes('\r')) {
    throw Object.assign(new Error('文本模型未返回有效片名，请重试'), { status: 422 })
  }
  return title
}

function castExtractionRequest({idea, script, adjustment, cast, shots = []}) {
  return [
    '根据剧本与原始想法更新本集角色设定。只返回 JSON 对象，包含 characters。',
    rosterGuide,
    '按照调整要求更新相关角色，保留其他角色的已有称呼。角色出现在动作或叙述中也必须列入。',
    '同一个人换装或变身时保留一个角色。需要独立参考图的外形按出场顺序写进 looks 数组，每个造型含 name、description 和 shotNumbers。name 标明阶段和服装，延用同一造型的已有名称。description 只写该阶段可见的同一张脸、发型、校服、标识、配饰和体型。普通角色可省略 looks。',
    'shotNumbers 仅填写已提供分镜中这个角色以该造型出镜的编号。镜头内发生变身时按开场的造型填写。',
    JSON.stringify({idea, script, adjustment, cast, shots}),
  ].join('\n')
}

function parseCreativeScript(content, withScript = false, { nameProject = false, referenceVersions = [] } = {}) {
  const invalid = () => Object.assign(new Error('文本模型未返回完整的剧本或角色清单，请重试'),{status:422})
  let value
  try { value = JSON.parse(content) } catch { throw invalid() }
  const script = typeof value?.script === 'string' ? value.script.trim() : ''
  if ((withScript && (!script || script.length > 100000)) || !Array.isArray(value?.characters) || value.characters.length > 80) throw invalid()
  const names = new Set()
  const selected = new Set()
  const characters = value.characters.map(character => {
    const name = typeof character?.name === 'string' ? character.name.trim() : ''
    if (!name || name.length > 120 || names.has(name)) throw invalid()
    names.add(name)
    const referenceVersionId = character.referenceVersionId
    const referenceName = typeof character.referenceName === 'string' ? character.referenceName.trim() : ''
    const referenceProject = typeof character.referenceProject === 'string' ? character.referenceProject.trim() : ''
    if (character.referenceName != null && !referenceName || referenceName.length > 120 || referenceProject.length > 120) throw invalid()
    if (referenceVersionId != null) {
      if (selected.has(referenceVersionId) || !referenceVersions.some(version => version.id === referenceVersionId)) throw invalid()
      selected.add(referenceVersionId)
    }
    const aliases = Array.isArray(character.aliases) ? character.aliases : []
    const looks = new Map()
    const usedShots = new Set()
    for (const item of (Array.isArray(character.looks) ? character.looks : []).slice(0,12)) {
      const lookName = typeof item?.name === 'string' ? item.name.trim().slice(0,80) : ''
      const description = typeof item?.description === 'string' ? item.description.trim().slice(0,3000) : ''
      if (!lookName || !description || looks.has(lookName)) throw invalid()
      const shotNumbers = [...new Set(Array.isArray(item.shotNumbers) ? item.shotNumbers : [])].filter(number => Number.isInteger(number) && number > 0 && number <= 300)
      if (shotNumbers.some(number => usedShots.has(number))) throw invalid()
      shotNumbers.forEach(number => usedShots.add(number))
      looks.set(lookName,{name:lookName,description,shotNumbers})
    }
    return {
      name,
      aliases:[...new Set(aliases.filter(alias => typeof alias === 'string').map(alias => alias.trim()).filter(alias => alias && alias !== name && alias.length <= 120))].slice(0,20),
      description:typeof character.description === 'string' ? character.description.trim().slice(0,3000) : '',
      role:['PROTAGONIST','SUPPORTING'].includes(character.role) ? character.role : 'SUPPORTING',
      looks:[...looks.values()],
      ...(referenceName && !referenceVersionId ? { referenceName, referenceProject } : {}),
      ...(referenceVersionId != null ? { referenceVersionId } : {}),
    }
  })
  return {script, characters, ...(nameProject ? { title: parseProjectTitle(value.title) } : {})}
}

module.exports = { creativeScriptRequest, castExtractionRequest, parseCreativeScript, projectTitleGuidance, parseProjectTitle }
