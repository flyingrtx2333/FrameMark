function subtitleTime(seconds) {
  const ms = Math.round(seconds * 1000)
  const clock = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
  return clock.map(value => String(value).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0')
}

function parseTime(value) {
  const [hours, minutes, seconds, ...rest] = String(value ?? '').trim().replace(',', '.').split(':')
  if (!hours || !minutes || !seconds || rest.length) return NaN
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)
}

/** @param {string} text @returns {import('../shared/types/services.d.ts').SubtitleCue[]} */
function parseSubRip(text) {
  const blocks = text.replaceAll('\r', '').trim().split('\n\n').filter(block => block.trim())
  return blocks.map((block, index) => {
    const [number, range, ...lines] = block.trim().split('\n')
    const [start, end] = (range || '').split('-->')
    const startSeconds = parseTime(start)
    const endSeconds = parseTime(end)
    const text = lines.join('\n').trim()
    if (!Number.isInteger(Number(number)) || !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)
      || startSeconds < 0 || endSeconds <= startSeconds || !text) throw new Error('无法读取当前成片的字幕时间轴')
    return { number: index + 1, startSeconds, endSeconds, text }
  })
}

function serializeSubRip(cues) {
  return cues.map((cue, index) =>
    `${index + 1}\n${subtitleTime(cue.startSeconds)} --> ${subtitleTime(cue.endSeconds)}\n${cue.text}\n`).join('\n')
}

function describeCue(cue) {
  return `${subtitleTime(cue.startSeconds)} → ${subtitleTime(cue.endSeconds)}  ${cue.text.replaceAll('\n', ' / ')}`
}

function planSubtitleEdits(cues, operations, durationSeconds, failure) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw failure('无法读取当前成片的时长', 422)
  if (!Array.isArray(operations) || !operations.length || operations.length > 100) {
    throw failure('请指定要增删改的字幕，每次最多 100 条', 422)
  }
  const remaining = new Map(cues.map(cue => [cue.number, cue]))
  const added = []
  const preview = []
  const edits = []
  for (const input of operations) {
    const { operation, cue, text, startSeconds, endSeconds } = input || {}
    if (!['add', 'update', 'delete'].includes(operation)) throw failure('请选择新增、修改或删除字幕', 422)
    const before = operation === 'add' ? null : remaining.get(cue)
    if (operation !== 'add' && !before) throw failure('请选择当前成片中已有的字幕编号', 422)
    if (operation === 'delete') {
      remaining.delete(cue)
      edits.push({ operation, cue })
      preview.push(`删除第 ${cue} 条\n${describeCue(before)}`)
      continue
    }
    const start = startSeconds ?? before?.startSeconds
    const end = endSeconds ?? before?.endSeconds
    const value = text ?? before?.text
    const cleaned = typeof value === 'string' ? value.replaceAll('\r', '').split('\n').map(line => line.trim()).filter(Boolean).join('\n') : ''
    if (!cleaned || cleaned.length > 500) throw failure('字幕文字需为 1 至 500 字', 422)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > durationSeconds
      || Math.round(end * 1000) <= Math.round(start * 1000)) {
      throw failure('字幕起止时间需在成片时长内，结束时间必须晚于开始时间', 422)
    }
    const after = { text: cleaned, startSeconds: Math.round(start * 1000) / 1000, endSeconds: Math.round(end * 1000) / 1000 }
    if (before) {
      remaining.set(cue, { ...after, number: cue })
      edits.push({ operation, cue, ...after })
      preview.push(`修改第 ${cue} 条\n${describeCue(before)}\n→ ${describeCue(after)}`)
    } else {
      added.push(after)
      edits.push({ operation, ...after })
      preview.push(`新增\n${describeCue(after)}`)
    }
  }
  const updated = [...remaining.values(), ...added].sort((left, right) => left.startSeconds - right.startSeconds)
  const overlap = updated.find((cue, index) => index > 0 && updated[index - 1].endSeconds > cue.startSeconds)
  if (overlap) throw failure(`字幕时间重叠，请调整 ${subtitleTime(overlap.startSeconds)} 附近的字幕`, 422)
  return { cues: updated, edits, preview: preview.join('\n\n') }
}

module.exports = { parseSubRip, serializeSubRip, describeCue, planSubtitleEdits }
