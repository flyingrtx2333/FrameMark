import { shallowRef } from 'vue'
import { storyCreatorProfile, storySession } from '@/api/story.js'

const favorites = shallowRef(new Set())
const legacyStyles = shallowRef(new Set())
const kinds = { frame: 'frame', storyboard: 'frame' }
const normalizedKind = kind => kinds[kind] || kind
const assetKey = (kind, id) => `${normalizedKind(kind)}:${id}`

function scope() {
  const session = storySession()
  const profile = storyCreatorProfile()
  return `${session.tenant_id || localStorage.getItem('tenant_id') || profile.tenant_id || ''}:${session.id || session.user_id || profile.id || ''}`
}

function read(key) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || '[]')
    return new Set(Array.isArray(stored) ? stored.filter(value => typeof value === 'string') : [])
  } catch {
    return new Set()
  }
}

function legacyStyleKey() {
  const profile = storyCreatorProfile()
  return `story-style-favorites:${profile.tenant_id || ''}:${profile.id || ''}`
}

let account
let styleKey
function load(force = false) {
  const next = scope()
  const nextStyleKey = legacyStyleKey()
  if (!force && next === account && nextStyleKey === styleKey) return
  account = next
  styleKey = nextStyleKey
  favorites.value = read('story-asset-favorites:' + account)
  legacyStyles.value = read(styleKey)
}

if (typeof window !== 'undefined') {
  load()
  window.addEventListener('story:session-changed', () => load())
  window.addEventListener('story:profile-updated', () => load())
  window.addEventListener('storage', event => {
    if (!event.key || event.key.startsWith('story-asset-favorites:') || event.key.startsWith('story-style-favorites:')) load(true)
    else if (['story_session', 'tenant_id', 'story_creator_profile'].includes(event.key)) load()
  })
}

export function isFavorite(kind, id, styleAliases = []) {
  if (!id) return false
  return favorites.value.has(assetKey(kind, id))
    || (kind === 'style' && [id, ...styleAliases].some(value => legacyStyles.value.has(value)))
}

export function toggleFavorite(kind, id, styleAliases = []) {
  if (!id) return
  load(true)
  const next = new Set(favorites.value)
  const key = assetKey(kind, id)
  if (isFavorite(kind, id, styleAliases)) {
    next.delete(key)
    if (kind === 'style') {
      const legacy = new Set(legacyStyles.value)
      for (const alias of [id, ...styleAliases]) legacy.delete(alias)
      localStorage.setItem(styleKey, JSON.stringify([...legacy]))
      legacyStyles.value = legacy
    }
  } else next.add(key)
  localStorage.setItem('story-asset-favorites:' + account, JSON.stringify([...next]))
  favorites.value = next
}

export function favoriteIds(...kinds) {
  const prefixes = kinds.map(kind => normalizedKind(kind) + ':')
  return [...new Set([...favorites.value].flatMap(key => {
    const prefix = prefixes.find(value => key.startsWith(value))
    return prefix ? [key.slice(prefix.length)] : []
  }))]
}

export function libraryFavoriteId(asset) {
  return asset.favorite_id || (asset.category === 'storyboard' ? asset.reference_id : '') || asset.id
}
