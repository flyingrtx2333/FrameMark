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
    if (!/[a-z]/i.test(prose)) reject(match[1] + ' 请用英文填写，原文对白使用 <d> 标签，画面文字加引号')
    sections[match[1]] = value
  }
  if (!(sections.detailed_description || sections.integrated_multimodal_description).includes('[Shot 1]')) reject('请在镜头描述中标明 [Shot 1]')
  if (hasReferences && !/<(Picture|Video|Audio) \d+>/.test(sections.subject_definitions || '')) {
    reject('请在 subject_definitions 中说明参考素材（如 <Picture 1>）的用途')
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
  first_frame: 'the exact opening frame. Preserve its composition, characters, visual medium and lighting at the start, then animate the scripted action',
  last_frame: 'the exact closing frame. End on its composition, character placement and visual state',
  identity: 'one person, including facial geometry, proportions and silhouette. Follow the current shot for rendering and wardrobe changes. Multiple views or detail panels depict the same character',
  composition: 'keyframe or visual composition reference (may anchor opening frame, final target frame, or shot framing depending on the script)',
  location: 'scene geography, architecture, atmosphere, and lighting',
  destination: 'the destination environment in the closing shot after the crossing or arrival. Retain its distinctive terrain and light, and stage the current cast in that space',
  continuity: 'a frame from a preceding take. For a prop recurring in this scene, match its visible shape, scale, surface, orientation and contact with the set. Carry over shared lighting, weather and character appearance. Stage the scripted opening composition and current cast.',
  motion: 'movement trajectory, choreography, and timing',
  audio: 'sound timbre, ambience, and timing',
  reference: 'the visual details requested in the shot',
}

