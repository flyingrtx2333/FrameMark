// @ts-check
/** @import * as T from '../../shared/types/services.d.ts' */
const { characterReferenceUrl } = require('../domain.cjs')
const { describeCue } = require('../subtitle-cues.cjs')
const { normalizeShotNumber, scriptLimit, limit } = require('./tools.cjs')

/** @param {T.SourceResolverDeps} deps */
function createSourceResolver({ store, imageAsset, readableImage, failure }) {
  /** @param {unknown} value @param {T.ProjectContext} context */
  function resolveShot(value, context) {
    if (value == null || value === '') return context.shot
    const number = normalizeShotNumber(value)
    return context.byNumber.get(number) || (/^\d+$/.test(number)
      ? context.episode?.segments.find(item => item.segment_index === Number(number)) : null)
  }

  /** @param {T.Shot} shot @param {number} imageNumber @param {boolean} allowScene */
  function referenceForShot(shot, imageNumber, allowScene) {
    const media = store.list('media')
    const frames = [{ number: 1, url: shot.frame_url }, ...(shot.shot_images || [])]
    const urls = imageNumber != null ? frames.filter(image => image.number === imageNumber).map(image => image.url)
      : [...frames.map(image => image.url), ...(allowScene ? [shot.scene?.reference_url] : [])]
    for (const url of urls) {
      const asset = url && media.find(item => item.url === url)
      if (asset && ['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime_type) && !(asset.size > 10 * 1024 * 1024)) return asset
    }
    return null
  }

  /** @param {T.AgentSource} source @param {string} mode @param {T.ProjectContext} context @param {T.Turn['attachments']} attachments @param {string} previousImageId @param {T.Turn['visualImages']} visualImages */
  function resolveSource(source, mode, context, attachments, previousImageId, visualImages) {
    if (source == null) {
      if (mode === 'edit') throw failure('微调需要指定一张底图', 422)
      return null
    }
    const list = Array.isArray(attachments) ? attachments : (attachments ? [attachments] : [])
    const purpose = mode === 'edit' ? 'edit' : ['composition', 'appearance'].includes(source.purpose) ? source.purpose : 'scene'
    if (source.kind === 'shot') {
      const number = normalizeShotNumber(source.shot)
      const shot = resolveShot(source.shot, context)
      if (!shot) throw failure(`当前剧集没有参考镜头 ${number || '对应的镜头号'}`, 422)
      const resolvedNumber = context.labels?.get(shot.id) || number
      const imageNumber = source.imageNumber
      if (imageNumber != null && (!Number.isInteger(imageNumber) || imageNumber < 1)) throw failure('请选用底图的实际图片编号', 422)
      const asset = referenceForShot(shot, imageNumber, purpose === 'scene')
      if (!asset) throw failure(`镜头 ${resolvedNumber}${imageNumber == null ? '' : ` 的分镜图 ${imageNumber}`} 没有可用的${mode === 'edit' ? '底图' : '参考图'}`, 422)
      return { kind: source.kind, asset, purpose, number: resolvedNumber, imageNumber, segmentId: shot.id }
    }
    if (source.kind === 'scene') {
      const shot = source.shot ? resolveShot(source.shot, context) : null
      const sceneName = limit(source.name, 100)
      const byName = sceneName && context.episode?.segments.find(item => item.scene?.name === sceneName || item.location === sceneName)
      const target = shot || byName
      const url = target?.scene?.reference_url
      const media = url ? store.mediaForUrl(url) : null
      const asset = media && imageAsset(media.id)
      if (!asset) throw failure(`找不到可用的场景参考图${sceneName ? `（${sceneName}）` : ''}`, 422)
      const resolvedNumber = target ? context.labels?.get(target.id) : undefined
      return { kind: 'scene', asset, purpose: mode === 'edit' ? 'edit' : 'scene', number: resolvedNumber, segmentId: target?.id }
    }
    if (source.kind === 'previous') {
      const asset = imageAsset(previousImageId)
      if (!asset) throw failure('找不到对话中的上一张参考图', 422)
      return { kind: 'previous', asset, purpose: mode === 'edit' ? 'edit' : purpose }
    }
    if (!['attachment', 'conversation', 'project'].includes(source.kind)) throw failure('请指定参考图的来源', 422)
    let picked = null
    if (source.kind === 'attachment') {
      if (source.imageId) {
        picked = list.find(item => item.id === source.imageId)
          || visualImages.find(image => image.id === source.imageId)
      } else if (Number.isInteger(source.index) && source.index >= 1) {
        picked = list[source.index - 1]
      } else {
        picked = list[0]
      }
    } else {
      picked = context.research?.images.get(source.imageId) || visualImages.find(image => image.id === source.imageId)
        || list.find(item => item.id === source.imageId)
    }
    const asset = imageAsset(picked?.id)
    if (!asset) throw failure('找不到要使用的图片，请选择参考图', 422)
    return {
      kind: source.kind,
      asset,
      label: context.research?.images.get(asset.id)?.label,
      purpose: mode === 'edit' ? 'edit' : ['scene', 'appearance'].includes(source.purpose) ? source.purpose : 'composition',
    }
  }

  /** @param {T.AgentSource} source @param {string} mode @param {T.ProjectContext} context @param {T.Turn['attachments']} attachments @param {string} previousImageId @param {T.Turn['visualImages']} visualImages */
  function resolveShotImageSource(source, mode, context, attachments, previousImageId, visualImages) {
    try {
      const resolved = resolveSource(source, mode, context, attachments, previousImageId, visualImages)
      if (resolved && !readableImage(resolved.asset)) throw failure('参考图片文件已移除', 422)
      return resolved
    } catch (error) {
      if (![404, 422].includes(error.status)) throw error
      throw Object.assign(failure(error.message, 422), { imageReference: true })
    }
  }

  /** @param {T.Input[]} items @param {T.ProjectContext} context @param {T.Turn['attachments']} attachments @param {string} previousImageId @param {T.Turn['visualImages']} visualImages */
  function resolveMessageImages(items, context, attachments, previousImageId, visualImages) {
    if (!Array.isArray(items) || !items.length) return []
    const attachmentList = Array.isArray(attachments) ? attachments : (attachments ? [attachments] : [])
    const mediaList = store.list('media')
    const mediaForUrl = /** @param {string} url */ url => (url ? mediaList.find(item => item.url === url) : null)
    const seen = new Set()
    /** @type {Array<{ id?: string, url: string, label?: string }>} */
    const resolved = []
    const push = /** @param {string} url @param {string} label @param {string} [id] */ (url, label, id) => {
      if (!url || seen.has(url) || resolved.length >= 4 || !readableImage({ url })) return
      seen.add(url)
      const mediaId = id || mediaForUrl(url)?.id
      resolved.push({ ...(mediaId ? { id: mediaId } : {}), url, ...(label ? { label } : {}) })
    }
    for (const raw of items.slice(0, 6)) {
      if (!raw || typeof raw !== 'object') continue
      const customLabel = limit(raw.label, 48)
      if (raw.kind === 'shot') {
        const target = resolveShot(raw.shot, context)
        if (!target) continue
        const frames = [{ number: 1, url: target.frame_url }, ...(target.shot_images || [])].filter(item => item.url)
        const num = Number.isInteger(raw.imageNumber) && raw.imageNumber >= 1 ? raw.imageNumber : null
        const picked = num ? frames.find(item => item.number === num) : frames[0]
        const shotNumber = context.labels?.get(target.id) || ''
        if (picked?.url) push(picked.url, customLabel || `${shotNumber ? `镜头 ${shotNumber} · ` : ''}分镜图 ${picked.number}`)
      } else if (raw.kind === 'character') {
        const name = limit(raw.name, 100)
        const cast = context.castByName?.get(name) || context.episode?.cast.find(item => item.extracted_name === name)
        const look = raw.look ? cast?.looks?.find(item => item.name === raw.look) : null
        const url = look ? (look.face_url || look.full_body_url) : characterReferenceUrl(cast)
        if (url) push(url, customLabel || [cast?.extracted_name || name, look?.name].filter(Boolean).join(' · '))
      } else if (raw.kind === 'scene') {
        const shot = raw.shot ? resolveShot(raw.shot, context) : null
        const sceneName = limit(raw.name, 100)
        const byName = sceneName && context.episode?.segments.find(item => item.scene?.name === sceneName || item.location === sceneName)
        const target = shot || byName
        const url = target?.scene?.reference_url
        if (url) {
          const shotNumber = context.labels?.get(target.id)
          push(url, customLabel || target.scene?.name || (shotNumber ? `镜头 ${shotNumber} · 场景` : '场景参考'))
        }
      } else if (raw.kind === 'attachment' && attachmentList.length) {
        const matched = raw.imageId ? attachmentList.find(item => item.id === raw.imageId) : attachmentList[0]
        if (matched?.url) push(matched.url, customLabel || '本轮附图', matched.id)
      } else if (raw.kind === 'conversation' || raw.kind === 'project') {
        const image = context.research?.images.get(raw.imageId) || visualImages.find(item => item.id === raw.imageId)
        if (image) push(image.url, customLabel || image.label, image.id)
      } else if (raw.kind === 'previous' && previousImageId) {
        const media = store.get(previousImageId)
        if (media?.url) push(media.url, customLabel || '对话图片', media.id)
      }
    }
    return resolved
  }

  /** @param {T.ProjectContext['subtitleTrack']} track */
  function requireSubtitleTrack(track) {
    if (!track) throw failure('请先合并导出当前剧集的成片', 422)
    if (track.error) throw failure(track.error, 422)
    return track
  }

  /** @param {T.Input} raw @param {T.ProjectContext} context */
  function listSubtitles(raw, context) {
    const track = requireSubtitleTrack(context.subtitleTrack)
    if (!track.cues.length) return '当前成片还没有字幕。'
    const { cueNumbers, startSeconds, endSeconds } = raw
    if ((cueNumbers != null && (!Array.isArray(cueNumbers) || cueNumbers.some(number => !Number.isInteger(number) || number < 1)))
      || (startSeconds != null && (!Number.isFinite(startSeconds) || startSeconds < 0))
      || (endSeconds != null && (!Number.isFinite(endSeconds) || endSeconds <= (startSeconds ?? 0)))) {
      throw failure('请指定有效的字幕编号或时间范围', 422)
    }
    const matches = track.cues.filter(cue => (!cueNumbers?.length || cueNumbers.includes(cue.number))
      && (startSeconds == null || cue.endSeconds > startSeconds) && (endSeconds == null || cue.startSeconds < endSeconds))
    if (!matches.length) return '指定范围内没有字幕。'
    const lines = matches.slice(0, 80).map(cue => `${cue.number}. ${describeCue(cue)}`)
    if (matches.length > lines.length) lines.push(`其余 ${matches.length - lines.length} 条可按编号或时间范围查看。`)
    return lines.join('\n')
  }

  /** @param {T.Input} raw @param {string} message */
  function submittedScript(raw, message) {
    if (raw.scriptSource !== 'message') {
      if (typeof raw.text === 'string' && raw.text.length > scriptLimit) throw failure('剧本超过 100000 字，请分集保存。', 422)
      return limit(raw.text, scriptLimit)
    }
    const start = limit(raw.scriptStart, 200)
    const end = limit(raw.scriptEnd, 200)
    const first = start ? message.indexOf(start) : 0
    const last = end ? message.lastIndexOf(end) : message.length
    if (first < 0 || last < first) throw failure('未能定位剧本原文边界，请单独发送剧本正文。', 422)
    return message.slice(first, last + end.length).trim()
  }

  /** @param {string} message */
  function storyboardDraftError(message) {
    return Object.assign(failure(message, 422), { storyboardDraft: true })
  }

  /** @param {string} prompt @param {string} label */
  function validateStoryboardPrompt(prompt, label) {
    if (typeof prompt !== 'string' || !prompt.trim()) throw storyboardDraftError(`${label}缺少提示词`)
    if (prompt.trim().length > 4000) throw storyboardDraftError(`${label}的提示词超过 4000 字`)
    return prompt.trim()
  }

  /** @param {number} value @param {T.Shot} shot @param {string} number */
  function promptDuration(value, shot, number) {
    if (value == null) return shot.duration_seconds
    if (!Number.isInteger(value) || value < 1 || value > 30) {
      throw storyboardDraftError(`镜头 ${number} 的时长应为 1 至 30 的整数秒`)
    }
    return value
  }

  return {
    resolveShot,
    referenceForShot,
    resolveSource,
    resolveShotImageSource,
    resolveMessageImages,
    requireSubtitleTrack,
    listSubtitles,
    submittedScript,
    storyboardDraftError,
    validateStoryboardPrompt,
    promptDuration,
  }
}

module.exports = { createSourceResolver }
