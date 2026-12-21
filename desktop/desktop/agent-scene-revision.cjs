const { randomUUID } = require('node:crypto')
const { shotLayout } = require('./domain.cjs')
const { normalizeShotImageMention } = require('./shot-image-mention.mjs')

function invalid(message, field, shot) {
  throw Object.assign(new Error(message), { status: 422, storyboardDraft: true, field, shot })
}

// Bound the script edit by two verbatim headings. Never rewrite the rest of the episode.
function sceneScript({ scriptBefore:script, scriptChange:patch, drafts }) {
  if (!patch) return
  const start = patch.start
  const until = patch.until
  const lines = script.split('\n')
  const uniqueLine = line => {
    const index = lines.findIndex(item => item.trim() === line)
    if (!line || index < 0 || lines.slice(index + 1).some(item => item.trim() === line)) {
      invalid('请从原剧本中逐字指定唯一的起止行', 'script')
    }
    return index
  }
  const first = uniqueLine(start)
  const last = until === null ? lines.length : uniqueLine(until)
  const heading = patch.heading ?? patch.replacement?.split('\n')[0]
  if (last <= first || typeof heading !== 'string' || !heading.trim()) invalid('请检查本场剧本的标题与边界', 'script')
  const replacement = [heading.trim(), ...drafts.map(row => {
    const body = row.scriptText || row.text
    const tail = body.slice(row.number.length)
    return body.startsWith(row.number) && tail.trimStart() !== tail ? body : row.number + '　' + body
  })].join('\n\n')
  const next = [...lines.slice(0, first), replacement, '', ...lines.slice(last)].join('\n')
  if (next.length > 100000) invalid('更新后剧本超过 100000 字')
  return { start, until, replacement, next }
}

function planSceneRevision(raw, { episode, labels }, normalize, domain) {
  if (!episode || !Number.isInteger(raw.scene) || raw.scene < 1) invalid('请指定工作台场次')
  const prefix = raw.scene + '-'
  const current = episode.segments.filter(item => labels.get(item.id).startsWith(prefix))
  if (!current.length) invalid('找不到要修改的场次')
  const existing = current.length
  if (!Array.isArray(raw.shots) || raw.shots.length !== raw.shotCount || raw.shotCount < existing
      || episode.segments.length + raw.shotCount - existing > 200) {
    invalid('请提交本场完整逐镜稿，镜数须与目标一致，不可省略已有镜头')
  }
  const drafts = raw.shots.map((item, i) => {
    const number = prefix + (i + 1)
    const original = current[i]
    if (normalize(item?.shot) !== number) invalid('缺少或错排镜头 ' + number)
    if (!Number.isInteger(item.duration) || item.duration < 1 || item.duration > 30) invalid('请检查镜头 ' + number + ' 的秒数','duration', number)
    const prompt = item.useCurrent === true ? original?.video_prompt : item.text
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) invalid('请补全镜头 ' + number + ' 的提示词','text', number)
    const text = normalizeShotImageMention(domain.cleanShotPrompt(prompt.trim()), number)
    if (!text) invalid('镜头 ' + number + ' 的提示词为空','text', number)
    return { number, id: original?.id, duration: item.duration, text,
      scriptText: typeof item.scriptText === 'string' ? item.scriptText.trim() : undefined }
  })
  const targetSeconds = drafts.reduce((sum, item) => sum + item.duration, 0)
  if (targetSeconds !== raw.targetSeconds) invalid('逐镜合计 ' + targetSeconds + ' 秒，与本场目标不一致')
  if (raw.script?.until === null && current.at(-1).id !== episode.segments.at(-1).id) {
    invalid('本场后仍有分镜，请给出下一场的原剧本首行', 'script')
  }
  const scriptBefore = episode.script || ''
  const revision = {
    id: randomUUID(), tool: 'revise_scene', label: '更新整场分镜', status: 'PROPOSED', episodeId: episode.id,
    scope: episode.project.title + ' · ' + drafts[0].number + ' 至 ' + drafts.at(-1).number,
    existing, targetSeconds, drafts, scriptBefore, layoutBefore: shotLayout(episode.segments),
    scriptChange: raw.script && { start:raw.script.start, until:raw.script.until, heading:raw.script.heading },
  }
  sceneScript(revision)
  return revision
}

module.exports = { planSceneRevision, sceneScript }
