// @ts-check
/** @import * as T from './types' */
const fsp = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { localConfig, validateConfig, isLocal, model: h3Model, modelName: h3ModelName } = require('../local-h3.cjs')
const { providerFor } = require('../cloud-h3.cjs')
const { defaultVgenvTier, vgenvTiers, vgenvResolutions } = require('../vgenv-model.mjs')
const { validateH3Input, comicH3Prompt } = require('../h3-prompt.cjs')
const { formatShotImageMention, shotImageMentionNameFor } = require('../shot-image-mention.mjs')
const { shotNumbers, shotSceneKey } = require('../shot-numbers.mjs')
const { propImages } = require('../shot-props.cjs')

/** @param {T.VideoLocalServiceDeps} deps */
function createVideoLocalService({
  store,
  domain,
  directory,
  ffmpeg,
  settings,
  isClosing,
  scheduler,
  pendingThumbnails,
  h3,
  saveMedia,
  onVideoCompleted,
  shotImageReferences,
  shotImageLabels,
  shotReferenceImage,
  videoIdentityUrl,
  identityMetadata,
  appendProjectStyle,
  inspectShotAppearance,
  writeDirection,
  getExportComicWhenReady, getAgent,
  failure,
}) {
  function localVideoConfig(config = localConfig(settings())) {
    if (isLocal(config)) return config
    const previous = !config.h3LocalBackend && store.list('video').find((video) => ['h3-single', 'h3-split']
      .includes(video.local_h3_config?.videoBackend))
    return { ...config, videoBackend: config.h3LocalBackend || previous?.local_h3_config.videoBackend || 'h3-split' }
  }

  function preferredVgenvTier(config = settings()) {
    return vgenvTiers.find((tier) => tier.value === config.vgenvTier)?.value || defaultVgenvTier
  }

  /** @param {Record<string, string>} [keys] */
  function videoModels(keys = {}) {
    const config = localConfig(settings())
    const models = []
    try {
      const local = localVideoConfig(config)
      validateConfig(local)
      models.push({ ...h3Model, display_name: `${h3Model.display_name} · ${local.videoBackend === 'h3-single' ? '单机' : '双机'}` })
    } catch { /* An invalid local setup does not hide cloud models. */ }
    for (const key of ['compshare', 'autodl', 'vgenv']) {
      const provider = providerFor(key)
      if (keys[provider.key] || config.videoBackend === key) {
        models.push(key === 'vgenv' ? { ...provider.model, model_tier: preferredVgenvTier(config), resolutions: vgenvResolutions(preferredVgenvTier(config)) } : provider.model)
      }
    }
    if (config.videoModel && !models.some((model) => model.model_name === config.videoModel)) {
      models.push({
        model_name: config.videoModel, display_name: config.videoModel, provider_key: 'ark', resolutions: ['480p', '720p', '1080p'],
        duration_seconds: [4, 5, 6, 7, 8, 9, 10, 12, 15], aspect_ratios: ['16:9', '9:16', '1:1'], supports_audio: true,
      })
    }
    const preferred = isLocal(config) ? h3ModelName : providerFor(config.videoBackend)?.model.model_name || config.videoModel
    const model = models.find((item) => item.model_name === preferred) || models[0]
    return {
      models, default_model: model?.model_name || '', default_resolution: model?.provider_key === 'ark' ? '720p' : '480p',
      credential_mode: model?.provider_key === 'local-h3' ? 'LOCAL_H3' : 'BYOK',
    }
  }

  /** @param {string} url @param {string} mediaType */
  function h3Asset(url, mediaType) {
    const filename = String(url || '').match(/^\/media\/([a-f0-9-]+\.[a-z0-9]+)$/i)?.[1]
    if (!filename) throw failure('请选择已导入帧章的本地素材', 422)
    const extension = path.extname(filename).toLowerCase()
    /** @type {Record<string, string[]>} */
    const extensions = { video: ['.mp4', '.webm'], audio: ['.mp3', '.wav'], image: ['.png', '.jpg', '.jpeg', '.webp'] }
    if (!extensions[mediaType]?.includes(extension)) {
      throw failure('H3 参考素材格式不受支持', 422)
    }
    const file = path.join(directory, 'media', filename)
    return { extension, file, read: () => fsp.readFile(file) }
  }

  /** @param {string} id */
  async function generationThumbnail(id) {
    const source = domain.require(id, 'video').output_url
    if (!ffmpeg || !/^\/media\/[a-f0-9-]+\.(mp4|webm)$/i.test(source || '')) throw failure('暂无视频缩略图', 404)
    const filename = path.join(directory, source.slice(1))
    const thumbnailDirectory = path.join(directory, 'thumbnails')
    const thumbnail = path.join(thumbnailDirectory, path.basename(source) + '.jpg')
    if (await fsp.access(thumbnail).then(() => true, () => false)) return thumbnail
    if (pendingThumbnails.has(thumbnail)) return pendingThumbnails.get(thumbnail)

    const operation = scheduler.schedule('thumbnail', async () => {
      if (isClosing()) throw failure('帧章正在退出', 503)
      await fsp.mkdir(thumbnailDirectory, { recursive: true })
      const output = thumbnail + '.' + randomUUID() + '.jpg'
      try {
        await require('../film.cjs').videoThumbnail({ filename, output, ffmpeg })
        await fsp.rename(output, thumbnail)
        return thumbnail
      } catch {
        throw failure('暂无视频缩略图', 404)
      } finally {
        await fsp.rm(output, { force: true })
      }
    })
    pendingThumbnails.set(thumbnail, operation)
    try { return await operation } finally { pendingThumbnails.delete(thumbnail) }
  }

  const videoPending = /** @param {Pick<T.Video, 'status'>} video */ (video) => ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(video?.status)
  const reviewingCuts = new Set()

  /** @param {T.Video} video */
  async function reviewCandidate(video) {
    let review
    try {
      const segment = domain.require(video.segment_id, 'segment')
      review = await inspectShotAppearance(domain.segment(segment, video.source_prompt), video, AbortSignal.timeout(210000), true, video.edit?.instruction)
    } catch {
      review = { verdict: 'uncertain', note: '审看未完成，可重新核对画面' }
    }
    const latest = !isClosing() && store.get(video.id)
    if (latest?.appearance_review?.verdict === 'pending' && latest.status === 'SUCCEEDED') {
      store.put('video', { ...latest, appearance_review: review }, video.segment_id)
    }
  }

  /** @param {T.Video} video */
  async function reviewCompletedCut(video) {
    if (reviewingCuts.has(video.id)) return
    reviewingCuts.add(video.id)
    try {
      let previous = store.get(video.continuity_source?.videoId)
      const shot = store.get(video.segment_id)
      // Compare independent cuts with the same-scene take without binding its tail to generation.
      if (video.agent_review && !video.continuity_source && shot && shotSceneKey(shot)) {
        const prior = store.list('segment', shot.episode_id).find(s => s.segment_index === shot.segment_index - 1)
        const take = prior && shotSceneKey(prior) === shotSceneKey(shot) && store.get(prior.current_video_id)
        if (take?.output_url && take.segment_id === prior.id) previous = take
      }
      const { reviewShotContinuity, reviewRequest } = require('../shot-continuity-review.cjs')
      const result = video.continuity_review?.finding || await reviewShotContinuity({
        request: reviewRequest(store, video.agent_review),
        video, previous, script: shot?.description, cast: shot ? domain.segment(shot, video.source_prompt).characters : [], directory, ffmpeg, writeDirection,
      }).catch(() => ({ status: 'uncertain', note: '未取得画面对比结果，需连看两镜确认。' }))
      const latest = !isClosing() && store.get(video.id)
      if (latest?.output_url !== video.output_url) return
      if (!video.agent_review) {
        store.put('video', { ...latest, continuity_review: result }, video.segment_id)
        return
      }
      await require('../agent-video-review.cjs').finishReview({
        store, domain, video, result, isClosing,
        repairVideo: (/** @type {string} */ chatId, /** @type {string} */ actionId, /** @type {string} */ id) => getAgent().decide(chatId, actionId, 'repair', id),
      })
      if (store.get(video.id)?.agent_review?.state === 'accepted') notifyCompleted(video)
    } catch (error) {
      const latest = !isClosing() && store.get(video.id)
      if (latest?.continuity_review?.status === 'pending') store.put('video', {
        ...latest, ...(latest.agent_review ? { agent_review: { ...latest.agent_review, state: 'held' } } : {}),
        continuity_review: { status:'uncertain', note:'审片中断，保留原版' },
      }, video.segment_id)
      if (!isClosing()) console.warn('接戏审看未能保存', error.message)
    } finally { reviewingCuts.delete(video.id) }
  }

  /** @param {string} segmentId */
  function nextVideoVersion(segmentId) {
    const versions = store.list('video', segmentId)
    return Math.max(versions.length, ...versions.map((video) => Number(video.version_no) || 0)) + 1
  }

  /** @param {string} id @param {Partial<T.Video>} fields */
  function completeGeneratedVideo(id, fields) {
    const video = !isClosing() && store.get(id)
    if (!videoPending(video)) return
    const shot = store.get(video.segment_id)
    const completed = store.transaction(() => {
      const saved = store.put('video', {
        ...video, ...fields, status: 'SUCCEEDED',
        ...(video.candidate_only ? { appearance_review: { verdict: 'pending' } } : {}),
        ...((video.continuity_source || video.agent_review) && !video.production_job_id ? { continuity_review: { status: 'pending' } } : {}),
      }, video.segment_id || 'quick')
      if (shot && !video.production_job_id && !video.candidate_only && !video.agent_review) domain.saveSegment(shot.id, { currentVideoId: id, status: 'READY' })
      return saved
    })
    if (completed.continuity_review?.status === 'pending') void reviewCompletedCut(completed)
    if (completed.appearance_review?.verdict === 'pending') void reviewCandidate(completed)
    if (!video.agent_review) notifyCompleted(completed)
    return completed
  }

  /** @param {T.Video} video */
  function notifyCompleted(video) {
    if (onVideoCompleted) {
      const id = video.id
      const shot = store.get(video.segment_id)
      try {
        const projectTitle = store.get(video.project_id)?.title
        const shots = shot ? store.list('segment', shot.episode_id).sort((a, b) => a.segment_index - b.segment_index) : []
        onVideoCompleted({ id, projectTitle, episodeId: shot?.episode_id, segmentId: shot?.id, shotNumber: shotNumbers(shots).get(shot?.id) })
      } catch (error) {
        console.warn('视频完成通知发送失败', error.message)
      }
    }
  }

  /** @param {T.Video} video */
  function runLocalVideo(video) {
    const parent = video.segment_id || 'quick'
    const put = /** @param {Partial<T.Video>} patch */ (patch) => {
      const current = !isClosing() && store.get(video.id)
      if (!current) return
      return store.put('video', { ...current, ...patch }, parent)
    }
    h3.schedule(async () => {
      if (isClosing() || !store.get(video.id)) return
      /** @type {T.LocalVideoRequest} */
      const input = video.request_json
      const source = input.referenceVideoUrl ? h3Asset(input.referenceVideoUrl, 'video') : null
      const bytes = await h3.generate(video.local_h3_config, {
        id: video.id, prompt: video.provider_prompt ?? video.prompt, aspectRatio: input.aspectRatio, durationSeconds: input.durationSeconds,
        useOriginalPrompt: input.useOriginalPrompt,
        seed: video.seed, images: input.referenceImageUrls.map((url) => h3Asset(url, 'image')),
        video: source && {
          extension: '.mp4',
          read: () => require('../film.cjs').referenceVideo({
            filename: source.file, start: 0, duration: input.durationSeconds, directory, ffmpeg,
          }),
        },
      }, video.local_h3_checkpoints || {}, put, /** @param {T.Fields} patch */ (patch) => {
        put({ local_h3_checkpoints: { ...store.get(video.id)?.local_h3_checkpoints, ...patch } })
      })
      if (isClosing()) return
      const media = await saveMedia(bytes, '.mp4', 'video/mp4')
      const completed = completeGeneratedVideo(video.id, { output_url: media.url, phase: 'done', queue_position: null, progress_steps: null })
      if (completed) getExportComicWhenReady()(video.episode_id)
    }).catch((error) => {
      put({ status: 'FAILED', error_message: error.message, queue_position: null })
    })
  }

  /** @param {T.Shot} segment @param {T.VideoInput} data @param {ReturnType<typeof localConfig>} config */
  function localVideoInput(segment, data, config) {
    try { validateConfig(config) } catch (error) { throw failure(error.message, 422) }
    const durationSeconds = Number(data.durationSeconds || segment?.duration_seconds || 5)
    const aspectRatio = data.aspectRatio || (segment ? domain.project(segment.project_id).aspect_ratio : '16:9')
    if (!h3Model.duration_seconds.includes(durationSeconds) || !h3Model.aspect_ratios.includes(aspectRatio)
      || (data.resolution && data.resolution !== '480p')) throw failure('请选择本地 H3 支持的 480p、画幅和时长', 422)
    if (data.usePreviousTail || data.continuityMode === 'STRICT_FIRST_FRAME' || data.firstFrameInput || data.lastFrameInput) {
      throw failure('本地 H3 支持普通参考，请关闭首尾帧衔接', 422)
    }
    if (data.referenceAudioUrls?.length) throw failure('本地 H3 暂未接入音频参考', 422)
    const assets = (data.referenceAssetIds || []).map((id) => domain.require(id, 'media'))
    const shotImages = shotImageReferences(segment, data.shotImageReferenceIds)
    const images = new Map()
    const characterRefs = []
    /** @param {string} url @param {string} name @param {string} purpose */
    function addImage(url, name, purpose, role = 'reference') {
      if (url && !images.has(url)) images.set(url, { url, name, purpose, role })
    }
    for (const item of data.referenceImageUrls || []) addImage(typeof item === 'string' ? item : item.url, '参考图', '按分镜说明使用')
    for (const asset of assets) if (asset.mime_type.startsWith('image/')) addImage(asset.url, '参考图', '按分镜说明使用')
    for (const id of data.previousFrameAssetIds || []) {
      const asset = domain.require(id, 'media')
      if (!asset.mime_type.startsWith('image/')) throw failure('请选择视频画面的参考图', 422)
      const carry = id === data.continuityReferenceId
      addImage(asset.url, carry ? '前镜接戏参考' : '分镜参考画面', '环境与光线', carry ? 'continuity' : 'location')
    }
    const videoUrls = [
      ...assets.filter((asset) => asset.mime_type.startsWith('video/')).map((asset) => asset.url),
      ...(data.referenceQuickVideoIds || []).map((id) => domain.require(id, 'video').output_url),
    ]
    if (segment) {
      const hydrated = domain.segment(segment, data.sourcePrompt || data.prompt || segment.video_prompt)
      if (segment.comic_source_asset_id && data.useCurrentFrame) addImage(segment.frame_url, '漫画分镜图', '构图与站位', 'composition')
      if (!segment.comic_source_asset_id) {
        if (data.useCurrentFrame) addImage(segment.frame_url, '当前分镜图', '构图与站位', 'composition')
        const scene = hydrated.scene
        if (data.useSceneReference && scene?.reference_url !== segment.frame_url) {
          addImage(scene?.reference_url, scene?.name || '场景图', '空间与场景', 'location')
        }
      }
      if (data.useCharacterReferences) {
        for (const cast of hydrated.characters.filter((item) => item.role_type !== 'EXTRA')) {
          const image = videoIdentityUrl(cast, data)
          if (!image && typeof data.sourcePrompt === 'string') throw failure(`缺少角色图：${cast.extracted_name}`, 422)
          addImage(image, cast.extracted_name, '角色身份与本场造型', 'identity')
          if (image) characterRefs.push({ url: image, media_type: 'image', purpose: 'character', ...identityMetadata(cast) })
        }
      }
      if (segment.comic_source_asset_id && data.useSceneReference) addImage(hydrated.scene?.reference_url, hydrated.scene?.name || '场景图', '空间与场景', 'location')
      if (data.destinationReferenceId) addImage(shotReferenceImage(data.destinationReferenceId).url, '落幅地点参考', '动作完成后的去向与地貌', 'destination')
      for (const image of shotImages) {
        addImage(image.url, shotImageMentionNameFor(image.number), '构图与站位', 'composition')
        images.get(image.url).shot_image_number = image.number
      }
      if (data.customReferenceAssetId) addImage(domain.require(data.customReferenceAssetId, 'media').url, '自定义参考图', '按分镜说明使用')
      for (const prop of propImages(store, segment)) addImage(prop.url, prop.name, '道具外观和标识')
      if (data.videoReferenceAssetId) videoUrls.push(domain.require(data.videoReferenceAssetId, 'media').url)
    }
    const referenceImageUrls = [...images.keys()]
    if (referenceImageUrls.length > 9 || videoUrls.length > 1) throw failure('本地 H3 最多支持 9 张图和 1 段参考视频', 422)
    if (assets.some((asset) => !/^(image|video)\//.test(asset.mime_type))) throw failure('本地 H3 支持图片与视频参考', 422)
    referenceImageUrls.forEach((url) => h3Asset(url, 'image'))
    if (videoUrls.length) h3Asset(videoUrls[0], 'video')
    const references = [...images.values()].map((image, index) => ({
      label: `<Picture ${index + 1}>`, kind: 'image', ...image,
    }))
    if (videoUrls.length) {
      references.push({
        label: '<Video 1>', kind: 'video', url: videoUrls[0], name: '参考视频', purpose: '动作与节奏', role: 'motion',
      })
    }
    const signature = createHash('sha256')
      .update(JSON.stringify([durationSeconds, aspectRatio, references]))
      .digest('hex')
    const frameLabel = data.useCurrentFrame && references.find((item) => item.url === segment?.frame_url)?.label
    const extraLabels = shotImageLabels(shotImages, referenceImageUrls)
    return { durationSeconds, aspectRatio, referenceImageUrls, videoUrls, references, signature, frameLabel, extraLabels, shotImages, characterRefs }
  }

  /** @param {boolean | Record<string, unknown>} [agentRequest] @param {T.Shot} segment @param {T.VideoInput} data @param {boolean} quick @param {string} prompt @param {ReturnType<typeof localConfig>} config @param {string} comicAction */
  function generateLocalVideo(segment, data, quick, prompt, config, comicAction, agentRequest = false) {
    const { durationSeconds, aspectRatio, referenceImageUrls, videoUrls, signature, frameLabel, extraLabels, shotImages, characterRefs } = localVideoInput(segment, data, config)
    if (data.referenceSignature && data.referenceSignature !== signature) throw failure('视频参考素材已变更，请重新确认提示词', 409)
    if (segment && store.list('video', segment.id).some(videoPending)) throw failure('该分镜已有进行中的任务', 409)
    const useOriginalPrompt = Boolean((segment || agentRequest) && !comicAction && data.useOriginalPrompt === true)
    const providerPrompt = validateH3Input(comicAction ? comicH3Prompt(comicAction, referenceImageUrls.length) : appendProjectStyle(
      formatShotImageMention(prompt, frameLabel, extraLabels), segment?.project_id, data.styleVersionId, useOriginalPrompt && Boolean(data.referenceSignature),
    ), referenceImageUrls.length, Boolean(videoUrls.length), useOriginalPrompt)
    const local_h3_config = Object.fromEntries(Object.entries(config).filter(([key]) => key === 'videoBackend' || key.startsWith('h3')))
    const video = store.put('video', {
      segment_id: segment?.id || null, episode_id: segment?.episode_id || null, project_id: segment?.project_id || null,
      status: 'QUEUED', phase: 'waiting', version_no: quick ? 1 : nextVideoVersion(segment.id),
      prompt, provider_prompt: providerPrompt,
      model_name: h3ModelName, duration_seconds: durationSeconds, aspect_ratio: aspectRatio, resolution: '480p',
      generate_audio: true, output_url: '', billing_mode: 'LOCAL_H3', seed: Math.floor(Math.random() * 2 ** 32),
      ...(characterRefs.length ? { reference_assets_json: characterRefs } : {}),
      request_json: {
        aspectRatio, durationSeconds, referenceImageUrls, referenceVideoUrl: videoUrls[0],
        useOriginalPrompt,
        previousFrameAssetIds: data.previousFrameAssetIds || [],
        ...(shotImages.length ? { shotImageReferenceIds: shotImages.map((image) => image.media_id) } : {}),
        useCurrentFrame: Boolean(data.useCurrentFrame), useCharacterReferences: Boolean(data.useCharacterReferences),
      },
      local_h3_config, ...(typeof agentRequest === 'object' ? agentRequest : {}),
    }, segment?.id || 'quick')
    runLocalVideo(video)
    return video
  }

  return {
    localVideoConfig,
    preferredVgenvTier,
    videoModels,
    h3Asset,
    generationThumbnail,
    videoPending,
    reviewCandidate,
    reviewCompletedCut,
    nextVideoVersion,
    completeGeneratedVideo,
    runLocalVideo,
    localVideoInput,
    generateLocalVideo,
  }
}

module.exports = { createVideoLocalService }