const h3FewShotExamples = [
  '--- Reference Pattern A: Multi-shot Reference Action ---',
  'subject_definitions:\n<Subject 1> is the driver\'s weathered right hand and light-grey ribbed-cuff sleeve from <Picture 1>.\n<Subject 2> is the riveted gunmetal navigation console in <Picture 1> with a star-map screen titled "星图导航", status box reading "引擎： 待启动", and a green-rimmed "引擎启动" key.',
  'summary:\n[reference generation] The target video is a 4.00-second live-action photorealistic close-up of <Subject 1> operating <Subject 2>: the fingertip confirms the destination and presses the green-rimmed start key as the ship powers up. Two shots keep the hand, console layout, and text consistent with <Picture 1>.',
  'retention_analysis:\n<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - the same right-hand anatomy, skin texture, and ribbed cuff are retained as the finger moves from screen to key.\n<Subject 2> (appears in [Shot 1], [Shot 2]): partially_preserved - panel geometry and labels are retained while state-dependent elements update ("引擎： 待启动" to "引擎： 启动中", key glow deepens, porthole lights drift).',
  'detailed_description:\nThe target video is live-action photorealistic with cinema-camera texture: natural skin and riveted metal, warm amber strips mixing with cool cyan screen glow, restrained grading, and shallow depth of field.\n[Shot 1] A close-up frames <Subject 2> as <Subject 1> enters from the right; the camera holds a static shot while the fingertip taps the glowing destination node once, then slides down toward the key row.\n[Shot 2] At 00:02.000, the shot cuts to a tighter macro close-up as <Subject 1> presses "引擎启动" down with a firm mechanical click; the green rim brightens, the status line flips to "引擎： 启动中", and the camera shakes slightly with small amplitude as porthole lights begin to drift through the final frame at 4.00 seconds.',
  'overall_soundscape:\nLow cockpit ventilation hum and faint electric buzz underlie a soft touchscreen tap, one firm mechanical key click, relay ticks, and a deep engine spool-up settling into steady hull vibration.',
  'non_diegetic_music:\nA single sustained low synth drone at a slow tempo, joined by sparse muted pulses as the engine starts.',
  '--- Reference Pattern B: Spatial Transition Landing on Final Keyframe ---',
  'subject_definitions:\n<Subject 1> is the wide neon-trimmed wormhole toll gantry in <Picture 1> with signage "G2 仙女-水瓶虫洞收费站", open green "ETC ↓" lanes, closed red "人工 ✕" lanes, and a swirling violet vortex behind the central lanes.\n<Subject 2> is the queued spacecraft fleet in <Picture 1> with warm-lit cabins, roof luggage, red tail-light strips, cyan thrusters, and hull markings "A-7236" and "K-8804".\n<Picture 1> is the final frame of [Shot 2], anchoring the exact composition, framing, lighting, and vehicle arrangement at the end of the target video.',
  'summary:\n[keyframe completion + reference generation] The target video opens with a rapid flight through deep-space galaxies, then decelerates and settles onto <Picture 1>, revealing <Subject 1> and <Subject 2> queued before the violet wormhole. The camera path converges from deep space into the exact final composition of <Picture 1>.',
  'retention_analysis:\n<Subject 1> (appears in [Shot 2]): fully_preserved - gantry geometry, neon signage, toll booths, lane signs, barrier arms, and violet vortex are retained exactly as shown.\n<Subject 2> (appears in [Shot 2]): fully_preserved - spacecraft silhouettes, cabin windows, roof cargo, tail lights, thruster glow, and exact hull markings "A-7236" and "K-8804" are retained.\n<Picture 1> ([Shot 2] last frame): fully_preserved - the final frame matches the reference image\'s exact composition, subject placement, starfield, and lighting.',
  'detailed_description:\nThe target video uses a photorealistic cinematic science-fiction style with physically accurate lighting, restrained color grading, and consistent spatial perspective.\n[Shot 1] The shot opens in deep intergalactic space. The camera pushes in with large amplitude at fast speed through luminous spiral galaxies and streaking pinpoint stars; a distant violet glow appears dead ahead and expands as velocity begins to drop.\n[Shot 2] At 00:02.200, the shot cuts to a wide establishing view continuing forward at decreasing speed. <Subject 1> and <Subject 2> materialize cleanly in front of the swirling vortex. The camera pulls out with small amplitude at slow speed, then holds perfectly still as the scene locks onto the exact framing and lighting of <Picture 1> at the 4.00-second mark.',
  'overall_soundscape:\nA deep rushing whoosh and rising sub-bass rumble during the galaxy traversal taper into quiet space ambience, soft thruster idle pulses, faint neon buzz, and distant servo clicks.',
  'non_diegetic_music:\nA sustained low synthesizer drone during the galaxy flight rises into a shimmering pad at the cut, then resolves into sparse pulsing electronic tones fading toward the final frame.',
].join('\n')

