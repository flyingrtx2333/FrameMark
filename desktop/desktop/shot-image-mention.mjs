export const shotImageMentionName = '分镜图'
export const shotImageMention = `@${shotImageMentionName}`

const quotes = /(「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*")/u
const unquoted = (text, transform) => text.split(quotes).map((part, index) => index % 2 ? part : transform(part)).join('')
const shotNumberKey = number => number.replace(/\s+/g, '').replace(/[-‐‑‒–—−]/g, '-')

export function normalizeShotImageMention(text, shotNumber) {
  if (!shotNumber) return text
  return unquoted(text, part => part.replace(
    /以(?:刚生成的\s*)?(?:镜头|分镜)\s*(\d+\s*[-‐‑‒–—−]\s*\d+)\s*的?\s*分镜图\s*(?:为|作为)\s*(?:关键帧|首帧|画面|构图)?参考/gu,
    (description, number) => shotNumberKey(number) === shotNumberKey(shotNumber) ? shotImageMention : description,
  ))
}

export function hasShotImageMention(text) {
  return text.split(quotes).some((part, index) => index % 2 === 0 && part.includes(shotImageMention))
}

export function removeLeadingShotImageMention(text) {
  if (text === shotImageMention) return ''
  return text.startsWith(`${shotImageMention}\n`) ? text.slice(shotImageMention.length).trimStart() : text
}

export function formatShotImageMention(text, label) {
  if (!hasShotImageMention(text)) return text
  if (!label) throw Object.assign(new Error('请先绑定提示词里的分镜图引用'), { status: 422 })
  return unquoted(text, part => part.replaceAll(shotImageMention, label))
}
