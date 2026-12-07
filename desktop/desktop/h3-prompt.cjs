// MiniMax-AI/MiniMax-H3, skills/h3-prompt-writing/references/{base,ref}-en.txt
const audioFields = ['overall_soundscape', 'non_diegetic_music']
const referenceFields = ['subject_definitions', 'summary', 'detailed_description', ...audioFields]
const textFields = ['integrated_multimodal_description', ...audioFields]
const fieldNames = [...referenceFields, textFields[0]].join('|')
const headings = new RegExp('^(' + fieldNames + '):[ \\t]*', 'gm')
const retentionSection = new RegExp('^[ \\t]*retention_analysis[ \\t]*[:：][\\s\\S]*?(?=^(?:' + fieldNames + '):|(?![\\s\\S]))', 'gmi')

function removeRetentionAnalysis(prompt) {
  return prompt.replace(retentionSection, '')
}

function validateReferenceTokens(prompt, imageCount, videoCount, audioCount = 0) {
  const counts = {Picture:imageCount, Video:Number(videoCount), Audio:audioCount}
  for (const match of prompt.matchAll(/<(Picture|Video|Audio) (\d+)>/g)) {
    const count = counts[match[1]]
    if (+match[2] < 1 || +match[2] > count) {
      throw Object.assign(new Error('引用的素材不存在：' + match[0]), {status: 422})
    }
  }
}

function validateH3Prompt(prompt, imageCount, videoCount, audioCount = 0) {
  prompt = removeRetentionAnalysis(prompt)
  const fields = imageCount || videoCount || audioCount ? referenceFields : textFields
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
  for (const [type, count] of [['Picture',imageCount], ['Video',Number(videoCount)], ['Audio',audioCount]]) {
    for (let i=1; i<=count; i++) {
      if (!sections.subject_definitions?.includes('<' + type + ' ' + i + '>')) reject('请在 subject_definitions 中说明 <' + type + ' ' + i + '> 的用途')
    }
  }
  validateReferenceTokens(prompt, imageCount, videoCount, audioCount)
  return prompt
}

function validateH3Input(prompt, imageCount, hasVideo, useOriginalPrompt) {
  if (!useOriginalPrompt || prompt.search(headings) >= 0) return validateH3Prompt(prompt, imageCount, hasVideo)
  prompt = removeRetentionAnalysis(prompt)
  validateReferenceTokens(prompt, imageCount, hasVideo)
  return prompt
}

function comicH3Prompt(action, imageCount) {
  const defs = ['<Picture 1> supplies the opening composition, linework and palette for [Shot 1].']
  for (let i=2; i<=imageCount; i++) {
    defs.push(`<Subject ${i-1}> is the character depicted in <Picture ${i}>. Use the image for appearance and clothing.`)
  }
  return ['subject_definitions: '+defs.join('\n'), 'summary: [reference generation] Animate the action in the comic panel.',
    'detailed_description: [Shot 1] '+action,
    'overall_soundscape: Quiet location ambience with physical sounds timed to visible contact.', 'non_diegetic_music: N/A'].join('\n\n')
}

const referenceUses = {
  identity: 'character appearance and outfit',
  composition: 'framing, actor placement and lighting',
  location: 'scene geography and lighting',
  motion: 'movement and timing',
  audio: 'sound and timing',
  reference: 'the visual details requested in the shot',
}

const h3ActionGuidance = [
  'Write only what the viewer can see or hear, in short action clauses. Use one short style sentence for summary. Keep camera and action in one compact chronological paragraph for a short single shot. Place each spoken line once, inside its dialogue tag. Describe sound cues and acoustic details once in overall_soundscape, with their timing relative to the visible action or spoken line.',
  'Use images for their assigned visual cues. Let the scripted action and camera lead the timeline. Omit instructions about matching references, repeated opening or closing poses, lists of off-screen exclusions, and production commentary. Keep explicit on-screen lettering and essential creative constraints once.',
  'For a specified camera move, name the direction of physical camera travel, the change in framing, and visible parallax when foreground and background are present. Preserve requested fixed framing. When the shot already includes a crowd, give it a brief visible response in the same action beat, separate from the main performance. Preserve intentionally empty or still scenes.',
].join('\n')

function h3RewriteRequest({source, cast, dialogue, silent, references, scene, style, durationSeconds, aspectRatio, rules, lockedCamera}) {
  const fields = references.length ? ['summary','detailed_description',...audioFields] : textFields
  const example = Object.fromEntries(fields.map(field => [field, 'English content']))
  return [
    'Translate the source shot into a MiniMax H3 audiovisual prompt. Return only one JSON object with exactly these string fields:',
    JSON.stringify(example),
    'Write English prose using supplied subject aliases. Keep lettering explicitly required on screen, including school names and signs, verbatim in double quotes.',
    references.length ? 'Use summary for the visual style and detailed_description for camera and action.' : '',
    'Translate every visual action in order from the first visible event to the last. Preserve the framing, staging, cast, screen direction and timing. Keep visible actions in the action field even if they also make a sound.',
    lockedCamera ? 'The camera is locked throughout. Keep movement inside the fixed frame.' : '',
    'Use overall_soundscape for the specified ambience and physical sounds, and non_diegetic_music for a requested score or N/A.',
    dialogue.length ? 'At each line’s planned moment, put its token in the action field like <d>[Mandarin] [Dialogue 1]</d>. Use the appropriate language and keep the assigned speaker and line order.' : 'There are no scripted spoken lines. Omit dialogue tags and intelligible speech. Preserve requested environment sounds.',
    'Open inside the scripted scene from the first frame. Use identity references for appearance and clothing, with one on-screen person per role.',
    references.some(item => item.role === 'identity') && 'For a subject with an identity image, use the subject alias and omit repeated descriptions of its standard face, hair, outfit, logos and accessories. Keep staging, expressions, actions, props, explicitly requested visual details and changes in appearance. Include necessary appearance details for characters without an identity image.',
    scene ? 'Use the bound scene reference for the environment, geography and time of day.' : '',
    JSON.stringify({
      source, cast, dialogue:dialogue.map((item,index) => ({...item,token:`[Dialogue ${index+1}]`})),
      silent, lockedCamera, style, scene, durationSeconds, aspectRatio, rules,
      references: references.map(({label,subject,role}) => ({label,subject,purpose:referenceUses[role]})),
    }),
    'Include each visible event from the source in the same order. Return only JSON.',
  ].filter(Boolean).join('\n')
}

function h3RewriteResult(content, {references, dialogue, silent}) {
  const imageCount = references.filter(item => item.kind === 'image').length
  const videoCount = references.filter(item => item.kind === 'video').length
  const audioCount = references.filter(item => item.kind === 'audio').length
  const fields = references.length ? referenceFields : textFields
  const malformed = () => Object.assign(new Error('文本模型未返回完整的 H3 提示词'), {status: 422})
  let output
  try { output = JSON.parse(content) } catch { throw malformed() }
  if (output && references.length) {
    output.subject_definitions = references.map(({label,subject,role}) => {
      const purpose = referenceUses[role]
      return subject ? `${subject} is the person shown in ${label} (${purpose}).` : `${label} supplies ${purpose}.`
    }).join('\n')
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
  return validateH3Prompt(prompt,imageCount,videoCount,audioCount)
}

module.exports = { validateH3Prompt, validateH3Input, removeRetentionAnalysis, comicH3Prompt, h3RewriteRequest, h3ActionGuidance, h3RewriteResult, textFields, referenceFields }
