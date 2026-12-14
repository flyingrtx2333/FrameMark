// @ts-check
import { COMPSHARE_H3_TASKS_KEY, LEGACY_COMPSHARE_H3_SETTINGS_KEY } from './compshare-h3.js'

export function currentTenantId() {
  return localStorage.getItem('tenant_id') || import.meta.env.VITE_STORY_DEV_TENANT_ID || '1'
}

export function authToken() {
  return localStorage.getItem('athletereel_token') || ''
}

export function hasStorySession() {
  return Boolean(authToken())
}

export function storySession() {
  try {
    return JSON.parse(localStorage.getItem('story_session') || '{}')
  } catch {
    return {}
  }
}

export function storyCreatorProfile() {
  try {
    return JSON.parse(localStorage.getItem('story_creator_profile') || '{}')
  } catch {
    return {}
  }
}

/** @param {Record<string, unknown> & { nickname?: string }} profile */
export function saveStoryCreatorProfile(profile) {
  localStorage.setItem('story_creator_profile', JSON.stringify(profile || {}))
  const nickname = String(profile?.nickname || '').trim()
  if (nickname) {
    try {
      const session = JSON.parse(localStorage.getItem('story_session') || '{}')
      session.tenant_name = nickname.endsWith('的创作空间') ? nickname : `${nickname}的创作空间`
      localStorage.setItem('story_session', JSON.stringify(session))
    } catch {
      // 损坏的旧会话会在下一次登录时重建。
    }
  }
  window.dispatchEvent(new CustomEvent('story:profile-updated', { detail: profile || {} }))
}

/** @param {{ access_token: string, tenant_id?: string | number, user?: object }} payload */
export function saveStorySession(payload) {
  localStorage.setItem('athletereel_token', payload.access_token)
  if (payload.tenant_id) localStorage.setItem('tenant_id', String(payload.tenant_id))
  localStorage.setItem('story_session', JSON.stringify(payload.user || {}))
  window.dispatchEvent(new Event('story:session-changed'))
}

export function clearStorySession() {
  localStorage.removeItem('athletereel_token')
  localStorage.removeItem('tenant_id')
  localStorage.removeItem('story_session')
  localStorage.removeItem('story_creator_profile')
  localStorage.removeItem(LEGACY_COMPSHARE_H3_SETTINGS_KEY)
  localStorage.removeItem(COMPSHARE_H3_TASKS_KEY)
  window.dispatchEvent(new Event('story:session-changed'))
}
