// @ts-check
/** @import * as T from './types' */
const { createHash } = require('node:crypto')
const { requireText } = require('../domain.cjs')
const { providerFor, videoPlan } = require('../cloud-h3.cjs')
const { vgenvTiers, vgenvUpscaleSource } = require('../vgenv-model.mjs')
const { removeRetentionAnalysis } = require('../h3-prompt.cjs')
const { characterNameIndex } = require('../shot-prompt.cjs')
const { formatShotFrameMentions, formatShotImageMention, shotImageMentionNameFor } = require('../shot-image-mention.mjs')
const { promptMentionParts } = require('../prompt-mentions.mjs')
const { replacementInput } = require('./person-replacement.cjs')
const { providerPrice } = require('../../shared/contracts/video-cost.mjs')
const { propImages } = require('../shot-props.cjs')

/** @param {T.VideoCloudServiceDeps} deps */
function createVideoCloudService({
  store,
  domain,
  directory,
  ffmpeg,
  vault,
  settings,
  isClosing,
  cloudH3,
  cloudPollMs,
  ai,
  saveMedia,
  saveVideoTail,
  preferredVgenvTier,
  videoPending,
  nextVideoVersion,
  completeGeneratedVideo,
  shotImageReferences,
  shotImageLabels,
  shotReferenceImage,
  videoIdentityUrl,
  identityMetadata,
  appendProjectStyle,
  getExportComicWhenReady,
  failure,
}) {
  /** @param {{key: string, model: {display_name: string}}} provider */
  async function cloudKey(provider) {
    const key = (await vault.load())[provider.key]
    if (!key) throw failure('请在「AI 接口」保存 ' + provider.model.display_name + ' 密钥', 422)
    return key
  }

  const vgenvCancellations = new Map()
  /** @param {T.Video} video */
  async function cancelVgenvVideo(video) {
    if (video.cloud_h3_provider !== 'vgenv') throw failure('此视频任务暂不支持取消', 422)
    if (video.status === 'CANCELLED') return video
    if (vgenvCancellations.has(video.id)) return vgenvCancellations.get(video.id)
    if (video.status === 'RUNNING') throw failure('已开始生成，无法取消', 409)
    if (video.status !== 'QUEUED' || !video.provider_task_id) throw failure('任务当前无法取消', 409)
    const cancellation = (async () => {
      const state = await cloudH3.cancelVgenv(await cloudKey(providerFor('vgenv')), video.provider_task_id)
      const current = domain.require(video.id, 'video')
      if (current.status === 'CANCELLED') return current
      if (state === 'cancelled' && videoPending(current)) {
        return store.put('video', { ...current, status: 'CANCELLED', phase: 'cancelled', error_message: '' }, video.segment_id)
      }
      if (state === 'running' || current.status === 'RUNNING') {
        if (current.status === 'QUEUED') {
          store.put('video', { ...current, status: 'RUNNING', phase: 'render', error_message: '' }, video.segment_id)
        }
        throw failure('已开始生成，无法取消', 409)
      }
      if (!videoPending(current) || ['failed', 'succeeded'].includes(state)) throw failure('任务已结束', 409)
      throw failure('取消暂未确认，正在查询任务状态', 503)
    })()
    vgenvCancellations.set(video.id, cancellation)
    try { return await cancellation } finally { vgenvCancellations.delete(video.id) }
  }

  /** @param {T.Video} video */
  async function runCloudVideo(video) {
    const providerKey = video.cloud_h3_provider
    const provider = providerFor(providerKey)
    const parent = video.segment_id || 'quick'
    const readKey = () => cloudKey(provider)
    const isActive = () => !isClosing() && videoPending(store.get(video.id))
    /** @param {Partial<T.Video>} patch */
    function update(patch) {
      const current = !isClosing() && store.get(video.id)
      if (!videoPending(current)) return
      if (Object.entries(patch).some(([key, value]) => current[key] !== value)) {
        return store.put('video', { ...current, ...patch }, parent)
      }
      return current
    }
    let taskId = video.provider_task_id
    let submissionStarted = false
    try {
      if (!taskId) {
        const key = await readKey()
        const plan = video.auto_optimize_prompt
          ? videoPlan(providerKey, {
            ...video.request_json,
            prompt: requireText(removeRetentionAnalysis(await ai.text(
              '把以下内容整理为视频提示词，保留人物、对白和素材顺序，只输出提示词：\n' + video.prompt, false, { stage: '云端提示词优化' },
            )), '视频提示词'),
          })
          : video.request_json
        const body = await cloudH3.prepare(providerKey, plan, key)
        if (providerKey === 'compshare' && await cloudH3.balance(key) <= 0) throw failure('优云智算可用积分不足', 422)
        const route = providerKey === 'vgenv' ? await cloudH3.quoteVgenv(key, body) : undefined
        if (!update({ status: 'SUBMITTING', phase: 'submit', provider_prompt: plan.prompt })) return
        submissionStarted = true
        taskId = await cloudH3.submit(providerKey, key, plan, body, video.id, {
          route,
          onRetry: (attempt, total) => update({ error_message: `正在重连 vgenv（${attempt}/${total}）` }),
        })
        if (!update({ provider_task_id: taskId, status: 'QUEUED', phase: 'waiting', error_message: '' })) return
      }
      const result = await cloudH3.waitForVideo(providerKey, readKey, taskId, /** @param {string} status @param {string} message */ (status, message) => {
        update({ ...(status ? { status, phase: status === 'QUEUED' ? 'waiting' : 'render' } : {}), error_message: message })
      }, cloudPollMs, isActive)
      if (!result || !isActive()) return
      if (result.cancelled) {
        update({ status: 'CANCELLED', phase: 'cancelled', error_message: '' })
        return
      }
      const bytes = providerKey === 'vgenv' && !video.generate_audio
        ? await require('../film.cjs').muteVideo({ bytes: result.bytes, directory, ffmpeg })
        : result.bytes
      const media = await saveMedia(bytes, '.mp4', 'video/mp4')
      const lastFrameUrl = video.segment_id && await saveVideoTail(media.url)
      const price = providerPrice(result.price)
      const completed = completeGeneratedVideo(video.id, {
        ...(price && { provider_price: price }),
        ...(Number.isFinite(result.consumedPoints) && result.consumedPoints >= 0 && { consumed_points: result.consumedPoints }),
        phase: 'done', output_url: media.url, error_message: '',
        ...(result.resolution ? { actual_resolution: result.resolution } : {}),
        ...(Number(result.duration) > 0 ? { actual_duration_seconds: Number(result.duration) } : {}),
        ...(result.usage ? { usage_json: result.usage } : {}),
        ...(lastFrameUrl ? { last_frame_url: lastFrameUrl } : {}),
      })
      if (completed) getExportComicWhenReady()(video.episode_id)
    } catch (error) {
      const reason = error.name === 'TimeoutError' ? '连接服务商超时'
        : error.message === 'fetch failed' ? '连接服务商失败' : error.message
      if (submissionStarted && !taskId && !error.rejected) {
        update({ status: 'FAILED', error_message: `提交结果待核对（${reason}），请查看云平台任务记录` })
      } else {
        const unsubmitted = !submissionStarted && !taskId && providerKey === 'vgenv'
        update({ status: 'FAILED', error_message: unsubmitted ? `${reason}，任务未提交` : reason })
      }
    }
  }

  /** @param {T.Shot} segment @param {T.VideoInput} data @param {string} prompt @param {T.CloudModel} model */
  function cloudVideoInput(segment, data, prompt, model) {
    const providerKey = model.provider_key
    const shot = segment && domain.segment(segment, data.sourcePrompt || prompt)
    const assets = (data.referenceAssetIds || []).map((id) => domain.require(id, 'media'))
    const first = data.firstFrameUrl || data.firstFrameInput?.url
    const last = data.lastFrameUrl || data.lastFrameInput?.url
    const selectedImages = shotImageReferences(segment, data.shotImageReferenceIds)
    if (first && data.shotImageReferenceIds !== undefined && selectedImages.length) {
      throw failure('切换到参考素材生成后才能引用多张分镜图', 422)
    }
    const shotImages = first ? [] : selectedImages
    const images = new Map()
    const characterImages = new Map()
    /** @param {string} url @param {string} purpose */
    function addImage(url, purpose, metadata = {}) {
      if (url && !images.has(url)) images.set(url, { url, media_type: 'image', purpose, ...metadata })
    }
    const videos = []
    const audio = [...(data.referenceAudioUrls || [])]
    for (const asset of assets) {
      if (asset.mime_type?.startsWith('image/')) addImage(asset.url, 'reference_image', { media_asset_id: asset.id })
      else if (asset.mime_type?.startsWith('video/')) videos.push(asset.url)
      else if (asset.mime_type?.startsWith('audio/')) audio.push(asset.url)
      else throw failure('请选择图片、视频或音频参考素材', 422)
    }
    videos.push(...(data.referenceQuickVideoIds || []).map((id) => domain.require(id, 'video').output_url))
    if (shot && !first) {
      if (data.useCharacterReferences) {
        for (const character of shot.characters.filter((item) => item.role_type !== 'EXTRA')) {
          const image = videoIdentityUrl(character, data)
          if (!image) throw failure('缺少角色图：' + character.extracted_name, 422)
          addImage(image, 'character', identityMetadata(character))
          characterImages.set(character.id, image)
        }
      }
      if (data.useSceneReference && shot.scene?.reference_url !== shot.frame_url) addImage(shot.scene?.reference_url, 'scene', { name: shot.scene?.name })
      if (data.destinationReferenceId) {
        const media = shotReferenceImage(data.destinationReferenceId)
        addImage(media.url, 'destination_scene', { media_asset_id: media.id, name: '落幅地点参考' })
      }
      if (data.customReferenceAssetId) {
        const asset = shotReferenceImage(data.customReferenceAssetId)
        addImage(asset.url, 'custom_reference', { media_asset_id: asset.id })
      }
      if (data.useCurrentFrame) addImage(shot.frame_url, 'current_frame')
      for (const id of data.previousFrameAssetIds || []) {
        const asset = shotReferenceImage(id)
        addImage(asset.url, 'continuity_frame', {
          media_asset_id: asset.id, source_video_id: asset.source_video_id || data.continuityVideoId, source_time_seconds: asset.source_time_seconds,
          ...(id === data.continuityReferenceId ? { role: 'continuity' } : {}),
        })
      }
      if (data.videoReferenceAssetId) videos.push(domain.require(data.videoReferenceAssetId, 'media').url)
      if (data.usePreviousTail && !data.previousFrameAssetIds?.length) {
        const previous = store.list('segment', segment.episode_id).find((item) => item.segment_index === segment.segment_index - 1)
        const tail = store.get(previous?.current_video_id)?.last_frame_url
        if (!tail) throw failure('请先选择上一镜的参考画面', 422)
        addImage(tail, 'continuity_frame', { source_video_id: previous.current_video_id })
      }
      for (const image of shotImages) {
        addImage(image.url, 'shot_image', { media_asset_id: image.media_id, name: shotImageMentionNameFor(image.number) })
        images.get(image.url).shot_image_number = image.number
      }
    }
    const props = shot && !first ? propImages(store, segment) : []
    for (const prop of props) addImage(prop.url, 'custom_reference', { name:prop.name, media_asset_id:prop.mediaId })
    const frame = segment?.frame_url
    const urls = [...images.keys()]
    const frameIndex = data.useCurrentFrame && frame ? urls.indexOf(frame) : -1
    if (['compshare', 'vgenv'].includes(providerKey) && (characterImages.size || props.length)) {
      const mentions = props.map(prop => ({
        id:prop.id, name:prop.name, kind:'物', label:prop.name + '（<Picture ' + (urls.indexOf(prop.url) + 1) + '>）',
      }))
      for (const [name, character] of characterNameIndex(store.list('cast', segment.project_id))) {
        const image = characterImages.get(character.id)
        if (image) {
          mentions.push({
            id: character.id, name, kind: '角',
            label: `${character.extracted_name}（<Picture ${urls.indexOf(image) + 1}>）`,
          })
        }
      }
      const confirmedPreview = data.useOriginalPrompt && data.referenceSignature
      prompt = promptMentionParts(prompt, mentions, { markPlain: !confirmedPreview })
        .map((part) => part.reference?.label || part.text).join('')
    }
    const formattedPrompt = first && segment
      ? formatShotFrameMentions(prompt, [{ number: 1, url: frame }, ...(segment.shot_images || [])], first, last)
      : formatShotImageMention(prompt, frameIndex >= 0 ? `<Picture ${frameIndex + 1}>` : '', shotImageLabels(shotImages, urls))
    const plan = videoPlan(providerKey, {
      prompt: requireText(removeRetentionAnalysis(appendProjectStyle(formattedPrompt, segment?.project_id, data.styleVersionId,
        data.useOriginalPrompt && Boolean(data.referenceSignature))), '视频提示词'),
      resolution: String(data.resolution || '480p').toLowerCase(),
      duration: Number(data.durationSeconds || segment?.duration_seconds || 5),
      ratio: data.aspectRatio || (segment ? domain.project(segment.project_id).aspect_ratio : '9:16'),
      images: urls, videos: [...new Set(videos)], audio: [...new Set(audio)],
      first, last, seed: data.seed, generateAudio: data.generateAudio,
      deoil: data.deoil ?? segment?.video_settings_json?.deoil,
      combatEnhancement: data.combatEnhancement, motionSpeed: data.motionSpeed,
      tier: providerKey === 'vgenv' ? (data.vgenvTier ?? preferredVgenvTier()) : undefined,
    })
    const reference_assets_json = [
      ...(first ? [{ url: first, media_type: 'image', purpose: 'frame_input', mode: 'STRICT_FIRST_FRAME', frame_role: 'first', source_key: data.firstFrameInput?.sourceKey }] : []),
      ...(last ? [{ url: last, media_type: 'image', purpose: 'frame_input', mode: 'STRICT_FIRST_FRAME', frame_role: 'last', source_key: data.lastFrameInput?.sourceKey }] : []),
      ...images.values(),
      ...plan.videos.map(/** @param {string} url */ (url) => {
        const ref = store.get(data.videoReferenceAssetId)
        return {
          url, media_type: 'video', purpose: 'motion_reference',
          ...(ref?.url === url
            ? {
              media_asset_id: ref.id, duration_seconds: ref.duration_seconds, source_video_id: ref.source_video_id,
              source_asset_id: ref.source_asset_id, label: ref.label,
            }
            : {}),
        }
      }),
      ...plan.audio.map(/** @param {string} url */ (url) => ({ url, media_type: 'audio', purpose: 'reference_audio' })),
    ]
    /** @type {Record<string, string[]>} */
    const roles = {
      character: ['identity', '角色参考图', '角色身份与本场造型'], scene: ['location', '场景图', '空间与场景'],
      destination_scene: ['destination', '落幅地点参考', '运动终点的环境、空间和光线'],
      current_frame: ['composition', '当前分镜图', '构图与站位'], continuity_frame: ['location', '分镜参考画面', '环境与光线'],
      shot_image: ['composition', '分镜图', '构图与站位'],
      reference_image: ['reference', '参考图', '按分镜说明使用'], custom_reference: ['reference', '自定义参考图', '按分镜说明使用'],
      motion_reference: ['motion', '参考视频', '动作与节奏'],
      reference_audio: ['audio', '参考音频', '声音与节奏'], frame_input: ['frame', '', '帧画面'],
    }
    /** @type {Record<string, number>} */
    const counts = { image: 0, video: 0, audio: 0 }
    /** @type {Record<string, string>} */
    const referenceTypes = { image: 'Picture', video: 'Video', audio: 'Audio' }
    const references = reference_assets_json.map((item) => {
      const [role, name, purpose] = roles[item.purpose]
      const label = role === 'frame' ? (item.frame_role === 'first' ? '首帧' : '尾帧')
        : `<${referenceTypes[item.media_type]} ${++counts[item.media_type]}>`
      return {
        label, kind: item.media_type, url: item.url, role: item.role || role, name: item.name || item.label || name || label,
        purpose: props.some(prop => prop.url === item.url) ? '道具外观和标识' : purpose,
        ...(item.shot_image_number ? { shot_image_number: item.shot_image_number } : {}),
      }
    })
    const signature = createHash('sha256').update(JSON.stringify([providerKey, plan.duration, plan.ratio, plan.resolution, references])).digest('hex')
    return { plan, referenceAssets: reference_assets_json, references, signature, shotImages }
  }

  /** @param {T.Shot} segment @param {T.VideoInput} data @param {boolean} quick @param {string} prompt @param {T.CloudModel} model @param {T.Fields} provenance */
  async function generateCloudVideo(segment, data, quick, prompt, model, provenance) {
    const providerKey = model.provider_key
    const autoOptimizePrompt = Boolean(quick && providerKey !== 'vgenv' && data.autoOptimizePrompt)
    if (providerKey === 'vgenv' && data.generateAudio === false && !ffmpeg) throw failure('本机媒体引擎不可用，无法移除视频声音', 422)
    const parent = segment?.id || 'quick'
    if (autoOptimizePrompt && (!settings().baseUrl || !settings().textModel)) {
      throw failure('开启自动优化需要先配置文本模型，或关闭自动优化', 422)
    }
    const replacement = data.creationIntent === 'person_replacement'
      ? replacementInput(domain, segment, data, preferredVgenvTier()) : null
    const { plan, referenceAssets, signature, shotImages } = replacement || cloudVideoInput(segment, data, prompt, model)
    if (providerKey === 'vgenv' && 'first' in plan && plan.first && plan.last && vgenvUpscaleSource(plan.resolution)) {
      const allowed = await cloudH3.framePairTiers(await cloudKey(providerFor('vgenv')), plan)
      if (!allowed.includes(plan.tier)) {
        const labels = vgenvTiers.filter(tier => allowed.includes(tier.value)).map(tier => tier.label).join('、')
        throw failure(`首尾帧生成 ${plan.resolution.toUpperCase()} 请选择${labels}档，或改用 768P`, 422)
      }
      if (segment && domain.require(segment.id, 'segment').updated_at !== segment.updated_at) {
        throw failure('分镜已更新，请重新确认', 409)
      }
    }
    if (store.list('video', parent).some(videoPending)) throw failure('已有进行中的视频任务', 409)
    if (providerKey === 'vgenv' && data.expectedModelTier != null && data.expectedModelTier !== plan.tier) {
      throw failure('vgenv 档位已更改，请重新打开生成确认', 409)
    }
    if (data.referenceSignature && data.referenceSignature !== signature) throw failure('视频参考素材已变更，请重新确认提示词', 409)
    const video = store.put('video', {
      segment_id: segment?.id || null, episode_id: segment?.episode_id || null, project_id: segment?.project_id || null,
      version_no: quick ? 1 : nextVideoVersion(parent), status: 'PENDING', phase: 'prepare', output_url: '',
      cloud_h3_provider: providerKey, billing_mode: 'BYOK', prompt: plan.prompt, model_name: model.model_name,
      duration_seconds: plan.duration, aspect_ratio: plan.ratio, resolution: plan.resolution, generate_audio: plan.generateAudio !== false,
      request_json: shotImages.length ? { ...plan, shotImageReferenceIds: shotImages.map((image) => image.media_id) } : plan,
      ...(replacement && { edit: replacement.edit }),
      reference_assets_json: referenceAssets, auto_optimize_prompt: autoOptimizePrompt, ...provenance,
    }, parent)
    void runCloudVideo(video)
    return video
  }

  return {
    cloudKey,
    cancelVgenvVideo,
    runCloudVideo,
    cloudVideoInput,
    generateCloudVideo,
  }
}

module.exports = { createVideoCloudService }
