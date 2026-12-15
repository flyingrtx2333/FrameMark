// @ts-check
/** @import * as T from '../../shared/types/services.d.ts' */
const { snake, characterReferenceUrl } = require('../domain.cjs')
const { renderScene } = require('../scene-images.cjs')
const { prepareCharacterSheet } = require('../character-sheet.cjs')
const { hasShotImageMention, nextShotImageNumber, removeShotImageMention } = require('../shot-image-mention.mjs')

/** @param {T.AssetProductionDeps} deps */
function createAssetProduction({
  store,
  domain,
  ffmpeg,
  types,
  settings,
  isClosing,
  ai,
  saveMedia,
  frameLibrary,
  fetchPublic,
  job,
  projectVisualStyle,
  shotReferenceImage,
  shotImageInput,
  getVideoHelpers,
  failure,
}) {
  /** @param {T.SceneImage} input @param {T.Progress} update */
  async function produceSceneImage({ projectId, name, description, instruction, aspectRatio, timeOfDay, referenceVersionId, referenceMediaId, reuse, searchPublic }, update) {
    const style = projectId ? projectVisualStyle(projectId) : ''
    const normalize = /** @param {unknown} value */ (value) => String(value || '').normalize('NFKC').replace(/[\s·/]+/g, '').toLowerCase()
    const localReference = projectId && !referenceVersionId && !referenceMediaId
      ? store.list('segment').find((shot) => shot.project_id === projectId && shot.scene_version_id
        && normalize(shot.location) === normalize(name) && normalize(shot.time_of_day) === normalize(timeOfDay)
        && store.get(shot.scene_version_id)?.reference_url)
      : null
    const sourceVersion = referenceVersionId ? domain.require(referenceVersionId, 'scene-version') : store.get(localReference?.scene_version_id)
    const sourceMedia = referenceMediaId ? selectedCastImage({ faceMediaId: referenceMediaId }) : null
    const referenceUrl = sourceMedia?.url || sourceVersion?.reference_url
    if (reuse && referenceUrl && style && sourceVersion?.image_style === style && sourceVersion.aspect_ratio === aspectRatio) {
      return { url: referenceUrl, reference_url: referenceUrl, output_url: referenceUrl, image_style: style, scene_method: 'REUSE', scene_source: sourceVersion.scene_source }
    }
    let reference
    if (referenceUrl) {
      const file = getVideoHelpers().h3Asset(referenceUrl, 'image')
      const bytes = await file.read()
      if (bytes.length > 10 * 1024 * 1024) throw failure('场景参考图不能超过 10MB', 422)
      reference = { bytes, mimeType: types[file.extension], filename: 'scene' + file.extension }
    }
    const source = sourceVersion
      ? { ...sourceVersion.scene_source, reference_version_id: sourceVersion.id }
      : sourceMedia?.scene_source
    const result = await renderScene({ ai, name, description, instruction, style, aspectRatio, reference, source, update, fetchPublic, searchPublic })
    const fields = { image_style: style, scene_method: result.method, scene_source: result.source, provider_prompt: result.prompt }
    store.put('media', { ...result.media, ...fields })
    return { ...result.media, ...fields, reference_url: result.media.url, output_url: result.media.url }
  }

  /** @param {Error & {providerError?: {status?: number}}} error */
  function shouldRetryCharacterSheet(error) {
    if (isClosing()) return false
    const message = String(error?.message || '')
    if (/请先在|请填写有效|接口地址需使用|本机媒体引擎不可用|参考图不能超过|参考图不存在|格式不支持/.test(message)) return false
    const status = error?.providerError?.status ?? Number(message.match(/AI 服务返回 (\d{3})/)?.[1])
    if (status && status >= 400 && status < 500 && status !== 429 && status !== 408) return false
    return /三视图需要纯白背景|角色设定图读取失败|图像接口未返回图片|生成结果下载失败|超时|连接失败/.test(message)
      || status === 429 || status === 408 || status >= 500
  }

  /** @param {string} identity @param {string} style @param {{bytes: Uint8Array, mimeType: string, filename: string}} reference @param {T.Progress} update @param {string} [referenceUsage] */
  async function generateCharacterSheet(identity, style, reference, update, referenceUsage) {
    if (!ffmpeg) throw failure('本机媒体引擎不可用，无法处理角色三视图', 422)
    const maxAttempts = 3
    const baseLines = [
      '标准角色设定三视图，同一人物在纯白 #FFFFFF 的横版设定画布上分三等宽列排列。左列正面，中列严格 90° 侧面，右列背面。三列均为全身正交平视，头脚完整入画。',
      '统一五官、身高体型、发型、服装、鞋和配饰。自然直立、等比例，头顶和脚线对齐。三个立像分别居中，列间留出至少一指宽的纯白竖向空白，四周留纯白边距。',
      reference && (referenceUsage ? `参考图用途：${referenceUsage}。其余造型按人物设定。`
        : '参考图用于保持同一张脸、发型和体型。三个视角统一穿下面指定的同一套服装，重绘衣服和标识。'),
      identity && `人物设定中的身份、外貌与服装：${identity}`,
      style && `人物的线条、上色和材质风格：${style}`,
      '人物以外整张画布均为平坦纯白 #FFFFFF。画面只保留三个独立的全身立像和衣服上明确指定的字样。场景、地面、投影、特效、边框及标注都留白。',
    ].filter(Boolean)
    let lastError
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const prompt = (attempt > 1
        ? [...baseLines, '重要修正：必须生成左、中、右三列互不接触、互不遮挡的全身人像，禁止暗色背景、地面阴影或多余环境。']
        : baseLines).join('\n')
      try {
        return await ai.image(prompt, {
          size: '1536x1024',
          reference,
          persist: /** @param {Uint8Array} bytes */ async (bytes) => {
            try {
              const { sheet, identity: idCard } = await prepareCharacterSheet(ffmpeg, bytes)
              const portrait = await saveMedia(idCard, '.png', 'image/png')
              const media = await saveMedia(sheet, '.png', 'image/png')
              return store.put('media', { ...media, full_body_url: portrait.url })
            } catch (sheetError) {
              if (settings().imageBackend === 'comfyui' && /三视图需要纯白背景/.test(sheetError.message)) {
                const media = await saveMedia(bytes, '.png', 'image/png')
                return store.put('media', { ...media, full_body_url: media.url })
              }
              throw sheetError
            }
          },
        })
      } catch (error) {
        lastError = error
        if (attempt >= maxAttempts || !shouldRetryCharacterSheet(error)) throw error
        const sheetIssue = /三视图需要纯白背景|角色设定图读取失败/.test(error.message)
        update?.({ message: `${sheetIssue ? '三视图构图未达标' : '生图服务波动'}，正自动重试（${attempt + 1}/${maxAttempts}）` })
        if (!sheetIssue) await new Promise((resolve) => setTimeout(resolve, 900 * attempt))
      }
    }
    throw lastError
  }

  /** @param {T.Doc} version */
  async function characterSourceImage(version) {
    const url = characterReferenceUrl(version)
    if (!url) return undefined
    const file = getVideoHelpers().h3Asset(url, 'image')
    const bytes = await file.read()
    if (bytes.length > 10 * 1024 * 1024) throw failure('角色参考图不能超过 10MB', 422)
    return { bytes, mimeType: types[file.extension], filename: 'character' + file.extension }
  }

  /** @param {T.Cast} cast @param {T.MediaAsset} media @param {string} style @param {T.Look} [look] */
  function saveCastImage(cast, media, style, look) {
    const current = store.get(cast.character_version_id)
    const description = look?.description || cast.description || ''
    const input = { description, identityPrompt: description || cast.extracted_name, faceUrl: media.url, fullBodyUrl: media.full_body_url || '', imageStyle: style, ...(look ? { name: look.name } : {}) }
    const version = current?.character_id
      ? domain.version('character', current.character_id, input)
      : domain.createLibrary('character', { name: cast.extracted_name, ...input }, true).versions[0]
    store.put('character-version', { ...version, status: 'LOCKED' }, version.character_id)
    const binding = { character_version_id: version.id, face_media_id: media.id }
    const saved = store.put('cast', {
      ...cast,
      ...(!look || cast.looks[0].id === look.id ? binding : {}),
      ...(look ? { looks: cast.looks.map((item) => (item.id === look.id ? { ...item, ...binding } : item)) } : {}),
    }, cast.project_id)
    return { cast: saved, version }
  }

  /** @param {T.Episode} episode @param {string} castId @param {T.Input} [data] @param {T.Portrait} [candidate] */
  function queueCastPortrait(episode, castId, data = {}, candidate) {
    const id = episode.id
    /** @type {T.Cast} */
    const cast = domain.require(castId, 'cast')
    if (cast.project_id !== episode.project_id) throw failure('角色不属于此项目')
    if (candidate && (cast.extracted_name !== candidate.name || cast.role_type === 'EXTRA'
      || (cast.character_version_id || null) !== candidate.versionId
      || (!candidate.instruction && characterReferenceUrl(domain.cast(cast))))) {
      throw failure('角色设定已更新', 409)
    }
    const look = cast.looks?.find((item) => item.id === data.lookId)
    if (data.lookId && !look) throw failure('角色造型不存在', 404)
    const style = projectVisualStyle(episode.project_id)
    const instruction = typeof data.instruction === 'string' ? data.instruction.trim() : ''
    if (instruction.length > 4000) throw failure('角色出图要求不能超过 4000 字', 422)
    const sourceImage = shotReferenceImage(data.referenceMediaId)
    const identity = [cast.extracted_name, look?.description || cast.description?.trim(), instruction].filter(Boolean).join('，')
    const target = { cast_id: cast.id, look_id: look?.id || null }
    if (store.list('job', id).some((item) => item.job_type === 'CHARACTER_IMAGE'
      && ['PENDING', 'RUNNING'].includes(item.status)
      && item.payload_json?.cast_id === target.cast_id && item.payload_json.look_id === target.look_id)) {
      throw failure('该角色三视图正在生成', 409)
    }
    return job(id, 'CHARACTER_IMAGE', async (_initial, update) => {
      const reference = sourceImage ? await shotImageInput(sourceImage)
        : data.useExistingReference === false ? undefined
          : await characterSourceImage(store.get(look?.character_version_id || cast.character_version_id))
      const referenceUsage = sourceImage && typeof data.referenceUsage === 'string' ? data.referenceUsage.trim().slice(0, 500) : ''
      const media = await generateCharacterSheet(identity, style, reference, update, referenceUsage)
      /** @type {T.Cast} */
      const latest = store.get(cast.id)
      const latestLook = latest?.looks?.find((item) => item.id === look?.id)
      if (!latest || latest.extracted_name !== cast.extracted_name || latest.description !== cast.description || latest.character_version_id !== cast.character_version_id
        || (look && (!latestLook || latestLook.description !== look.description || latestLook.character_version_id !== look.character_version_id))) {
        throw failure('角色设定已变化，请重新生成', 409)
      }
      const { version } = store.transaction(() => saveCastImage(latest, media, style, latestLook))
      return { character_id: version.character_id, character_version_id: version.id, face_url: media.url }
    }, target)
  }

  /** @param {T.Input} data */
  function selectedCastImage(data) {
    if (!data.faceMediaId) return null
    const media = domain.require(data.faceMediaId, 'media')
    if (!media.mime_type?.startsWith('image/')) throw failure('请选择角色图片', 422)
    return media
  }

  /** @param {string} mediaId @param {T.Shot} shot */
  function sceneVersionForImage(mediaId, shot) {
    const media = domain.require(mediaId, 'media')
    if (!media.url || !media.mime_type?.startsWith('image/')) throw failure('请选择场景图片', 422)
    const versions = store.list('scene-version').filter((version) => version.status === 'LOCKED'
      && version.reference_url === media.url && store.get(version.scene_id))
    const current = versions.find((version) => version.id === shot.scene_version_id) || versions[0]
    if (current) return current.id
    const name = String(shot.location || '').trim().slice(0, 120) || media.frame_library?.title || '分镜场景'
    const scene = store.put('scene', { name, description: '', aliases: [], is_preset: false })
    const version = domain.version('scene', scene.id, { referenceUrl: media.url, referenceMediaId: media.id })
    return store.put('scene-version', { ...version, status: 'LOCKED' }, scene.id).id
  }

  /** @param {T.Shot} shot @param {string} sceneVersionId */
  function bindSceneReference(shot, sceneVersionId) {
    const useSceneReference = Boolean(store.get(sceneVersionId)?.reference_url)
    return domain.saveSegment(shot.id, {
      sceneVersionId,
      videoSettingsJson: {
        ...shot.video_settings, ...shot.video_settings_json,
        useSceneReference, use_scene_reference: useSceneReference,
      },
    })
  }

  /** @param {T.Shot} shot @param {string[]} [requestedIds] */
  function shotImageReferences(shot, requestedIds) {
    const images = shot?.shot_images || []
    if (requestedIds !== undefined && (!Array.isArray(requestedIds)
      || requestedIds.some((id) => !images.some((image) => image.media_id === id)))) {
      throw failure('请选择当前镜头的分镜图', 422)
    }
    const savedIds = shot?.video_settings_json?.shot_image_reference_ids ?? shot?.video_settings_json?.shotImageReferenceIds
      ?? shot?.video_settings?.shot_image_reference_ids ?? shot?.video_settings?.shotImageReferenceIds
    const ids = new Set(requestedIds ?? (Array.isArray(savedIds) ? savedIds : []))
    return images.filter((image) => ids.has(image.media_id))
  }

  /** @param {T.ShotImageRef[]} images @param {string[]} pictureUrls */
  function shotImageLabels(images, pictureUrls) {
    return new Map(images.map((image) => [image.number, `<Picture ${pictureUrls.indexOf(image.url) + 1}>`]))
  }

  /**
   * @param {string} episodeId
   * @param {string} segmentId
   * @param {string} mediaId
   * @param {{append: boolean, expectedUrl?: string}} input
   */
  function bindGeneratedFrame(episodeId, segmentId, mediaId, { append, expectedUrl }) {
    const media = domain.require(mediaId, 'media')
    /** @type {T.Shot} */
    const shot = domain.require(segmentId, 'segment')
    frameLibrary.add(media, { shot, source: 'generated' })
    return bindWorkbenchImage(episodeId, segmentId, { kind: 'frame', mediaId, append, expectedUrl })
  }

  /** @param {string} episodeId @param {string} segmentId @param {T.Input} data */
  function bindWorkbenchImage(episodeId, segmentId, data) {
    /** @type {T.Shot} */
    const shot = domain.require(segmentId, 'segment')
    if (shot.episode_id !== episodeId) throw failure('镜头不属于当前剧集', 422)
    const kind = data.kind || 'storyboard'
    if (!['frame', 'storyboard', 'position'].includes(kind)) throw failure('不支持此图片类型', 422)
    const shotImages = shot.shot_images || []
    if (kind === 'frame' && data.removeImageId !== undefined) {
      const image = shotImages.find((item) => item.media_id === data.removeImageId)
      if (!image) return domain.segment(shot)
      const shotImageReferenceIds = shotImageReferences(shot).filter((item) => item.media_id !== image.media_id).map((item) => item.media_id)
      const videoSettings = { ...shot.video_settings, ...shot.video_settings_json }
      const key = `shot-image:${image.number}`
      const roles = (videoSettings.first_frame_key ?? videoSettings.firstFrameKey) === key
        ? { continuityMode: 'REFERENCE', firstFrameKey: '', firstFrameUrl: '', lastFrameKey: '', lastFrameUrl: '' }
        : (videoSettings.last_frame_key ?? videoSettings.lastFrameKey) === key ? { lastFrameKey: '', lastFrameUrl: '' } : {}
      return domain.saveSegment(segmentId, {
        shotImages: shotImages.filter((item) => item !== image),
        videoPrompt: removeShotImageMention(shot.video_prompt || '', image.number),
        videoSettingsJson: { ...videoSettings, ...roles, ...snake(roles), shotImageReferenceIds, shot_image_reference_ids: shotImageReferenceIds },
      })
    }
    const media = kind === 'frame' && data.mediaId === null
      ? null
      : data.mediaId
        ? domain.require(data.mediaId, 'media')
        : kind === 'frame' && typeof data.mediaUrl === 'string' && data.mediaUrl
          ? store.mediaForUrl(data.mediaUrl)
          : domain.require(data.mediaId, 'media')
    if (kind === 'frame' && data.mediaId !== null && !media) throw failure('图片不存在或已删除', 404)
    if (media && !media.mime_type?.startsWith('image/')) throw failure('请选择图片', 422)
    if (kind === 'frame') {
      const previousUrl = shot.frame_url || ''
      if (data.expectedUrl !== undefined && data.expectedUrl !== previousUrl) throw failure('分镜图已变化，请刷新后重试', 409)
      const frameUrl = media?.url || ''
      if (data.replaceImageId) {
        if (!frameUrl) throw failure('请选择图片', 422)
        const existing = shotImages.find((item) => item.media_id === data.replaceImageId)
        if (existing) {
          const nextImages = shotImages.map((item) => (item === existing ? { ...item, media_id: media.id, url: frameUrl } : item))
          const oldRefs = shotImageReferences(shot).map((item) => item.media_id)
          const shotImageReferenceIds = oldRefs.includes(existing.media_id)
            ? oldRefs.map((id) => (id === existing.media_id ? media.id : id))
            : oldRefs
          const videoSettings = { ...shot.video_settings, ...shot.video_settings_json }
          const key = `shot-image:${existing.number}`
          const roles = {}
          if ((videoSettings.first_frame_key ?? videoSettings.firstFrameKey) === key) roles.firstFrameUrl = frameUrl
          if ((videoSettings.last_frame_key ?? videoSettings.lastFrameKey) === key) roles.lastFrameUrl = frameUrl
          frameLibrary.add(media, { shot })
          return domain.saveSegment(segmentId, {
            shotImages: nextImages,
            videoSettingsJson: { ...videoSettings, ...roles, ...snake(roles), shotImageReferenceIds, shot_image_reference_ids: shotImageReferenceIds },
          })
        }
      }
      if (data.append === true) {
        if (!frameUrl) throw failure('请选择图片', 422)
        if (previousUrl === frameUrl || shotImages.some((image) => image.url === frameUrl || image.media_id === media.id)) return domain.segment(shot)
        const number = nextShotImageNumber(shot)
        if (number > 1) {
          frameLibrary.add(media, { shot })
          return domain.saveSegment(segmentId, {
            shotImages: [...shotImages, { number, media_id: media.id, url: frameUrl }], nextShotImageNumber: number + 1,
          })
        }
      }
      const videoSettings = { ...shot.video_settings, ...shot.video_settings_json }
      /** @type {T.Fields} */
      const changes = {}
      if (!frameUrl || typeof data.useCurrentFrame === 'boolean') changes.useCurrentFrame = Boolean(frameUrl && data.useCurrentFrame)
      else if (hasShotImageMention(shot.video_prompt || '')
        && (videoSettings.continuity_mode ?? videoSettings.continuityMode) !== 'STRICT_FIRST_FRAME') changes.useCurrentFrame = true
      const firstKey = videoSettings.first_frame_key ?? videoSettings.firstFrameKey
      const lastKey = videoSettings.last_frame_key ?? videoSettings.lastFrameKey
      if (firstKey === 'current') {
        changes.firstFrameUrl = frameUrl
        if (!frameUrl) Object.assign(changes, { firstFrameKey: '', lastFrameKey: '', lastFrameUrl: '', continuityMode: 'REFERENCE' })
      }
      if (lastKey === 'current') {
        changes.lastFrameUrl = frameUrl
        if (!frameUrl) changes.lastFrameKey = ''
      }
      const providerMetadata = { ...shot.provider_metadata_json }
      delete providerMetadata.seedance_input_trusted
      if (media) frameLibrary.add(media, { shot })
      const prompt = !frameUrl ? removeShotImageMention(shot.video_prompt || '') : shot.video_prompt
      return domain.saveSegment(segmentId, {
        frameUrl, frameReviewStatus: 'PENDING', providerMetadataJson: providerMetadata,
        ...(prompt !== shot.video_prompt && typeof shot.video_prompt === 'string' ? { videoPrompt: prompt } : {}),
        ...(Object.keys(changes).length ? { videoSettingsJson: { ...videoSettings, ...changes, ...snake(changes) } } : {}),
      })
    }
    const wb = store.get('workbench-' + episodeId) || { id: 'workbench-' + episodeId, revision: 0, data: {} }
    const images = { ...wb.data.images, [kind + ':' + segmentId]: { ...data, url: media.url } }
    return store.put('workbench', { ...wb, episode_id: episodeId, revision: wb.revision + 1, data: { ...wb.data, images } }, episodeId)
  }

  return {
    produceSceneImage,
    shouldRetryCharacterSheet,
    generateCharacterSheet,
    characterSourceImage,
    saveCastImage,
    queueCastPortrait,
    selectedCastImage,
    sceneVersionForImage,
    bindSceneReference,
    shotImageReferences,
    shotImageLabels,
    bindGeneratedFrame,
    bindWorkbenchImage,
  }
}

module.exports = { createAssetProduction }
