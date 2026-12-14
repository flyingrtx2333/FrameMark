// Used only when the provider has not reported token counts.
export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value || '')
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if ((code >= 0x2e80 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0x3000 && code <= 0x30ff) || (code >= 0xff00 && code <= 0xffef)) {
      cjk += 1
    } else {
      other += 1
    }
  }
  return Math.ceil(cjk * 1.2 + other * 0.35)
}
