// @ts-check

export const COMPSHARE_H3_TASKS_KEY = 'story_compshare_h3_tasks'
export const LEGACY_COMPSHARE_H3_SETTINGS_KEY = 'story_compshare_h3_settings'

/** @import { H3Status, H3Task, H3Input, H3Request } from '../../shared/types/api.d.ts' */
/** @import { VideoTakeRecord } from '../../shared/types/domain.d.ts' */
/** @type {H3Status} */
let compshareH3Status = {
  configured: false,
  enabled: false,
  validation_status: 'UNCONFIGURED',
  credential_mode: 'PLATFORM_H3',
}

/** @param {string} key @param {VideoTakeRecord[]} fallback @returns {VideoTakeRecord[]} */
function readLocalJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '')
    return Array.isArray(value) ? value : fallback
  } catch {
    return fallback
  }
}

export function compshareH3Settings() {
  return { ...compshareH3Status }
}

/** @param {Partial<H3Status>} status */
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

export function isCompshareH3Enabled() {
  const settings = compshareH3Settings()
  return settings.configured && settings.enabled
}

/** @param {VideoTakeRecord} task */
function updateCompshareH3Task(task) {
  const items = readLocalJson(COMPSHARE_H3_TASKS_KEY, [])
  const list = items.filter((item) => item?.id !== task.id)
  list.unshift(task)
  localStorage.setItem(COMPSHARE_H3_TASKS_KEY, JSON.stringify(list.slice(0, 80)))
  return task
}

/** @param {H3Task} task @param {Partial<VideoTakeRecord>} [fallback] @returns {VideoTakeRecord} */
function normalizeCompshareVideo(task, fallback = {}) {
  const status = String(task?.status || 'queued').toLowerCase()
  const statuses = /** @type {Record<string, string>} */ ({
    queued: 'QUEUED', running: 'RUNNING', succeeded: 'SUCCEEDED', failed: 'FAILED', cancelled: 'FAILED',
  })
  const normalizedStatus = statuses[status] || 'PENDING'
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

/** @param {H3Request} request */
export function createCompshareH3Client(request) {
  async function loadCompshareH3Settings() {
    const status = await request('/api/story/compshare-h3/provider')
    // Older builds stored the user's API key in this browser. Platform Provider
    // mode must never migrate or retain that plaintext value.
    localStorage.removeItem(LEGACY_COMPSHARE_H3_SETTINGS_KEY)
    return applyCompshareH3Status(status)
  }

  /** @param {H3Input} payload */
  async function createCompshareH3Video(payload) {
    ensureCompshareH3Enabled()
    const duration = Number(payload.durationSeconds)
    if (!Number.isInteger(duration) || duration < 4 || duration > 15) throw new Error('优云智算 MiniMax H3 仅支持 4–15 秒视频')
    const resolution = String(payload.resolution || '768P').toUpperCase() === '2K'
      ? '2K'
      : (String(payload.resolution || '').toUpperCase() === '1080P' ? '1080P' : '768P')
    const prompt = String(payload.prompt || '').trim()
    if (!prompt) throw new Error('请先填写视频提示词')
    /** @type {Array<Record<string, any>>} */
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
        model: 'MiniMax-H3',
        content,
        resolution,
        duration,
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

  /** @param {string} videoId */
  async function getCompshareH3Video(videoId, fallback = {}) {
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

  /** @param {string} segmentId @param {VideoTakeRecord} task */
  async function syncCompshareH3SegmentVideo(segmentId, task) {
    const statuses = /** @type {Record<string, string>} */ ({
      PENDING: 'queued',
      QUEUED: 'queued',
      RUNNING: 'running',
      SUCCEEDED: 'succeeded',
      FAILED: 'failed',
    })
    const status = statuses[String(task.status || '').toUpperCase()] || 'queued'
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

  return {
    loadCompshareH3Settings,
    createCompshareH3Video,
    getCompshareH3Video,
    syncCompshareH3SegmentVideo,
  }
}
