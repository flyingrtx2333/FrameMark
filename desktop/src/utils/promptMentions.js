const latinWord = '[\\p{Script=Latin}\\p{N}_]'
const startsLatinWord = new RegExp(`^${latinWord}`, 'u')
const endsLatinWord = new RegExp(`${latinWord}$`, 'u')

export function promptMentionParts(text, references = [], { markPlain = false } = {}) {
  const byName = new Map(references.filter(item => item.name).map(item => [item.name, item]))
  const source = String(text || '')
  const names = [...byName.keys()].sort((a, b) => b.length - a.length)
  if (!names.length) return [{ text: source }]
  const alternatives = names.map(name => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const end = endsLatinWord.test(name) ? `(?!${latinWord})` : ''
    if (!markPlain || byName.get(name).explicitOnly) return `@${escaped}${end}`
    const start = startsLatinWord.test(name) ? `(?<!${latinWord})` : ''
    return `(?:@|${start})${escaped}${end}`
  })
  const pattern = new RegExp(alternatives.join('|'), 'gu')
  const quotes = [...source.matchAll(/「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*"/gu)]
  const parts = []
  let cursor = 0
  for (const match of source.matchAll(pattern)) {
    if (quotes.some(quote=>match.index>quote.index && match.index<quote.index+quote[0].length)) continue
    if (match.index > cursor) parts.push({ text: source.slice(cursor, match.index) })
    const value = match[0]
    const explicit = value.startsWith('@')
    parts.push({ text: value, explicit, reference: byName.get(explicit ? value.slice(1) : value) })
    cursor = match.index + match[0].length
  }
  if (cursor < source.length || !parts.length) parts.push({ text: source.slice(cursor) })
  return parts
}

export function recognizePromptMentions(text, references = []) {
  return promptMentionParts(text, references, { markPlain: true })
    .map(part => part.reference && !part.explicit ? `@${part.text}` : part.text).join('')
}
