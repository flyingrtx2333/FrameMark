// MiniMax-AI/MiniMax-H3, skills/h3-prompt-writing/references/{base,ref}-en.txt
const audioFields = ['overall_soundscape', 'non_diegetic_music']
const referenceFields = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', ...audioFields]
const textFields = ['integrated_multimodal_description', ...audioFields]
const headings = new RegExp('^(' + [...referenceFields, textFields[0]].join('|') + '):[ \\t]*', 'gm')

function validateReferenceTokens(prompt, imageCount, hasVideo) {
  for (const match of prompt.matchAll(/<(Picture|Video) (\d+)>/g)) {
    const count = match[1] === 'Picture' ? imageCount : Number(hasVideo)
    if (+match[2] < 1 || +match[2] > count) {
      throw Object.assign(new Error('引用的素材不存在：' + match[0]), {status: 422})
    }
  }
}

function validateH3Prompt(prompt, imageCount, hasVideo) {
  const fields = imageCount || hasVideo ? referenceFields : textFields
  const reject = message => { throw Object.assign(new Error(message), {status: 422}) }
  const matches = [...prompt.matchAll(headings)]
  if (matches[0]?.index !== 0 || matches.length !== fields.length || fields.some((f,i) => matches[i][1] !== f)) {
    reject('H3 提示词请按顺序填写英文段落，每个字段后加冒号：' + fields.join('、'))
  }
  const sections = {}
  for (const [i, match] of matches.entries()) {
    const value = prompt.slice(match.index + match[0].length, matches[i+1]?.index).trim()
    const narration = value.replace(/<d>\[[^\]\n]+\]\s*[^<>]+<\/d>/g, '')
    if (/<\/?d>/.test(narration) || (narration !== value && !['detailed_description', 'integrated_multimodal_description'].includes(match[1]))) {
      reject('原文对白请在镜头描述内写为 <d>[语言] 台词</d>')
    }
    const prose = narration.replace(/“[^”]*”|"[^"]*"/g, '')
    if (!/[a-z]/i.test(prose) || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(prose)) reject(match[1] + ' 请用英文填写，原文对白使用 <d> 标签，画面文字加引号')
    sections[match[1]] = value
  }
  if (!(sections.detailed_description || sections.integrated_multimodal_description).includes('[Shot 1]')) reject('请在镜头描述中标明 [Shot 1]')
  for (const [type, count] of [['Picture',imageCount], ['Video',Number(hasVideo)]]) {
    for (let i=1; i<=count; i++) {
      if (!sections.subject_definitions?.includes('<' + type + ' ' + i + '>')) reject('请在 subject_definitions 中说明 <' + type + ' ' + i + '> 的用途')
    }
  }
  validateReferenceTokens(prompt, imageCount, hasVideo)
  return prompt
}

function validateH3Input(prompt, imageCount, hasVideo, useOriginalPrompt) {
  if (!useOriginalPrompt || prompt.search(headings) >= 0) return validateH3Prompt(prompt, imageCount, hasVideo)
  validateReferenceTokens(prompt, imageCount, hasVideo)
  return prompt
}

function comicH3Prompt(action, imageCount) {
  const defs = ['<Picture 1> is the composition and drawing style for [Shot 1].']
  const keep = ['<Picture 1> (appears in [Shot 1]): partially_preserved - keep the framing, linework and palette while the figures move.']
  for (let i=2; i<=imageCount; i++) {
    defs.push(`<Subject ${i-1}> is the character depicted in <Picture ${i}>.`)
    keep.push(`<Subject ${i-1}> (appears in [Shot 1]): fully_preserved - retain the depicted features and clothing.`)
  }
  return ['subject_definitions: '+defs.join('\n'), 'summary: [reference generation] Animate the action in the comic panel.',
    'retention_analysis: '+keep.join('\n'), 'detailed_description: [Shot 1] '+action,
    'overall_soundscape: Quiet location ambience with physical sounds timed to visible contact.', 'non_diegetic_music: N/A'].join('\n\n')
}

const referenceUses = {
  identity: ['character appearance and outfit', 'keep identity and wardrobe while the character moves'],
  composition: ['framing, actor placement and lighting', 'keep the opening composition and allow the action to progress'],
  location: ['scene geography and lighting', 'keep the scene layout'],
  motion: ['movement and timing', 'reuse the motion without copying the source appearance'],
  reference: ['the visual details requested in the shot', 'keep only the details specified by the shot'],
}

