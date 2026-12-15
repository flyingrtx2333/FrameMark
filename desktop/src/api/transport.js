// @ts-check
import { authToken, currentTenantId, clearStorySession } from './session.js'

/** @param {string} path @param {RequestInit} options */
async function openResponse(path, options) {
  const headers = new Headers(options.headers)
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  headers.set('X-Tenant-Id', currentTenantId())
  const token = authToken()
  if (token) headers.set('Authorization', 'Bearer ' + token)
  const response = await fetch(path, { ...options, headers })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    /** @type {Error & { status?: number }} */
    const error = new Error(payload.detail || `请求失败（${response.status}）`)
    error.status = response.status
    if (response.status === 401 && !['/api/auth/login', '/api/auth/register', '/api/auth/story/sms-login'].includes(path)) {
      clearStorySession()
      window.dispatchEvent(new CustomEvent('story:unauthorized'))
    }
    throw error
  }
  return response
}

/**
 * @template T
 * @param {string} path
 * @param {RequestInit & { responseType?: 'blob' | 'json' }} [options]
 * @returns {Promise<T>}
 */
export async function request(path, options = {}) {
  const { responseType, ...init } = options
  const response = await openResponse(path, init)
  const data = responseType === 'blob' ? await response.blob() : await response.json()
  return data
}

/**
 * @template T
 * @param {string} path
 * @param {RequestInit} [options]
 * @param {((event: Record<string, unknown>) => void) | null} [onEvent]
 * @returns {Promise<T>}
 */
export async function requestNdjson(path, options = {}, onEvent = null) {
  const headers = new Headers(options.headers)
  headers.set('Accept', 'application/x-ndjson')
  const response = await openResponse(path, { ...options, headers })
  if (!response.body) throw new Error('提示词优化连接意外结束')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffered = ''
  while (true) {
    const { done, value } = await reader.read()
    buffered += decoder.decode(value || new Uint8Array(), { stream: !done })
    const lines = buffered.split('\n')
    buffered = done ? '' : lines.pop() || ''
    for (const line of lines) {
      if (!line.trim()) continue
      const event = JSON.parse(line)
      onEvent?.(event)
      if (event.type === 'result') return event.data || {}
      if (event.type === 'error') {
        /** @type {Error & { status?: number }} */
        const error = new Error(event.message || '提示词优化失败')
        error.status = Number(event.status) || 502
        throw error
      }
    }
    if (done) break
  }
  throw new Error('提示词优化连接意外结束')
}
