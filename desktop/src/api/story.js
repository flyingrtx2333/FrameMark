import { unpackEpisode } from '../../desktop/episode-transfer.mjs'

function currentTenantId() {
  return localStorage.getItem('tenant_id') || import.meta.env.VITE_STORY_DEV_TENANT_ID || '1'
}
function authToken() {
  return localStorage.getItem('athletereel_token') || ''
}

const COMPSHARE_H3_TASKS_KEY = 'story_compshare_h3_tasks'
const LEGACY_COMPSHARE_H3_SETTINGS_KEY = 'story_compshare_h3_settings'
let compshareH3Status = {
  configured: false,
  enabled: false,
  validation_status: 'UNCONFIGURED',
  credential_mode: 'PLATFORM_H3',
}

function readLocalJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '')
    return value && typeof value === 'object' ? value : fallback
  } catch {
    return fallback
  }
}

export function compshareH3Settings() {
  return { ...compshareH3Status }
}

export function applyCompshareH3Status(status) {
  compshareH3Status = {
    configured: Boolean(status?.configured),
    enabled: Boolean(status?.enabled),
    validation_status: String(status?.validation_status || 'UNCONFIGURED'),
    validation_error: status?.validation_error || null,
    provider_key: String(status?.provider_key || 'compshare'),
    credential_mode: 'PLATFORM_H3',
    updated_at: status?.updated_at || null,
  }
  window.dispatchEvent(new CustomEvent('story:compshare-h3-updated', { detail: compshareH3Settings() }))
  return compshareH3Settings()
}

export async function loadCompshareH3Settings() {
  const status = await request('/api/story/compshare-h3/provider')
  // Older builds stored the user's API key in this browser. Platform Provider
  // mode must never migrate or retain that plaintext value.
  localStorage.removeItem(LEGACY_COMPSHARE_H3_SETTINGS_KEY)
  return applyCompshareH3Status(status)
}

export function isCompshareH3Enabled() {
  const settings = compshareH3Settings()
  return settings.configured && settings.enabled
}

function updateCompshareH3Task(task) {
  const items = readLocalJson(COMPSHARE_H3_TASKS_KEY, [])
  const list = Array.isArray(items) ? items.filter((item) => item?.id !== task.id) : []
  list.unshift(task)
  localStorage.setItem(COMPSHARE_H3_TASKS_KEY, JSON.stringify(list.slice(0, 80)))
  return task
}

function normalizeCompshareVideo(task, fallback = {}) {
  const status = String(task?.status || 'queued').toLowerCase()
  const normalizedStatus = {
    queued: 'QUEUED', running: 'RUNNING', succeeded: 'SUCCEEDED', failed: 'FAILED', cancelled: 'FAILED',
  }[status] || 'PENDING'
  return {
    ...fallback,
    id: `compshare-h3:${task?.id || fallback.provider_task_id || ''}`,
    provider_task_id: task?.id || fallback.provider_task_id || '',
    status: normalizedStatus,
    model_name: 'MiniMax-H3',
    resolution: String(task?.resolution || fallback.resolution || '768P').toLowerCase(),
    duration_seconds: Number(task?.duration || fallback.duration_seconds || 5),
    // Keep the project ratio. The provider may report "adaptive" for an image-first task,
    // which is not a usable project aspect ratio for persistence or later exports.
    aspect_ratio: fallback.aspect_ratio || task?.ratio || '9:16',
    output_url: task?.content?.url || fallback.output_url || '',
    error_message: task?.error?.message || fallback.error_message || '',
    direct_provider: 'compshare',
    is_current: true,
    version_no: Number(fallback.version_no || 1),
    created_at: fallback.created_at || new Date().toISOString(),
  }
}

function ensureCompshareH3Enabled() {
  const settings = compshareH3Settings()
  if (!settings.configured || !settings.enabled) throw new Error('平台尚未启用优云智算 MiniMax H3')
}

