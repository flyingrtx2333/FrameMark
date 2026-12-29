// @ts-check
/** @typedef {Record<string,string>} Keys */
/** @typedef {{baseUrl?:string,imageBaseUrl?:string}} Config */
const providerKeys = { text: 'apiKey', image: 'imageApiKey', video: 'videoApiKey', compshare: 'compshareApiKey', autodl: 'autodlApiKey', vgenv: 'vgenvApiKey', minimax: 'minimaxApiKey', voice: 'voiceApiKey' }

/** @param {string} field @param {string} [url] */
function slot(field, url) {
  return url && URL.canParse(url) ? field + '@' + new URL(url).origin : ''
}

/** @param {Keys} raw @param {Config} saved */
function indexKeys(raw, saved) {
  const keys = { ...raw }
  // Migrate before applying a new URL. Keep the old key bound to its original server.
  for (const field of ['apiKey', 'imageApiKey']) {
    if (!keys[field]) continue
    const name = slot(field, field === 'apiKey' ? saved.baseUrl : saved.imageBaseUrl || saved.baseUrl)
    keys[name || field + '@unassigned'] ??= keys[field]
    delete keys[field]
  }
  return keys
}

/** @param {Keys} raw @param {Config} config @returns {Keys} */
function activeKeys(raw, config) {
  const keys = indexKeys(raw, config)
  return {
    ...keys,
    apiKey: keys[slot('apiKey', config.baseUrl)] || '',
    imageApiKey: keys[slot('imageApiKey', config.imageBaseUrl || config.baseUrl)] || '',
  }
}

/** @param {string} value */
function mask(value) {
  const text = value?.trim()
  if (!text) return ''
  return text.length <= 8 ? '****' : `${text.slice(0, 4)}****${text.slice(-4)}`
}

/** @param {Keys} keys @param {string} field */
function masks(keys, field) {
  const prefix = field + '@'
  return Object.fromEntries(Object.entries(keys)
    .filter(([name, value]) => name.startsWith(prefix) && value && name !== prefix + 'unassigned')
    .map(([name, value]) => [name.slice(prefix.length), mask(value)]))
}

/** @param {Keys} keys */
function keyState(keys) {
  return {
    textKeyMasks: masks(keys, 'apiKey'),
    imageKeyMasks: masks(keys, 'imageApiKey'),
    hasApiKey: Boolean(keys.apiKey),
    hasImageApiKey: Boolean(keys.imageApiKey),
    hasVideoApiKey: Boolean(keys.videoApiKey),
    hasCompshareApiKey: Boolean(keys.compshareApiKey),
    hasAutodlApiKey: Boolean(keys.autodlApiKey),
    hasVgenvApiKey: Boolean(keys.vgenvApiKey),
    hasVoiceApiKey: Boolean(keys.voiceApiKey),
    hasMinimaxApiKey: Boolean(keys.minimaxApiKey),
    maskedKeys: Object.fromEntries(Object.entries(providerKeys).map(([kind, field]) => [kind, mask(keys[field])])),
  }
}

module.exports = { providerKeys, slot, indexKeys, activeKeys, keyState }
