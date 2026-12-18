// @ts-check
/** A blank line separates paragraphs. Keep original whitespace inside the text.
 * @param {string} script
 */
export function paragraphs(script) {
  return script.replace(/\r\n?/g,'\n').split(/\n[\t ]*\n/)
}

/** @param {string} script */
export function splitScript(script) {
  const parts = []
  const lines = []
  for (const line of [...script.split(/\r\n?|\n/),'']) {
    const value = line.trim()
    if (value && !/^(?:（.*）|\(.*\)|\[.*\]|【.*】|\*.*\*)$/u.test(value)) {
      lines.push(value)
      continue
    }
    const chars = Array.from(lines.join(' '))
    lines.length = 0
    const start = parts.length
    for (let i=0; i<chars.length;) {
      let end = Math.min(i+140,chars.length)
      if (end < chars.length) {
        const slice = chars.slice(i,end)
        const last = slice.findLastIndex(c => '。！？!?；;…'.includes(c))
        const boundary = last >= 45 ? last : slice.findLastIndex(c => '，,、：: '.includes(c))
        if (boundary >= 45) end = i+boundary+1
      }
      const text = chars.slice(i,end).join('').trim()
      if (/[\p{L}\p{N}]/u.test(text)) parts.push({text,paragraph:false})
      i = end
    }
    if (parts.length > start) parts.at(-1).paragraph = true
  }
  return parts
}
