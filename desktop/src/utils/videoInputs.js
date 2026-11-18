export function parseAudioReferences(value) {
  const urls = [...new Set(String(value || '').split(/\r?\n/).map((url) => url.trim()).filter(Boolean))]
  if (urls.length > 3) throw new Error('参考音频最多 3 条')
  for (const url of urls) {
    let parsed
    try { parsed = new URL(url) } catch { throw new Error('请填写有效的 HTTP(S) 音频链接') }
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password || url.length > 8192) {
      throw new Error('请填写有效的 HTTP(S) 音频链接')
    }
  }
  return urls
}

export function parseVideoSeed(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  if (!/^\d+$/.test(text)) throw new Error('随机种子须为 1–999999999999999 的整数')
  const seed = Number(text)
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 999999999999999) throw new Error('随机种子须为 1–999999999999999 的整数')
  return seed
}
