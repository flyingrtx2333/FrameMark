export const shotImageMentionName = '分镜图'
export const shotImageMention = `@${shotImageMentionName}`

const quotes = /(「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*")/u
const mentions = /@分镜图(\d+)?/gu
const unquoted = (text, transform) => text.split(quotes).map((part, index) => index % 2 ? part : transform(part)).join('')
const shotNumberKey = number => number.replace(/\s+/g, '').replace(/[-‐‑‒–—−]/g, '-')
const imageNumber = suffix => Number(suffix || 1)

export const shotImageMentionNameFor = number => number === 1 ? shotImageMentionName : `${shotImageMentionName}${number}`

export function nextShotImageNumber(shot) {
  const images = shot.shot_images || []
  return shot.frame_url || images.length
    ? Math.max(2, shot.next_shot_image_number || 2, ...images.map(image => image.number + 1))
    : 1
}

export function normalizeShotImageMention(text, shotNumber) {
  if (!shotNumber) return text
  return unquoted(text, part => part.replace(
    /以(?:刚生成的\s*)?(?:镜头|分镜)\s*(\d+\s*[-‐‑‒–—−]\s*\d+)\s*的?\s*分镜图\s*(?:为|作为)\s*(?:关键帧|首帧|画面|构图)?参考/gu,
    (description, number) => shotNumberKey(number) === shotNumberKey(shotNumber) ? shotImageMention : description,
  ))
}

export function hasShotImageMention(text, number = 1) {
  return text.split(quotes).some((part, index) => index % 2 === 0 &&
    [...part.matchAll(mentions)].some(match => imageNumber(match[1]) === number))
}

export function shotImageMentionRange(text, offset, mention = shotImageMention) {
  const end = offset + mention.length
  const lineStart = offset === 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1
  const nextLine = text.indexOf('\n', end)
  const lineEnd = nextLine < 0 ? text.length : nextLine
  if (text.slice(lineStart, offset).trim() || text.slice(end, lineEnd).trim()) return { start: offset, end }
  if (nextLine >= 0) return { start: lineStart, end: nextLine + 1 }
  const previousBreak = text[lineStart - 2] === '\r' ? 2 : 1
  return { start: Math.max(0, lineStart - previousBreak), end: lineEnd }
}

export function removeShotImageMention(text, number = 1) {
  const offsets = []
  let offset = 0
  for (const [index, part] of text.split(quotes).entries()) {
    if (index % 2 === 0) {
      for (const match of part.matchAll(mentions)) {
        if (imageNumber(match[1]) === number) offsets.push({ position: offset + match.index, mention: match[0] })
      }
    }
    offset += part.length
  }
  for (const { position, mention } of offsets.reverse()) {
    const { start, end } = shotImageMentionRange(text, position, mention)
    text = text.slice(0, start) + text.slice(end)
  }
  return text
}

export function formatShotImageMention(text, primaryLabel, extraLabels) {
  return unquoted(text, part => part.replace(mentions, (_mention, suffix) => {
    const number = imageNumber(suffix)
    const label = number === 1 ? primaryLabel : extraLabels?.get(number)
    if (!label) throw Object.assign(new Error(number === 1 ? '请先绑定提示词里的分镜图引用' : `请先绑定提示词里的分镜图 ${number}`), { status: 422 })
    return label
  }))
}

export function formatShotFrameMentions(text, images, first, last) {
  const labels = new Map()
  for (const { number, url } of images) {
    if (url === first) labels.set(number, '首帧画面')
    else if (last && url === last) labels.set(number, '尾帧画面')
    else text = removeShotImageMention(text, number)
  }
  return formatShotImageMention(text, labels.get(1), labels)
}