const h3ActionGuidance = [
  'Act as the MiniMax-H3 Context-IR multimodal prompt compiler. Inspect every attached reference image closely alongside the source script, cast, dialogue, style, and duration, and output strict MiniMax-H3 Context-IR English matching the reference patterns below.',
  'When reference assets are provided, populate all six Ref2VA sections in strict order: subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music.',
  'FIRST, determine the temporal role of each reference image from the user script: (a) if the script transitions FROM another space/scene INTO <Picture N> (ending on <Picture N>), or starts FROM <Picture N> and departs into another scene, use keyframe completion mode: tag summary with "[keyframe completion + reference generation]", add a dedicated anchor line in subject_definitions ("<Picture N> is the final frame of [Shot 2], anchoring the exact composition, framing, lighting, and subject arrangement at the end of the target video." or opening frame of [Shot 1]), and add "<Picture N> ([Shot 2] last frame): fully_preserved - ..." in retention_analysis; (b) otherwise use "[reference generation]".',
  'Follow the source camera plan. Number each scripted setup [Shot 1], [Shot 2], and so on, placing its cut at the action or sound that motivates it. Preserve a continuous take where specified, including any pan, tilt, tracking or focus change. Keep a locked-off setup static until its specified cut. Introduce each subject when the audience first sees them; an identity reference can belong exclusively to a later setup.',
  'In subject_definitions, bind each visible character to its identity picture. State the intended medium and distinctive facial construction (eye-to-face scale, nose and jaw shapes, surface shading) for each referenced subject. Keep that medium consistent in the summary, definitions, retention and all cuts. Describe story-relevant wardrobe or prop changes. Preserve exact source-script screen text.',
  'In summary, start with "[reference generation]" or "[keyframe completion + reference generation]", state the exact duration ("4.00-second"), visual aesthetic, core action arc connecting <Subject N>, and how the shot(s) converge on or preserve <Picture N>.',
  'In retention_analysis, write one line per <Subject N> (and any keyframe-anchored <Picture N>) strictly using "<Subject N> (appears in [Shot ...]): fully_preserved | partially_preserved - ...". Never write meta disclaimers or negative-prompt commentary.',
  'In detailed_description (or integrated_multimodal_description when there are no references): start with ONE opening aesthetic sentence before [Shot 1] ("The target video is live-action photorealistic..." or matching the requested style). Then write fluid, continuous cinematic prose for each numbered setup. Use explicit H3 camera-motion phrasing (e.g., "holds a static shot", "pushes in with large amplitude at fast speed", "pulls out with small amplitude at slow speed", "shakes slightly with small amplitude"). NEVER split a shot into fragmented sub-timestamp blocks like "00:00–00:01.400.". NEVER invent off-screen props absent from the reference frame.',
  'For spoken dialogue, place each line once at its exact temporal beat inside the action field using Speaker (S1) says <d>[Language] [Dialogue N]</d> (assigning S1, S2, ... consistently per speaker). Describe the delivery and sync the speaking character’s mouth when visible. Keep off-screen lines with their named voice. When hasDialogue is false, omit all spoken dialogue tags and (S1) speaker tags.',
  'Copy requested sound effects and music into their respective fields, with the source timing. When the source leaves a field unspecified, use N/A. Preserve source camera directions, visual effects, captions and title cards in the corresponding shot. Examples illustrate formatting only.',
  h3FewShotExamples,
].join('\n')

