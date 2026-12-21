// @ts-check
/** @import * as T from './services/types' */
const { randomUUID } = require('node:crypto')
const { requireText, characterReferenceUrl } = require('./domain.cjs')
const { shotNumbers } = require('./shot-numbers.mjs')
const { propLibrary } = require('./shot-props.cjs')
const { prefixEstimates } = require('./creative-agent/tool-guide.cjs')
const { researchReads } = require('./project-research-reads.cjs')
const { shotWindow } = require('./creative-agent/context-budget.cjs')
const { sceneRanges } = require('./scene-layout.cjs')
const { shotImageMention, shotImageMentionNameFor } = require('./shot-image-mention.mjs')
const { characterNameIndex } = require('./shot-prompt.cjs')
const stageAssistant = require('./stage/assistant.cjs')
const {
  submissionLabels,
  recentMessageCount,
  summaryBatchSize,
  maxSummaryLength,
  defaultContextWindow,
  scriptLimit,
  limit,
  shotVideoInputs,
  estimateTokens,
} = require('./creative-agent/tools.cjs')
const { createPresentation } = require('./creative-agent/presentation.cjs')
const { createSourceResolver } = require('./creative-agent/source-resolver.cjs')
const { createActionBuilder } = require('./creative-agent/action-builder.cjs')
const { createExecutor } = require('./creative-agent/executor.cjs')
const { createDecisionHandler } = require('./creative-agent/decision-handler.cjs')
const { createTurnPlanner } = require('./creative-agent/turn-planner.cjs')