export async function createCompshareH3Video(payload) {
  ensureCompshareH3Enabled()
  const duration = Number(payload.durationSeconds)
  if (!Number.isInteger(duration) || duration < 4 || duration > 15) throw new Error('优云智算 MiniMax H3 仅支持 4–15 秒视频')
  const resolution = String(payload.resolution || '768P').toUpperCase() === '2K'
    ? '2K'
    : (String(payload.resolution || '').toUpperCase() === '1080P' ? '1080P' : '768P')
  const prompt = String(payload.prompt || '').trim()
  if (!prompt) throw new Error('请先填写视频提示词')
  const content = [{ type: 'text', text: prompt }]
  const firstFrameUrl = String(payload.firstFrameUrl || '').trim()
  const lastFrameUrl = String(payload.lastFrameUrl || '').trim()
  if (lastFrameUrl && !firstFrameUrl) throw new Error('设置尾帧前必须先设置首帧')
  if (lastFrameUrl && lastFrameUrl === firstFrameUrl) throw new Error('首帧和尾帧不能使用同一张画面')
  const frameMode = Boolean(firstFrameUrl)
  const references = frameMode
    ? []
    : [...new Set((payload.referenceImageUrls || []).filter(Boolean))].slice(0, 9)
  const videoReferences = frameMode
    ? []
    : (payload.referenceVideos || []).filter((item) => item?.url).slice(0, 3)
  if (videoReferences.some((item) => Number(item.durationSeconds || 0) < 2 || Number(item.durationSeconds || 0) > 15)) {
    throw new Error('每个参考视频片段必须为 2–15 秒')
  }
  const referenceVideoDuration = videoReferences.reduce((sum, item) => sum + Number(item.durationSeconds || 0), 0)
  if (referenceVideoDuration > 15) throw new Error('参考视频总时长不能超过 15 秒')
  if (frameMode) {
    content.push({ type: 'image_url', image_url: { url: firstFrameUrl }, role: 'first_frame' })
    if (lastFrameUrl) content.push({ type: 'image_url', image_url: { url: lastFrameUrl }, role: 'last_frame' })
  } else {
    references.forEach((url) => content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' }))
    videoReferences.forEach((item) => content.push({
      type: 'video_url', video_url: { url: item.url }, role: 'reference_video',
    }))
  }
  const response = await request('/api/story/compshare-h3/video-generations', {
    method: 'POST',
    body: JSON.stringify({
      idempotencyKey: crypto.randomUUID?.() || `story-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      model: 'MiniMax-H3', content, resolution, duration,
      ratio: frameMode ? 'adaptive' : (payload.aspectRatio || '9:16'),
      useContextIr: true,
      aigcWatermark: false,
    }),
  })
  const taskId = String(response?.task_id || response?.task?.id || '')
  if (!taskId) throw new Error('优云智算未返回视频任务 ID')
  return updateCompshareH3Task(normalizeCompshareVideo(response?.task || { id: taskId, status: 'queued' }, {
    provider_task_id: taskId,
    segment_id: payload.segmentId || '',
    resolution,
    duration_seconds: duration,
    aspect_ratio: payload.aspectRatio || '9:16',
    version_no: payload.versionNo || 1,
    video_reference_asset_id: payload.videoReferenceAssetId || '',
    first_frame_input: payload.firstFrameInput || null,
    last_frame_input: payload.lastFrameInput || null,
    reference_assets: payload.referenceAssets || [],
    credential_mode: 'PLATFORM_H3',
  }))
}

export async function getCompshareH3Video(videoId, fallback = {}) {
  ensureCompshareH3Enabled()
  const taskId = String(videoId || '').replace(/^compshare-h3:/, '')
  if (!taskId) throw new Error('优云智算视频任务不存在')
  const stored = {
    ...fallback,
    ...((readLocalJson(COMPSHARE_H3_TASKS_KEY, []) || []).find((item) => item?.provider_task_id === taskId) || {}),
  }
  const legacy = stored.credential_mode !== 'PLATFORM_H3'
  const response = await request(
    `/api/story/compshare-h3/video-generations/${encodeURIComponent(taskId)}${legacy ? '?legacy=true' : ''}`,
  )
  return updateCompshareH3Task(normalizeCompshareVideo(response?.task, {
    ...stored,
    credential_mode: legacy ? 'LOCAL_COMPSHARE' : 'PLATFORM_H3',
  }))
}

export async function syncCompshareH3SegmentVideo(segmentId, task) {
  const status = {
    PENDING: 'queued',
    QUEUED: 'queued',
    RUNNING: 'running',
    SUCCEEDED: 'succeeded',
    FAILED: 'failed',
  }[String(task.status || '').toUpperCase()] || 'queued'
  const record = await request(`/api/story/segments/${segmentId}/external-videos`, {
    method: 'PUT',
    body: JSON.stringify({
      providerTaskId: task.provider_task_id,
      status,
      resolution: String(task.resolution || '768P').toUpperCase(),
      durationSeconds: Number(task.duration_seconds || 5),
      aspectRatio: task.aspect_ratio || '9:16',
      usePreviousTail: Boolean(task.use_previous_tail),
      continuityMode: task.continuity_mode || 'REFERENCE',
      continuityFrameUrl: task.continuity_frame_url || '',
      continuityFrameUrls: task.continuity_frame_urls || [],
      continuityFrames: task.continuity_frames || [],
      frameInputs: [task.first_frame_input, task.last_frame_input].filter(Boolean),
      referenceAssets: task.reference_assets || [],
      videoReferenceAssetId: task.video_reference_asset_id || null,
      outputUrl: task.output_url || '',
      errorMessage: task.error_message || '',
      credentialMode: task.credential_mode || 'PLATFORM_H3',
    }),
  })
  return updateCompshareH3Task({
    ...task,
    story_video_id: record.id,
    version_no: Number(record.version_no || task.version_no || 1),
    server_status: record.status,
  })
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

async function request(path, options = {}) {
  const isForm = options.body instanceof FormData
  const token = authToken()
  const requestOptions = { ...options }; delete requestOptions.responseType
  const response = await fetch(path, {
    ...requestOptions,
    headers: {
      ...(isForm ? {} : { 'Content-Type': 'application/json' }),
      'X-Tenant-Id': currentTenantId(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    const error = new Error(payload.detail || `请求失败（${response.status}）`)
    error.status = response.status
    if (response.status === 401 && !['/api/auth/login', '/api/auth/register', '/api/auth/story/sms-login'].includes(path)) {
      clearStorySession()
      window.dispatchEvent(new CustomEvent('story:unauthorized'))
    }
    throw error
  }
  return options.responseType === 'blob' ? response.blob() : response.json()
}

async function requestNdjson(path, options = {}, onEvent = null) {
  const isForm = options.body instanceof FormData
  const token = authToken()
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(isForm ? {} : { 'Content-Type': 'application/json' }),
      Accept: 'application/x-ndjson',
      'X-Tenant-Id': currentTenantId(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  })
  if (!response.ok || !response.body) {
    const payload = await response.json().catch(() => ({}))
    const error = new Error(payload.detail || `请求失败（${response.status}）`)
    error.status = response.status
    if (response.status === 401) {
      clearStorySession()
      window.dispatchEvent(new CustomEvent('story:unauthorized'))
    }
    throw error
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffered = ''
  while (true) {
    const { done, value } = await reader.read()
    buffered += decoder.decode(value || new Uint8Array(), { stream: !done })
    const lines = buffered.split('\n')
    buffered = lines.pop() || ''
    for (const line of lines) {
      if (!line.trim()) continue
      const event = JSON.parse(line)
      onEvent?.(event)
      if (event.type === 'result') return event.data || {}
      if (event.type === 'error') {
        const error = new Error(event.message || '提示词优化失败')
        error.status = Number(event.status) || 502
        throw error
      }
    }
    if (done) break
  }
  throw new Error('提示词优化连接意外结束')
}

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

export const storyApi = {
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
  stage3d: id => request(`/api/story/episodes/${id}/stage3d`),
  stageCornea: (project, asset, options) => request(`/api/story/projects/${project}/assets-3d/${asset}/cornea`, {
    method: 'POST', body: JSON.stringify(options),
  }),
  stageCharacter: (project, asset) => request(`/api/story/projects/${project}/assets-3d/${asset}/character`),
  stageLibrary: (id, project = '') => request(`/api/story/episodes/${id}/stage3d/library${project ? '/' + project : ''}`),
  copyStageAsset: (id, project, itemId) => request(`/api/story/episodes/${id}/stage3d/library/${project}`, {method:'POST',body:JSON.stringify({itemId})}),
  saveStage: (id, payload) => request(`/api/story/episodes/${id}/stage3d`, { method:'PUT', body:JSON.stringify(payload) }),
  stageBackends: id => request(`/api/story/episodes/${id}/stage3d/backends`),
  stageMaster: (id,key) => request(`/api/story/episodes/${id}/stage3d/masters/${key}`),
  processMaster: (id,key,action,data) => request(`/api/story/episodes/${id}/stage3d/masters/${key}/${action}`,{method:'POST',body:JSON.stringify(data)}),
  stageHistory: id => request(`/api/story/episodes/${id}/stage3d/history`),
  restoreStage: (id, version, payload) => request(`/api/story/episodes/${id}/stage3d/history/${version}`, { method:'POST', body:JSON.stringify(payload) }),
  uploadStageAsset: (projectId,file) => request(`/api/story/projects/${projectId}/assets-3d?${new URLSearchParams({name:file.name})}`, {
    method:'POST',body:file,headers:{'Content-Type':'application/octet-stream'},
  }),
  saveStagePrefab: (id,payload) => request(`/api/story/episodes/${id}/stage3d/prefabs`,{method:'POST',body:JSON.stringify(payload)}),
  deleteStagePrefab: (id,item) => request(`/api/story/episodes/${id}/stage3d/prefabs/${item}`,{method:'DELETE'}),
  renderStage: (id, payload) => request(`/api/story/episodes/${id}/stage3d/renders`, {method:'POST',body:JSON.stringify(payload)}),
  controlStageRender: (id, job, action) => request(`/api/story/episodes/${id}/stage3d/renders/${job}/${action}`,{method:'POST'}),
  workbenchVoices: () => request('/api/story/workbench/voices'),
  workbenchVoicePreview: (id, payload) => request(`/api/story/episodes/${id}/workbench/voices/preview`, { method: 'POST', body: JSON.stringify(payload) }),
  workbenchVoiceUpload: (id, file) => { const body = new FormData(); body.append('file', file); return request(`/api/story/episodes/${id}/workbench/voices/upload`, { method: 'POST', body }) },
  workbench: (episodeId) => request(`/api/story/episodes/${episodeId}/workbench`),
  saveFilm: (episodeId, revision, film) => request(`/api/story/episodes/${episodeId}/workbench`, {method:'PATCH', body:JSON.stringify({revision, film})}),
  saveWorkbench: (episodeId, payload) => request(`/api/story/episodes/${episodeId}/workbench`, { method: 'PUT', body: JSON.stringify(payload) }),
  saveWorkbenchAppearances: (episodeId, characterId, payload) => request(`/api/story/episodes/${episodeId}/workbench/characters/${characterId}/appearances`, { method: 'PUT', body: JSON.stringify(payload) }),
  workbenchRemoveBackground: (episodeId, file) => { const form=new FormData();form.append('file',file);return request(`/api/story/episodes/${episodeId}/workbench/remove-background`,{method:'POST',body:form,responseType:'blob'}) },
  workbenchFilmAssets: episodeId => request(`/api/story/episodes/${episodeId}/workbench/film-assets`),
  workbenchFilmExports: (episodeId,scope='episode') => request(`/api/story/episodes/${episodeId}/workbench/film-exports?scope=${scope}`),
  uploadWorkbenchFilmAsset: (episodeId,file,kind) => { const form=new FormData();form.append('file',file);return request(`/api/story/episodes/${episodeId}/workbench/film-assets${kind ? `?kind=${kind}` : ''}`,{method:'POST',body:form}) },
  cancelWorkbenchMedia: (episodeId,jobId) => request(`/api/story/episodes/${episodeId}/workbench/media-jobs/${jobId}/cancel`,{method:'POST'}),
  workbenchHistory: (episodeId, scope) => request(`/api/story/episodes/${episodeId}/workbench/history?${new URLSearchParams({ scope, summary:true })}`),
  workbenchRevision: (episodeId, id) => request(`/api/story/episodes/${episodeId}/workbench/history/${id}`),
  saveWorkbenchRevision: (episodeId, payload) => request(`/api/story/episodes/${episodeId}/workbench/history?summary=true`, { method: 'POST', body: JSON.stringify(payload) }),
  restoreWorkbenchRevision: (episodeId, id) => request(`/api/story/episodes/${episodeId}/workbench/history/${id}/restore`, { method: 'POST' }),
  previewShotImport: (episodeId, file) => { const form = new FormData(); form.append('file', file); return request(`/api/story/episodes/${episodeId}/workbench/import/preview`, { method: 'POST', body: form }) },
  importShots: (episodeId, rows) => request(`/api/story/episodes/${episodeId}/workbench/import`, { method: 'POST', body: JSON.stringify({ rows, confirmReplace: true }) }),
  copySegment: (segmentId) => request(`/api/story/segments/${segmentId}/copy`, { method: 'POST' }),
  createEpisode: (projectId, title) => request(`/api/story/projects/${projectId}/episodes`, { method: 'POST', body: JSON.stringify({ title }) }),
  renameProjectCast: (projectId, id, name, description) => request(`/api/story/projects/${projectId}/cast/${id}/name`, { method: 'PATCH', body: JSON.stringify({ name, description }) }),
  projectCast: (projectId) => request(`/api/story/projects/${projectId}/cast`),
  createProjectCast: (projectId, payload) => request(`/api/story/projects/${projectId}/cast`, { method: 'POST', body: JSON.stringify(payload) }),
  updateProjectCast: (projectId, id, payload) => request(`/api/story/projects/${projectId}/cast/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteProjectCast: (projectId, id) => request(`/api/story/projects/${projectId}/cast/${id}`, { method: 'DELETE' }),
  attachWorkbenchAsset: (episodeId, payload) => request(`/api/story/episodes/${episodeId}/workbench/assets/attach`, { method: 'POST', body: JSON.stringify(payload) }),
  workbenchImageSource: (episodeId, url) => url.startsWith('/media/') ? request(url, {responseType:'blob'}) : request(`/api/story/episodes/${episodeId}/workbench/image-source`, {method:'POST',body:JSON.stringify({url}),responseType:'blob'}),
  bindWorkbenchImage: (episodeId, segmentId, payload) => request(`/api/story/episodes/${episodeId}/workbench/images/${segmentId}`, {method:'POST',body:JSON.stringify(payload)}),
  washShotFrame: (segmentId, url) => request(`/api/story/segments/${segmentId}/wash-frame`, { method: 'POST', body: JSON.stringify({ url }) }),
  setFrameWashTag: (mediaId, isWashed) => request(`/api/story/media/${mediaId}/wash-tag`, { method: 'PATCH', body: JSON.stringify({ isWashed }) }),
  workbenchMedia: (episodeId, payload) => request(`/api/story/episodes/${episodeId}/workbench/media`, { method: 'POST', body: JSON.stringify(payload) }),
  applyWorkbenchMedia: (episodeId, mediaId) => request(`/api/story/episodes/${episodeId}/workbench/media/${mediaId}/apply`, {method:'POST'}),
  cancelVideo: (projectId, segmentId, videoId) => request(`/api/story/projects/${projectId}/segments/${segmentId}/videos/${videoId}/cancel`, { method: 'POST', body: JSON.stringify({ reason: '用户取消视频生成' }) }),
  assets: (params = {}) => request(`/api/story/assets?${new URLSearchParams(params)}`),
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
  walletTransactions: (limit = 50) => request(`/api/story/wallet/transactions?${new URLSearchParams({ limit })}`),
  videoCostEstimate: (payload) => request('/api/story/wallet/video-estimate', {
    method: 'POST', body: JSON.stringify(payload),
  }),
  bootstrap: () => request('/api/story/bootstrap'),
  projects: (keyword = '') => request(`/api/story/projects?${new URLSearchParams({ keyword })}`),
  projectCards: (keyword = '') => request(`/api/story/projects?${new URLSearchParams({ keyword, view: 'cards' })}`),
  projectNavigation: () => request('/api/story/projects?navigation_only=true'),
  project: (projectId) => request(`/api/story/projects/${projectId}`),
  episode: (episodeId) => request(`/api/story/episodes/${episodeId}?compact=true`).then(unpackEpisode),
  shotVideoState: (episodeId) => request(`/api/story/episodes/${episodeId}/shot-video-state`),
  createProject: (payload) => request('/api/story/projects', { method: 'POST', body: JSON.stringify(payload) }),
  createComicProject: (payload) => request('/api/story/comic-projects', { method: 'POST', body: JSON.stringify(payload) }),
  comicOptions: () => request('/api/story/comic-options'),
  retryComicAnalysis: (episodeId) => request(`/api/story/episodes/${episodeId}/comic-analysis`, { method: 'POST' }),
  updateProject: (projectId, payload) =>
    request(`/api/story/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteProject: (projectId) => request(`/api/story/projects/${projectId}`, { method: 'DELETE' }),
  saveScript: (episodeId, content) =>
    request(`/api/story/episodes/${episodeId}/script`, { method: 'PUT', body: JSON.stringify({ content }) }),
  analyzeScript: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/scripts/analyze`, { method: 'POST', body: JSON.stringify(payload) }),
  generateScript: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/scripts/generate`, { method: 'POST', body: JSON.stringify(payload) }),
  generateStoryboard: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/scripts/storyboard`, { method: 'POST', body: JSON.stringify(payload) }),
  reviewScriptCast: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/scripts/cast`, { method: 'POST', body: JSON.stringify(payload) }),
  characters: ({ latestOnly = false } = {}) => request(`/api/story/characters?${new URLSearchParams({ latest_only: latestOnly, project_names_only: true })}`),
  createCharacter: (payload) => request('/api/story/characters', { method: 'POST', body: JSON.stringify(payload) }),
  updateCharacter: (characterId, payload) =>
    request(`/api/story/characters/${characterId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  updateArkPresetPreview: (characterId, payload) =>
    request(`/api/story/characters/${characterId}/ark-preset-preview`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteCharacter: (characterId) => request(`/api/story/characters/${characterId}`, { method: 'DELETE' }),
  importArkPresetCharacter: (payload) =>
    request('/api/story/characters/ark-presets', { method: 'POST', body: JSON.stringify(payload) }),
  createCharacterVersion: (characterId, payload) =>
    request(`/api/story/characters/${characterId}/versions`, { method: 'POST', body: JSON.stringify(payload) }),
  updateCharacterVersion: (versionId, payload) =>
    request(`/api/story/character-versions/${versionId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  generateCharacterView: (versionId, view, projectId) =>
    request(`/api/story/character-versions/${versionId}/generate`, {
      method: 'POST', body: JSON.stringify({ view, projectId }),
    }),
  lockCharacterVersion: (versionId, { createVirtualAsset = true } = {}) =>
    request(`/api/story/character-versions/${versionId}/lock?${new URLSearchParams({
      create_virtual_asset: String(Boolean(createVirtualAsset)),
    })}`, { method: 'POST' }),
  createCharacterVirtualAsset: (versionId) =>
    request(`/api/story/character-versions/${versionId}/virtual-asset`, {
      method: 'POST', body: JSON.stringify({ confirmRights: true }),
    }),
  createAllCharacterVirtualAssets: () =>
    request('/api/story/characters/virtual-assets/batch', { method: 'POST' }),
  migrateCharacterVirtualAssets: () =>
    request('/api/story/characters/virtual-assets/migrate-current-account', { method: 'POST' }),
  setCharacterArkAsset: (versionId, payload) =>
    request(`/api/story/character-versions/${versionId}/ark-asset`, { method: 'PUT', body: JSON.stringify(payload) }),
  removeCharacterArkAsset: (versionId) =>
    request(`/api/story/character-versions/${versionId}/ark-asset`, { method: 'DELETE' }),
  stylePresets: () => request('/api/story/style-presets'),
  styleLibrary: (keyword = '') => request(`/api/story/style-library?${new URLSearchParams({ keyword })}`),
  createLibraryStyle: (payload) => request('/api/story/style-library', { method: 'POST', body: JSON.stringify(payload) }),
  updateLibraryStyle: (styleId, payload) =>
    request(`/api/story/style-library/${styleId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteLibraryStyle: (styleId) => request(`/api/story/style-library/${styleId}`, { method: 'DELETE' }),
  createStyleVersion: (styleId, payload) =>
    request(`/api/story/style-library/${styleId}/versions`, { method: 'POST', body: JSON.stringify(payload) }),
  bindProjectStyle: (projectId, styleVersionId) =>
    request(`/api/story/projects/${projectId}/style`, { method: 'PUT', body: JSON.stringify({ styleVersionId }) }),
  bindCast: (projectId, castId, characterVersionId) =>
    request(`/api/story/projects/${projectId}/cast/${castId}`, {
      method: 'PUT', body: JSON.stringify({ characterVersionId }),
    }),
  generateCastCharacter: (episodeId, castId, lookId) =>
    request(`/api/story/episodes/${episodeId}/cast/${castId}/generate-character`, { method: 'POST', ...(lookId ? {body:JSON.stringify({lookId})} : {}) }),
  createStyle: (projectId, payload) =>
    request(`/api/story/projects/${projectId}/styles`, { method: 'POST', body: JSON.stringify(payload) }),
  updateStyle: (styleId, payload) =>
    request(`/api/story/styles/${styleId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  generateStyle: (styleId) => request(`/api/story/styles/${styleId}/generate`, { method: 'POST' }),
  lockStyle: (styleId) => request(`/api/story/styles/${styleId}/lock`, { method: 'POST' }),
  sceneLibrary: (keyword = '') => request(`/api/story/scene-library?${new URLSearchParams({ keyword, project_names_only: true })}`),
  createLibraryScene: (payload) => request('/api/story/scene-library', { method: 'POST', body: JSON.stringify(payload) }),
  updateLibraryScene: (sceneId, payload) =>
    request(`/api/story/scene-library/${sceneId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteLibraryScene: (sceneId) => request(`/api/story/scene-library/${sceneId}`, { method: 'DELETE' }),
  createSceneVersion: (sceneId, payload) =>
    request(`/api/story/scene-library/${sceneId}/versions`, { method: 'POST', body: JSON.stringify(payload) }),
  updateSceneVersion: (versionId, payload) =>
    request(`/api/story/scene-versions/${versionId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteSceneVersion: (versionId) => request(`/api/story/scene-versions/${versionId}`, { method: 'DELETE' }),
  generateScene: (versionId, options = {}) => request(`/api/story/scene-versions/${versionId}/generate`, { method: 'POST', body: JSON.stringify(options) }),
  lockScene: (versionId) => request(`/api/story/scene-versions/${versionId}/lock`, { method: 'POST' }),
  previewProxy: (url,signal) => request('/api/story/media/preview-proxy', {signal,method:'POST', body:JSON.stringify({url})}),
  videoInfo: (url) => request(`/api/story/media/video-info?${new URLSearchParams({ url })}`),
  uploadMedia: (file, assetType, projectId = '') => {
    const form = new FormData()
    form.append('file', file)
    const params = new URLSearchParams({ asset_type: assetType })
    if (projectId) params.set('project_id', projectId)
    return request(`/api/story/media/uploads?${params}`, { method: 'POST', body: form })
  },
  updateSegment: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  addSegmentCharacter: (segmentId, projectCharacterId) =>
    request(`/api/story/segments/${segmentId}/characters`, {
      method: 'PUT', body: JSON.stringify({ projectCharacterId }),
    }),
  removeSegmentCharacter: (segmentId, projectCharacterId) =>
    request(`/api/story/segments/${segmentId}/characters/${projectCharacterId}`, { method: 'DELETE' }),
  bindSegmentScene: (segmentId, sceneVersionId, mediaId) =>
    request(`/api/story/segments/${segmentId}/scene`, {
      method: 'PUT', body: JSON.stringify({ sceneVersionId: sceneVersionId || null, mediaId }),
    }),
  bindEpisodeSegmentScenes: (episodeId, segmentIds, sceneVersionId, mediaId) =>
    request(`/api/story/episodes/${episodeId}/segment-scenes`, {
      method: 'PUT',
      body: JSON.stringify({ segmentIds, sceneVersionId: sceneVersionId || null, mediaId }),
    }),
  createSegment: (episodeId, afterSegmentId = '', durationSeconds = null) =>
    request(`/api/story/episodes/${episodeId}/segments`, {
      method: 'POST', body: JSON.stringify({
        afterSegmentId: afterSegmentId || null,
        durationSeconds: Number(durationSeconds) || null,
      }),
    }),
  deleteSegment: (segmentId) => request(`/api/story/segments/${segmentId}`, { method: 'DELETE' }),
  reorderSegments: (episodeId, segmentIds, expectedOrder) =>
    request(`/api/story/episodes/${episodeId}/segments/order`, {
      method: 'PUT', body: JSON.stringify({ segmentIds, expectedOrder }),
    }),
  mergeSegment: (segmentId, direction) => request(`/api/story/segments/${segmentId}/merge`, {
    method: 'POST', body: JSON.stringify({ direction }),
  }),
  aiWriteSegments: (episodeId, payload) =>
    request(`/api/story/episodes/${episodeId}/segments/ai-write`, { method: 'POST', body: JSON.stringify(payload) }),
  agentChats: () => request('/api/story/creative-agent'),
  submitAgentTask: payload => request('/api/story/creative-agent/submissions', { method: 'POST', body: JSON.stringify(payload) }),
  createAgentChat: (context = {}) => request('/api/story/creative-agent', { method: 'POST', body: JSON.stringify(context) }),
  pollAgentChat: (id, since) => request(`/api/story/creative-agent/${id}?${new URLSearchParams({ since })}`),
  agentChat: (id) => request(`/api/story/creative-agent/${id}`),
  sendAgentMessage: (id, payload) =>
    request(`/api/story/creative-agent/${id}/messages`, { method: 'POST', body: JSON.stringify(payload) }),
  compactAgentChat: (id) => request(`/api/story/creative-agent/${id}/compact`, { method: 'POST' }),
  decideAgentAction: (id, actionId, decision, retryToken, referenceKey, portraitIds) =>
    request(`/api/story/creative-agent/${id}/actions/${actionId}`, { method: 'POST', body: JSON.stringify({ decision, retryToken, referenceKey, portraitIds }) }),
  generateStoryboards: (episodeId) =>
    request(`/api/story/episodes/${episodeId}/storyboards/generate`, { method: 'POST' }),
  regenerateSegment: (segmentId, chain = false, payload = null) =>
    request(`/api/story/segments/${segmentId}/${chain ? 'regenerate-chain' : 'regenerate'}`, {
      method: 'POST', body: payload ? JSON.stringify(payload) : undefined,
    }),
  approveFrame: (segmentId) => request(`/api/story/segments/${segmentId}/approve-frame`, { method: 'POST' }),
  imageOptions: () => request('/api/story/image-options'),
  videoOptions: () => request('/api/story/video-options'),
  quickVideos: (limit = 12) => request(`/api/story/quick-videos?${new URLSearchParams({ limit })}`),
  quickVideoConversation: ({ limit = 1, cursor = null } = {}) => {
    const params = new URLSearchParams({ limit })
    if (cursor?.created_at && cursor?.id) {
      params.set('before_created_at', cursor.created_at)
      params.set('before_id', cursor.id)
    }
    return request(`/api/story/quick-videos/conversation?${params}`)
  },
  quickVideoHistory: (params = {}) => request(`/api/story/quick-videos/history?${new URLSearchParams(params)}`),
  generationHistory: (params = {}) => request(`/api/story/generation-history?${new URLSearchParams(params)}`),
  quickVideo: (videoId) => request(`/api/story/quick-videos/${videoId}`),
  deleteQuickVideo: (videoId) => request(`/api/story/quick-videos/${videoId}`, { method: 'DELETE' }),
  polishQuickVideo: (payload, onEvent) => requestNdjson('/api/story/quick-videos/polish/stream', {
    method: 'POST', body: JSON.stringify(payload),
  }, onEvent),
  quickVideoPolishAudits: (params = {}) => request(`/api/story/quick-videos/polish-audits?${new URLSearchParams(params)}`),
  generateQuickVideo: (payload) => request('/api/story/quick-videos', {
    method: 'POST', body: JSON.stringify(payload),
  }),
  generateVideo: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/videos`, { method: 'POST', body: JSON.stringify(payload) }),
  previewVideoPrompt: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/video-prompt-preview`, { method: 'POST', body: JSON.stringify(payload) }),
  optimizeVideoPrompt: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/video-prompt-optimize`, { method: 'POST', body: JSON.stringify(payload) }),
  generateCompshareH3Video: (payload) => createCompshareH3Video(payload),
  syncCompshareH3SegmentVideo: (segmentId, task) => syncCompshareH3SegmentVideo(segmentId, task),
  selectContinuityFrame: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/continuity-frame`, { method: 'POST', body: JSON.stringify(payload) }),
  continuityVideos: (segmentId, { projectId = '', keyword = '' } = {}) => request(
    `/api/story/segments/${segmentId}/continuity-videos?${new URLSearchParams({ project_id: projectId, keyword })}`,
  ).then((data) => (Array.isArray(data) ? data : data?.items || [])),
  referenceVideos: (segmentId, { projectId = '', keyword = '' } = {}) => request(
    `/api/story/segments/${segmentId}/reference-videos?${new URLSearchParams({ project_id: projectId, keyword })}`,
  ).then((data) => (Array.isArray(data) ? data : data?.items || [])),
  selectReferenceVideoClip: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/reference-video-clip`, { method: 'POST', body: JSON.stringify(payload) }),
  updateSegmentVideoSettings: (segmentId, payload) =>
    request(`/api/story/segments/${segmentId}/video-settings`, { method: 'PATCH', body: JSON.stringify(payload) }),
  segmentVideoHistory: (segmentId) => request(`/api/story/segments/${segmentId}/videos`),
  saveVideoNote: (segmentId, videoId, note) =>
    request(`/api/story/segments/${segmentId}/videos/${videoId}/note`, {
      method: 'PUT', body: JSON.stringify({ note }),
    }),
  selectSegmentVideo: (segmentId, videoId) =>
    request(`/api/story/segments/${segmentId}/videos/${videoId}/current`, { method: 'PUT' }),
  interpolateSegmentVideo: (segmentId, videoId, fps, historyOnly) =>
    request(`/api/story/segments/${segmentId}/videos/${videoId}/interpolate`, {
      method: 'POST', body: JSON.stringify({ fps, historyOnly }),
    }),
  interpolateEpisodeVideos: (episodeId, targets, fps) =>
    request(`/api/story/episodes/${episodeId}/video-interpolations`, {
      method: 'POST', body: JSON.stringify({ targets, fps }),
    }),
  submitVideoUpscale: (episodeId, payload) => request(`/api/story/episodes/${episodeId}/video-upscales`, {
    method: 'POST', body: JSON.stringify(payload),
  }),
  editSegmentVideo: (segmentId, videoId, payload) =>
    request(`/api/story/segments/${segmentId}/videos/${videoId}/edits`, {
      method: 'POST', body: JSON.stringify(payload),
    }),
  video: (videoId) => String(videoId || '').startsWith('compshare-h3:')
    ? getCompshareH3Video(videoId)
    : request(`/api/story/videos/${videoId}`),
  job: (jobId) => request(`/api/story/jobs/${jobId}`),
  exportStoryboardPreview: (episodeId, settings) => request(`/api/story/episodes/${episodeId}/storyboard-previews`, {
    method: 'POST', body: JSON.stringify(settings),
  }),
  previewFilmExport: (episodeId, film) => request(`/api/story/episodes/${episodeId}/export-preview`, {
    method: 'POST', body: JSON.stringify({ film }),
  }),
  createVideoExport: (episodeId, film = null) => request(`/api/story/episodes/${episodeId}/exports`, {
    method: 'POST', body: JSON.stringify({ confirmExport: true, generateSrt: true, ...(film ? { film } : {}) }),
  }),
  addFilmSubtitles: (episodeId, exportId) => request(`/api/story/episodes/${episodeId}/exports/${exportId}/subtitles`, {
    method: 'POST',
  }),
  episodeCovers: (episodeId) => request(`/api/story/episodes/${episodeId}/covers`),
  generateEpisodeCover: (episodeId, payload) => request(`/api/story/episodes/${episodeId}/covers`, {
    method: 'POST', body: JSON.stringify({ ...payload, confirmGenerate: true }),
  }),
  exportManifest: (episodeId) => request(`/api/story/episodes/${episodeId}/export-manifest`),
}