function h3RewriteRequest({source, cast, dialogue, silent, references, scene, style, durationSeconds, aspectRatio, rules, lockedCamera = false, hasVisualInputs}) {
  const fields = references.length ? referenceFields : textFields
  const example = Object.fromEntries(fields.map(field => [field, 'English content']))
  const exactDuration = Number.isFinite(Number(durationSeconds)) ? `${Number(durationSeconds).toFixed(2)}-second` : '4.00-second'
  const hasDialogue = dialogue.length > 0 && !silent
  return [
    'Compile the source shot and attached visual references into a native MiniMax-H3 Context-IR audiovisual prompt. Return only one JSON object with exactly these string fields:',
    JSON.stringify(example),
    cast.length ? 'Resolve the medium separately for each subject. Follow explicit per-character direction in the shot first. Use cast.description and cast.imageStyle as evidence of the intended performer, age and medium alongside the project style. Where these specify a live actor, preserve real facial anatomy and skin even in fantasy costume. Keep intentional animation/live-action mixtures. Use the picture to resolve unspecified design details. The shot overrides any default expression, accessory, or costume in the picture or cast notes. Describe only what is present at this point in the story.' : '',
    hasVisualInputs ? 'Each attached image has a role. Keep the original facial proportions, eye shape and silhouette. When characters use different visual media, name each in the opening aesthetic sentence. A preceding take supplies continuity in geography.' : '',
    references.some(r => r.role === 'identity') ? 'Keep one physical performance per scripted person across scales and cuts. A close view of their hand or face belongs to the same Subject, following the same trajectory. Stage the scripted emotion, light and wetness instead of carrying over a studio pose, smile or flat illumination. Preserve the cause and visible effect of contact and changes of light at the scripted cut.' : '',
    'For each setup describe the change in visual attention. Preserve the scripted light source, its moving shadows on the subject, and the physical response of hair, cloth and objects to their surroundings. Translate a shift of focus into a visible change of scale or sharpness on the outgoing and incoming subjects, with the scripted timing and camera continuity. Keep these transient states in the action, outside stable identity definitions.',
    'For a transformation, track one entity through successive states. Describe the last visible detail of the earlier form disappearing before the first detail of the new form emerges along its path. For a pull or lift, keep the same grip and screen direction across cuts. Show tension at the contact point before the body follows. Leave room for the end position against a stable landmark.',
    references.some(r => r.kind === 'video') ? 'Inspect the time-ordered samples of each video reference. They depict that video, not additional Picture assets. Reconcile people and props across the video and identity images: use ONE Subject definition for the same entity across all inputs, explicitly naming both tokens. Preserve one instance of each recurring character, wheelchair, screen or other prop unless the source story calls for duplicates. State what the video contributes and how its existing subjects perform the new action; do not retain the old subject as background while introducing another copy in front.' : '',
    'Keep subject_definitions limited to stable identity and appearance. Put changing screen contents, verification results, door states and other triggered changes only at their chronological moment in detailed_description; do not make a later result a persistent property of a subject shared by earlier shots. Separate distinct interacting props into their own subjects.',
    references.some(r => r.role === 'continuity') ? 'Label the preceding take as a continuity reference in subject_definitions. Carry over the specified visual qualities; keep the new opening, current cast, location, and dialogue from the source. An ensemble in the previous take is not an instruction to show the ensemble again.' : '',
    references.some(r => r.role === 'destination') ? 'Describe the starting location and the separate destination using their own image tokens. Place the closing action inside the destination environment. Choose a viewpoint that makes the boundary and each required crossing legible.' : '',
    `Target duration is ${exactDuration} (${aspectRatio || '16:9'}). Write vivid, concrete English prose using numbered <Subject 1>, <Subject 2>, ... entities and the supplied <Picture N>/<Video N>/<Audio N> tokens. Keep all visible on-screen lettering verbatim in double quotes.`,
    references.length
      ? 'Follow exact MiniMax-H3 Context-IR formatting: if the script transitions into or out of <Picture N> as a target ending/opening frame, use "[keyframe completion + reference generation]" in summary, anchor <Picture N> as opening/final frame in subject_definitions and retention_analysis, and split the transition ([Shot 1]) from the arrival ([Shot 2]) when appropriate. Otherwise use "[reference generation]". Every provided <Picture N>/<Video N>/<Audio N> token must be cited in subject_definitions.'
      : 'Include all three base H3 sections: integrated_multimodal_description (starting with a 1-sentence visual style statement followed by [Shot 1]), overall_soundscape, and non_diegetic_music.',
    'Preserve the source cuts and blocking. Stage each setup from its specified viewpoint: keep the current focal subject, foreground occlusions and screen direction, then reveal new people or space on the scripted cue. A group shares a direction when the action gives it a common target. Preserve the number and position of recurring props across setups. Keep each [Shot N] as continuous prose without fragmented sub-timestamp blocks.',
    lockedCamera ? 'The camera is locked throughout: keep a single continuous [Shot 1] with a static frame and convey motion strictly inside the frame.' : '',
    hasDialogue
      ? 'At each line’s exact temporal moment, write Speaker (S1) says <d>[Language] [Dialogue N]</d>. Keep each token once with its assigned speaker. In a turn-taking exchange, finish the outgoing line on its speaker before handing the close-up to the next speaker. Preserve explicitly scripted overlaps, off-screen voices and sound bridges; while listening, the next speaker can react with their eyes or hands. Place their vocal reaction and first lip movement at their own cue.'
      : 'Omit dialogue and speaker tags. Preserve any scripted sound, music and screen text.',
    scene ? 'Ground the environment geography, architectural details, lighting, and time of day in the bound scene reference without inventing props absent from the reference frame.' : '',
    JSON.stringify({
      source, cast, dialogue:dialogue.map((item,index) => ({...item,token:`[Dialogue ${index+1}]`})),
      hasDialogue, lockedCamera, style, scene, durationSeconds, aspectRatio, rules,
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
  if (references.length) {
    const trimmedSummary = output.summary.trim()
    output.summary = /^\[[^\]]+\]\s*/.test(trimmedSummary) ? trimmedSummary : `[reference generation] ${trimmedSummary}`
  }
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
