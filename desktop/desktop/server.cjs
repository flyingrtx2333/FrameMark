const http = require('node:http')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { Store } = require('./store.cjs')
const { storageCenter, cacheAccess } = require('./storage.cjs')
const archives = require('./workspace-archive.cjs')
const { Domain, snake, characterReferenceUrl } = require('./domain.cjs')
const { readProductionRules, applicableRules } = require('./production-rules.cjs')
const { aiClient } = require('./ai.cjs')
const { comicImages } = require('./comic.cjs')
const { createLocalH3 } = require('./local-h3.cjs')
const { createCloudH3 } = require('./cloud-h3.cjs')
const { createMinimaxContextIr } = require('./minimax-context-ir.cjs')
const { backfillScenes } = require('./agent-scene-archive.cjs')
const { creativeAgent, shotVideoInputs } = require('./creative-agent.cjs')
const { createFilmProduction } = require('./agent-film-production.cjs')
const { reviewFilmTake } = require('./agent-film-review.cjs')
const { createFrameLibrary } = require('./frame-library.cjs')
const { defaultUpscaleHost } = require('./video-upscale.cjs')
const comfyImage = require('./comfy-image.cjs')
const { createCreativeDirection } = require('./services/creative-direction.cjs')
const { createAssetProduction } = require('./services/asset-production.cjs')
const { createVideoLocalService } = require('./services/video-local.cjs')
const { createVideoCloudService } = require('./services/video-cloud.cjs')
const { createVideoOrchestrator } = require('./services/video-orchestrator.cjs')
const { createFilmPostJobs } = require('./services/film-post-jobs.cjs')
const { createComicPipeline } = require('./services/comic-pipeline.cjs')
const { createSettingsRoutes } = require('./routes/settings-routes.cjs')
const { createLibraryRoutes } = require('./routes/library-routes.cjs')
const { createSegmentsRoutes } = require('./routes/segments-routes.cjs')
const { createEpisodesRoutes } = require('./routes/episodes-routes.cjs')
const { createProjectsAndQuickRoutes } = require('./routes/projects-and-quick-routes.cjs')
const presets = require('./style-presets.json')

const styleFamilies = new Map(presets.filter((preset) => preset.family).map((preset) => [preset.key, preset.family]))
const types = {
  '.wasm': 'application/wasm', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.srt': 'text/plain; charset=utf-8',
}
const filmAudioTypes = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg',
}
Object.assign(types, filmAudioTypes, { '.glb': 'model/gltf-binary', '.hdr': 'image/vnd.radiance' })

const failure = (message, status = 400) => Object.assign(new Error(message), { status })
const sameProvider = (left, right) => URL.canParse(left) && URL.canParse(right) && new URL(left).origin === new URL(right).origin
const textReasoningEfforts = new Set(['', 'low', 'medium', 'high', 'xhigh', 'max'])

function validateTextReasoningEffort(value) {
  if (!textReasoningEfforts.has(value)) throw failure('请选择有效的思考程度', 422)
  return value
}

