export function detectTargetDuration(prompt) {
  const text = String(prompt || '')
  const candidates = []
  const durationPattern = /(\d+(?:\.\d+)?)\s*(分钟|秒|分|min(?:ute)?s?|s(?:ec(?:ond)?s?)?)/gi
  for (const match of text.matchAll(durationPattern)) {
    const amount = Number(match[1])
    const unit = String(match[2] || '').toLowerCase()
    const seconds = unit.includes('分') || unit.startsWith('min') ? amount * 60 : amount
    if (!Number.isFinite(seconds) || seconds < 5 || seconds > 600) continue
    const normalizedSeconds = Math.max(5, Math.min(600, Math.round(seconds / 5) * 5))
    const start = Math.max(0, Number(match.index || 0) - 10)
    const end = Math.min(text.length, Number(match.index || 0) + match[0].length + 10)
    const context = text.slice(start, end)
    let score = 0
    if (/(总时长|目标时长|时长|片长|成片|短剧|视频)/.test(context)) score += 4
    if (/(每段|单段|分镜|镜头|片段)/.test(context)) score -= 5
    candidates.push({ seconds: normalizedSeconds, score, index: Number(match.index || 0) })
  }
  for (const match of text.matchAll(/半分钟/g)) {
    const index = Number(match.index || 0)
    const context = text.slice(Math.max(0, index - 10), Math.min(text.length, index + match[0].length + 10))
    candidates.push({ seconds: 30, score: /(总时长|目标时长|时长|片长|成片|短剧|视频)/.test(context) ? 4 : 0, index })
  }
  candidates.sort((left, right) => right.score - left.score || right.seconds - left.seconds || right.index - left.index)
  return candidates[0]?.seconds || 0
}
