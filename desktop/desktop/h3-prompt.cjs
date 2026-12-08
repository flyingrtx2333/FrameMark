// MiniMax-AI/MiniMax-H3, skills/h3-prompt-writing/references/{base,ref}-en.txt
const audioFields = ['overall_soundscape', 'non_diegetic_music']
const referenceFields = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', ...audioFields]
const legacyReferenceFields = ['subject_definitions', 'summary', 'detailed_description', ...audioFields]
const textFields = ['integrated_multimodal_description', ...audioFields]
const fieldNames = [...referenceFields, textFields[0]].join('|')
const headings = new RegExp('^(' + fieldNames + '):[ \\t]*', 'gm')

function removeRetentionAnalysis(prompt) {
  return prompt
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
  const hasReferences = Boolean(imageCount || videoCount || audioCount)
  const expectedSchemas = hasReferences ? [referenceFields, legacyReferenceFields] : [textFields]
  const reject = message => { throw Object.assign(new Error(message), {status: 422}) }
  const matches = [...prompt.matchAll(headings)]
  const fields = expectedSchemas.find(schema => matches[0]?.index === 0 && matches.length === schema.length && schema.every((f, i) => matches[i][1] === f))
  if (!fields) {
    reject('H3 提示词请按顺序填写英文段落，每个字段后加冒号：' + expectedSchemas[0].join('、'))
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
  validateReferenceTokens(prompt, imageCount, hasVideo)
  return prompt
}

function comicH3Prompt(action, imageCount) {
  const defs = ['<Subject 1> is the comic panel scene and opening composition from <Picture 1>, preserving its linework, color palette, framing, and lighting for [Shot 1].']
  const retention = ['<Subject 1> (appears in [Shot 1]): partially_preserved - visual style, linework, color palette, framing, and environment layout are retained while natural physical motion animates within the frame.']
  for (let i=2; i<=imageCount; i++) {
    defs.push(`<Subject ${i}> is the character depicted in <Picture ${i}>, supplying facial identity, hairstyle, and clothing.`)
    retention.push(`<Subject ${i}> (appears in [Shot 1]): fully_preserved - facial features, hairstyle, and outfit remain consistent while allowing expressive facial and body animation.`)
  }
  return [
    'subject_definitions:\n' + defs.join('\n'),
    'summary:\n[reference generation] The target video animates the action from <Picture 1> while keeping <Subject 1> and character identity consistent.',
    'retention_analysis:\n' + retention.join('\n'),
    'detailed_description:\n[Shot 1] ' + action,
    'overall_soundscape:\nQuiet location ambience with crisp physical foley sounds timed to visible contact and movement.',
    'non_diegetic_music:\nN/A',
  ].join('\n\n')
}

const referenceUses = {
  identity: 'character appearance, facial features, hairstyle, and outfit',
  composition: 'opening framing, staging, actor placement, and lighting',
  location: 'scene geography, architecture, atmosphere, and lighting',
  motion: 'movement trajectory, choreography, and timing',
  audio: 'sound timbre, ambience, and timing',
  reference: 'the visual details requested in the shot',
}

const h3ActionGuidance = [
  'Act as the MiniMax-H3 Context-IR multimodal prompt compiler. Inspect every attached reference image alongside the source script, cast, dialogue, style, and duration, and output strict MiniMax-H3 Context-IR English.',
  'When reference assets are provided, populate all six Ref2VA sections in strict order: subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music.',
  'In subject_definitions, write one line per visible on-screen entity, strictly starting each line with <Subject 1> is ..., <Subject 2> is ..., etc. Define both the active person (or visible body part such as hand/forearm in a close-up) AND the primary visible environment/console/prop as separate numbered <Subject N> entities so detailed_description can anchor both. Cite every supplied <Picture N>, <Video N>, and <Audio N> token accurately. Ground each definition in concrete pixels visible in the reference images (exact on-screen lettering in double quotes, textures, colors, layout, lighting). Describe ONLY attributes visible in this shot framing: in a hand or object close-up, do NOT dump off-screen full-body clothing (trousers, shoes, full face/back hair) from a character sheet—mention that sheet briefly for identity continuity only.',
  'In summary, start with [reference generation] The target video is a <duration>.00-second <style> <shot-type> of <Subject 1> ... Summarize the exact duration, visual aesthetic, core narrative action connecting <Subject 1>, <Subject 2>, etc., and how many shots keep the layout and subjects consistent with <Picture N>.',
  'In retention_analysis, strictly follow the MiniMax-H3 structured format, one line per <Subject N>: "<Subject N> (appears in [Shot 1], [Shot 2]): fully_preserved - ..." or "partially_preserved - ...". State clearly what stays fixed (anatomy, textures, panel geometry, labels, wardrobe) versus what changes dynamically as the story requires (screen state text updates, indicator lights, motion, camera view drift). Never add meta disclaimers or commentary about off-screen actions or multi-view sheets.',
  'In detailed_description (or integrated_multimodal_description when there are no references): start with ONE opening aesthetic sentence before [Shot 1] ("The target video is live-action photorealistic with cinema-camera texture: ..." or matching the requested style, naming lighting mix, material texture, color grading, depth of field, and true spatial perspective). Then write fluid, continuous cinematic prose organized strictly by [Shot 1] (and [Shot 2] At 00:XX.XXX, the shot cuts to ... when a cut enhances clarity or detail and lockedCamera is false). NEVER split a single continuous shot into fragmented sub-timestamp blocks like "00:00–00:01.400." or "00:01.400–00:02.150.".',
  'Inside each [Shot N], refer consistently to <Subject 1>, <Subject 2>, etc., and describe: (1) shot size, angle, framing, depth of field, and light interaction; (2) concrete physical actions, tactile contact, micro-motion, and state transitions (exact on-screen text changes in double quotes, indicator lamps, subtle camera vibration or parallax); (3) synchronized diegetic sounds and spoken dialogue timing; (4) a clean final beat through the exact end duration (e.g. "through the final frame at 4.00 seconds"). Describe ONLY elements actually visible in the reference images or directly required by the shot action; NEVER invent or inject off-screen props from broader scene lore that do not exist in the reference frame.',
  'For spoken dialogue, place each line once at its exact temporal beat inside the action field using Speaker (S1) says <d>[Language] [Dialogue N]</d> (assigning S1, S2, ... consistently per speaker), accompanied by visible mouth/lip motion, facial expression, vocal tone, pace, and acoustic presence. Never invent dialogue when silent is true.',
  'In overall_soundscape, write 1 to 3 specific sentences layering ambient environment bed, tactile/mechanical foley, relay/UI clicks, and physical resonance timed to the visible action (or N/A only if complete silence is explicitly required).',
  'In non_diegetic_music, write 1 to 2 sentences specifying a restrained, fitting atmospheric score (instrumentation, tempo, dynamic arc aligned to the shot beat). Write N/A only if silent is true or the source explicitly requests no music.',
  'Describe only observable visual and acoustic phenomena. Keep explicit on-screen lettering verbatim in double quotes. Omit meta disclaimers, production commentary, or negative-prompt buzzwords.',
].join('\n')

function h3RewriteRequest({source, cast, dialogue, silent, references, scene, style, durationSeconds, aspectRatio, rules, lockedCamera, hasVisualInputs}) {
  const fields = references.length ? referenceFields : textFields
  const example = Object.fromEntries(fields.map(field => [field, 'English content']))
  const exactDuration = Number.isFinite(Number(durationSeconds)) ? `${Number(durationSeconds).toFixed(2)}-second` : '4.00-second'
  return [
    'Compile the source shot and attached visual references into a native MiniMax-H3 Context-IR audiovisual prompt. Return only one JSON object with exactly these string fields:',
    JSON.stringify(example),
    hasVisualInputs ? 'Reference images are attached in this message in matching <Picture N> (or keyframe) order. Inspect their actual pixels closely so subject_definitions, retention_analysis, and detailed_description match the visible framing, textures, and on-screen text verbatim.' : '',
    `Target duration is ${exactDuration} (${aspectRatio || '16:9'}). Write vivid, concrete English prose using numbered <Subject 1>, <Subject 2>, ... entities and the supplied <Picture N>/<Video N>/<Audio N> tokens. Keep all visible on-screen lettering verbatim in double quotes.`,
    references.length
      ? 'Follow exact MiniMax-H3 Context-IR formatting: subject_definitions lines start with "<Subject N> is ..."; summary starts with "[reference generation] The target video is a ' + exactDuration + ' ..."; retention_analysis lines use "<Subject N> (appears in [Shot ...]): fully_preserved|partially_preserved - ..."; detailed_description starts with a 1-sentence visual style statement followed by [Shot 1] (and [Shot 2] At 00:XX.XXX, ... if cutting). Every provided <Picture N>/<Video N>/<Audio N> token must be cited in subject_definitions.'
      : 'Include all three base H3 sections: integrated_multimodal_description (starting with a 1-sentence visual style statement followed by [Shot 1]), overall_soundscape, and non_diegetic_music.',
    'Keep each [Shot N] as continuous, fluid prose without fragmented sub-timestamp blocks (no "00:00-00:01.400." paragraphs). Include ONLY objects visible in the reference images or explicitly required by the shot action; omit off-screen character clothing details and unreferenced background lore props.',
    lockedCamera ? 'The camera is locked throughout: keep a single continuous [Shot 1] with a static frame and convey motion strictly inside the frame.' : '',
    dialogue.length
      ? 'At each line’s exact temporal moment in the action field, write Speaker (S1) says <d>[Language] [Dialogue N]</d> (using the provided language and token, keeping assigned speaker and exact line order, plus visible lip/expression/vocal-tone cues).'
      : 'There are no scripted spoken lines. Omit dialogue tags, (S1) speaker tags, and any intelligible speech. Focus audio on physical/environmental foley and subtle atmospheric score.',
    scene ? 'Ground the environment geography, architectural details, lighting, and time of day in the bound scene reference without inventing props absent from the reference frame.' : '',
    JSON.stringify({
      source, cast, dialogue:dialogue.map((item,index) => ({...item,token:`[Dialogue ${index+1}]`})),
      silent, lockedCamera, style, scene, durationSeconds, aspectRatio, rules,
      references: references.map(({label,subject,role}) => ({label,subject,purpose:referenceUses[role]})),
    }),
    'Return only valid JSON with no markdown fences.',
  ].filter(Boolean).join('\n')
}

function fallbackSubjectDefinition({label, subject, role}, index = 0) {
  const purpose = referenceUses[role] || referenceUses.reference
  const alias = subject || `<Subject ${index + 1}>`
  return subject ? `${alias} is the character shown in ${label} (${purpose}).` : `${alias} is the visual element from ${label} (${purpose}).`
}

function fallbackRetentionLine({label, subject, role}, index = 0) {
  const purpose = referenceUses[role] || referenceUses.reference
  const alias = subject || `<Subject ${index + 1}>`
  return `${alias} (appears in [Shot 1]): ${subject ? 'fully_preserved' : 'partially_preserved'} - ${purpose} from ${label} is retained while allowing natural dynamic motion and state changes.`
}

function h3RewriteResult(content, {references, dialogue, silent}) {
  const imageCount = references.filter(item => item.kind === 'image').length
  const videoCount = references.filter(item => item.kind === 'video').length
  const audioCount = references.filter(item => item.kind === 'audio').length
  const fields = references.length ? referenceFields : textFields
  const malformed = () => Object.assign(new Error('文本模型未返回完整的 H3 提示词'), {status: 422})
  let output
  try { output = JSON.parse(content) } catch { throw malformed() }
  if (!output || typeof output !== 'object') throw malformed()
  if (references.length) {
    const existingDefs = typeof output.subject_definitions === 'string' ? output.subject_definitions.trim() : ''
    const existingSubjects = [...existingDefs.matchAll(/<Subject (\d+)>/g)].map(m => Number(m[1]))
    let nextSubjectIndex = existingSubjects.length ? Math.max(...existingSubjects) : 0
    const missingDefs = references
      .filter(({label}) => !existingDefs.includes(label))
      .map(ref => fallbackSubjectDefinition(ref, nextSubjectIndex++))
    output.subject_definitions = [existingDefs, ...missingDefs].filter(Boolean).join('\n')
    const existingRetention = typeof output.retention_analysis === 'string' ? output.retention_analysis.trim() : ''
    if (!existingRetention) {
      output.retention_analysis = references.map((ref, idx) => fallbackRetentionLine(ref, idx)).join('\n')
    }
  }
  if (fields.some(field => typeof output[field] !== 'string' || !output[field].trim())) throw malformed()
  const actionField = references.length ? 'detailed_description' : textFields[0]
  const trimmedAction = output[actionField].trim()
  output[actionField] = trimmedAction.includes('[Shot 1]') ? trimmedAction : `[Shot 1] ${trimmedAction}`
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
