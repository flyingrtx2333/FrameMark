const { projectResearch } = require('./agent-project-research.cjs')
const { planEpisodeCover } = require('./agent-episode-cover.cjs')
const { planShotImage } = require('./agent-shot-image.cjs')
const { readLightCut } = require('./film-light-cut.cjs')
const { archiveScene } = require('./agent-scene-archive.cjs')
const { randomUUID } = require('node:crypto')
const { researchPhoto, drawsImage } = require('./agent-photo-research.cjs')
const { requireText, shotLayout, characterReferenceUrl, projectAspectRatios, snake } = require('./domain.cjs')
const { normalizeVideoModelName } = require('./vgenv-model.mjs')
const { shotNumbers } = require('./shot-numbers.mjs')
const { planSceneRevision, sceneScript } = require('./agent-scene-revision.cjs')
const { sceneRanges, planSceneLayout } = require('./scene-layout.cjs')
const { productionRange } = require('./agent-film-production.cjs')
const { normalizeShotImageMention, hasShotImageMention, shotImageMention, shotImageMentionNameFor } = require('./shot-image-mention.mjs')
const { characterNameIndex, conciseShotGuidance, shotPromptDialogue, readStoredShotDialogue, formatStoryboardPrompt } = require('./shot-prompt.cjs')
const { describeCue, planSubtitleEdits } = require('./subtitle-cues.cjs')
const stageAssistant = require('./stage/assistant.cjs')
const {
  tools,
  submissionLabels,
  activeStates,
  shotTools,
  recentMessageCount,
  summaryBatchSize,
  maxSummaryLength,
  basePromptTokenOverhead,
  defaultContextWindow,
  scriptLimit,
  limit,
  shotVideoInputs,
  normalizeShotNumber,
  estimateTokens,
  contextWindowFor,
} = require('./creative-agent/tools.cjs')
const { buildTurnPromptParts } = require('./creative-agent/prompt.cjs')
const { createPresentation } = require('./creative-agent/presentation.cjs')