function h3RewriteRequest({source, cast, dialogue, silent, references, style, durationSeconds, aspectRatio, rules, lockedCamera}) {
  const fields = references.length ? ['summary','detailed_description',...audioFields] : textFields
  const example = Object.fromEntries(fields.map(field => [field, 'English content']))
  return [
    'Translate the source shot into a MiniMax H3 audiovisual prompt. Return only one JSON object with exactly these string fields:',
    JSON.stringify(example),
    'Write English prose, using the supplied subject aliases. Put visible lettering in double quotes.',
    references.length ? 'Use summary for the visual style and detailed_description for camera and action.' : '',
    'Translate every visual action in order from the first visible event to the last. Preserve the framing, staging, cast, screen direction and timing. Keep visible actions in the action field even if they also make a sound.',
    lockedCamera ? 'The camera is locked throughout. Keep movement inside the fixed frame.' : '',
    'Use overall_soundscape for the specified ambience and physical sounds, and non_diegetic_music for a requested score or N/A.',
    dialogue.length ? 'At each line’s planned moment, put its token in the action field like <d>[Mandarin] [Dialogue 1]</d>. Use the appropriate language and keep the assigned speaker and line order.' : 'There are no spoken lines. Keep mouths closed and omit speaker IDs, dialogue tags and vocal sounds.',
    'Use the supplied reference roles. Production notes guide the writing without adding events.',
    JSON.stringify({
      source, cast, dialogue:dialogue.map((item,index) => ({...item,token:`[Dialogue ${index+1}]`})),
      silent, lockedCamera, style, durationSeconds, aspectRatio, rules,
      references: references.map(({label,subject,role}) => ({label,subject,purpose:referenceUses[role][0]})),
    }),
    'Include each visible event from the source in the same order. Return only JSON.',
  ].filter(Boolean).join('\n')
}

function h3RewriteResult(content, {references, dialogue, silent}) {
  const imageCount = references.filter(item => item.kind === 'image').length
  const hasVideo = references.some(item => item.kind === 'video')
  const fields = imageCount || hasVideo ? referenceFields : textFields
  const malformed = () => Object.assign(new Error('文本模型未返回完整的 H3 提示词'), {status: 422})
  let output
  try { output = JSON.parse(content) } catch { throw malformed() }
  if (output && references.length) {
    output.subject_definitions = references.map(({label,subject,role}) => {
      const [purpose] = referenceUses[role]
      return subject ? `${subject} is the person shown in ${label}. Use the image for ${purpose}.` : `${label} supplies ${purpose}.`
    }).join('\n')
    output.retention_analysis = references.map(({label,role}) =>
      `${label} (appears in [Shot 1]): partially_preserved - ${referenceUses[role][1]}.`).join('\n')
  }
  if (!output || fields.some(field => typeof output[field] !== 'string' || !output[field].trim())) throw malformed()
  const actionField = references.length ? 'detailed_description' : textFields[0]
  output[actionField] = '[Shot 1] ' + output[actionField].trim().replace(/^\[Shot 1\]\s*/i, '')
  if (references.length) output.summary = '[reference generation] ' + output.summary.trim().replace(/^\[reference generation\]\s*/i, '')
  if (dialogue.length === 1 && dialogue[0].language && !/<\/?d>|\[Dialogue/i.test(output[actionField])) {
    const {speaker, line, language} = dialogue[0]
    output[actionField] += ` ${speaker} (S1) says <d>[${language}] ${line}</d>`
  }
  let prompt = fields.map(field => field+':\n'+output[field].trim()).join('\n\n')
  const dialogueTag = /<d>(\[[^\]\n]+\])\s*([^<>]+)<\/d>/g
  const spoken = [...prompt.matchAll(dialogueTag)].map(match => match[2].trim())
  if (silent && (spoken.length || /\(S\d+\)/.test(prompt))) {
    throw Object.assign(new Error('这一镜没有对白，改写内容出现了对白或说话人'), {status: 422})
  }
  if (spoken.length !== dialogue.length || spoken.some((line,index) => line !== `[Dialogue ${index+1}]` && line !== dialogue[index].line)) {
    throw Object.assign(new Error('改写后的对白与原文不一致'), {status: 422})
  }
  let dialogueIndex = 0
  prompt = prompt.replace(dialogueTag, (_,language) => `<d>${language} ${dialogue[dialogueIndex++].line}</d>`)
  return validateH3Prompt(prompt,imageCount,hasVideo)
}

module.exports = { validateH3Prompt, validateH3Input, comicH3Prompt, h3RewriteRequest, h3RewriteResult, textFields, referenceFields }
