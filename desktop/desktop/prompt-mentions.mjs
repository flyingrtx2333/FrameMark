const latinWord = '[\\p{Script=Latin}\\p{N}_]'
const startsLatinWord = new RegExp(`^${latinWord}`, 'u')
const endsLatinWord = new RegExp(`${latinWord}$`, 'u')

export function promptMentionParts(text, references = [], { markPlain = false, showRepeatedBoundCharacters = false } = {}) {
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
  const matches = [...source.matchAll(pattern)].filter(match => !quotes.some(quote => match.index > quote.index && match.index < quote.index + quote[0].length))
  const characterKey = name => {
    const reference = byName.get(name)
    return reference?.kind === '角' ? reference.id || name : null
  }
  const mentionedCharacters = new Set(matches.filter(match => match[0].startsWith('@')).map(match => characterKey(match[0].slice(1))))
  const parts = []
  let cursor = 0
  for (const match of matches) {
    const value = match[0]
    const explicit = value.startsWith('@')
    const reference = byName.get(explicit ? value.slice(1) : value)
    const automaticCharacter = !explicit && characterKey(value)
    const repeated = Boolean(automaticCharacter && mentionedCharacters.has(automaticCharacter))
    if (repeated && !(showRepeatedBoundCharacters && reference.bound)) continue
    if (automaticCharacter) mentionedCharacters.add(automaticCharacter)
    if (match.index > cursor) parts.push({ text: source.slice(cursor, match.index) })
    parts.push({ text: value, explicit, reference, repeated })
    cursor = match.index + match[0].length
  }
  if (cursor < source.length || !parts.length) parts.push({ text: source.slice(cursor) })
  return parts
}

export function recognizePromptMentions(text, references = []) {
  return promptMentionParts(text, references, { markPlain: true })
    .map(part => part.reference && !part.explicit ? `@${part.text}` : part.text).join('')
}