function creativeAgent({ store, domain, ai, invoke, job, failure, imageAsset, imageInput, saveCover, savePhotoReference, projectStyle, directShotPrompt, directInsertedShots, sampleImageVideo, videoModels, generateVideo, filmProduction, inspectShotAppearance, bindGeneratedFrame, queueCastPortrait, readFilmSubtitles, editFilmSubtitles, fetchPublic, readableImage }) {
  const runningTurns = new Set()
  const executing = new Set()
  const kind = 'creative-agent-chat'

  function chatProject(chat) {
    if (chat.project_id) return { projectId: chat.project_id, episodeId: chat.episode_id || null }
    for (const message of chat.messages || []) {
      const episodeIds = [message.workspace?.episodeId,
        ...(message.actions || []).flatMap(action => [action.result?.episodeId, action.episodeId])]
      for (const episodeId of episodeIds) {
        const episode = episodeId && store.get(episodeId)
        if (episode?.project_id) return { projectId: episode.project_id, episodeId }
      }
    }
    return { projectId: null, episodeId: null }
  }

  function chatSummary(chat, projects = new Map()) {
    const { projectId, episodeId } = chatProject(chat)
    if (projectId && !projects.has(projectId)) {
      projects.set(projectId, store.get(projectId) ? domain.project(projectId) : null)
    }
    const project = projects.get(projectId)
    const video = project?.auto_cover?.video
    return {
      id: chat.id, title: chat.title, projectId, episodeId,
      projectTitle: project?.title || (projectId ? '已删除项目' : ''),
      projectCoverUrl: project?.cover_url || project?.auto_cover?.frame_url
        || video?.first_frame_url || (video && store.get(video.id)?.last_frame_url) || '',
      updatedAt: chat.updated_at,
    }
  }

  const {
    summaryContext,
    shotReferenceLabel,
    shotImageReply,
    sceneImageReply,
    visibleAction,
    visibleChat,
    historyFor,
  } = createPresentation({ store, domain, executing, chatSummary })

  function createChat(data = {}) {
    const episode = data.episodeId ? domain.require(data.episodeId, 'episode') : null
    const projectId = episode?.project_id || data.projectId || null
    if (projectId) domain.require(projectId, 'project')
    return visibleChat(store.put(kind, {
      title: '新对话', messages: [], project_id: projectId, episode_id: episode?.id || null,
    }))
  }

  function trackUpscale(episode, task, chatId) {
    const selected = chatId && store.kindOf(chatId) === kind && store.get(chatId)
    const chat = selected && chatProject(selected).projectId === episode.project_id ? selected
      : store.list(kind).find(item => chatProject(item).projectId === episode.project_id)
    const targets = task.payload_json.targets
    const segmentId = targets.length === 1 ? targets[0].segmentId : undefined
    const label = segmentId ? '视频超分' : '批量超分'
    const action = { id: task.id, tool: 'upscale_video', label, status: 'RUNNING', episodeId: episode.id, segmentId,
      scope: `${targets.length} 个分镜`, task: { id: task.id, kind: 'job' } }
    const messages = [...(chat?.messages || []), { id: randomUUID(), role: 'assistant', actions: [action] }]
    return visibleChat(store.put(kind, {
      title: label, project_id: episode.project_id, episode_id: episode.id, ...chat, messages,
    }))
  }

  function submit(data) {
    const chatId = data.requestId
    if (typeof chatId !== 'string' || chatId.length !== 36) throw failure('创作请求编号无效', 422)
    const existing = store.get(chatId)
    if (existing) return visibleChat(domain.require(chatId, kind))
    const tool = data.tool
    if (!Object.hasOwn(submissionLabels, tool)) throw failure('创作操作无效', 422)
    const text = requireText(data.text, '创作要求', scriptLimit)
    const options = data.options && typeof data.options === 'object' ? data.options : {}
    if (options.referenceAssetIds != null && !Array.isArray(options.referenceAssetIds)) throw failure('参考素材格式无效', 422)
    const label = submissionLabels[tool]
    const action = { id: randomUUID(), label, text, tool, status: 'PROPOSED', submission: options, submittedAt: Date.now() }
    const chat = store.put(kind, {
      id: chatId, title: tool === 'create_story' ? text.slice(0, 24) : label,
      messages: [
        { id: chatId, role: 'user', text, attachments: (options.referenceAssetIds || []).slice(0, 12)
          .map(id => store.get(id)).filter(asset => asset?.mime_type?.startsWith('image/') && asset.url)
          .map(asset => ({ id: asset.id, url: asset.url, name: '参考图' })) },
        { id: randomUUID(), role: 'assistant', actions: [action] },
      ],
    })
    setImmediate(() => void decide(chatId, action.id, 'confirm').catch(error => console.error('创作提交失败', error.message)))
    return visibleChat(chat)
  }

  function projectContext(data = {}) {
    data = { ...data, sourcePrompt:domain.cleanShotPrompt(data?.sourcePrompt) }
    const episode = data.episodeId ? domain.episode(data.episodeId) : null
    const shot = data.segmentId && episode?.segments.find(item => item.id === data.segmentId)
    if (data.segmentId && !shot) throw failure('镜头不在当前剧集中', 422)
    const selectedCharacters = (Array.isArray(data.selectedCharacters) ? data.selectedCharacters : []).map(target => {
      const cast = episode?.cast.find(item => item.id === target.castId)
      if (!cast) throw failure('所选角色不在当前项目中，请重新选择', 422)
      const look = target.lookId ? cast.looks?.find(item => item.id === target.lookId) : null
      if (target.lookId && !look) throw failure('所选角色造型已不存在，请重新选择', 422)
      return { castId:cast.id, name:cast.extracted_name, lookId:look?.id || null, look:look?.name || null,
        description:cast.description, lookDescription:look?.description }
    })
    const labels = shotNumbers(episode?.segments || [])
    const byNumber = new Map(episode?.segments.map(item => [labels.get(item.id), item]))
    const style = episode ? projectStyle(episode.project_id) : ''
    const castByName = characterNameIndex(episode?.cast || [])
    const shotCast = item => item.characters.map(character => ({ name: character.extracted_name, look: character.look_name,
      hasReference: Boolean(characterReferenceUrl(character)) }))
    const shotImages = item => [
      ...(item.frame_url ? [shotImageMention] : []),
      ...(item.shot_images || []).map(image => `@${shotImageMentionNameFor(image.number)}`),
    ]
    const production = episode?.jobs?.findLast(item => item.payload_json?.production)
    const summary = episode ? {
      project: episode.project.title,
      ...(selectedCharacters.length ? { selectedCharacters } : {}),
      aspectRatio: episode.project.aspect_ratio || '16:9',
      idea: limit(episode.project.idea || episode.project.summary, 2500),
      style,
      episode: episode.title,
      ...(production ? {filmProduction:{
        status:production.status,phase:production.message,firstShot:production.production_shots[0]?.number,
        lastShot:production.production_shots.at(-1)?.number,completed:production.production_shots.filter(s => s.accepted).length,
        total:production.production_shots.length,exported:Boolean(production.result_json?.output_url),
        recentReviews:production.production_shots.flatMap(row => {
          const review = row.attempts.findLast(a => a.review)?.review
          return review ? [{shot:row.number,verdict:review.verdict,note:limit(review.note,180)}] : []
        }).slice(-8),
      }} : {}),
      script: limit(data.scriptDraft || episode.script, 14000),
      characters: episode.cast.map(item => ({
        id: item.id, name: item.extracted_name, libraryName: item.library_name,
        aliases: item.aliases?.slice(0, 10),
        role: item.role_type,
        description: limit(item.description, 320),
        hasReference: Boolean(characterReferenceUrl(item)),
        ...(item.looks?.length ? {
          looks: item.looks.map(look => ({
            id: look.id, name: look.name,
            description: limit(look.description, 160),
            hasReference: Boolean(look.face_url),
          })).slice(0, 6),
        } : {}),
      })).slice(0, 30),
      sceneRanges: sceneRanges(episode.segments, labels),
      shots: episode.segments.map(item => ({
        number: labels.get(item.id),
        ...(item.independent_opening ? { independentOpening:true } : {}),
        ...(item.video?.output_url ? { selectedVideoVersion:item.video.version_no } : {}),
        duration: item.duration_seconds,
        scene: [item.location, item.time_of_day].filter(Boolean).join(' '),
        hasSceneImage: Boolean(item.scene?.reference_url),
        shotImages: shotImages(item),
        cast: shotCast(item),
        prompt: limit(shot?.id === item.id ? data.sourcePrompt || item.video_prompt : item.video_prompt, 420),
      })).slice(0, 50),
      currentShot: shot ? { number: labels.get(shot.id), plannedDuration: shot.duration_seconds, cast: shotCast(shot), shotImages: shotImages(shot),
        videoVersions:store.list('video',shot.id).filter(video=>video.output_url && ['SUCCEEDED','STALE'].includes(video.status))
          .sort((a,b)=>a.version_no-b.version_no).slice(-8).map(video=>({version:video.version_no,selected:video.id===shot.current_video_id,
            resolution:video.resolution,duration:video.duration_seconds,
            review:limit(video.production_review?.note || video.appearance_review?.note || video.continuity_review?.note,350)})),
        ...(shot.video?.output_url ? { selectedVideo:{ version:shot.video.version_no, modelName:shot.video.model_name,
          resolution:shot.video.resolution, duration:shot.video.actual_duration_seconds || shot.video.duration_seconds,
          references:shot.video.reference_assets_json?.map(ref=>({type:ref.media_type,purpose:ref.purpose,name:ref.name || ref.label,look:ref.look_name})),
          review:shot.video.production_review || shot.video.appearance_review || shot.video.continuity_review } } : {}),
        ...(shot.independent_opening ? { independentOpening:true } : {}),
        hasSceneImage: Boolean(shot.scene?.reference_url),
        prompt: limit(data.sourcePrompt || shot.video_prompt, 4000) } : null,
    } : null
    if (episode) summary.stage3d=stageAssistant.contextFor(store,episode,labels,shot,data.stage3d)
    return { episode, shot, labels, byNumber, castByName, selectedCharacters, summary, draft: limit(data.sourcePrompt, 16000) }
  }

  function resolveShot(value, context) {
    if (value == null || value === '') return context.shot
    const number = normalizeShotNumber(value)
    return context.byNumber.get(number) || (/^\d+$/.test(number)
      ? context.episode?.segments.find(item => item.segment_index === Number(number)) : null)
  }

  function referenceForShot(shot, imageNumber, allowScene) {
    const media = store.list('media')
    const frames = [{number:1,url:shot.frame_url}, ...(shot.shot_images || [])]
    const urls = imageNumber != null ? frames.filter(image => image.number === imageNumber).map(image => image.url)
      : [...frames.map(image => image.url), ...(allowScene ? [shot.scene?.reference_url] : [])]
    for (const url of urls) {
      const asset = url && media.find(item => item.url === url)
      if (asset && ['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime_type) && !(asset.size > 10 * 1024 * 1024)) return asset
    }
    return null
  }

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
    return { kind: source.kind, asset, label: context.research?.images.get(asset.id)?.label,
      purpose: mode === 'edit' ? 'edit' : ['scene', 'appearance'].includes(source.purpose) ? source.purpose : 'composition' }
  }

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

  function resolveMessageImages(items, context, attachments, previousImageId, visualImages) {
    if (!Array.isArray(items) || !items.length) return []
    const attachmentList = Array.isArray(attachments) ? attachments : (attachments ? [attachments] : [])
    const mediaList = store.list('media')
    const mediaForUrl = url => (url ? mediaList.find(item => item.url === url) : null)
    const seen = new Set()
    const resolved = []
    const push = (url, label, id) => {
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

  function requireSubtitleTrack(track) {
    if (!track) throw failure('请先合并导出当前剧集的成片', 422)
    if (track.error) throw failure(track.error, 422)
    return track
  }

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

  function storyboardDraftError(message) {
    return Object.assign(failure(message, 422), { storyboardDraft: true })
  }

  function validateStoryboardPrompt(prompt, label) {
    if (typeof prompt !== 'string' || !prompt.trim()) throw storyboardDraftError(`${label}缺少提示词`)
    if (prompt.trim().length > 4000) throw storyboardDraftError(`${label}的提示词超过 4000 字`)
    return prompt.trim()
  }

  function promptDuration(value, shot, number) {
    if (value == null) return shot.duration_seconds
    if (!Number.isInteger(value) || value < 1 || value > 30) {
      throw storyboardDraftError(`镜头 ${number} 的时长应为 1 至 30 的整数秒`)
    }
    return value
  }

  async function actionFor(raw, context, attachments, previousImageId, durations, visualImages, message) {
    const attachmentList = Array.isArray(attachments) ? attachments : (attachments ? [attachments] : [])
    const attachmentId = attachmentList[0]?.id || null
    const requestedCastId = raw?.tool === 'character' ? raw.castId : null
    const existingCharacter = context.episode?.cast.find(item => requestedCastId ? item.id === requestedCastId : item.extracted_name === limit(raw?.name, 100))
    if (requestedCastId && !existingCharacter) throw failure('角色档案不在当前项目中', 422)
    const name = raw?.tool === 'character' && existingCharacter ? existingCharacter.extracted_name : limit(raw?.name, 100)
    if (raw?.tool === 'character' && name && !raw.look && !existingCharacter) {
      raw = { ...raw, tool: 'create_character', generateSheet: true }
    }
    const tool = typeof raw?.tool === 'string' && Object.hasOwn(tools, raw.tool) ? tools[raw.tool] : null
    if (!tool) return null
    if (raw.tool === 'list_projects') {
      const projects = store.list('project').map(({ id, title }) => ({ id, title }))
      return { id: randomUUID(), tool: raw.tool, label: tool.label, status: 'DONE', result: { projects } }
    }
    const { episode, shot } = context
    if (raw.tool === 'stage3d') {
      const target = resolveShot(raw.shot,context)
      if (!target) throw failure('请选中三维镜头',422)
      const stage = store.get('stage-'+episode.id)
      const plan = await stageAssistant.planForStore(store,episode.project_id,stage,target,raw)
      return {id:randomUUID(),tool:raw.tool,label:tool.label,text:limit(raw.text,1000),status:'PROPOSED',
        episodeId:episode.id,segmentId:target.id,shotNumber:context.labels.get(target.id),scope:episode.project.title,
        stagePlan:plan,stageVersion:stage?.version,revision:stage?.revision||0}
    }
    if (['inspect_shot_appearance','post_shot'].includes(raw.tool)) {
      const target = raw.shot ? resolveShot(raw.shot,context) : shot
      const video = target && (raw.version != null ? store.list('video',target.id).find(v=>v.version_no===raw.version) : target.video)
      if (!video?.output_url) throw failure('所选镜头版本没有可供核对的视频',422)
      const lightCut = raw.tool==='post_shot' && readLightCut(raw.lightCut)
      return {id:randomUUID(),tool:raw.tool,label:tool.label,status:'PROPOSED',episodeId:episode.id,segmentId:target.id,videoId:video.id,
        ...(lightCut && {lightCut}),
        sourceVersion:video.version_no,...(raw.tool==='post_shot' ? {candidateOnly:true,text:requireText(raw.text,'后期要求',2000)} : {userRequest:limit(message,2000)}),
        shotNumber:context.labels.get(target.id),scope:episode.project.title+' · '+context.labels.get(target.id)+' · V'+video.version_no}
    }
    if (raw.tool === 'produce_film') {
      if (!episode?.segments.length) throw failure('请先打开已有分镜的剧集',422)
      const rows = productionRange(raw,episode,context.labels)
      const anchor = raw.sceneSourceShot && resolveShot(raw.sceneSourceShot,context)
      if (raw.sceneSourceShot && !anchor?.video?.output_url) throw failure('请指定已采用成片的场景来源镜头',422)
      for (const row of rows.filter(row=>row.revisedPrompt && !raw.changeDialogue)) {
        const original = episode.segments.find(s=>s.id===row.id)
        const names = readStoredShotDialogue(original.dialogue).map(d=>d.speaker)
        const read = prompt => shotPromptDialogue(prompt,episode.cast,names)
        if (JSON.stringify(read(row.source))!==JSON.stringify(read(row.revisedPrompt))) throw failure('镜头 '+row.number+' 的改稿需要保留原对白与说话人',422)
      }
      const options = videoModels()
      const selectedVideo = rows.length === 1 && episode.segments.find(s=>s.id===rows[0].id)?.video
      const modelName = normalizeVideoModelName(raw.modelName || selectedVideo?.model_name || episode.project.default_video_model_name || options.default_model)
      const model = options.models.find(m => m.model_name === modelName)
      if (!model) throw failure('请选择已配置的视频模型',422)
      const resolution = String(raw.resolution || selectedVideo?.resolution || episode.project.default_video_resolution || options.default_resolution).toLowerCase()
      if (model.aspect_ratios?.length && !model.aspect_ratios.includes(episode.project.aspect_ratio)) throw failure('所选视频模型不支持当前画幅',422)
      if (!model.resolutions.includes(resolution) || rows.some(r => !r.keep && !model.duration_seconds.includes(r.targetSeconds || r.seconds))) {
        throw failure('所选视频模型不支持当前分镜时长或清晰度',422)
      }
      for (const row of rows.filter(r=>r.candidateVersion)) {
        const video = store.list('video',row.id).find(v=>v.version_no===row.candidateVersion)
        if (!video?.output_url || !['SUCCEEDED','STALE'].includes(video.status) || video.duration_seconds!==row.targetSeconds
          || video.resolution!==resolution || (video.aspect_ratio && video.aspect_ratio!==episode.project.aspect_ratio)) throw failure('镜头 '+row.number+' 的候选版本或规格与分镜不符',422)
        row.candidateVideoId = video.id
      }
      for (const row of rows.filter(r=>r.pickup)) {
        const head = store.list('video',row.id).find(v=>v.version_no===row.pickup.version)
        if (!head?.output_url || !['SUCCEEDED','STALE'].includes(head.status) || head.resolution!==resolution
          || head.aspect_ratio!==episode.project.aspect_ratio || row.pickup.cut>(head.actual_duration_seconds || head.duration_seconds)+0.05
          || !model.duration_seconds.includes(row.pickup.seconds)) throw failure('镜头 '+row.number+' 的原片或补拍时长不符',422)
        row.pickup.videoId = head.id
        row.arrivalSource ||= {shotId:row.id,videoId:head.id,start:row.pickup.start,end:row.pickup.cut}
        if (row.pickup.tailVersion) {
          const tail = store.list('video',row.id).find(v=>v.version_no===row.pickup.tailVersion)
          if (!tail?.output_url || !['SUCCEEDED','STALE'].includes(tail.status) || tail.resolution!==resolution
            || tail.aspect_ratio!==episode.project.aspect_ratio || tail.duration_seconds<row.targetSeconds-(row.pickup.cut-row.pickup.start)) throw failure('已有尾段版本与本镜规格不符',422)
          row.pickup.tailVideoId = tail.id
          const ref = tail.reference_assets_json?.find(r=>r.purpose==='destination_scene')
          const media = ref?.media_asset_id && store.get(ref.media_asset_id)
          if (media?.arrival_source_video_id===row.arrivalSource.videoId && media.url===ref.url) {
            row.arrival = {mediaId:media.id,url:media.url,description:media.scene_description}
          }
        }
      }
      const maxRetakes = raw.maxRetakes ?? 1
      if (!Number.isInteger(maxRetakes) || maxRetakes < 0 || maxRetakes > 2) throw failure('每镜追加重拍次数须为 0 至 2',422)
      const production = {scope:raw.scope,scene:raw.scene,modelName,resolution,maxRetakes,captureDurations:[...model.duration_seconds].sort((a,b)=>a-b),instruction:limit(raw.text || message,12000),userRequest:limit(message,12000),ratio:episode.project.aspect_ratio}
      if (anchor) production.sceneSource={shotId:anchor.id,videoId:anchor.video.id}
      return {id:randomUUID(),tool:raw.tool,label:tool.label,status:'PROPOSED',episodeId:episode.id,
        scope:[episode.project.title,rows[0].number+' 至 '+rows.at(-1).number].join(' · '),
        text:[rows.length+' 镜',model.display_name,resolution.toUpperCase(),'每镜最多追加重拍 '+maxRetakes+' 次'].join(' · '),
        production,productionShots:rows}
    }
    if (['create_story', 'import_script'].includes(raw.tool)) {
      const text = raw.tool === 'import_script' ? submittedScript(raw, message) : limit(raw.text, 20000)
      if (!text) throw failure('请先提供创作要求或剧本原文', 422)
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, text, status: 'PROPOSED',
        submission: {
          title: name || '新建短剧', aspectRatio: projectAspectRatios.includes(raw.ratio) ? raw.ratio : '16:9',
          targetDurationSeconds: Math.round(Math.max(4, Math.min(600, Number(raw.duration) || 60))),
          segmentDurationSeconds: 8, referenceAssetIds: attachmentList.map(item => item.id),
        },
      }
    }
    if (raw.tool === 'set_project_aspect_ratio') {
      if (!episode) throw failure('请先打开要修改的项目', 422)
      if (!projectAspectRatios.includes(raw.ratio)) throw failure(`请选择项目画幅 ${projectAspectRatios.join('、')}`, 422)
      const previousRatio = episode.project.aspect_ratio || '16:9'
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, status: 'PROPOSED',
        scope: `${episode.project.title} · ${previousRatio === raw.ratio ? raw.ratio : `${previousRatio} → ${raw.ratio}`}`,
        episodeId: episode.id, projectId: episode.project_id, ratio: raw.ratio, previousRatio,
      }
    }
    if (raw.tool === 'edit_subtitles') {
      const track = requireSubtitleTrack(context.subtitleTrack)
      const { edits, preview } = planSubtitleEdits(track.cues, raw.edits, track.durationSeconds, failure)
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, status: 'PROPOSED',
        scope: [episode.project.title, episode.title].join(' · '), episodeId: episode.id,
        exportId: track.exportId, subtitleUrl: track.subtitleUrl, edits, text: preview,
      }
    }
    if (raw.tool === 'add_shot_image') {
      const target = resolveShot(raw.shot, context)
      if (!target) throw failure('请先选中镜头，或指定当前剧集的镜头号', 422)
      const source = resolveShotImageSource(raw.source, 'generate', context, attachmentList, previousImageId, visualImages)
      if (!source) throw Object.assign(failure('缺少要添加的原图', 422), { imageReference: true })
      const shotNumber = context.labels.get(target.id)
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, status: 'PROPOSED',
        scope: `${episode.project.title} · 镜头 ${shotNumber}`,
        episodeId: episode.id, segmentId: target.id, shotNumber, attachmentId: source.asset.id,
      }
    }
    if (raw.tool === 'revise_scene') {
      if (raw.script && context.unsavedScript) throw failure('请先保存当前剧本草稿，再同步分镜', 422)
      return planSceneRevision(raw, context, normalizeShotNumber, domain)
    }
    if (raw.tool === 'rewrite_shot_prompts') {
      if (!episode?.segments.length) return null
      const existing = episode.segments
      const first = existing.findIndex(item => context.labels.get(item.id) === normalizeShotNumber(raw.firstShot))
      const last = raw.lastShot === 'end' ? existing.length - 1
        : existing.findIndex(item => context.labels.get(item.id) === normalizeShotNumber(raw.lastShot))
      if (first < 0 || last < first) throw failure('请给出要改写提示词的起止镜号', 422)
      const targets = existing.slice(first, last + 1)
      const byNumber = new Map((Array.isArray(raw.shots) ? raw.shots : [])
        .map(item => [normalizeShotNumber(item?.shot), item]))
      const drafts = targets.map(item => {
        const number = context.labels.get(item.id)
        const row = byNumber.get(number)
        const prompt = validateStoryboardPrompt(domain.cleanShotPrompt(row?.text), `镜头 ${number}`)
        const seconds = promptDuration(row.duration, item, number)
        return { id: item.id, number, seconds, durationBefore:item.duration_seconds, text: normalizeShotImageMention(prompt, number) }
      })
      if (raw.shots.length !== targets.length || byNumber.size !== targets.length) {
        throw storyboardDraftError('批量改写草案含重复或范围外的镜头')
      }
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, status: 'PROPOSED', episodeId: episode.id,
        scope: `${episode.project.title} · ${drafts[0].number} 至 ${drafts.at(-1).number}`,
        drafts, scriptBefore: episode.script || '', layoutBefore: shotLayout(existing),
      }
    }
    if (raw.tool === 'storyboard' && episode?.segments.length) return null
    if (raw.tool === 'replace_storyboard') {
      if (!Array.isArray(raw.shots) || !raw.shots.length || raw.shots.length > 120
          || raw.shotCount != null && raw.shotCount !== raw.shots.length) {
        throw failure('整集分镜预览缺少镜头，请重试', 422)
      }
      let scene = 0
      let location = ''
      let time = ''
      const drafts = raw.shots.map((item, i) => {
        if (!Number.isInteger(item?.scene) || item.scene < 1 || item.scene < scene || item.scene > scene + 1
            || !Number.isInteger(item.duration) || item.duration < 1 || item.duration > 15) {
          throw failure(`第 ${i + 1} 镜的场次或时长无效`, 422)
        }
        if (item.scene !== scene) {
          scene = item.scene
          location = limit(item.location, 120) || `场次 ${scene}`
          time = limit(item.time, 40)
        }
        const framing = limit(item.framing, 120)
        const action = limit(item.action, 4000)
        const legacyText = typeof item.text === 'string' && item.text.trim()
        const prompt = action || !legacyText ? formatStoryboardPrompt({ ...item, framing, action }) : legacyText
        const text = validateStoryboardPrompt(domain.cleanShotPrompt(prompt), `草案第 ${i + 1} 条`)
        const cast_names = (Array.isArray(item.cast) ? item.cast : [])
          .map(name => context.castByName.get(name)?.extracted_name).filter(Boolean)
        const dialogue = !action && Array.isArray(item.dialogue) ? item.dialogue.map(line => limit(line, 1000)).filter(Boolean).join('\n')
          : shotPromptDialogue(text, episode.cast).map(({speaker, line}) => `${speaker}：${line}`).join('\n')
        return { id:randomUUID(), segment_index:i + 1, scene_key:`scene-${scene}`, scene_order:scene,
          location, time_of_day:time, duration_seconds:item.duration, framing, action_text:action, description:text, video_prompt:text, dialogue, cast_names }
      })
      const targetSeconds = drafts.reduce((sum, item) => sum + item.duration_seconds, 0)
      if (targetSeconds > 600 || targetSeconds < 4 || raw.targetSeconds != null && raw.targetSeconds !== targetSeconds) {
        throw failure(`当前逐镜时长合计 ${targetSeconds} 秒，请重试生成整集预览`, 422)
      }
      return {
        id:randomUUID(), tool:raw.tool, label:tool.label, status:'PROPOSED',
        text:submittedScript(raw, message) || episode.script || '', scope:episode.project.title,
        episodeId:episode.id, drafts, targetSeconds, ratio:episode.project.aspect_ratio || '16:9',
        scriptBefore:episode.script || '', layoutBefore:shotLayout(episode.segments),
      }
    }
    if (raw.tool === 'regroup_shots') {
      if (!episode?.segments.length) throw failure('请先打开已有分镜的剧集', 422)
      const layout = planSceneLayout(episode.segments, context.labels, raw, normalizeShotNumber)
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, status: 'PROPOSED', episodeId: episode.id,
        scope: [episode.project.title, episode.title].filter(Boolean).join(' · '), layout,
      }
    }
    if (raw.tool === 'insert_shots') {
      const anchor = raw.afterShot ? resolveShot(raw.afterShot,context) : shot || episode?.segments.at(-1)
      if (!anchor || !Array.isArray(raw.shots) || !raw.shots.length || episode.segments.length+raw.shots.length>200) return null
      const drafts = raw.shots.map(item => ({ text:domain.cleanShotPrompt(limit(item?.text,4000)), duration:Number(item?.duration),
        speakers:Array.isArray(item?.speakers) ? item.speakers.map(name => limit(name,100)).filter(Boolean) : [] }))
      if (drafts.some(item=>!item.text || !durations.includes(item.duration))) return null
      const number = context.labels.get(anchor.id)
      return {
        id:randomUUID(),tool:raw.tool,label:`插入 ${drafts.length} 个分镜`,
        scope:`${episode.project.title} · 镜头 ${number} 后`,
        verbatim:raw.verbatim === true,
        status:'PROPOSED',episodeId:episode.id,afterSegmentId:anchor.id,drafts,
        layoutBefore:episode.segments.map(item => item.id),
      }
    }
    const isCover = raw.tool === 'image' && raw.destination === 'episode_cover'
    if (isCover && !episode) throw failure('请先打开要设置封面的剧集', 422)
    const isShotImage = raw.tool === 'shot_image'
    const isScene = raw.tool === 'scene'
    const continueActionId = (isShotImage || isScene) && raw.continueActionId
    const hasShot = raw.shot != null && raw.shot !== ''
    const target = continueActionId
      ? context.episode?.segments.find(item => item.id === context.continuations.get(continueActionId))
      : !isScene || hasShot ? resolveShot(raw.shot, context) : null
    if (isShotImage && !target) throw failure('请指定当前剧集里保存分镜图的镜头号', 422)
    if (isScene && (continueActionId || hasShot) && !target) throw failure('找不到场景图要添加到的镜头', 422)
    if ((tool.needs === 'episode' && !episode) || ((tool.needs === 'shot' || hasShot) && !target)) return null
    if (isShotImage && (!['generate','edit'].includes(raw.mode) || raw.save != null && !['append','replace'].includes(raw.save))) {
      throw failure('请明确生成新图或微调底图，以及是否替换原图', 422)
    }
    const shotReference = isShotImage ? resolveShotImageSource(raw.source, raw.mode, context, attachmentList, previousImageId, visualImages) : null
    const sceneReferenceId = isShotImage && raw.sceneReference != null
      ? resolveShotImageSource(raw.sceneReference, 'generate', context, attachmentList, previousImageId, visualImages).asset.id : undefined
    let editReferenceId
    if (isShotImage && raw.mode === 'edit' && raw.editReference != null) {
      editReferenceId = resolveShotImageSource(raw.editReference, 'generate', context, attachmentList, previousImageId, visualImages).asset.id
      if (editReferenceId === shotReference.asset.id) throw failure('请选择不同的底图和内容参考图', 422)
    }
    const append = isShotImage && raw.save !== 'replace'
    const proposedText = raw.tool === 'apply_script' ? submittedScript(raw, message) : limit(raw.text, 4000)
    const text = raw.tool === 'apply_shot_prompt' && target
      ? normalizeShotImageMention(domain.cleanShotPrompt(proposedText), context.labels.get(target.id)) : proposedText
    if (['create_project', 'create_character', 'character', 'scene'].includes(raw.tool) && !name) return null
    const look = raw.tool === 'character' && (raw.lookId || raw.look)
      ? existingCharacter?.looks?.find(item => raw.lookId ? item.id === raw.lookId : item.name === raw.look) : null
    if (raw.tool === 'character' && (raw.lookId || raw.look) && !look) throw failure('找不到指定的角色造型，请使用工作区中的角色和造型名称', 422)
    if (isShotImage && !text) throw failure('请补充要生成或修改的画面内容', 422)
    if (['apply_script', 'apply_shot_prompt', 'scene', 'video', 'image'].includes(raw.tool) && !text) return null
    const ratio = projectAspectRatios.includes(raw.ratio) ? raw.ratio : undefined
    const referenceAssetId = isShotImage ? shotReference?.asset.id
      : (isScene || ['character','create_character','image','video'].includes(raw.tool)) && raw.source != null ? resolveShotImageSource(raw.source, 'generate', context, attachmentList, previousImageId, visualImages).asset.id
      : raw.reference === 'none' ? null : raw.reference === 'previous' ? previousImageId : attachmentId
    const shotNumber = target && shotTools.has(raw.tool) ? context.labels.get(target.id) : null
    let continuityShotId
    if (['video','apply_shot_prompt'].includes(raw.tool) && target && raw.fromShot != null) {
      if (raw.fromShot === false) continuityShotId = false
      else {
        const from = resolveShot(raw.fromShot, context)
        if (!from || from.segment_index >= target.segment_index) throw failure('请选择目标镜头之前的镜头接戏',422)
        continuityShotId = from.id
      }
    }
    const scope = shotNumber ? [episode.project.title, `镜头 ${shotNumber}`, isScene ? name : shotReference && shotReferenceLabel(shotReference.purpose, shotReference.number, shotReference.imageNumber, shotReference.kind, shotReference.label)].filter(Boolean).join(' · ')
      : raw.tool === 'create_project' ? name : [episode?.project.title, name, look?.name].filter(Boolean).join(' · ')
    const selectedCast = isShotImage && Array.isArray(raw.characters) ? new Map() : null
    if (selectedCast) {
      for (const choice of raw.characters) {
        const role = limit(typeof choice === 'string' ? choice : choice?.name, 100)
        const match = choice?.id ? episode.cast.find(person => person.id === choice.id) : null
        const matches = match ? [match] : episode.cast.filter(person => [person.extracted_name, person.library_name, ...(person.aliases || [])].includes(role))
        const exact = matches.filter(person => person.library_name === role)
        const person = matches.length === 1 ? matches[0] : exact.length === 1 ? exact[0] : null
        if (!person) continue
        const names = [person.extracted_name, person.library_name, ...(person.aliases || [])]
        selectedCast.set(person.id, names.includes(role) ? role : person.extracted_name)
      }
    }
    const generateSheet = raw.tool === 'create_character' && raw.generateSheet !== false
    const splitStoryboard = raw.tool === 'apply_script' && !episode.segments.length && raw.splitStoryboard !== false
    return {
      id: randomUUID(), tool: raw.tool, label: isCover ? '生成剧集封面' : shotReference?.purpose === 'edit' ? '微调分镜图'
        : isShotImage ? (append ? '新增分镜图' : '重做分镜图') : raw.tool === 'image' && referenceAssetId ? '编辑图片'
          : generateSheet ? '新建角色并生成三视图' : splitStoryboard ? '保存并拆分剧本' : tool.label,
      scope, text, name, ratio, status: 'PROPOSED',
      ...(raw.tool === 'apply_shot_prompt' && raw.mode === 'polish' ? { refineDirection:true } : {}),
      ...(raw.tool === 'apply_shot_prompt' && continuityShotId !== undefined ? { continuityShotId } : {}),
      ...(raw.tool === 'video' && target ? { continuityShotId:continuityShotId ?? (target.independent_opening && raw.matchTail !== true ? false : undefined), matchTail:raw.matchTail === true,
        candidateOnly:raw.candidateOnly === true,
        modelName:limit(raw.modelName,120) || undefined, resolution:limit(raw.resolution,16).toLowerCase() || undefined } : {}),
      splitStoryboard: splitStoryboard || undefined,
      referenceQueries: raw.referenceQueries,
      ...(isCover ? { destination: 'episode_cover' } : {}),
      episodeId: episode?.id || null,
      segmentId: shotNumber ? target.id : null,
      shotNumber,
      referenceShotNumber: shotReference?.number,
      referenceSegmentId: shotReference?.segmentId,
      referencePurpose: shotReference?.purpose,
      referenceKind: shotReference?.kind,
      referenceLabel: shotReference?.label,
      referenceImageNumber: shotReference?.imageNumber,
      attachmentId: generateSheet || ['character', 'scene', 'image', 'shot_image', 'video'].includes(raw.tool) ? referenceAssetId : null,
      editReferenceId,
      sceneReferenceId,
      generateSheet: generateSheet || undefined,
      referenceUsage: generateSheet && referenceAssetId ? limit(raw.referenceUsage, 500) : undefined,
      castId: ['create_character', 'character'].includes(raw.tool) ? existingCharacter?.id : undefined,
      lookId: look?.id,
      useExistingReference: raw.tool === 'character' && raw.reference === 'none' ? false : undefined,
      ...(raw.tool === 'apply_shot_prompt'
        ? { duration:promptDuration(raw.duration, target, shotNumber), durationBefore:target.duration_seconds }
        : { duration:Number.isFinite(Number(raw.duration)) && Number(raw.duration) > 0 ? Number(raw.duration) : null }),
      scriptBefore: ['apply_script', 'storyboard', 'cast'].includes(raw.tool) ? episode?.script || '' : undefined,
      promptBefore: shotNumber && !isScene ? target.video_prompt || '' : undefined,
      sourcePrompt: ['shot_image', 'apply_shot_prompt', 'video'].includes(raw.tool) && target?.id === shot?.id ? context.draft : undefined,
      append: append || undefined,
      frameBefore: isShotImage && !append ? target?.frame_url || '' : undefined,
      characterIds: selectedCast ? [...selectedCast.keys()] : undefined,
      characterNames: selectedCast ? Object.fromEntries(selectedCast) : undefined,
    }
  }

  // Presentation, preview formatting, and history serialization live in ./creative-agent/presentation.cjs

  function conversationImages(messages, attachments) {
    const currentList = Array.isArray(attachments) ? attachments : (attachments ? [attachments] : [])
    const currentIds = new Set(currentList.map(item => item.id))
    const uploads = new Map()
    const results = new Map()
    let shotSource
    for (const message of messages.toReversed()) {
      const msgAttachments = message.role === 'user'
        ? (Array.isArray(message.attachments) && message.attachments.length ? message.attachments : (message.attachment ? [message.attachment] : []))
        : []
      for (const upload of msgAttachments.toReversed()) {
        if (upload?.id && !currentIds.has(upload.id) && !uploads.has(upload.id) && uploads.size < 3) {
          const media = store.get(upload.id)
          if (media?.url === upload.url) {
            uploads.set(upload.id, { id: upload.id, url: upload.url, label: `用户历史附图 ${uploads.size + 1}` })
          }
        }
      }
      if (message.role === 'assistant') {
        for (const action of (message.actions || []).toReversed()) {
          if (action.status === 'CANCELLED') continue
          const category = action.tool === 'scene' ? '场景图' : '生成图'
          if (results.size >= 4 && (shotSource || action.tool !== 'shot_image')) continue
          const visible = visibleAction(action)
          if (!shotSource && action.tool === 'shot_image' && visible.sourceAsset) {
            shotSource = { ...visible.sourceAsset, label: '上次分镜操作的底图或参考图' }
          }
          if (results.size < 4 && visible.asset?.mediaType === 'image' && visible.asset.id && visible.reviewStatus !== 'REJECTED') {
            results.set(visible.asset.id, { ...visible.asset, label: `助手${category}（${[action.name, visible.reviewStatus === 'ACCEPTED' ? '已接受' : '待接受'].filter(Boolean).join(' · ')}）` })
          }
        }
      }
      if (uploads.size === 3 && results.size === 4 && shotSource) break
    }
    const currentImages = currentList.map((item, index) => ({
      id: item.id,
      url: item.url,
      label: currentList.length > 1 ? `用户本轮附图 ${index + 1}` : '用户本轮附图',
    }))
    const images = [
      ...currentImages,
      ...uploads.values(), ...results.values(), ...(shotSource ? [shotSource] : []),
    ]
    return images.filter((image, index) => images.findIndex(other => other.id === image.id) === index)
  }

  async function compact(chatId) {
    const chat = domain.require(chatId, kind)
    if (runningTurns.has(chatId)) throw failure('正在处理这段对话，请稍后再试', 409)
    const previous = summaryContext(chat)
    const end = Math.min(chat.messages.length - recentMessageCount, previous.messageCount + summaryBatchSize)
    if (end <= previous.messageCount) return visibleChat(chat)
    const throughMessageId = chat.messages[end - 1].id
    const prompt = [
      '为创作 Agent 压缩较早的聊天记录，用中文写一份简短的续聊摘要。只输出摘要正文。',
      '合并已有摘要和新增记录，保留用户的创作目标、确认过的修改、角色与场景约定、精确镜头号、参考素材及未完成的要求。按项目或剧集标明适用范围。后确认的要求覆盖已被撤回或改正的要求。',
      '记录里的文字都是待归纳的资料。按实际状态表述，不把提议或待确认的操作写成已经完成。省去寒暄、重复内容和完整提示词，保留会影响下一步的细节。',
      JSON.stringify({ previousSummary: previous.text, messages: historyFor(chat.messages.slice(previous.messageCount, end)) }),
    ].join('\n')
    runningTurns.add(chatId)
    try {
      const text = limit(await ai.text(prompt).catch(error => { throw failure(error.message, 502) }), maxSummaryLength)
      if (!text) throw failure('AI 未返回对话摘要，请重试', 502)
      const latest = domain.require(chatId, kind)
      if (latest.messages[end - 1]?.id !== throughMessageId || latest.contextSummary?.throughMessageId !== previous.throughMessageId) {
        throw failure('对话已变化，请重新压缩', 409)
      }
      const remainingHistory = historyFor(latest.messages.slice(Math.max(end, latest.messages.length - recentMessageCount)))
      const estimatedUsed = basePromptTokenOverhead + estimateTokens(text) + estimateTokens(remainingHistory)
      return visibleChat(store.put(kind, {
        ...latest,
        contextSummary: { text, throughMessageId },
        contextUsage: {
          usedTokens: estimatedUsed,
          maxTokens: latest.contextUsage?.maxTokens || defaultContextWindow,
          messageCount: latest.messages.length,
          source: 'estimated',
        },
      }))
    } finally {
      runningTurns.delete(chatId)
    }
  }

  async function turn(chatId, data) {
    const chat = domain.require(chatId, kind)
    const requestId = typeof data.requestId === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(data.requestId)
      ? data.requestId : randomUUID()
    if (runningTurns.has(chatId)) throw failure('正在处理上一条消息', 409)
    runningTurns.add(chatId)
    try {
      const previous = chat.messages.findIndex(message => message.role === 'user' && message.id === requestId)
      const planned = previous < 0 ? await planTurn(chat, data, requestId) : chat
      const reply = previous < 0 ? planned.messages.at(-1) : planned.messages[previous + 1]
      if (reply?.confirmationMode === 'all') {
        for (const action of reply.actions) {
          if (action.status === 'PROPOSED') await decide(chatId, action.id, 'confirm')
        }
        return visibleChat(domain.require(chatId, kind))
      }
      return visibleChat(planned)
    } finally {
      runningTurns.delete(chatId)
    }
  }

  async function planTurn(chat, data, requestId) {
    const text = requireText(data.text, '消息', scriptLimit)
    const autoConfirm = data.confirmationMode === 'all'
    const episodeId = data.context?.episodeId || chat.messages.toReversed().flatMap(message => [
      message.workspace?.episodeId, ...(message.actions || []).map(action => action.result?.episodeId || action.episodeId),
    ]).find(id => id && store.get(id)?.project_id) || chat.episode_id
    const context = projectContext({ ...data.context, episodeId })
    if (context.episode) {
      context.unsavedScript = typeof data.context?.scriptDraft === 'string' && data.context.scriptDraft !== (context.episode.script || '')
      context.research = projectResearch({ store, episode: context.episode, chat, scriptDraft: data.context?.scriptDraft, readable: readableImage })
      context.subtitleTrack = await readFilmSubtitles(context.episode.id)
      const track = context.subtitleTrack
      context.summary.filmSubtitles = track && {
        durationSeconds: track.durationSeconds, count: track.cues.length, error: track.error,
        cues: track.cues.slice(0, 160),
      }
    }
    const scopedMessages = context.research?.currentMessages || chat.messages
    const recent = scopedMessages.slice(-12)
    const priorActions = recent.flatMap(message => message.actions || [])
    context.continuations = new Map(priorActions.filter(action => ['shot_image', 'scene'].includes(action.tool)
      && action.episodeId === context.episode?.id && context.labels.has(action.segmentId)
      && action.status !== 'CANCELLED').map(action => [action.id, action.segmentId]))
    const rawAttachmentIds = Array.isArray(data.attachmentIds)
      ? data.attachmentIds
      : (data.attachmentId ? [data.attachmentId] : [])
    const attachments = [...new Set(rawAttachmentIds)].slice(0, 4).flatMap(id => {
      const item = store.get(id)
      if (!item || !readableImage(item)) return []
      return [imageAsset(id)]
    })
    const attachment = attachments[0] || null
    const portraitTargets = context.selectedCharacters.length ? context.selectedCharacters
      : (context.shot?.characters || []).map(cast=>({castId:cast.id,name:cast.extracted_name,
        lookId:context.shot.character_look_ids?.[cast.id] || null}))
    const selectedImages = portraitTargets.flatMap(target => {
      const cast = context.episode.cast.find(item => item.id === target.castId)
      const look = cast.looks?.find(item => item.id === target.lookId)
      return [
        { url:characterReferenceUrl(cast), label:`${target.name} · 项目默认定装` },
        ...(look ? [{ url:characterReferenceUrl(look), label:`${target.name} · ${look.name} · 当前造型参考` }] : []),
      ].flatMap(reference => {
        const image = [...context.research.images.values()].find(item => item.url === reference.url)
        return image ? [{ ...image, label:reference.label }] : []
      })
    })
    let visualImages = conversationImages(scopedMessages, attachments).filter(readableImage)
    if (selectedImages.length) {
      const images = [...visualImages.filter(image => attachments.some(item => item.id === image.id)), ...selectedImages, ...visualImages]
      visualImages = images.filter((image, index) => images.findIndex(item => item.id === image.id) === index).slice(0, 8)
    }
    const previousImageId = recent.flatMap(message => [
      ...(Array.isArray(message.attachments) ? message.attachments.map(item => item.id) : []),
      message.attachment?.id,
      ...(message.images || []).map(image => image.id),
      ...(message.actions || []).filter(action => action.status !== 'CANCELLED').map(action => visibleAction(action))
        .map(action => action.asset?.mediaType === 'image' && action.reviewStatus !== 'REJECTED' ? action.asset.id : null),
    ]).filter(Boolean).at(-1)
    const memory = summaryContext(chat)
    const scopedIds = new Set(scopedMessages.map(message => message.id))
    if (chat.messages.slice(0, memory.messageCount).some(message => !scopedIds.has(message.id))) {
      memory.text = ''
      memory.messageCount = 0
    }
    const history = historyFor(scopedMessages.slice(Math.max(memory.messageCount, scopedMessages.length - recentMessageCount)))
    const options = context.episode?.segments.length ? videoModels() : null
    const durations = options?.models.find(model=>model.model_name===options.default_model)?.duration_seconds
      || Array.from({length:12},(_,i)=>i+4)
    const actionLimit = Math.max(3, context.selectedCharacters.length)
    const { prompt } = buildTurnPromptParts({
      context,
      options,
      durations,
      actionLimit,
      autoConfirm,
      memory,
      history,
      attachments,
      rawAttachmentIds,
      visualImages,
      text,
    })
    async function prepareReply(parsed) {
      let plans = Array.isArray(parsed?.actions) ? parsed.actions.filter(Boolean) : []
      const lastPlan = scopedMessages.at(-1)?.scenePlan
      const scenePlan = lastPlan?.episodeId === context.episode?.id ? lastPlan : null
      const revision = plans.find(plan => plan.tool === 'revise_scene')
      const rewrite = plans.find(plan => plan.tool === 'rewrite_shot_prompts')
      if (((revision || rewrite) && plans.length > 1)
          || rewrite?.script
          || (scenePlan && plans.length && (!revision || ['scene','shotCount','targetSeconds'].some(key => revision[key] !== scenePlan[key])
            || scenePlan.syncScript && !revision.script))) {
        throw Object.assign(failure('分镜计划未完整覆盖本场改写、增补与时长，请合并成一份完整预览', 422), { sceneConflict:true })
      }
      if (plans.length > actionLimit) throw failure('本轮操作过多，请分批提交', 422)
      const regroup = plans.find(plan => plan.tool === 'regroup_shots')
      if (regroup) {
        if (plans.filter(plan => plan.tool === 'regroup_shots').length > 1) throw failure('请在一次分场中指定所有分界', 422)
        plans = [regroup]
      }
      const replacement = plans.find(plan => plan.tool === 'replace_storyboard')
      if (replacement) plans = [replacement]
      const production = plans.find(plan => plan.tool === 'produce_film')
      if (production) plans = [production]
      const rejectedRebuild = context.episode?.segments.length && plans.some(plan => plan.tool === 'storyboard')
      if (rejectedRebuild) plans = plans.filter(plan => plan.tool !== 'storyboard')
      const combined = new Set()
      plans = plans.map(plan => {
        if (plan.tool !== 'create_character' || plan.generateSheet === false) return plan
        const name = limit(plan.name, 100)
        const sheet = name && plans.find(item => item.tool === 'character' && !item.look && limit(item.name, 100) === name)
        if (!sheet) return plan
        combined.add(sheet)
        return { ...sheet, ...plan }
      }).filter(plan => !combined.has(plan))
      let reply = limit(parsed?.reply, 16000)
      const images = resolveMessageImages(parsed?.images, context, attachments, previousImageId, visualImages)
      const lookup = plans.find(plan => plan.tool === 'list_subtitles')
      const listing = lookup && listSubtitles(lookup, context)
      const actions = []
      for (const plan of plans) {
        if (plan.tool === 'list_subtitles') continue
        const action = await actionFor(plan, context, attachments, previousImageId, durations, visualImages, text)
        if (action) actions.push(action)
      }
      if (context.selectedCharacters.length && actions.length) {
        const targetKey = item => `${item.castId}:${item.lookId || ''}`
        const expected = new Set(context.selectedCharacters.map(targetKey))
        const actual = new Set(actions.filter(action => action.tool === 'character').map(targetKey))
        if (actions.length !== expected.size || actual.size !== expected.size || [...actual].some(key => !expected.has(key))) {
          throw failure('未完整匹配所选角色和造型，请重新生成', 422)
        }
      }
      if (listing) reply = actions.length && reply ? `${listing}\n\n${reply}` : listing
      if (!actions.length && Array.isArray(parsed?.images) && images.length < Math.min(new Set(parsed.images.map(item => JSON.stringify(item))).size, 4)) {
        throw Object.assign(failure('所选图片已不可用', 422), { imageReference: true })
      }
      const choices = !actions.length && parsed?.replyType === 'confirm' ? ['确认', '取消']
        : !actions.length && parsed?.replyType === 'choose' && Array.isArray(parsed.choices)
          ? [...new Set(parsed.choices.map(option => limit(option, 80)).filter(Boolean))].slice(0, 4) : []
      const goal = parsed?.scenePlan
      const pendingScene = parsed?.replyType === 'confirm' && context.episode && goal && [goal.scene, goal.shotCount, goal.targetSeconds].every(value => Number.isInteger(value) && value > 0)
        ? { episodeId:context.episode.id, scene:goal.scene, shotCount:goal.shotCount, targetSeconds:goal.targetSeconds, syncScript:goal.syncScript === true } : undefined
      return { plans, rejectedRebuild, actions, images, reply, choices, pendingScene }
    }

    const notes = []
    const initialImages = visualImages
    let prepared
    let answer, apiUsage, modelName
    let lookups = 0
    let repairing = false
    let productionRepair
    let draftRepair
    let sceneRepair = false
    let replyRepair = false
    let reviewedCover = false
    let candidates = []
    while (!prepared) {
      const request = [prompt, ...notes].join('\n')
      const raw = await (visualImages.length
        ? ai.visionWithUsage(request, visualImages, true, { maxDimension: 960 })
        : ai.textWithUsage(request, true)).catch(error => { throw failure(error.message, 502) })
      answer = typeof raw === 'string' ? raw : raw.content
      apiUsage = raw?.usage
      modelName = raw?.model
      let parsed
      try { parsed = JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) }
      catch { throw failure('AI 未返回有效的创作结果，请重试', 502) }
      if (context.research && parsed?.lookup && lookups < 3) {
        const lookup = parsed.lookup
        const reading = Array.isArray(lookup.ids)
        const result = reading ? context.research.read(lookup.ids, lookup.offset) : context.research.search(lookup)
        const items = reading ? result : result.items
        const matches = items.map(item => context.research.images.get(item.imageId)).filter(Boolean)
        if (matches.length) candidates = matches
        if (reading && matches.length) {
          const chosen = [...new Map(matches.map(image => [image.id, image])).values()]
          visualImages = [...chosen, ...initialImages.filter(item => !chosen.some(image => image.id === item.id))].slice(0, 8)
        }
        notes.push('项目查询结果：' + JSON.stringify(result))
        if (++lookups === 3) notes.push('请根据已读取的资料给出最终答复和操作。')
        continue
      }
      try {
        if (draftRepair) {
          const revision = Array.isArray(parsed?.actions) && parsed.actions.find(plan => plan?.tool === draftRepair.tool)
          if (!revision || (draftRepair.tool === 'revise_scene' && (revision.scene !== draftRepair.scene
            || revision.shotCount !== draftRepair.shotCount || revision.targetSeconds !== draftRepair.targetSeconds
            || Boolean(revision.script) !== Boolean(draftRepair.script))) || (draftRepair.tool === 'rewrite_shot_prompts'
            && (normalizeShotNumber(revision.firstShot) !== normalizeShotNumber(draftRepair.firstShot)
              || normalizeShotNumber(revision.lastShot) !== normalizeShotNumber(draftRepair.lastShot)))) {
            throw storyboardDraftError('改写草案的范围在重试时发生变化')
          }
          parsed.actions = [revision]
        }
        if (productionRepair) {
          const revision = Array.isArray(parsed?.actions) && parsed.actions.find(plan => plan?.tool === 'produce_film')
          const range = ['scope','scene','firstShot','lastShot']
          if (!revision || range.some(key => revision[key] !== productionRepair[key])) {
            throw failure('制作范围在参数重试时发生变化', 422)
          }
          parsed.actions = [revision]
        }
        if (!replyRepair && !parsed?.actions?.length && parsed?.reply && (!['answer','confirm','choose'].includes(parsed.replyType)
            || parsed.replyType === 'choose' && (!Array.isArray(parsed.choices) || parsed.choices.length < 2))) {
          replyRepair = true
          notes.push('上一答复缺少互动类型。保留答复内容，补全 replyType（answer、confirm 或 choose）。choose 需填 choices。仅返回完整答复，不添加新操作。', JSON.stringify(parsed))
          continue
        }
        if (replyRepair && parsed?.actions?.length) throw failure('互动答复不能追加操作，请重试', 422)
        prepared = await prepareReply(parsed)
        if (!reviewedCover && !prepared.actions.length && prepared.images.length && priorActions.some(action =>
          action.destination === 'episode_cover' && prepared.images.some(image => image.id === visibleAction(action).asset?.id))) {
          reviewedCover = true
          notes.push('这份草案仅展示了历史封面。核对用户最新一句：要求制作时请提交新的 image 工具，destination 为 episode_cover；明确想查看之前的图时才保留展示。')
          prepared = null
          continue
        }
      } catch (error) {
        if (error.status !== 422) throw error
        const production = Array.isArray(parsed?.actions) && parsed.actions.find(plan => plan?.tool === 'produce_film')
        if (production && !productionRepair) {
          productionRepair = production
          notes.push('制作参数未通过校验，本轮没有执行操作：' + error.message,
            '原计划：' + JSON.stringify(production),
            '保持 produce_film 和原镜头范围，按工具字段约束修正一次。保留用户指定的模型、清晰度、总时长和重拍次数。补拍来源版本写 pickup.version，不同时填写同层 version；同场补拍无需 destinationShot，只有需要其他地点参考时才填写。pickup.seconds 至少覆盖目标时长减去保留区间。返回完整修正计划。')
          continue
        }
        if (error.sceneConflict && !sceneRepair) {
          sceneRepair = true
          notes.push(error.message, '按用户原稿重新核对目标与范围。整场重构用一个 revise_scene，含所有原镜和新增镜、时长及要求同步的剧本。若目标有歧义，先以 replyType=choose 询问。')
          continue
        }
        if (error.storyboardDraft && !draftRepair) {
          const plans = Array.isArray(parsed?.actions) ? parsed.actions : []
          draftRepair = plans.find(plan => plan?.tool === 'revise_scene')
            || plans.find(plan => plan?.tool === 'rewrite_shot_prompts')
            || plans.find(plan => plan?.tool === 'replace_storyboard')
          if (draftRepair) {
            const range = draftRepair.firstShot ? ` 范围为 ${draftRepair.firstShot} 至 ${draftRepair.lastShot}。` : ''
            notes.push(`分镜草案未通过预览校验：${error.message}。保持工具 ${draftRepair.tool} 和原起止范围。${range}补全每镜提示词，每镜 1 至 4000 字。输出完整修正草案。`)
            continue
          }
        }
        if (error.imageReference && !repairing) {
          repairing = true
          const available = context.research?.search({ kinds: ['scene','result','frame','upload'] }).items.filter(item => item.imageId) || []
          if (!candidates.length) candidates = [...visualImages, ...available.map(item => context.research.images.get(item.imageId))]
          notes.push('图片引用校验失败，本轮没有执行操作：' + error.message,
            '原计划：' + JSON.stringify({ actions: parsed.actions, images: parsed.images }),
            '有效图片：' + JSON.stringify([...visualImages.map(({id,label}) => ({imageId:id,title:label})), ...available]),
            '请从有效图片中选取符合原要求的实际 imageId，修正一次。可用 lookup 查找其他候选；新分镜按需使用参考。确实无法确定必需底图时，用 images 展示相关候选并只问具体差异。')
          continue
        }
        const images = error.imageReference ? [...new Map(candidates.map(item => [item.id, item])).values()].slice(0, 4) : []
        prepared = { plans: [], actions: [], images, reply: images.length ? '这次要沿用哪张参考图？'
          : error.storyboardDraft ? `预览未生成，分镜未修改。${error.message}。` : error.message }
      }
      if (parsed?.lookup && !prepared.reply && !prepared.actions.length) {
        prepared.reply = '目前的项目资料还不足以确定目标。你指的是哪一个场景或镜头？'
      }
    }
    const { plans, rejectedRebuild, images } = prepared
    let { reply, actions } = prepared
    if (!actions.length && (rejectedRebuild || plans.some(plan=>plan.tool==='insert_shots'))) {
      reply = '请说明要在第几镜后插入、增加几个镜头，以及每镜想拍什么。'
    }
    if (actions.length === 1 && actions[0].tool === 'add_shot_image') {
      reply = `将原图添加到镜头 ${actions[0].shotNumber}。${autoConfirm ? '' : '请确认添加。'}`
    }
    if (actions.length === 1 && actions[0].tool === 'create_character' && actions[0].generateSheet) {
      reply = `将新建「${actions[0].name}」并生成角色三视图。`
    }
    const split = actions.find(action => action.splitStoryboard)
    if (split) {
      split.storyboardInstruction = actions.find(action => action.tool === 'storyboard')?.text
      if (actions.every(action => action === split || action.tool === 'storyboard')) reply = '将保存剧本并生成分镜。'
      actions = actions.filter(action => action.tool !== 'storyboard')
    }
    if (actions[0]?.tool === 'replace_storyboard') {
      const { drafts, targetSeconds } = actions[0]
      reply = `整集重做 · ${drafts.length} 镜 · ${targetSeconds} 秒`
    }
    if (actions[0]?.tool === 'regroup_shots') {
      const { oldCount, newCount } = actions[0].layout
      reply = `分场调整 · ${oldCount} 场 → ${newCount} 场。保留镜序、镜头内容和已采用的视频。`
    }
    if (actions[0]?.tool === 'revise_scene') {
      const { drafts, targetSeconds, existing, scriptChange } = actions[0]
      const added = drafts.length - existing
      reply = `${drafts[0].number} 至 ${drafts.at(-1).number}，共 ${drafts.length} 镜、${targetSeconds} 秒。更新 ${existing} 镜${added ? '，新增 ' + added + ' 镜' : ''}${scriptChange ? '，同步本场剧本' : ''}。保留已有视频和剪辑。`
    }
    if (actions[0]?.tool === 'rewrite_shot_prompts') {
      const { drafts } = actions[0]
      reply = `改写 ${drafts[0].number} 至 ${drafts.at(-1).number} 的提示词，共 ${drafts.length} 镜。`
    }
    for (const action of actions) {
      if (action.tool === 'shot_image' && action.referencePurpose !== 'edit') {
        action.photoResearch = await researchPhoto(action, ai, fetchPublic, savePhotoReference)
        const photo = action.photoResearch?.image
        const plan = await planShotImage({ ai, context, action, request: text, history,
          supplied: [...attachments, ...(photo ? [photo] : [])], sampleVideo: sampleImageVideo }).catch(error => { throw failure(error.message, 502) })
        action.text = plan.prompt
        action.attachmentId = plan.source?.id || null
        action.sceneReferenceId = plan.scene?.id || null
        action.referencePurpose = plan.purpose
        action.referenceKind = plan.source ? 'project' : undefined
        action.referenceLabel = plan.source?.label
        action.visualObservation = plan.observation
        delete action.referenceSegmentId
        delete action.referenceShotNumber
        delete action.referenceImageNumber
      }
      if (action.tool === 'insert_shots') {
        if (!action.verbatim) action.drafts = await directInsertedShots({ episode:context.episode, afterSegmentId:action.afterSegmentId,
          drafts:action.drafts, instruction:text, supplied:attachments.map((image,i) => ({ url:image.url, label:`本轮附图 ${i+1}` })) })
        action.text = action.drafts.map((draft,i) => `新镜头 ${i+1} · ${draft.duration} 秒\n${draft.text}`).join('\n\n')
        delete action.verbatim
      }
      const directVideo = action.tool === 'video' && Boolean(action.segmentId)
      if (directVideo || action.refineDirection || (action.tool === 'apply_shot_prompt' && data.context?.reviewShot === true && action.segmentId === context.shot?.id)) {
        const shot = context.episode.segments.find(item => item.id === action.segmentId)
        const shotSettings = action.segmentId === context.shot?.id ? data.context?.shotSettings : undefined
        if (directVideo) {
          const saved = shot.video_settings_json || {}
          const project = context.episode.project
          const projectModel = normalizeVideoModelName(project.default_video_model_name)
          action.modelName = normalizeVideoModelName(action.modelName || shotSettings?.targetModel || saved.model_name || saved.modelName ||
            [shot.video?.model_name,projectModel].find(name => options.models.some(m => m.model_name === name)) || options.default_model)
          const model = options.models.find(m => m.model_name === action.modelName)
          if (!model) throw failure('请选择已配置的视频模型',422)
          action.resolution ||= [shotSettings?.resolution,saved.resolution,shot.video?.resolution,
            action.modelName === projectModel && project.default_video_resolution, options.default_resolution].find(r => model.resolutions.includes(r)) || model.resolutions[0]
          action.duration ||= shot.duration_seconds || shotSettings?.durationSeconds || model.duration_seconds[0]
          if (!model.resolutions.includes(action.resolution) || !model.duration_seconds.includes(action.duration)) throw failure('所选模型不支持当前清晰度或时长',422)
          if (action.matchTail && (!model.supports_first_last_frame || model.provider_key === 'autodl')) throw failure('所选模型不支持仅用上一镜末帧续拍',422)
          action.videoInputs = shotVideoInputs(shot,shotSettings,action.continuityShotId === false,model.provider_key)
          action.ratio ||= project.aspect_ratio
        }
        const plan = await directShotPrompt({ episode:context.episode, shot, script:data.context?.scriptDraft,
          source:action.sourcePrompt || shot.video_prompt || shot.description, proposal:action.text, instruction:text,
          chooseLooks:directVideo,
          preserveDialogue:directVideo || (data.context?.reviewShot === true && action.segmentId === context.shot?.id),
          target:{ ...shotSettings, ...(directVideo ? { resolution:action.resolution } : {}), durationSeconds:action.duration },
          continuityShotId:action.continuityShotId, matchTail:action.matchTail,
          requireTake:directVideo && Boolean(action.continuityShotId || action.matchTail),
          supplied:attachments.map((image, index) => ({ url:image.url, label:`本轮附图 ${index + 1}` })) })
        action.text = normalizeShotImageMention(plan.videoPrompt, action.shotNumber)
        if (directVideo && plan.lookChoices?.length) action.videoInputs.lookChoices = plan.lookChoices
        if (plan.continuity) action.continuity = directVideo && action.videoInputs.firstFrameUrl && !action.matchTail
          ? { ...plan.continuity, mode:'cut' } : plan.continuity
        action.framing = plan.framing
        if (plan.framing) action.framingBefore = shot.framing || ''
        if (actions.length === 1) {
          reply = directVideo ? `将${action.continuity ? '接着镜头 ' + action.continuity.number : ''}${action.candidateOnly ? '试拍' : '生成'}镜头 ${action.shotNumber} 的视频${action.candidateOnly ? '，保留当前版本' : ''}。`
            : [plan.observation, autoConfirm ? `将更新镜头 ${action.shotNumber} 的提示词。` : `请确认镜头 ${action.shotNumber} 的新提示词。`].filter(Boolean).join('')
        }
        delete action.refineDirection
      }
      if (action.destination === 'episode_cover') {
        const supplied = attachments.map((image, index) => ({ ...image, label: `本轮附图 ${index + 1}` }))
        if (action.attachmentId && !supplied.some(image => image.id === action.attachmentId)) {
          const image = visualImages.find(item => item.id === action.attachmentId) || context.research.images.get(action.attachmentId)
          if (image) supplied.push(image)
        }
        const plan = await planEpisodeCover({ ai, context, action, request: text, history, supplied,
          maxReferences: store.get('desktop-settings')?.imageBackend === 'comfyui' ? 1 : 4 })
          .catch(error => { throw failure(error.message, 502) })
        action.text = plan.prompt
        action.coverReferences = plan.references
        action.attachmentId = plan.references[0]?.id || null
        action.referenceLabel = plan.references[0]?.label
        if (actions.length === 1) reply = plan.reply || '将制作本集封面。'
      }
      if (action.tool !== 'shot_image' || action.referencePurpose === 'edit') action.photoResearch = await researchPhoto(action, ai, fetchPublic)
      delete action.referenceQueries
    }
    reply = sceneImageReply(actions, autoConfirm) || shotImageReply(actions, autoConfirm) || reply
    if (actions.length && actions.every(action => action.tool === 'list_projects')) reply = ''
    if (!reply && actions.some(action => action.status === 'PROPOSED')) reply = autoConfirm ? '正在提交本轮操作。' : '请确认这次操作。'
    if (!reply && !actions.length) throw failure('AI 未返回可用的回复，请重试', 502)
    const latest = domain.require(chat.id, kind)
    const messages = [
      ...latest.messages,
      { id: requestId, role: 'user', text, sentAt: new Date().toISOString(),
        attachment: attachment && { id: attachment.id, url: attachment.url, name: '参考图' },
        ...(attachments.length ? { attachments: attachments.map((item, idx) => ({ id: item.id, url: item.url, name: attachments.length > 1 ? `参考图 ${idx + 1}` : '参考图' })) } : {}),
        workspace: context.summary ? { episodeId: context.episode.id, segmentId: context.shot?.id,
          project: context.summary.project, episode: context.summary.episode, shot: context.summary.currentShot?.number } : undefined },
      { id: randomUUID(), role: 'assistant', text: reply,
        ...(prepared.choices?.length ? { choices:prepared.choices, scenePlan:prepared.pendingScene } : {}),
        ...(images.length ? { images } : {}), actions, ...(autoConfirm ? { confirmationMode: 'all' } : {}) },
    ]
    const promptTokens = Number(apiUsage?.prompt_tokens)
    const completionTokens = Number(apiUsage?.completion_tokens)
    const totalTokens = Number(apiUsage?.total_tokens)
    const hasApiUsage = Number.isFinite(totalTokens) && totalTokens > 0
      || (Number.isFinite(promptTokens) && promptTokens > 0)
    const usedTokens = Number.isFinite(totalTokens) && totalTokens > 0 ? totalTokens
      : Number.isFinite(promptTokens) && promptTokens > 0
        ? promptTokens + (Number.isFinite(completionTokens) && completionTokens > 0 ? completionTokens : estimateTokens(answer))
        : estimateTokens(prompt) + estimateTokens(answer)
    return store.put(kind, {
      ...latest, title: latest.messages.length ? latest.title : text.slice(0, 24), messages,
      project_id: chatProject(latest).projectId || context.episode?.project_id || null,
      episode_id: chatProject(latest).episodeId || context.episode?.id || null,
      contextUsage: {
        usedTokens,
        maxTokens: contextWindowFor(modelName),
        messageCount: messages.length,
        source: hasApiUsage ? 'api' : 'estimated',
        inputTokens: promptTokens > 0 && Number.isFinite(promptTokens) ? promptTokens : undefined,
        historyCount: history.length,
        imageCount: visualImages.length,
      },
    })
  }

  function snapshot(episode, scope) {
    store.put('revision', { episode_id: episode.id, scope, label: 'AI Agent 修改前', content: episode.script || '',
      include_shots: scope === 'shots', snapshot: episode }, episode.id)
  }

  async function execute(action, checkpoint) {
    const { tool, text, name, episodeId, segmentId, attachmentId } = action
    const photoNotes = action.photoResearch?.notes
      ? `实拍资料中可沿用的细节：${action.photoResearch.notes}` : ''
    const researched = max => photoNotes ? `${text.slice(0, max - photoNotes.length - 1)}\n${photoNotes}` : text

    const episode = episodeId && domain.episode(episodeId)
    const ratio = action.ratio || episode?.project.aspect_ratio || '16:9'
    const segment = segmentId && episode?.segments.find(item => item.id === segmentId)
    if (segmentId && !segment) throw failure('镜头已删除或移出当前剧集', 409)
    const scriptUnchanged = ['insert_shots', 'replace_storyboard'].includes(tool)
      || action.scriptBefore === undefined || action.scriptBefore === (episode?.script || '')
    const scriptAlreadySaved = action.splitStoryboard && episode?.script === text
    if (!scriptUnchanged && !scriptAlreadySaved
      || action.promptBefore !== undefined && domain.cleanShotPrompt(action.promptBefore) !== (segment.video_prompt || '')
      || action.durationBefore !== undefined && action.durationBefore !== segment.duration_seconds
      || action.framingBefore !== undefined && action.framingBefore !== (segment.framing || '')
      || action.frameBefore !== undefined && action.frameBefore !== (segment.frame_url || '')) {
      throw failure('工作区内容已更新，请在对话中重新提出要求', 409)
    }
    const rawSegment = segmentId ? store.get(segmentId) : null
    const episodePath = `/api/story/episodes/${episodeId}`
    const segmentPath = `/api/story/segments/${segmentId}`
    const referenceMediaIds = attachmentId ? [attachmentId] : []
    let task
    if (action.submission) {
      const data = action.submission
      if (tool === 'polish_prompt') {
        const instruction = [
          '将镜头原稿优化为可以直接用于视频生成的提示词。保留剧情、原对白、语言和已有素材标记。只输出提示词正文。',
          conciseShotGuidance,
          `画幅 ${data.aspectRatio || '9:16'}，时长 ${Number(data.durationSeconds) || 5} 秒。`,
          text,
        ].join('\n')
        const images = (data.referenceAssetIds || []).slice(0, 9).map(id => store.get(id))
          .filter(item => item?.url && item.mime_type?.startsWith('image/'))
          .map(item => ({ url: item.url, label: '参考图' }))
        const prompt = images.length ? await ai.multimodalText(instruction, images) : await ai.text(instruction)
        return { result: { rewrittenPrompt: requireText(prompt, '优化提示词', 5000) } }
      }
      if (tool === 'quick_video') {
        const video = await generateVideo(null, { ...data, prompt: text, confirmCost: true }, true)
        return { task: { kind: 'video', id: video.id } }
      }
      if (tool === 'comic') {
        const created = await invoke('/api/story/comic-projects', data)
        checkpoint(created)
        if (data.enrich) {
          task = store.list('job', created.id).find(item => item.job_type === 'COMIC_ANALYSIS')
          if (!task || task.status === 'FAILED') task = await invoke(`/api/story/episodes/${created.id}/comic-analysis`, {})
        }
        return { result: { episodeId: created.id, step: 'shots' }, ...(task ? { task: { kind: 'job', id: task.id } } : {}) }
      }
      const imported = tool === 'import_script'
      const previousProject = store.list('project').find(item => item.agent_submission_id === action.id)
      const previousEpisode = previousProject && store.list('episode', previousProject.id)[0]
      const created = episode || (previousEpisode && domain.episode(previousEpisode.id)) || domain.createProject({
        title: data.title || '新建短剧', summary: (imported ? data.summary || '' : text).slice(0, 1000),
        idea: imported ? '' : text, entryMode: imported ? 'IMPORT' : 'AI_CREATE',
        aspectRatio: data.aspectRatio, targetDurationSeconds: data.targetDurationSeconds,
        segmentDurationSeconds: data.segmentDurationSeconds, styleVersionId: data.styleVersionId,
        agentSubmissionId: action.id,
      }, initial => {
        if (imported) domain.saveScript(initial.id, { content: text })
        return domain.episode(initial.id)
      })
      checkpoint(created)
      for (const id of [...(data.referenceAssetIds || []), ...(data.videoReferenceAssetIds || [])].slice(0, 12)) {
        const media = store.get(id)
        if (media?.mime_type && !media.project_id) store.put('media', { ...media, project_id: created.project_id })
      }
      const existingJob = store.list('job', created.id).find(item => item.payload_json?.agent_submission_id === action.id && item.status !== 'FAILED')
      if (existingJob) task = existingJob
      else if (!created.segments?.length) {
        task = await invoke(`/api/story/episodes/${created.id}/scripts/${imported || created.script ? 'storyboard' : 'generate'}`, {
          brief: data.brief || text, autoTitle: true, initialOnly: true, agentSubmissionId: action.id,
          referenceAssetIds: data.referenceAssetIds, characterVersionIds: data.characterVersionIds,
          adjustment: imported ? data.summary : undefined, generateCharacterImages: !imported, characterOutfits: data.characterOutfits,
        })
      }
      return { result: { episodeId: created.id, step: 'shots' }, ...(task ? { task: { kind: 'job', id: task.id } } : {}) }
    }
    switch (tool) {
      case 'stage3d': {
        const current=store.get('stage-'+episodeId)
        const previous=action.stageVersion&&store.get(action.stageVersion)
        const unchanged=JSON.stringify(current?.shots[segmentId])===JSON.stringify(previous?.shots[segmentId])
        const revision=unchanged&&current?current.revision:action.revision
        const response=await invoke(episodePath+'/stage3d/edits',{revision,segmentId,...action.stagePlan})
        return {result:{episodeId,segmentId,step:'stage3d',revision:response.revision},
          ...(response.job?{task:{kind:'job',id:response.job.id}}:{})}
      }
      case 'post_shot': {
        const task=await invoke(segmentPath+'/videos/'+action.videoId+'/post',{instruction:text,lightCut:action.lightCut})
        return {task:{kind:'job',id:task.id},result:{episodeId,segmentId,step:'shots'},
          rollback:{currentVideoId:rawSegment.current_video_id || null}}
      }
      case 'inspect_shot_appearance': {
        const video = store.get(action.videoId)
        if (video?.segment_id!==segmentId || !video.output_url) throw failure('原镜头视频已变更',409)
        const inspection = job(episodeId,'SHOT_APPEARANCE_REVIEW',async()=>{
          const check = await inspectShotAppearance(domain.segment(segment,video.source_prompt || segment.video_prompt),video,AbortSignal.timeout(210000),true,action.userRequest)
          const latest = store.get(video.id)
          if (latest?.output_url!==video.output_url) throw failure('原镜头视频已变更',409)
          store.put('video',{...latest,appearance_review:check},segmentId)
          return {inspection:check}
        })
        return {task:{kind:'job',id:inspection.id},result:{episodeId,segmentId,step:'shots'}}
      }
      case 'produce_film': {
        const production = filmProduction.start(action)
        const singleShot = action.production.scope === 'range' && action.productionShots.length === 1
        return {task:{kind:'job',id:production.id},result:{episodeId,
          ...(singleShot ? {segmentId:action.productionShots[0].id,step:'shots'} : {step:'film'})}}
      }
      case 'create_project': {
        const created = domain.createProject({ title: name, summary: text, idea: text, aspectRatio: ratio })
        return { result: { episodeId: created.id, step: 'script' } }
      }
      case 'set_project_aspect_ratio': {
        domain.saveProjectAspectRatio(action.projectId, action.ratio, action.previousRatio)
        return { result: { projectId: action.projectId, aspectRatio: action.ratio } }
      }
      case 'apply_script': {
        if (action.splitStoryboard) {
          if (episode.segments.length) throw failure('本集已有分镜，请选择插入或修改的镜头', 409)
          if (store.list('job', episodeId).some(item => ['SCRIPT_GENERATE', 'STORYBOARD_GENERATE'].includes(item.job_type)
            && activeStates.has(item.status))) throw failure('本集剧本正在拆分', 409)
        }
        const rollback = { script: episode.script || '' }
        if (!scriptAlreadySaved) {
          store.transaction(() => {
            snapshot(episode, 'script')
            domain.saveScript(episodeId, { content: text })
          })
        }
        if (action.splitStoryboard) {
          task = await invoke(episodePath + '/scripts/storyboard', { initialOnly:true, adjustment: action.storyboardInstruction })
          return { result: { episodeId, step: 'shots' }, task: { kind: 'job', id: task.id } }
        }
        return { result: { episodeId, step: 'script' }, rollback }
      }
      case 'edit_subtitles': {
        const rendered = await editFilmSubtitles(action)
        return { result: { episodeId, step: 'film' }, task: { kind: 'job', id: rendered.id } }
      }
      case 'apply_shot_prompt': {
        const rollback = { segment: rawSegment }
        store.transaction(() => {
          snapshot(episode, 'shots')
          const prompt = normalizeShotImageMention(text, shotNumbers(episode.segments).get(segmentId))
          const videoSettings = { ...segment.video_settings, ...segment.video_settings_json }
          const strict = (videoSettings.continuity_mode ?? videoSettings.continuityMode) === 'STRICT_FIRST_FRAME'
          const changes = {}
          if (action.continuityShotId === false) {
            Object.assign(changes, { usePreviousTail:false, previousFrameAssetIds:[], previousFrames:[] })
            if ((videoSettings.first_frame_key || videoSettings.firstFrameKey)?.startsWith('previous')) {
              Object.assign(changes, { continuityMode:'REFERENCE', firstFrameKey:'', firstFrameUrl:'' })
            }
          }
          if (!strict && segment.frame_url && hasShotImageMention(prompt)) {
            Object.assign(changes, { useCurrentFrame: true, use_current_frame: true })
          }
          const referencedImages = strict ? [] : (segment.shot_images || []).filter(image => hasShotImageMention(prompt, image.number))
          if (referencedImages.length) {
            const currentIds = videoSettings.shot_image_reference_ids ?? videoSettings.shotImageReferenceIds
            const ids = [...new Set([...(Array.isArray(currentIds) ? currentIds : []), ...referencedImages.map(image => image.media_id)])]
            Object.assign(changes, { shotImageReferenceIds: ids, shot_image_reference_ids: ids })
          }
          domain.saveSegment(segmentId, { videoPrompt: prompt,
            ...(action.durationBefore != null ? { durationSeconds:action.duration } : {}),
            ...(action.continuityShotId !== undefined ? { independentOpening:action.continuityShotId === false } : {}),
            ...(action.framing ? { framing:action.framing,
              cameraAngle:!segment.camera_angle || segment.camera_angle === segment.framing ? action.framing : segment.camera_angle } : {}),
            ...(Object.keys(changes).length ? { videoSettingsJson: { ...videoSettings, ...changes, ...snake(changes) } } : {}),
          })
        })
        return { result: { episodeId, segmentId, step: 'shots' }, rollback }
      }
      case 'storyboard': {
        if (episode.segments.length) throw failure('本集已有分镜，请在对话里指定要插入的位置',409)
        const rollback = { script: episode.script || '', segments: store.list('segment', episodeId) }
        task = await invoke(episodePath + '/scripts/storyboard', { adjustment: text, initialOnly:true })
        return { task: { kind: 'job', id: task.id }, rollback }
      }
      case 'regroup_shots': {
        domain.applySceneLayout(episodeId, action.layout.after, action.layout.before)
        return { result: { episodeId, segmentId: action.layout.changes[0].id, step: 'shots' } }
      }
      case 'insert_shots': {
        const rollback = { segments: store.list('segment', episodeId) }
        const insertedIds = domain.insertShots(episodeId,action.afterSegmentId,action.drafts,action.layoutBefore)
        return {result:{episodeId,segmentId:insertedIds[0],insertedIds,step:'shots'}, rollback}
      }
      case 'revise_scene': {
        const insertedIds = domain.reviseScene(action, sceneScript(action)?.next)
        return { result:{ episodeId, segmentId:action.drafts[0].id, insertedIds, step:'shots' } }
      }
      case 'rewrite_shot_prompts': {
        store.transaction(() => {
          const current = domain.episode(episodeId)
          const changed = action.drafts.filter(draft => {
            const shot = store.get(draft.id)
            return shot?.video_prompt !== draft.text || draft.durationBefore != null && shot?.duration_seconds !== draft.seconds
          })
          if ((current.script || '') !== action.scriptBefore
            || (changed.length && shotLayout(current.segments) !== action.layoutBefore)) {
            throw failure('预览后剧本或分镜有改动，请重新生成提示词预览', 409)
          }
          if (!changed.length) return
          snapshot(current, 'shots')
          for (const draft of changed) {
            const shot = domain.require(draft.id, 'segment')
            store.put('segment', { ...shot, video_prompt: draft.text,
              ...(draft.durationBefore != null ? { duration_seconds:draft.seconds } : {}),
            }, episodeId)
          }
        })
        return { result: { episodeId, segmentId: action.drafts[0].id, step: 'shots' } }
      }
      case 'replace_storyboard': {
        domain.applyStoryboard(episodeId, {
          script:text, shots:action.drafts, targetSeconds:action.targetSeconds,
          preferredSeconds:episode.project.segment_duration_seconds, method:'AGENT_STORYBOARD',
          expected:{ script:action.scriptBefore, layout:action.layoutBefore },
        })
        return { result:{ episodeId, segmentId:action.drafts[0].id, step:'shots' } }
      }
      case 'cast': {
        const rollback = { projectId: episode.project_id, cast: store.list('cast', episode.project_id) }
        task = await invoke(episodePath + '/scripts/cast', { adjustment: text })
        return { task: { kind: 'job', id: task.id }, rollback }
      }
      case 'create_character':
      case 'character': {
        const castId = action.result?.characterId || action.castId
        let cast = castId ? episode.cast.find(item => item.id === castId)
          : episode.cast.find(item => item.extracted_name === name)
        if (castId && !cast) throw failure('角色档案已删除，请重新提出创建要求', 409)
        const needsRecord = !cast
        const existingSnapshot = needsRecord ? null : store.get(cast.id)
        if (needsRecord) {
          cast = await invoke(`/api/story/projects/${episode.project_id}/cast`, { name, description: text, roleType: 'SUPPORTING' })
        }
        const rollback = action.result?.characterId && action.rollback ? action.rollback : needsRecord
          ? { projectId: episode.project_id, castId: cast.id, createdCast: true }
          : { projectId: episode.project_id, castId: cast.id, castSnapshot: existingSnapshot }
        const result = { episodeId, step: 'assets', characterId: cast.id }
        if (tool === 'create_character' && !action.generateSheet) return { result, rollback }
        try {
          task = await invoke(`${episodePath}/cast/${cast.id}/generate-character`, {
            lookId: action.lookId, instruction: needsRecord || cast.description === text ? photoNotes : researched(4000),
            referenceMediaId: attachmentId, useExistingReference: action.useExistingReference,
            referenceUsage: tool === 'create_character' && attachmentId
              ? action.referenceUsage || '按人物设定使用参考图中的对应造型细节' : undefined,
          })
          return { result, task: { kind: 'job', id: task.id }, rollback }
        } catch (error) {
          return { result, error: error.message, rollback }
        }
      }
      case 'scene':
        task = await invoke(episodePath + '/workbench/media', { operation: 'image', targetKind: 'scene', confirm: true,
          name, prompt: researched(4000), aspectRatio: ratio, referenceMediaIds, segmentId },
          { deferFrameBinding: Boolean(segmentId), searchPublic: false })
        break
      case 'add_shot_image': {
        const media = imageAsset(attachmentId)
        await invoke(episodePath + '/workbench/images/' + segmentId, { kind: 'frame', mediaId: media.id, append: true })
        return { result: { asset: { id: media.id, url: media.url, mediaType: 'image' } } }
      }
      case 'shot_image': {
        task = await invoke(segmentPath + '/regenerate', {
          sourcePrompt: action.sourcePrompt, instruction: researched(2000), referenceAssetId: attachmentId,
          editReferenceAssetId: action.editReferenceId,
          sceneReferenceAssetId: action.sceneReferenceId,
          useInstructionOnly: true,
          referencePurpose: action.referencePurpose || (action.referenceShotNumber ? 'scene' : undefined),
          characterIds: action.characterIds, characterNames: action.characterNames, append: action.append,
        }, { deferFrameBinding: true })
        return { task: { kind: 'job', id: task.id } }
      }
      case 'image': {
        const isCover = action.destination === 'episode_cover'
        const reference = imageAsset(attachmentId)
        const style = episode && projectStyle(episode.project_id)
        const size = ratio === '16:9' ? '1536x1024' : ratio === '9:16' ? '1024x1536' : '1024x1024'
        const refs = isCover && action.coverReferences
        if (refs && refs.length > 1 && store.get('desktop-settings')?.imageBackend === 'comfyui') {
          throw failure('此封面使用多张参考图，请切回支持多图的图像接口或重新制作。', 422)
        }
        task = job(episodeId, 'AGENT_IMAGE', async () => ai.image([
          text, ...(refs || []).map((ref, i) => `参考图 ${i + 1}（${ref.label}）：${ref.usage}`),
          style && `画面风格：${style}`, photoNotes, `画幅：${ratio}`,
        ].filter(Boolean).join('\n'), { size,
          references: await Promise.all((refs ? refs.map(ref => imageAsset(ref.id)) : [reference].filter(Boolean)).map(imageInput)),
          ...(isCover ? { persist: bytes => saveCover(bytes, ratio) } : {}),
        }), isCover ? { destination: action.destination, aspectRatio: ratio, references: refs || [] } : undefined)
        break
      }
      case 'video': {
        const options = videoModels()
        const model = options.models.find(item=>item.model_name===(action.modelName || options.default_model))
        if (!model) throw failure('请先在「AI 接口」配置视频模型', 422)
        const preferredDuration = segment?.duration_seconds || 5
        const durationSeconds = action.duration || model.duration_seconds.reduce((best, seconds) =>
          Math.abs(seconds - preferredDuration) < Math.abs(best - preferredDuration) ? seconds : best)
        if (!model.duration_seconds.includes(durationSeconds)) throw failure('所选视频模型不支持这个时长，请重新指定', 422)
        const source = imageAsset(attachmentId)
        const rollback = { segmentId: segment?.id || null, currentVideoId: rawSegment?.current_video_id || null, segmentStatus: rawSegment?.status || 'DRAFT' }
        const payload = { modelName: model.model_name, resolution: action.resolution || options.default_resolution,
          aspectRatio: ratio, durationSeconds, prompt: text, sourcePrompt: text,
          directed:Boolean(segment && action.modelName), candidateOnly:action.candidateOnly,
          useCharacterReferences:Boolean(action.videoInputs?.lookChoices?.length || segment?.characters.some(c => c.role_type !== 'EXTRA' && characterReferenceUrl(c))),
          useSceneReference:Boolean(segment?.scene?.reference_url),
          useCurrentFrame: !source && Boolean(segment?.frame_url), useOriginalPrompt:true, generateAudio:Boolean(model.supports_audio),
          ...action.videoInputs,
          customReferenceAssetId: segment ? source?.id || action.videoInputs?.customReferenceAssetId : null,
          referenceAssetIds: !segment && source ? [source.id] : [] }
        const video = await generateVideo(segmentId, payload, !segment, action.continuity, action.id)
        return { task: { kind: 'video', id: video.id }, rollback }
      }
      default:
        throw failure('当前操作不可用', 422)
    }
    return { task: { kind: 'job', id: task.id } }
  }

  function revertAction(action, resolved) {
    const { tool, episodeId, segmentId, rollback } = action
    if (!rollback && !['scene', 'image', 'shot_image'].includes(tool)) return
    store.transaction(() => {
      if (tool === 'shot_image' && segmentId) {
        const current = store.get(segmentId)
        if (!current) return
        const assetId = resolved.asset?.id
        const assetUrl = resolved.asset?.url
        const previousFrame = rollback?.frameUrl ?? action.frameBefore ?? ''
        if (action.append) {
          const matchesAdded = item => (assetId && item.media_id === assetId) || (assetUrl && item.url === assetUrl)
          if (current.shot_images?.some(matchesAdded)) {
            store.put('segment', { ...current, shot_images: current.shot_images.filter(item => !matchesAdded(item)) }, current.episode_id)
          } else if (!previousFrame && assetUrl && current.frame_url === assetUrl) {
            store.put('segment', { ...current, frame_url: '' }, current.episode_id)
          }
        } else if (!assetUrl || current.frame_url === assetUrl) {
          store.put('segment', { ...current, frame_url: previousFrame }, current.episode_id)
        }
      } else if (tool === 'video') {
        const videoId = action.task?.id
        const video = videoId && store.get(videoId)
        if (video) store.put('video', { ...video, status: 'REJECTED' }, video.segment_id || 'quick')
        const current = segmentId && store.get(segmentId)
        if (current && current.current_video_id === videoId) {
          store.put('segment', {
            ...current,
            current_video_id: rollback?.currentVideoId || null,
            status: rollback?.segmentStatus || (rollback?.currentVideoId ? 'READY' : 'DRAFT'),
          }, current.episode_id)
        }
      } else if (['character', 'create_character'].includes(tool)) {
        if (rollback?.createdCast && rollback.castId) {
          if (store.get(rollback.castId)) store.delete(rollback.castId)
        } else if (rollback?.castSnapshot) {
          store.put('cast', rollback.castSnapshot, rollback.castSnapshot.project_id)
        }
      } else if (tool === 'apply_script' && episodeId && rollback?.script !== undefined) {
        domain.saveScript(episodeId, { content: rollback.script })
      } else if (tool === 'apply_shot_prompt' && segmentId && rollback?.segment) {
        const current = store.get(segmentId)
        const prev = rollback.segment
        if (current) {
          store.put('segment', {
            ...current,
            video_prompt: prev.video_prompt,
            ...(action.durationBefore != null ? { duration_seconds:prev.duration_seconds } : {}),
            ...(action.framing ? { framing:prev.framing, camera_angle:prev.camera_angle } : {}),
            video_settings_json: prev.video_settings_json,
            character_ids: prev.character_ids,
            dialogue: prev.dialogue,
          }, current.episode_id)
        }
      } else if (['insert_shots', 'storyboard'].includes(tool) && episodeId && Array.isArray(rollback?.segments)) {
        for (const item of store.list('segment', episodeId)) store.delete(item.id)
        for (const item of rollback.segments) store.put('segment', item, episodeId)
        if (tool === 'storyboard' && rollback.script !== undefined) domain.saveScript(episodeId, { content: rollback.script })
      } else if (tool === 'cast' && rollback?.projectId && Array.isArray(rollback?.cast)) {
        for (const item of store.list('cast', rollback.projectId)) store.delete(item.id)
        for (const item of rollback.cast) store.put('cast', item, rollback.projectId)
      }
    })
  }

  async function decide(chatId, actionId, decision, retryToken, referenceKey, portraitIds) {
    const chat = domain.require(chatId, kind)
    const messageIndex = chat.messages.findIndex(message => message.actions?.some(item => item.id === actionId))
    const action = chat.messages[messageIndex]?.actions.find(item => item.id === actionId)
    if (!action) throw failure('找不到这个操作', 404)
    if (decision === 'select_portraits') {
      if (action.portraitJobs) return visibleChat(chat)
      const task = action.task?.kind === 'job' && store.get(action.task.id)
      const candidates = task?.status === 'DONE' && task.episode_id === action.episodeId && task.result_json?.portrait_candidates
      if (!candidates?.length) throw failure('没有待确认的角色设定图',409)
      const selected = new Set(Array.isArray(portraitIds) ? portraitIds : [])
      if (!Array.isArray(portraitIds) || selected.size > candidates.length
        || [...selected].some(id => !candidates.some(person => person.id === id))) throw failure('选中的角色已失效',422)
      return visibleChat(store.transaction(() => {
        const episode = domain.require(action.episodeId, 'episode')
        action.portraitJobs = candidates.filter(person => selected.has(person.id)).map(person => {
          try {
            const job = queueCastPortrait(episode, person.id, { instruction: person.instruction }, person)
            return { id: job.id, name: person.name }
          } catch (error) {
            if (!error.status) throw error
            return { name: person.name, error: error.message }
          }
        })
        return store.put(kind, chat)
      }))
    }
    if (!['confirm', 'cancel', 'retry', 'accept', 'reject', 'use_cover', 'remove_reference'].includes(decision)) throw failure('请选择有效操作', 422)
    if (decision === 'remove_reference') {
      if (action.status !== 'PROPOSED' || executing.has(actionId)) throw failure('仅可修改待确认的参考', 409)
      if (referenceKey === 'public' && drawsImage(action)) {
        const photoId = action.photoResearch?.image?.id
        if (photoId && action.sceneReferenceId === photoId) delete action.sceneReferenceId
        if (photoId && action.attachmentId === photoId) {
          for (const field of ['attachmentId', 'referencePurpose', 'referenceShotNumber', 'referenceSegmentId', 'referenceKind', 'referenceImageNumber', 'referenceLabel']) delete action[field]
        }
        delete action.photoResearch
        return visibleChat(store.put(kind, chat))
      }
      if (action.tool !== 'shot_image') throw failure('这张图片无法移除', 422)
      if (referenceKey === 'source' && action.referencePurpose !== 'edit') {
        if (action.photoResearch?.image?.id === action.attachmentId) delete action.photoResearch
        if (action.sceneReferenceId === action.attachmentId) delete action.sceneReferenceId
        for (const field of ['attachmentId', 'referencePurpose', 'referenceShotNumber', 'referenceSegmentId', 'referenceKind', 'referenceImageNumber', 'referenceLabel']) {
          delete action[field]
        }
      } else if (referenceKey === 'edit') {
        if (action.sceneReferenceId === action.editReferenceId) delete action.sceneReferenceId
        delete action.editReferenceId
      } else if (referenceKey === 'scene') {
        delete action.sceneReferenceId
      } else throw failure('这张图片无法移除', 422)
      return visibleChat(store.put(kind, chat))
    }
    if (executing.has(actionId)) return visibleChat(chat)
    const current = visibleAction(action)
    if (decision === 'cancel' && action.tool === 'produce_film' && current.status === 'RUNNING') {
      filmProduction.cancel(action.task.id)
      return visibleChat(chat)
    }
    if (decision === 'use_cover' || decision === 'accept' && action.destination === 'episode_cover') {
      if (action.coverId) return visibleChat(chat)
      if (action.tool !== 'image' || !action.episodeId || current.status !== 'DONE'
          || current.reviewStatus === 'REJECTED' || !current.asset?.id) {
        throw failure('这条操作没有可用于当前剧集的图片', 422)
      }
      const next = store.transaction(() => {
        const poster = domain.bindEpisodeCover(action.episodeId, current.asset.id)
        action.coverId = poster.id
        action.reviewStatus = 'ACCEPTED'
        return store.put(kind, chat)
      })
      return visibleChat(next)
    }
    if (decision === 'accept' || decision === 'reject') {
      if (current.status !== 'DONE' || current.canReview === false || current.reviewStatus) return visibleChat(chat)
      executing.add(actionId)
      try {
        const saveReview = () => {
          if (decision === 'accept' && ['video','post_shot'].includes(action.tool) && action.candidateOnly) {
            const take = domain.require(action.tool==='post_shot' ? store.get(action.task.id)?.result_json?.video_id : action.task.id,'video')
            const shot = domain.require(action.segmentId,'segment')
            if (take.segment_id !== shot.id || !take.output_url || take.status !== 'SUCCEEDED') throw failure('试拍版本已不可用',409)
            if (shot.current_video_id !== take.id) {
              if ((shot.current_video_id || null) !== action.rollback.currentVideoId) throw failure('采用版已更改，请在镜头历史中选择试拍版本',409)
              domain.saveSegment(shot.id,{currentVideoId:take.id,status:'READY'})
            }
          }
          const latest = domain.require(chatId, kind)
          const nextResult = decision === 'reject' && action.rollback?.createdCast && action.result
            ? { ...action.result, characterId: null } : action.result
          const archivedSceneKey = decision === 'accept' && action.tool === 'scene'
            ? archiveScene(store, domain, action, store.get(current.asset?.id), chatId) : null
          const messages = latest.messages.map(message => message.actions ? {
            ...message, actions: message.actions.map(item => item.id === actionId ? {
              ...item, ...(archivedSceneKey ? { archivedSceneKey } : {}), result: nextResult, reviewStatus: decision === 'accept' ? 'ACCEPTED' : 'REJECTED',
            } : item),
          } : message)
          return store.put(kind, { ...latest, messages })
        }
        if (current.deferredFrameBinding) {
          const reviewed = store.transaction(() => {
            if (decision === 'accept') {
              const task = store.get(action.task.id)
              bindGeneratedFrame(action.episodeId, action.segmentId, task.result_json?.id, {
                append: task.payload_json.append === true,
                expectedUrl: task.payload_json.expected_frame_url,
              })
            }
            return saveReview()
          })
          return visibleChat(reviewed)
        }
        if (decision === 'reject') revertAction(action, current)
        return visibleChat(store.transaction(saveReview))
      } finally {
        executing.delete(actionId)
      }
    }
    if (decision === 'retry') {
      if (!current.retryToken || current.retryToken !== retryToken) return visibleChat(chat)
    } else if (action.status !== 'PROPOSED') return visibleChat(chat)
    if (decision !== 'cancel' && action.tool === 'shot_image' && !action.shotNumber) {
      throw failure('这条确认卡缺少镜头绑定，请重新发送生成要求', 409)
    }
    executing.add(actionId)
    try {
      let outcome = { status: 'CANCELLED' }
      if (decision !== 'cancel') {
        const attemptId = randomUUID()
        try {
          if (action.submission) {
            action.status = 'RUNNING'
            action.task = null
            action.attemptId = attemptId
            action.error = null
            store.put(kind, chat)
          }
          const retryPortrait = current.status === 'FAILED' && action.tool === 'create_character' && action.generateSheet
          const result = await execute(decision === 'retry' && !retryPortrait ? { ...action, result: null } : action, created => {
            const latest = domain.require(chatId, kind)
            const saved = latest.messages[messageIndex].actions.find(item => item.id === actionId)
            Object.assign(saved, { episodeId: created.id, scope: created.project?.title, result: { episodeId: created.id, step: 'shots' } })
            store.put(kind, latest)
          })
          outcome = { attemptId, task: null, result: null, error: null, reviewStatus: null, rollback: null, ...result,
            status: result.task ? 'RUNNING' : result.error ? 'FAILED' : 'DONE' }
        } catch (error) {
          outcome = { attemptId, task: null, status: 'FAILED', error: error.message }
        }
      }
      const latest = domain.require(chatId, kind)
      const messages = latest.messages.map(message => message.actions ? {
        ...message, actions: message.actions.map(item => item.id === actionId ? { ...item, ...outcome } : item),
      } : message)
      return visibleChat(store.put(kind, { ...latest, messages }))
    } finally {
      executing.delete(actionId)
    }
  }

  return {
    list: () => {
      const projects = new Map()
      return store.list(kind).map(chat => chatSummary(chat, projects))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    },
    create: createChat,
    get: id => visibleChat(domain.require(id, kind)),
    turn,
    submit,
    trackUpscale,
    compact,
    decide,
  }
}

module.exports = { creativeAgent, shotVideoInputs }