async function startServer({
  directory, staticDirectory, vault, port = 0, ffmpeg, checkUpdate, performanceSnapshot,
  fetchPublic, fetchCloudVideo = fetch, cloudPollMs = 5000, onVideoCompleted, onAgentCompleted,
}) {
  const store = new Store(directory)
  const domain = new Domain(store)
  let origin
  let memoryCredentials = {}
  let closing = false
  vault ||= { load: async () => memoryCredentials, save: async (value) => { memoryCredentials = value } }
  const settings = () => store.get('desktop-settings') || {}
  const isClosing = () => closing

  async function textConnection(data) {
    const saved = settings()
    const baseUrl = String(data.baseUrl ?? saved.baseUrl ?? '').trim()
    if (!baseUrl) throw failure('请填写接口地址', 422)
    const textModel = String(data.textModel ?? saved.textModel ?? '').trim()
    const sameTextModel = baseUrl === saved.baseUrl && textModel === saved.textModel
    const apiKey = String(data.apiKey || '').trim()
      || (sameProvider(baseUrl, saved.baseUrl) ? (await vault.load()).apiKey : '')
    const textReasoningEffort = validateTextReasoningEffort(data.textReasoningEffort ?? (sameTextModel ? saved.textReasoningEffort : '') ?? '')
    return { baseUrl, apiKey, textModel, textReasoningEffort }
  }

  const rulesFor = (stageName, prompt, segment) => applicableRules(readProductionRules(store).rules, stageName, prompt, segment)
  const h3 = createLocalH3()
  const mediaController = new AbortController()
  let videoLocal

  async function readCloudAsset(url, kind, maxBytes) {
    const asset = videoLocal.h3Asset(url, kind)
    const size = await fsp.stat(asset.file).then((info) => info.size, () => 0)
    if (!size || size > maxBytes) throw failure('参考素材不存在或超出服务商文件大小限制', 422)
    if (kind === 'video' && ffmpeg) {
      const bytes = await require('./film.cjs').referenceVideo({ filename: asset.file, directory, ffmpeg, cloud: true })
      if (bytes.length > maxBytes) throw failure('参考视频处理后超出服务商文件大小限制', 422)
      return { extension: '.mp4', bytes }
    }
    return { extension: asset.extension, bytes: await asset.read() }
  }

  const cloudH3 = createCloudH3(fetchCloudVideo, readCloudAsset)
  const minimaxContextIr = createMinimaxContextIr(readCloudAsset)
  const providerKeys = { text: 'apiKey', image: 'imageApiKey', video: 'videoApiKey', compshare: 'compshareApiKey', autodl: 'autodlApiKey', vgenv: 'vgenvApiKey', minimax: 'minimaxApiKey' }
  const scheduler = require('./media-scheduler.cjs').mediaScheduler()
  const scheduledExport = (options) => scheduler.schedule('export', () => cacheAccess(directory, () => require('./film.cjs').exportFilm(options)))
  const proxies = require('./film-proxy.cjs').previewProxies(directory, ffmpeg, isClosing, scheduler, () => storage.proxyWritten())
  const pendingThumbnails = new Map()

  const saveMedia = async (bytes, extension, type, metadata) => {
    const name = randomUUID() + extension
    await fsp.writeFile(path.join(directory, 'media', name), bytes, { mode: 0o600 })
    return store.put('media', { url: '/media/' + name, name, mime_type: type, size: bytes.length, ...metadata })
  }

  function resizeImageForVision(bytes, mimeType, { maxDimension, jpegQuality = 80 } = {}) {
    if (!maxDimension) return { bytes, mimeType }
    try {
      const { nativeImage } = require('electron')
      if (!nativeImage?.createFromBuffer) return { bytes, mimeType }
      let image = nativeImage.createFromBuffer(bytes)
      if (image.isEmpty()) return { bytes, mimeType }
      const { width, height } = image.getSize()
      const longest = Math.max(width, height)
      if (longest > maxDimension) {
        const scale = maxDimension / longest
        image = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' })
      }
      const compressed = image.toJPEG(jpegQuality)
      if (compressed.length && compressed.length < bytes.length) return { bytes: compressed, mimeType: 'image/jpeg' }
    } catch {}
    return { bytes, mimeType }
  }

  const ai = aiClient(settings, () => vault.load(), saveMedia, async (url, imageOptions = {}) => {
    const media = store.mediaForUrl(url)
    if (!media || !['image/png', 'image/jpeg', 'image/webp'].includes(media.mime_type)) throw failure('参考图不存在或格式不支持')
    if (media.size > 10 * 1024 * 1024) throw failure('单张参考图片不能超过 10MB')
    const raw = await fsp.readFile(path.join(directory, 'media', path.basename(url)))
    const { bytes, mimeType } = resizeImageForVision(raw, media.mime_type, imageOptions)
    return 'data:' + mimeType + ';base64,' + bytes.toString('base64')
  })

  for (const preset of presets) {
    const id = 'preset-' + preset.key
    if (store.get(id)) continue
    store.put('style', { ...preset, id, preset_key: preset.key, preset_category: preset.category, is_preset: true })
    store.put('style-version', { id: id + '-v1', style_id: id, version_no: 1, prompt: preset.prompt, reference_url: preset.preview_url, status: 'LOCKED' }, id)
  }
  for (const existingJob of store.list('job').filter((item) => item.job_type !== 'STAGE_RENDER' && !item.payload_json?.production && ['PENDING', 'RUNNING'].includes(item.status))) {
    store.put('job', {
      ...existingJob, status: 'FAILED',
      error_message: existingJob.job_type === 'VIDEO_EXPORT' && existingJob.payload_json?.film_revision
        ? '导出中断，重新导出将复用可用的片段缓存。'
        : '上次任务随应用退出中断。请先检查服务商任务，避免重复生成。',
    }, existingJob.episode_id || null)
  }

  const frameLibrary = createFrameLibrary(store)
  frameLibrary.backfill()
  backfillScenes(store, domain)

  const getProfile = () => ({
    id: 'local-user', creator_id: 'LOCAL', user_name: '本机工作区', tenant_id: 1, tenant_name: '本机创作空间', is_developer: true,
    nickname: store.get('local-profile')?.nickname || '本机创作者',
    avatar_key: store.get('local-profile')?.avatar_key || 'creator-avatar-01.webp',
    stats: {
      projects: store.list('project').length, characters: store.list('character').length,
      styles: store.list('style').filter((item) => !item.is_preset).length,
      generations: store.list('video').filter((video) => !video.copied_from_video_id).length,
    },
    wallet: { available_cny: '0', frozen_cny: '0', available_credits: '0', frozen_credits: '0' },
    daily_spending: [],
  })

  function notifyAgentCompleted(payload) {
    if (!onAgentCompleted || closing) return
    try { onAgentCompleted(payload) } catch (error) { console.warn('Agent 通知发送失败', error.message) }
  }

  function notifyAgentJob(jobId, status, errorMessage) {
    for (const chat of store.list('creative-agent-chat')) {
      for (const message of chat.messages || []) {
        const matched = (message.actions || []).find((item) => item.task?.kind === 'job' && item.task?.id === jobId)
        if (matched) {
          const summary = status === 'FAILED'
            ? `${matched.label || '任务'}失败${errorMessage ? `：${errorMessage}` : ''}`
            : `${matched.label || '任务'}已完成${matched.scope ? `（${matched.scope}）` : ''}`
          notifyAgentCompleted({ chatId: chat.id, title: chat.title, summary, status })
          return
        }
      }
    }
  }

  const job = (episodeId, type, action, payload) => {
    const initial = store.put('job', { episode_id: episodeId, job_type: type, status: 'PENDING', progress: 0, message: '等待处理', payload_json: payload }, episodeId || null)
    const update = (fields) => {
      const current = !closing && store.get(initial.id)
      if (current) return store.put('job', { ...current, ...fields }, episodeId || null)
    }
    setImmediate(async () => {
      try {
        if (!update({ status: 'RUNNING', message: '正在处理' })) return
        const result = await action(initial, update)
        update({ status: 'DONE', progress: 100, message: '处理完成', result_json: result })
        notifyAgentJob(initial.id, 'DONE')
      } catch (error) {
        update({ status: 'FAILED', error_message: error.message, message: error.message, ...(error.providerError ? { provider_error: error.providerError } : {}) })
        notifyAgentJob(initial.id, 'FAILED', error.message)
      }
    })
    return initial
  }

  async function body(req) {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 512 * 1024 * 1024) throw failure('文件不能超过 512MB', 413)
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    if (req.headers['content-type']?.startsWith('multipart/form-data')) {
      const request = new Request('http://localhost/upload', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: bytes })
      const form = await request.formData()
      const file = form.get('file')
      if (!file || typeof file.arrayBuffer !== 'function') throw failure('请选择文件', 422)
      const extension = path.extname(file.name).toLowerCase()
      if (!['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.json', '.txt', '.md'].includes(extension) && !Object.hasOwn(filmAudioTypes, extension)) throw failure('不支持此文件格式', 422)
      return { file, bytes: Buffer.from(await file.arrayBuffer()), extension }
    }
    if (!bytes.length) return {}
    try { return JSON.parse(bytes.toString('utf8')) } catch { throw failure('请求内容不是有效 JSON', 422) }
  }

  async function upload(data) {
    if (!data.file) throw failure('请选择素材', 422)
    const media = await saveMedia(data.bytes, data.extension, types[data.extension] || 'application/octet-stream')
    return { ...media, name: data.file.name, filename: data.file.name, asset_id: media.id }
  }

  const updateEntity = (kind, id, data, parent = null) => store.put(kind, { ...domain.require(id, kind), ...snake(data) }, parent)
  const comicOptions = () => {
    const config = settings()
    return {
      vision: Boolean(config.baseUrl && (config.comicVisionModel || config.textModel)),
      edit: config.imageBackend === 'comfyui'
        ? Boolean((config.imageHost || comfyImage.DEFAULT_IMAGE_HOST) && (config.imagePort || comfyImage.DEFAULT_IMAGE_PORT))
        : Boolean((config.imageBaseUrl || config.baseUrl) && (config.comicEditModel || config.imageModel)),
    }
  }

  let assets
  let comic
  const direction = createCreativeDirection({
    store, domain, directory, ffmpeg, settings, isClosing, ai, saveMedia, rulesFor, scheduledExport,
    getVideoHelpers: () => videoLocal, getAssetProduction: () => assets, failure,
  })
  assets = createAssetProduction({
    store, domain, ffmpeg, types, settings, isClosing, ai, saveMedia, frameLibrary, fetchPublic, job,
    projectVisualStyle: direction.projectVisualStyle, shotReferenceImage: direction.shotReferenceImage,
    shotImageInput: direction.shotImageInput, getVideoHelpers: () => videoLocal, failure,
  })
  videoLocal = createVideoLocalService({
    store, domain, directory, ffmpeg, settings, isClosing, scheduler, pendingThumbnails, h3, saveMedia, onVideoCompleted,
    shotImageReferences: assets.shotImageReferences, shotImageLabels: assets.shotImageLabels,
    shotReferenceImage: direction.shotReferenceImage, videoIdentityUrl: direction.videoIdentityUrl,
    identityMetadata: direction.identityMetadata, appendProjectStyle: direction.appendProjectStyle,
    inspectShotAppearance: direction.inspectShotAppearance, writeDirection: direction.writeDirection,
    getExportComicWhenReady: () => comic.exportComicWhenReady, failure,
  })
  const videoCloud = createVideoCloudService({
    store, domain, directory, ffmpeg, vault, settings, isClosing, cloudH3, cloudPollMs, ai, saveMedia,
    saveVideoTail: direction.saveVideoTail, preferredVgenvTier: videoLocal.preferredVgenvTier,
    videoPending: videoLocal.videoPending, nextVideoVersion: videoLocal.nextVideoVersion,
    completeGeneratedVideo: videoLocal.completeGeneratedVideo, shotImageReferences: assets.shotImageReferences,
    shotImageLabels: assets.shotImageLabels, shotReferenceImage: direction.shotReferenceImage,
    videoIdentityUrl: direction.videoIdentityUrl, identityMetadata: direction.identityMetadata,
    appendProjectStyle: direction.appendProjectStyle, getExportComicWhenReady: () => comic.exportComicWhenReady, failure,
  })
  const videoOrch = createVideoOrchestrator({
    store, domain, directory, ffmpeg, vault, settings, sameProvider, ai, minimaxContextIr, rulesFor, saveMedia, job,
    h3Asset: videoLocal.h3Asset, videoPending: videoLocal.videoPending, nextVideoVersion: videoLocal.nextVideoVersion,
    completeGeneratedVideo: videoLocal.completeGeneratedVideo, localVideoConfig: videoLocal.localVideoConfig,
    localVideoInput: videoLocal.localVideoInput, generateLocalVideo: videoLocal.generateLocalVideo,
    cloudVideoInput: videoCloud.cloudVideoInput, generateCloudVideo: videoCloud.generateCloudVideo,
    shotImageReferences: assets.shotImageReferences, shotReferenceImage: direction.shotReferenceImage,
    projectVisualStyle: direction.projectVisualStyle, videoStyle: direction.videoStyle,
    castDirection: direction.castDirection, appendProjectStyle: direction.appendProjectStyle,
    withProjectWritingInstruction: direction.withProjectWritingInstruction, writeDirection: direction.writeDirection,
    takeFrames: direction.takeFrames, filmPortraits: direction.filmPortraits, failure,
  })
  const filmPost = createFilmPostJobs({
    store, domain, directory, ffmpeg, failure, settings, isClosing, mediaController, saveMedia,
    saveVideoTail: direction.saveVideoTail, nextVideoVersion: videoLocal.nextVideoVersion, h3Asset: videoLocal.h3Asset,
    job, writeDirection: direction.writeDirection, reviewCandidate: videoLocal.reviewCandidate, getAgent: () => agent,
  })
  comic = createComicPipeline({
    store, domain, directory, ffmpeg, failure, settings, isClosing, ai, comicOptions,
    h3Asset: videoLocal.h3Asset, saveMedia, job, generateLocalVideo: videoLocal.generateLocalVideo,
    videoPending: videoLocal.videoPending, scheduledExport,
  })

  const filmProduction = createFilmProduction({
    store, domain, notify: notifyAgentJob, lockScene: direction.lockFilmScene, locateArrival: direction.locateFilmArrival, joinPickup: direction.joinFilmPickup,
    planTake: (episode, shot, spec, previous, signal) => direction.directShotPrompt({
      episode, shot: previous?.videoId ? { ...shot, video: store.get(previous.videoId) } : shot, signal,
      source: shot.video_prompt || shot.description, preserveDialogue: true, allowReferenceChoice: true, chooseLooks: true,
      ...(shot.pickup ? { script: shot.video_prompt, continuityShotId: false } : {}),
      supplied: shot.arrival ? [{ url: shot.arrival.url, label: '本镜场景参考 · 来源视频的实际画面' }] : [],
      target: { durationSeconds: shot.duration_seconds, resolution: spec.resolution },
      instruction: [
        shot.pickup ? '本次只实拍补拍稿指定的尾段。前段动作已由原片保留，剪辑时会接入；按镜稿延续地点、人物、道具与动作状态。' : spec.instruction,
        '当前只拍这一镜。按工作台本镜剧情确定焦点、发声人和剪出动作，集体行动写出实际在场角色的项目名，沿用绑定造型。把审片意见写成观众能看见的表演、机位和能听见的声音。项目角色可选：' + episode.cast.map((c) => c.extracted_name).join('、'),
        shot.arrival && '场景参考的实际可见内容如下。结合镜稿选择机位，保留动作所需物件和空间关系；只有镜稿要求跨越地点时才安排越界动作：' + shot.arrival.description,
        previous && '本镜最近未通过版本的实际拍法与审片记录（只用于复盘失败，不覆盖本轮剧情）：' + JSON.stringify(store.list('video', shot.id)
          .filter((video) => video.production_review?.verdict === 'retake').sort((a, b) => a.version_no - b.version_no).slice(-3)
          .map((video) => ({ version: video.version_no, prompt: (video.source_prompt || video.prompt || '').slice(0, 2200), review: video.production_review.note }))),
        previous && '比较这些版本。若同一错误重复出现，改变造成它的镜头组织或调度，不仅在原拍法上增加否定句。短镜里跨切导致状态提前或复位时，考虑用一个连续镜头保持因果顺序；多项动作挤占时间时，让静态前提从起幅就成立，把时间留给关键动作。保留已拍对的身份、场地和情节落点。',
        previous?.review && '对照上版实拍与音轨作具体修正：' + previous.review.note + '。' + previous.review.revision,
      ].filter(Boolean).join('\n'),
    }),
    submitTake: async (episode, shot, spec, attempt, jobId, beforeSubmit, signal) => {
      const plan = attempt.plan
      const model = videoLocal.videoModels().models.find((m) => m.model_name === spec.modelName)
      if (!model) throw failure('制作使用的视频模型已停用', 422)
      const cast = domain.segment(shot, plan.videoPrompt).characters
      const inputs = shotVideoInputs(shot, null, shot.independent_opening, model.provider_key)
      if (plan.referenceInput && plan.referenceInput.mode !== 'video') {
        const reference = plan.referenceInput
        if (inputs.videoReferenceAssetId !== reference.assetId) throw failure('参考视频已变更，请重新调优', 409)
        inputs.videoReferenceAssetId = ''
        if (reference.mode === 'still') {
          const source = domain.require(reference.assetId, 'media')
          const bytes = await require('./film.cjs').shotStill({ filename: videoLocal.h3Asset(source.url, 'video').file, seconds: reference.seconds, crop: reference.crop, ffmpeg })
          const media = await saveMedia(bytes, '.jpg', 'image/jpeg', { source_media_id: source.id, source_time_seconds: reference.seconds })
          inputs.previousFrameAssetIds = [...(inputs.previousFrameAssetIds || []), media.id]
        }
      }
      return videoOrch.generateAgentVideo(shot.id, {
        modelName: spec.modelName, resolution: spec.resolution, aspectRatio: spec.ratio,
        durationSeconds: shot.duration_seconds, prompt: plan.videoPrompt, sourcePrompt: plan.videoPrompt, directed: true, useOriginalPrompt: true,
        generateAudio: model.supports_audio, useCharacterReferences: Boolean(plan.lookChoices?.length) || cast.some((c) => characterReferenceUrl(c)),
        destinationReferenceId: shot.arrival?.mediaId, lookChoices: plan.lookChoices,
        useSceneReference: Boolean(shot.scene?.reference_url), useCurrentFrame: Boolean(shot.frame_url), ...inputs,
      }, false, plan.continuity, attempt.key, { jobId, beforeSubmit, signal })
    },
    reviewTake: (shot, video, previous, spec, signal, nextPrompt, cutNote) => reviewFilmTake({
      shot, video, previous, nextPrompt, cutNote, instruction: spec.instruction, userRequest: spec.userRequest,
      cast: shot.characters, directory, ffmpeg, writeDirection: direction.writeDirection, signal, inspectAppearance: direction.inspectShotAppearance,
    }),
    exportFilm: (episode, clips, onProgress) => scheduledExport({ episode, film: { clips, ratio: episode.project.aspect_ratio }, store, directory, ffmpeg, onProgress }),
  })

  const agent = creativeAgent({
    store, domain, ai, job, failure, imageAsset: direction.shotReferenceImage, imageInput: direction.shotImageInput,
    saveCover: async (bytes, ratio) => saveMedia(await comicImages(ffmpeg).fitAspectRatio(bytes, ratio), '.png', 'image/png'),
    savePhotoReference: (image, source) => saveMedia(image.bytes, path.extname(image.filename), image.mimeType, { source }),
    readFilmSubtitles: filmPost.readFilmSubtitles, editFilmSubtitles: filmPost.editFilmSubtitles, fetchPublic,
    readableImage: (item) => Boolean(item?.url && fs.existsSync(path.join(directory, 'media', path.basename(item.url)))),
    invoke: (pathname, data, options) => route('POST', { pathname }, data, options),
    projectStyle: direction.projectVisualStyle, directShotPrompt: direction.directShotPrompt, directInsertedShots: direction.directInsertedShots,
    sampleImageVideo: async (video) => {
      const existing = store.list('media').find((item) => item.source_video_id === video.id && item.shot_image_reference
        && fs.existsSync(path.join(directory, 'media', path.basename(item.url))))
      if (existing) return existing
      const filename = videoLocal.h3Asset(video.output_url, 'video').file
      const info = await require('./film.cjs').probeMedia(ffmpeg, filename)
      const seconds = Math.min(info.duration / 4, 1)
      const bytes = await require('./film.cjs').shotStill({ filename, seconds, ffmpeg })
      return saveMedia(bytes, '.jpg', 'image/jpeg', { source_video_id: video.id, seconds, shot_image_reference: true })
    },
    videoModels: videoLocal.videoModels, bindGeneratedFrame: assets.bindGeneratedFrame, queueCastPortrait: assets.queueCastPortrait,
    generateVideo: videoOrch.generateAgentVideo, filmProduction, inspectShotAppearance: direction.inspectShotAppearance,
  })

  const stage = require('./stage/service.cjs').stageService({
    directory, store, domain, ffmpeg, saveMedia, nextVideoVersion: videoLocal.nextVideoVersion,
    host: () => settings().upscaleHost || defaultUpscaleHost, notify: notifyAgentJob,
  })
  const storage = storageCenter(directory)
  const UNHANDLED = Symbol('unhandled')

  const handleSettingsRoute = createSettingsRoutes({
    UNHANDLED, store, domain, directory, vault, settings, getProfile, textConnection,
    validateTextReasoningEffort, sameProvider, providerKeys, localVideoConfig: videoLocal.localVideoConfig,
    preferredVgenvTier: videoLocal.preferredVgenvTier, videoModels: videoLocal.videoModels, comicOptions,
    h3, cloudH3, cloudKey: videoCloud.cloudKey, ai, storage, scheduler, frameLibrary, checkUpdate, performanceSnapshot, failure,
  })
  const handleLibraryRoute = createLibraryRoutes({
    UNHANDLED, store, domain, directory, ffmpeg, styleFamilies, selectedCastImage: assets.selectedCastImage, updateEntity,
    job, projectVisualStyle: direction.projectVisualStyle, generateCharacterSheet: assets.generateCharacterSheet,
    characterSourceImage: assets.characterSourceImage, produceSceneImage: assets.produceSceneImage,
    ai, upload, h3Asset: videoLocal.h3Asset, proxies, frameLibrary, isClosing, failure,
  })
  const handleSegmentsRoute = createSegmentsRoutes({
    UNHANDLED, store, domain, directory, ffmpeg, types, ai, h3Asset: videoLocal.h3Asset, saveMedia, saveVideoTail: direction.saveVideoTail,
    nextVideoVersion: videoLocal.nextVideoVersion, bindSceneReference: assets.bindSceneReference,
    sceneVersionForImage: assets.sceneVersionForImage, shotImageReferences: assets.shotImageReferences,
    submitShotPost: filmPost.submitShotPost, submitShotRife: filmPost.submitShotRife, videoUpscaleInput: filmPost.videoUpscaleInput,
    renderVideoUpscale: filmPost.renderVideoUpscale, generateVideo: videoOrch.generateVideo,
    prepareVideoPrompt: videoOrch.prepareVideoPrompt, shotSourcePrompt: direction.shotSourcePrompt,
    shotReferenceImage: direction.shotReferenceImage, shotImageInput: direction.shotImageInput,
    shotCreativeContext: direction.shotCreativeContext, characterSourceImage: assets.characterSourceImage,
    appendProjectStyle: direction.appendProjectStyle, bindGeneratedFrame: assets.bindGeneratedFrame, rulesFor, job, failure,
  })
  const handleEpisodesRoute = createEpisodesRoutes({
    UNHANDLED, store, domain, directory, ffmpeg, filmAudioTypes, settings, isClosing, ai, job, upload, saveMedia,
    h3Asset: videoLocal.h3Asset, rulesFor, videoModels: videoLocal.videoModels, projectVisualStyle: direction.projectVisualStyle,
    withProjectWritingInstruction: direction.withProjectWritingInstruction, writeDirection: direction.writeDirection,
    directShotPrompt: direction.directShotPrompt, queueCastPortrait: assets.queueCastPortrait,
    sceneVersionForImage: assets.sceneVersionForImage, bindSceneReference: assets.bindSceneReference,
    produceSceneImage: assets.produceSceneImage, selectedCastImage: assets.selectedCastImage,
    generateCharacterSheet: assets.generateCharacterSheet, bindWorkbenchImage: assets.bindWorkbenchImage,
    submitShotRife: filmPost.submitShotRife, submitVideoUpscale: filmPost.submitVideoUpscale,
    startComicAnalysis: comic.startComicAnalysis, requireFilmExport: filmPost.requireFilmExport,
    filmSubtitleSource: filmPost.filmSubtitleSource, hasSavedFilmSubtitles: filmPost.hasSavedFilmSubtitles,
    filmExportJobs: filmPost.filmExportJobs, completedFilmExport: filmPost.completedFilmExport,
    scheduledExport, rifeRemote: filmPost.rifeRemote, failure,
  })
  const { handleProjectsRoute, handleQuickAndMiscRoute } = createProjectsAndQuickRoutes({
    UNHANDLED, store, domain, settings, ai, createComicProject: comic.createComicProject, cancelVgenvVideo: videoCloud.cancelVgenvVideo,
    updateEntity, selectedCastImage: assets.selectedCastImage, saveCastImage: assets.saveCastImage,
    projectVisualStyle: direction.projectVisualStyle, generateVideo: videoOrch.generateVideo, videoPending: videoLocal.videoPending, failure,
  })

  async function route(method, url, data, { deferFrameBinding = false, searchPublic = true, importMedia, response } = {}) {
    const p = url.pathname
    const parts = p.split('/').filter(Boolean)
    if ((parts[2] === 'episodes' && parts[4] === 'stage3d') || (parts[2] === 'projects' && parts[4] === 'assets-3d')) {
      return stage.route(method, parts, data)
    }
    if (parts[2] === 'creative-agent') {
      const [, , , chatId, action, actionId] = parts
      if (chatId === 'submissions' && !action && method === 'POST') return agent.submit(data)
      if (!chatId) {
        if (method === 'GET') return agent.list()
        if (method === 'POST') return agent.create(data)
      }
      if (chatId && !action && method === 'GET') {
        if (!url.searchParams.has('since')) return agent.get(chatId)
        return store.poll(chatId, url.searchParams.get('since'), () => agent.get(chatId))
      }
      if (chatId && action === 'messages' && method === 'POST') {
        const result = await agent.turn(chatId, data)
        const reply = [...(result?.messages || [])].reverse().find((message) => message.role === 'assistant')
        if (reply && !reply.actions?.some((item) => item.status === 'RUNNING')) {
          notifyAgentCompleted({ chatId, title: result.title, summary: reply.text?.slice(0, 120) })
        }
        return result
      }
      if (chatId && action === 'compact' && method === 'POST') return agent.compact(chatId)
      if (chatId && action === 'actions' && actionId && method === 'POST') return agent.decide(chatId, actionId, data.decision, data.retryToken, data.referenceKey, data.portraitIds)
      throw failure('对话操作不存在', 404)
    }
    const settingsResult = await handleSettingsRoute(method, p, data, { importMedia })
    if (settingsResult !== UNHANDLED) return settingsResult
    const projectResult = await handleProjectsRoute(method, url, p, parts, data)
    if (projectResult !== UNHANDLED) return projectResult
    const libraryResult = await handleLibraryRoute(method, url, p, parts, data, { response })
    if (libraryResult !== UNHANDLED) return libraryResult
    const episodeResult = await handleEpisodesRoute(method, url, parts, data, { deferFrameBinding, searchPublic })
    if (episodeResult !== UNHANDLED) return episodeResult
    const segmentResult = await handleSegmentsRoute(method, url, parts, data, { deferFrameBinding })
    if (segmentResult !== UNHANDLED) return segmentResult
    const miscResult = await handleQuickAndMiscRoute(method, url, p, parts, data)
    if (miscResult !== UNHANDLED) return miscResult
    throw failure(method === 'GET' ? '本地版没有此数据接口' : '此功能暂未接入本地引擎，当前数据未修改', method === 'GET' ? 404 : 501)
  }

  async function serveFile(req, res, filename, downloadFilename = '') {
    let stat
    try { stat = await fsp.stat(filename); if (!stat.isFile()) throw new Error() } catch { throw failure('文件不存在', 404) }
    res.setHeader('Content-Type', types[path.extname(filename)] || 'application/octet-stream')
    res.setHeader('Accept-Ranges', 'bytes')
    if (downloadFilename) {
      const ext = path.extname(filename)
      const safeName = String(downloadFilename).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 150)
      if (safeName) {
        const finalName = ext && !safeName.toLowerCase().endsWith(ext.toLowerCase()) ? `${safeName}${ext}` : safeName
        res.setHeader('Content-Disposition', `attachment; filename="export${ext}"; filename*=UTF-8''${encodeURIComponent(finalName)}`)
      }
    }
    let start = 0
    let end = stat.size - 1
    let status = 200
    if (req.headers.range) {
      const match = req.headers.range.match(/^bytes=(\d+)-(\d*)$/)
      if (!match) throw failure('不支持此文件范围', 416)
      start = Number(match[1])
      end = match[2] ? Math.min(Number(match[2]), end) : end
      if (start > end || start >= stat.size) throw failure('文件范围无效', 416)
      status = 206
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`)
    }
    res.writeHead(status, { 'Content-Length': Math.max(0, end - start + 1) })
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(filename, { start, end }).on('error', () => res.destroy()).pipe(res)
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(origin).host) throw failure('无效主机', 403)
      const url = new URL(req.url, origin)
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
      if (req.headers['sec-fetch-dest'] === 'worker' && url.pathname.startsWith('/assets/lod-worker-') && url.pathname.endsWith('.js')) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'")
      }
      if (req.headers['sec-fetch-dest'] === 'worker' && url.pathname.startsWith('/assets/portrait-worker-') && url.pathname.endsWith('.js')) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'")
      }
      if (url.pathname === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"status":"ok","mode":"desktop-local"}') }
      if (req.headers.origin && req.headers.origin !== origin) throw failure('不允许跨站请求', 403)
      if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) throw failure('不允许跨站请求', 403)
      const proxy = url.pathname.match(/^\/api\/story\/preview-proxies\/([a-f0-9]{64})$/)?.[1]
      if (proxy && ['GET', 'HEAD'].includes(req.method)) return await cacheAccess(directory, () => serveFile(req, res, proxies.filename(proxy)), res)
      const thumbnailId = url.pathname.match(/^\/api\/story\/videos\/([\w-]+)\/thumbnail$/)?.[1]
      if (thumbnailId && ['GET', 'HEAD'].includes(req.method)) {
        return await cacheAccess(directory, async () => {
          const thumbnail = await videoLocal.generationThumbnail(thumbnailId)
          res.setHeader('Cache-Control', 'private, max-age=86400')
          return await serveFile(req, res, thumbnail)
        }, res)
      }
      if (url.pathname.startsWith('/api/')) {
        if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/api/stage/native') return await stage.trace(req, res)
        const parts = url.pathname.split('/').filter(Boolean)
        if (req.method === 'GET' && parts.length === 8 && parts[1] === 'story' && parts[2] === 'projects' && parts[4] === 'assets-3d' && parts[6] === 'geometry') {
          return await cacheAccess(directory, async () => {
            const file = await stage.geometry(parts[3], parts[5], parts[7], url.searchParams.has('verify'))
            res.setHeader('Cache-Control', 'no-store')
            if (!file) { res.writeHead(204); return res.end() }
            return await serveFile(req, res, file)
          }, res)
        }
        if (req.method === 'GET' && parts.length === 8 && parts[1] === 'story' && parts[2] === 'episodes' && parts[4] === 'stage3d' && parts[5] === 'masters' && parts[7] === 'archive') {
          return await stage.archive(parts[3], parts[6], res)
        }
        const isStageUpload = req.method === 'POST' && parts.length === 5 && parts[1] === 'story' && parts[2] === 'projects' && parts[4] === 'assets-3d'
        if (url.pathname === '/api/local/backup' && req.method === 'GET' && url.searchParams.get('format') === 'archive') return await archives.download(directory, store, res, url.searchParams.get('project'))
        if (url.pathname === '/api/local/backup' && req.method === 'GET') return await archives.downloadJson(directory, res)
        const isArchive = url.pathname === '/api/local/restore' && req.method === 'POST' && url.searchParams.get('confirm') === 'archive'
        const result = isArchive ? await archives.restore(directory, req, (backup, importMedia) => route('POST', url, { backup, confirm: true }, { importMedia }))
          : isStageUpload ? await stage.upload(req, url, parts[3]) : await route(req.method, url, ['GET', 'HEAD'].includes(req.method) ? {} : await body(req), { response: res })
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        return res.end(JSON.stringify(result))
      }
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      const base = relative.startsWith('media/') ? directory : staticDirectory
      let filename = path.resolve(base, relative || 'index.html')
      if (!filename.startsWith(path.resolve(base) + path.sep)) throw failure('无效路径', 403)
      if (!relative.startsWith('media/') && !path.extname(relative)) filename = path.join(staticDirectory, 'index.html')
      const downloadFilename = relative.startsWith('media/') ? (url.searchParams.get('filename') || '') : ''
      return await serveFile(req, res, filename, downloadFilename)
    } catch (error) {
      if (res.headersSent) return res.destroy()
      res.writeHead(error.status || 500, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ detail: error.status ? error.message : '本地操作失败，请重试；已有数据仍保存在本机' }))
    }
  })

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) })
  origin = 'http://127.0.0.1:' + server.address().port
  for (const video of store.list('video').filter((v) => v.status === 'SUCCEEDED')) {
    if (video.continuity_source && video.continuity_review?.status === 'pending') void videoLocal.reviewCompletedCut(video)
    if (video.candidate_only && video.appearance_review?.verdict === 'pending') void videoLocal.reviewCandidate(video)
  }
  for (const video of store.list('video').filter((item) => item.local_h3_config && videoLocal.videoPending(item)).reverse()) videoLocal.runLocalVideo(video)
  for (const video of store.list('video').filter((item) => item.cloud_h3_provider && videoLocal.videoPending(item))) {
    if (video.provider_task_id) void videoCloud.runCloudVideo(video)
    else {
      store.put('video', {
        ...video, status: 'FAILED',
        error_message: video.status === 'SUBMITTING' ? '提交结果待核对，请先查看云平台任务记录再重试' : '提交前应用已退出，请重新生成',
      }, video.segment_id || 'quick')
    }
  }
  for (const project of store.list('project').filter((item) => item.entry_mode === 'COMIC')) {
    for (const episode of store.list('episode', project.id)) comic.exportComicWhenReady(episode.id)
  }
  stage.resume()
  filmProduction.resume()
  return {
    origin, store, domain,
    close: async () => {
      closing = true
      proxies.close()
      scheduler.close()
      const drained = filmProduction.close()
      mediaController.abort()
      comfyImage.closeTunnels()
      cloudH3.close()
      h3.close()
      require('./film.cjs').cancelAll()
      await stage.close()
      await drained
      await storage.close()
      return new Promise((resolve) => server.close(() => { store.close(); resolve() }))
    },
  }
}

module.exports = { startServer }
