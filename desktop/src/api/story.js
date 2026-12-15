// @ts-check
import { createStudioClient } from '../../shared/contracts/studio.mjs'
import { request } from './transport.js'
import { stageApi } from './stage.js'
import { projectsApi } from './projects.js'
import { assetsApi } from './assets.js'
import { editingApi } from './editing.js'
import { generationApi, loadCompshareH3Settings } from './generation.js'
export {
  compshareH3Settings,
  applyCompshareH3Status,
  isCompshareH3Enabled,
} from './compshare-h3.js'
export {
  hasStorySession,
  storySession,
  storyCreatorProfile,
  saveStoryCreatorProfile,
  saveStorySession,
  clearStorySession,
} from './session.js'

export {
  loadCompshareH3Settings,
  createCompshareH3Video,
  getCompshareH3Video,
  syncCompshareH3SegmentVideo,
} from './generation.js'

/** @type {import('../../shared/types/api.d.ts').AuthApi} */
export const authApi = {
  login: (userName, password) =>
    request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ user_name: userName, password, app_key: 'story-lab' }),
    }),
  register: (payload) =>
    request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ ...payload, app_key: 'story-lab' }),
    }),
  sendStoryLoginSms: (phone) =>
    request('/api/auth/sms/send', {
      method: 'POST',
      body: JSON.stringify({ phone, scene: 'register', app_key: 'story-lab' }),
    }),
  storySmsLogin: (phone, smsCode) =>
    request('/api/auth/story/sms-login', {
      method: 'POST',
      body: JSON.stringify({ phone, sms_code: smsCode, app_key: 'story-lab' }),
    }),
  me: () => request('/api/auth/me'),
  resetPassword: (newPassword) => request('/api/auth/password/reset', {
    method: 'POST', body: JSON.stringify({ new_password: newPassword }),
  }),
  storyMcpTokens: () => request('/api/auth/story-mcp-tokens'),
  createStoryMcpToken: (payload) => request('/api/auth/story-mcp-tokens', {
    method: 'POST', body: JSON.stringify(payload),
  }),
  storyMcpTokenSecret: (tokenId) => request(`/api/auth/story-mcp-tokens/${tokenId}/secret`, { method: 'POST' }),
  updateStoryMcpTokenExpiry: (tokenId, expiresInDays) => request(`/api/auth/story-mcp-tokens/${tokenId}/expiry`, {
    method: 'PATCH', body: JSON.stringify({ expiresInDays }),
  }),
  revokeStoryMcpToken: (tokenId) => request(`/api/auth/story-mcp-tokens/${tokenId}`, { method: 'DELETE' }),
}

/** @type {import('../../shared/types/api.d.ts').StoryApi} */
export const storyApi = {
  ...createStudioClient(request),
  ...stageApi,
  ...projectsApi,
  ...assetsApi,
  ...editingApi,
  ...generationApi,
  aiSettings: () => request('/api/local/settings'),
  saveAiSettings: (payload) => request('/api/local/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  listAiModels: (connection) => request('/api/local/models', { method: 'POST', body: JSON.stringify(connection) }),
  readAiKey: (kind) => request('/api/local/settings/key', { method: 'POST', body: JSON.stringify({kind}) }),
  testTextConnection: (connection = {}) => request('/api/local/test', { method: 'POST', body: JSON.stringify(connection) }),
  testVgenvConnection: (vgenvApiKey) => request('/api/local/vgenv/test', { method: 'POST', body: JSON.stringify({ vgenvApiKey }) }),
  productionRules: () => request('/api/local/production-rules'),
  saveProductionRules: (payload) => request('/api/local/production-rules', {
    method: 'PUT', body: JSON.stringify(payload),
  }),
  sounds: () => request('/api/story/sound-library'),
  uploadSound(file) {
    const body = new FormData()
    body.set('file', file)
    return request('/api/story/sound-library', { method: 'POST', body })
  },
  shareSound: mediaId => request('/api/story/sound-library', { method: 'POST', body: JSON.stringify({ mediaId }) }),
  editSound: (id, fields) => request(`/api/story/sound-library/${id}`, { method: 'PUT', body: JSON.stringify(fields) }),
  removeSound: id => request(`/api/story/sound-library/${id}`, { method: 'DELETE' }),
  useSound: (id, episodeId) => request(`/api/story/sound-library/${id}/use`, { method: 'POST', body: JSON.stringify({ episodeId }) }),
  profile: () => request('/api/story/profile'),
  updateProfile: (payload) => request('/api/story/profile', {
    method: 'PATCH', body: JSON.stringify(payload),
  }),
  compshareH3Provider: () => loadCompshareH3Settings(),
  aiCredentials: () => request('/api/story/ai-credentials'),
  saveAiCredentials: (payload) => request('/api/story/ai-credentials', {
    method: 'PUT', body: JSON.stringify(payload),
  }),
  verifyAiCredentials: () => request('/api/story/ai-credentials/verify', { method: 'POST' }),
  setAiCredentialMode: (enabled) => request('/api/story/ai-credentials/mode', {
    method: 'PATCH', body: JSON.stringify({ enabled }),
  }),
  deleteAiCredentials: () => request('/api/story/ai-credentials', { method: 'DELETE' }),
  wallet: () => request('/api/story/wallet'),
  walletTransactions: (limit = 50) => request(`/api/story/wallet/transactions?${new URLSearchParams({ limit: String(limit) })}`),
  videoCostEstimate: (payload) => request('/api/story/wallet/video-estimate', {
    method: 'POST', body: JSON.stringify(payload),
  }),
}
