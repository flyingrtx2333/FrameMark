// @ts-check
/** @import * as T from './types' */
const { vgenvTiers } = require('../vgenv-model.mjs')

const integration = [
  '保持源视频的画幅、构图、机位、景别、视线、表演节奏与原有遮挡。只替换指定人物，锁定其他人物、场景和道具。',
  '新人物与实景在同一镜头下自然融合。按现场主光方向、色温、曝光和反射光重塑面部、头发与衣料的明暗。',
  '保留接触阴影、发丝透光和局部反光，匹配原片黑位、景深、焦点、运动模糊及颗粒。边缘自然过渡，消除棚拍补光与描边。',
].join('')

/** @param {string} message */
function invalid(message) {
  return Object.assign(new Error(message), { status: 422 })
}

/** @param {T.VideoCloudServiceDeps['domain']} domain @param {T.Shot} segment
 * @param {T.VideoInput} data @param {string} defaultTier */
function replacementInput(domain, segment, data, defaultTier) {
  const source = domain.require(data.sourceVideoId, 'video')
  if (source.segment_id !== segment.id || !source.output_url || !['SUCCEEDED', 'STALE'].includes(source.status)) {
    throw invalid('请选择本镜头可播放的版本')
  }
  const duration = data.durationSeconds
  const start = data.motionStartSeconds ?? 0
  const tier = data.vgenvTier ?? defaultTier
  if (!vgenvTiers.some(item => item.value === tier && item.value !== 'swift')) throw invalid('请选择支持人物替换的档位')
  if (!Number.isInteger(duration) || duration < 2 || duration > 15 || !Number.isFinite(start) || start < 0) {
    throw invalid('请选择 2–15 整秒的视频片段')
  }
  if (data.resolution && data.resolution !== '768p') throw invalid('人物替换仅支持 768P')
  if (data.preserveSourceAudio != null && typeof data.preserveSourceAudio !== 'boolean') throw invalid('原声设置无效')
  if (data.referenceAudioUrls?.length || data.referenceAssetIds?.length || data.firstFrameUrl || data.lastFrameUrl ||
      data.firstFrameInput || data.lastFrameInput || data.videoReferenceAssetId || data.combatEnhancement) {
    throw invalid('人物替换仅支持一张人物图和一个源视频')
  }
  const prompt = data.prompt ?? ''
  if (typeof prompt !== 'string' || [...prompt].length > 2000) throw invalid('换人要求最多 2000 字')
  const instruction = [integration, prompt.trim()].filter(Boolean).join('\n')
  if ([data.identityAssetId, data.identityCastId, data.identityFrameUrl].filter(Boolean).length !== 1) throw invalid('请选择一张人物图')
  let image
  if (data.identityFrameUrl) {
    const url = data.identityFrameUrl
    if (url !== segment.frame_url && !segment.shot_images?.some(item => item.url === url)) {
      throw invalid('分镜图已变更，请重新选择')
    }
    image = { url, purpose: 'shot_image' }
  } else if (data.identityAssetId) {
    const asset = domain.require(data.identityAssetId, 'media')
    if (!asset.mime_type?.startsWith('image/')) throw invalid('请选择人物图片')
    image = { url: asset.url, media_asset_id: asset.id, purpose: 'reference_image' }
  } else {
    const cast = domain.projectCast(segment.project_id).find(item => item.id === data.identityCastId)
    const url = cast?.face_url || cast?.full_body_url
    if (!url || url !== data.identityUrl) throw invalid('角色图已变更，请重新选择')
    image = { url, character_id: cast.id, name: cast.extracted_name, purpose: 'character' }
  }
  const window = { start, duration, preserveAudio: data.preserveSourceAudio !== false }
  const plan = {
    creationIntent: 'person_replacement', window, tier, resolution: '768p',
    prompt: [...instruction].length <= 2000 ? instruction : prompt.trim(),
    duration, ratio: source.aspect_ratio || domain.project(segment.project_id).aspect_ratio,
    images: [image.url], videos: [source.output_url], audio: /** @type {string[]} */ ([]), generateAudio: window.preserveAudio,
  }
  return {
    plan, shotImages: /** @type {never[]} */ ([]), signature: '',
    referenceAssets: [
      { ...image, media_type: 'image' },
      { url: source.output_url, media_type: 'video', purpose: 'motion_reference',
        source_video_id: source.id, source_time_seconds: start, duration_seconds: duration },
    ],
    edit: { mode: 'PERSON_REPLACEMENT', source_video_id: source.id, source_version: source.version_no,
      start_seconds: start, end_seconds: start + duration },
  }
}

module.exports = { replacementInput }
