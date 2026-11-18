function createdAt(value) {
  const timestamp = Date.parse(String(value || ''))
  return Number.isFinite(timestamp) ? timestamp : 0
}

export function orderQuickConversationVideos(items = []) {
  const byId = new Map()
  for (const item of items) {
    if (!item?.id) continue
    byId.set(String(item.id), item)
  }
  return [...byId.values()].sort((left, right) => {
    const timeDifference = createdAt(left.created_at) - createdAt(right.created_at)
    return timeDifference || String(left.id).localeCompare(String(right.id))
  })
}

export function upsertQuickConversationVideo(items = [], video = null) {
  if (!video?.id) return orderQuickConversationVideos(items)
  return orderQuickConversationVideos([...items, video])
}

function asArray(value) {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.trim()) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function asObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.trim()) return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function referenceTypeLabel(purpose, mediaType) {
  return ({
    continuity_frame: '视频尾帧',
    first_frame: '首帧',
    last_frame: '尾帧',
    character: '角色图',
    scene: '场景图',
    style: '风格图',
    motion_reference: '参考视频',
    custom_reference: '参考图片',
  })[purpose] || (mediaType === 'video' ? '参考视频' : (mediaType === 'audio' ? '参考音频' : '参考图片'))
}

function referenceLabelFromUrl(url, fallback) {
  try {
    const pathname = new URL(url, 'http://localhost').pathname
    const filename = decodeURIComponent(pathname.split('/').filter(Boolean).pop() || '')
    return filename || fallback
  } catch {
    return fallback
  }
}

function normalizeReferenceAsset(asset, index) {
  const rawUrl = String(asset?.url || asset?.previewUrl || '').trim()
  let url = ''
  if (rawUrl.startsWith('/')) url = rawUrl
  else {
    try {
      const parsed = new URL(rawUrl)
      if (['http:', 'https:', 'blob:'].includes(parsed.protocol)) url = rawUrl
    } catch {
      url = ''
    }
  }
  if (!url) return null
  const purpose = String(asset?.purpose || '').trim()
  const frameRole = String(asset?.frame_role || asset?.frameRole || '').trim()
  const mediaType = String(asset?.media_type || asset?.mediaType || '').toLowerCase()
    || (purpose === 'motion_reference' ? 'video' : 'image')
  const typeLabel = frameRole === 'first_frame'
    ? '首帧'
    : (frameRole === 'last_frame' ? '尾帧' : referenceTypeLabel(purpose, mediaType))
  return {
    id: String(asset?.id || asset?.asset_id || asset?.source_quick_video_id || `${purpose || mediaType}-${index}`),
    url,
    mediaType,
    purpose,
    frameRole,
    typeLabel,
    label: String(asset?.label || asset?.name || '').trim() || referenceLabelFromUrl(url, typeLabel),
    durationSeconds: Number(asset?.duration_seconds || 0) || 0,
  }
}

export function quickConversationRequestAssets(video = {}) {
  const references = asArray(video?.reference_assets_json || video?.referenceAssets)
    .map(normalizeReferenceAsset)
    .filter(Boolean)
  const usage = asObject(video?.usage_json)
  const audioUrls = asArray(usage.reference_audio_urls || video?.referenceAudioUrls)
  const audioReferences = audioUrls
    .map((url, index) => normalizeReferenceAsset({
      id: `audio-${index}`,
      url,
      media_type: 'audio',
      purpose: 'audio_reference',
      label: referenceLabelFromUrl(String(url || ''), `参考音频 ${index + 1}`),
    }, references.length + index))
    .filter(Boolean)
  return [...references, ...audioReferences]
}

export function snapshotQuickConversationAttachments(attachments = [], audioUrls = []) {
  return {
    reference_assets_json: attachments.map((attachment) => ({
      id: attachment.id,
      url: attachment.previewUrl,
      label: attachment.name,
      purpose: attachment.sourceQuickVideoId
        ? 'continuity_frame'
        : (attachment.mediaType === 'video' ? 'motion_reference' : 'custom_reference'),
      media_type: attachment.mediaType,
      source_quick_video_id: attachment.sourceQuickVideoId || undefined,
    })),
    referenceAudioUrls: [...audioUrls],
  }
}