/** @param {T.CreativeAgentDeps} input */
function creativeAgent({ scheduledExport, store, domain, directory, ffmpeg, ai, invoke, job, failure, imageAsset, imageInput, saveCover, savePhotoReference, projectStyle, directShotPrompt, directInsertedShots, sampleImageVideo, videoModels, generateVideo, filmProduction, inspectShotAppearance, bindGeneratedFrame, queueCastPortrait, readFilmSubtitles, editFilmSubtitles, fetchPublic, readableImage }) {
  const runningTurns = new Set()
  const executing = new Set()
  const kind = 'creative-agent-chat'

  /** @param {T.Chat} chat */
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

  /** @param {T.Chat} chat */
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

  /** @param {T.Workspace} [data] */
  function createChat(data = {}) {
    const episode = data.episodeId ? domain.require(data.episodeId, 'episode') : null
    const projectId = episode?.project_id || data.projectId || null
    if (projectId) domain.require(projectId, 'project')
    return visibleChat(store.put(kind, {
      title: '新对话', messages: [], project_id: projectId, episode_id: episode?.id || null,
    }))
  }

  /** @param {T.Episode} episode @param {T.Job} task @param {string} [chatId] */
  function trackUpscale(episode, task, chatId) {
    const selected = chatId && store.kindOf(chatId) === kind && store.get(chatId)
    const chat = selected && chatProject(selected).projectId === episode.project_id ? selected
      : researchReads(store).history(episode.project_id).find(item => chatProject(item).projectId === episode.project_id)
    const targets = task.payload_json.targets
    const segmentId = targets.length === 1 ? targets[0].segmentId : undefined
    const label = segmentId ? '视频超分' : '批量超分'
    const action = { id: task.id, tool: 'upscale_video', label, status: 'RUNNING', episodeId: episode.id, segmentId,
      scope: `${targets.length} 个分镜`, task: { id: task.id, kind: 'job' } }
    const messages = [...(chat?.messages || []), { id: randomUUID(), role: /** @type {const} */ ('assistant'), actions: [action] }]
    return visibleChat(store.put(kind, {
      title: label, project_id: episode.project_id, episode_id: episode.id, ...chat, messages,
    }))
  }

  /** @param {T.Input} data */
  async function submit(data) {
    const chatId = data.requestId
    if (typeof chatId !== 'string' || chatId.length !== 36) throw failure('创作请求编号无效', 422)
    const existing = store.get(chatId)
    if (existing) return visibleChat(domain.require(chatId, kind))
    const tool = /** @type {keyof typeof submissionLabels} */ (data.tool)
    if (!Object.hasOwn(submissionLabels, tool)) throw failure('创作操作无效', 422)
    const text = requireText(data.text, '创作要求', scriptLimit)
    /** @type {T.VideoInput} */
    const options = data.options && typeof data.options === 'object' ? data.options : {}
    if (options.referenceAssetIds != null && !Array.isArray(options.referenceAssetIds)) throw failure('参考素材格式无效', 422)
    const label = submissionLabels[tool]
    const episodeId = tool === 'produce_film' ? requireText(options.episodeId, '剧集编号') : null
    const action = episodeId
      ? await actionFor({ ...options, tool, text }, projectContext({ episodeId }), [], '', [], [], text)
      : { id: randomUUID(), label, text, tool, status: 'PROPOSED', submission: options, submittedAt: Date.now() }
    if (!action) throw failure('创作操作无效', 422)
    if (store.get(chatId)) return visibleChat(domain.require(chatId, kind))
    /** @type {T.Chat} */
    const chat = store.put(kind, {
      ...(episodeId ? { episode_id: episodeId, project_id: domain.require(episodeId, 'episode').project_id } : {}),
      id: chatId, title: tool === 'create_story' ? text.slice(0, 24) : label,
      messages: [
        { id: chatId, role: /** @type {const} */ ('user'), text, attachments: (options.referenceAssetIds || []).slice(0, 12)
          .map(id => store.get(id)).filter(asset => asset?.mime_type?.startsWith('image/') && asset.url)
          .map(asset => ({ id: asset.id, url: asset.url, name: '参考图' })) },
        { id: randomUUID(), role: /** @type {const} */ ('assistant'), actions: [action] },
      ],
    })
    setImmediate(() => void decide(chatId, action.id, 'confirm').catch(error => console.error('创作提交失败', error.message)))
    return visibleChat(chat)
  }

  /** @param {T.Workspace} [data] */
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
    const library = episode && propLibrary(store, episode.id)
    const castByName = characterNameIndex(episode?.cast || [])
    const shotCast = /** @param {T.Shot} item */ item => item.characters.map(character => ({ name: character.extracted_name, look: character.look_name,
      hasReference: Boolean(characterReferenceUrl(character)) }))
    const shotImages = /** @param {T.Shot} item */ item => [
      ...(item.frame_url ? [shotImageMention] : []),
      ...(item.shot_images || []).map(image => `@${shotImageMentionNameFor(image.number)}`),
    ]
    const production = episode?.jobs?.findLast(item => item.payload_json?.production)
    /** @type {any} */
    const summary = episode ? {
      project: episode.project.title,
      targetSeconds: episode.project.target_duration_seconds,
      props: library.props.slice(0, 60).map(prop => ({
        id: prop.id, name: prop.name, hasReference: Boolean(prop.url),
        shots: episode.segments.filter(s => library.shotAssets[s.id]?.props?.includes(prop.id)).map(s => labels.get(s.id)),
      })),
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
      script: limit(data.scriptDraft ?? episode.script, 14000),
      scriptLength: (data.scriptDraft ?? episode.script ?? '').length,
      characters: episode.cast.slice(0,30).map(item => ({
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
      })),
      sceneRanges: sceneRanges(episode.segments, labels),
      shots: shotWindow(episode.segments,episode.segments.indexOf(shot)).map(item => ({
        number: labels.get(item.id),
        ...(item.independent_opening ? { independentOpening:true } : {}),
        ...(item.video?.output_url ? { selectedVideoVersion:item.video.version_no } : {}),
        duration: item.duration_seconds,
        scene: [item.location, item.time_of_day].filter(Boolean).join(' '),
        hasSceneImage: Boolean(item.scene?.reference_url),
        shotImages: shotImages(item),
        cast: shotCast(item),
        prompt: limit(shot?.id === item.id ? data.sourcePrompt || item.video_prompt : item.video_prompt, 420),
      })),
      currentShot: shot ? { number: labels.get(shot.id), scene:[shot.location,shot.time_of_day].filter(Boolean).join(' '), plannedDuration: shot.duration_seconds, cast: shotCast(shot), shotImages: shotImages(shot),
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
    return { step:data.stage3d ? 'stage3d' : data.step, episode, shot, labels, byNumber, castByName, selectedCharacters, summary, draft: limit(data.sourcePrompt, 16000) }
  }

  const {
    resolveShot,
    resolveShotImageSource,
    resolveMessageImages,
    requireSubtitleTrack,
    listSubtitles,
    submittedScript,
    storyboardDraftError,
    validateStoryboardPrompt,
    promptDuration,
  } = createSourceResolver({ store, imageAsset, readableImage, failure })

  const { actionFor } = createActionBuilder({
    store,
    domain,
    videoModels,
    failure,
    shotReferenceLabel,
    resolveShot,
    resolveShotImageSource,
    requireSubtitleTrack,
    submittedScript,
    storyboardDraftError,
    validateStoryboardPrompt,
    promptDuration,
  })

  const { execute, revertAction } = createExecutor({
    scheduledExport, store, directory, ffmpeg,
    domain,
    ai,
    invoke,
    job,
    failure,
    imageAsset,
    imageInput,
    saveCover,
    projectStyle,
    videoModels,
    generateVideo,
    filmProduction,
    inspectShotAppearance,
    readFilmSubtitles, editFilmSubtitles,
  })

  // Presentation, preview formatting, and history serialization live in ./creative-agent/presentation.cjs

  /** @param {T.Message[]} messages @param {T.Turn['attachments']} attachments */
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

  /** @param {string} chatId */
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
      const text = limit(await ai.text(prompt, false, { stage: '创作助手对话摘要' }).catch(error => { throw failure(error.message, 502) }), maxSummaryLength)
      if (!text) throw failure('AI 未返回对话摘要，请重试', 502)
      const latest = domain.require(chatId, kind)
      if (latest.messages[end - 1]?.id !== throughMessageId || latest.contextSummary?.throughMessageId !== previous.throughMessageId) {
        throw failure('对话已变化，请重新压缩', 409)
      }
      const remainingHistory = historyFor(latest.messages.slice(Math.max(end, latest.messages.length - recentMessageCount)))
      const estimatedUsed = (latest.contextUsage?.prefixTokens || prefixEstimates().home) + estimateTokens(text) + estimateTokens(remainingHistory)
      return visibleChat(store.put(kind, {
        ...latest,
        contextSummary: { text, throughMessageId },
        contextUsage: {
          usedTokens: estimatedUsed, prefixTokens:latest.contextUsage?.prefixTokens,
          maxTokens: latest.contextUsage?.maxTokens || defaultContextWindow,
          messageCount: latest.messages.length,
          source: 'estimated',
        },
      }))
    } finally {
      runningTurns.delete(chatId)
    }
  }

  const { decide } = createDecisionHandler({
    invoke, kind,
    store,
    domain,
    failure,
    executing,
    visibleAction,
    visibleChat,
    filmProduction,
    bindGeneratedFrame,
    queueCastPortrait,
    execute,
    revertAction,
  })

  const { turn } = createTurnPlanner({
    kind,
    store, directory, ffmpeg,
    domain,
    ai,
    failure,
    runningTurns,
    imageAsset,
    savePhotoReference,
    directShotPrompt,
    directInsertedShots,
    sampleImageVideo,
    videoModels,
    readFilmSubtitles,
    fetchPublic,
    readableImage,
    chatProject,
    projectContext,
    conversationImages,
    summaryContext,
    shotImageReply,
    sceneImageReply,
    visibleAction,
    visibleChat,
    historyFor,
    resolveMessageImages,
    listSubtitles,
    storyboardDraftError,
    actionFor,
    decide,
  })

  return {
    list: () => {
      const projects = new Map()
      return store.list(kind).map(chat => chatSummary(chat, projects))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    },
    create: createChat,
    get: /** @param {string} id */ id => visibleChat(domain.require(id, kind)),
    turn,
    submit,
    trackUpscale,
    compact,
    decide,
  }
}

module.exports = { creativeAgent, shotVideoInputs }
