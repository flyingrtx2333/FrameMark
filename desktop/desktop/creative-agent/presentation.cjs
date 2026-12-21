// @ts-check
/** @import * as T from '../services/types' */
const { modelName: localModel } = require('../local-h3.cjs')
const { prefixEstimates } = require('./tool-guide.cjs')
const { shotNumbers } = require('../shot-numbers.mjs')
const { sceneScript } = require('../agent-scene-revision.cjs')
const { hasCutCandidate, filmReviewStop } = require('../agent-film-production.cjs')
const { characterReferenceUrl } = require('../character-reference.mjs')
const { isCurrentPortraitCandidate } = require('../cast-references.cjs')
const {
  activeStates,
  workspaceChanged,
  sceneTitleTools,
  timelineSubtitleTools,
  recentMessageCount,
  maxSummaryLength,
  defaultContextWindow,
  limit,
  estimateTokens,
} = require('./tools.cjs')

const videoPhases = new Map([
  ['PENDING', '准备素材'], ['SUBMITTING', '正在提交'], ['SUBMITTED', '已提交'],
  ['QUEUED', '排队中'], ['RUNNING', '正在生成视频'],
])

/** @param {T.Video} video */
function activeVideoProgress(video) {
  const { status, phase, billing_mode, machine, queue_position, progress_steps } = video
  const created = Date.parse(video.created_at || '')
  const elapsed = Number.isFinite(created) ? Math.max(0, Math.floor((Date.now() - created) / 1000)) : null
  return {
    phase: video.error_message ? '正在重连' : billing_mode === 'LOCAL_H3' ? undefined : videoPhases.get(status),
    videoProgress: { status, phase, billing_mode, machine, queue_position, progress_steps, elapsed_seconds: elapsed },
  }
}

/** @param {T.PresentationDeps} deps */
function createPresentation({ store, domain, executing, chatSummary }) {
  /** @param {string} projectId @param {Array<T.Portrait & {role: string}>} candidates @param {{name: string}[]} generated */
  function portraitPlan(projectId, candidates, generated) {
    const cast = domain.projectCast(projectId)
    const pending = candidates.filter(item => cast.some(person => isCurrentPortraitCandidate(person, item)))
    const references = cast.flatMap(person => {
      const name = person.extracted_name
      const url = characterReferenceUrl(person)
      if ((!person.reference_name && !url) || generated.some(item => item.name === name)
        || pending.some(item => item.id === person.id)) return []
      return [{ id: person.id, name, libraryName: person.library_name || person.reference_name, url }]
    })
    return {
      castReferences: references,
      portraitCandidates: pending.map(({ id, name, role, instruction }) => ({ id, name, role, outfit: Boolean(instruction) })),
    }
  }

  /** @param {T.ChatHistory} chat */
  function summaryContext(chat) {
    const { text: value, throughMessageId } = chat.contextSummary || {}
    const text = limit(value, maxSummaryLength)
    const messageCount = text && typeof throughMessageId === 'string'
      ? chat.messages.findIndex((message) => message.id === throughMessageId) + 1 : 0
    return { text: messageCount ? text : '', throughMessageId, messageCount }
  }

  /** @param {T.Input} result */
  function assetResult(result, mediaType = 'image') {
    const url = result?.output_url || result?.face_url || result?.reference_url || result?.url
    const media = result?.id && store.get(result.id)
    const item = url && (media?.url === url ? media : store.mediaForUrl(url))
    if (item?.mime_type?.startsWith('video/')) mediaType = 'video'
    return url ? { asset: { id: item?.id, url, mediaType } } : {}
  }

  /** @param {string} purpose @param {string} number @param {number} imageNumber @param {string} kind @param {string} name */
  function shotReferenceLabel(purpose, number, imageNumber, kind, name) {
    const label = purpose === 'edit' ? '底图' : purpose === 'composition' ? '画面参考' : purpose === 'appearance' ? '质感参考' : '场景参考'
    const source = number || name || (kind === 'attachment' ? '本轮附图' : ['previous', 'conversation'].includes(kind) ? '对话图片' : '')
    return source ? `${label} ${source}${imageNumber == null ? '' : ` · 分镜图 ${imageNumber}`}` : `已保存的${label}`
  }

  /** @param {T.Action[]} actions @param {boolean} autoConfirm */
  function shotImageReply(actions, autoConfirm) {
    const [first] = actions || []
    if (!first || actions.some((action) => action.tool !== 'shot_image')) return ''
    const sameTarget = actions.every((action) => action.segmentId === first.segmentId && action.attachmentId === first.attachmentId
      && action.editReferenceId === first.editReferenceId && action.referencePurpose === first.referencePurpose && action.append === first.append)
    const ref = first.referencePurpose && shotReferenceLabel(first.referencePurpose, first.referenceShotNumber, first.referenceImageNumber, first.referenceKind, first.referenceLabel)
    let reply
    if (!sameTarget) {
      reply = `已准备好 ${actions.length} 项分镜图操作。`
    } else if (first.referencePurpose === 'edit') {
      reply = `将微调${ref}${first.editReferenceId ? '，按内容参考图修改' : ''}，结果${first.append ? '添加到' : '替换'}镜头 ${first.shotNumber}${first.append ? '' : '的分镜图'}。`
    } else {
      const operation = first.append ? `为镜头 ${first.shotNumber} 新增 ${actions.length} 张分镜图` : `重做镜头 ${first.shotNumber} 的分镜图`
      reply = `将${operation}${ref ? `，${ref}` : ''}。`
    }
    return autoConfirm ? reply : reply + '请确认生成。'
  }

  /** @param {T.Action[]} actions @param {boolean} autoConfirm */
  function sceneImageReply(actions, autoConfirm) {
    const [action] = actions
    if (actions.length !== 1 || action.tool !== 'scene') return ''
    const destination = action.shotNumber ? `接受后加入镜头 ${action.shotNumber} 的分镜图。` : ''
    return `将生成「${action.name}」场景图。${destination}${autoConfirm ? '' : '请确认生成。'}`
  }

  /** @param {T.Action} action @param {T.ShotLayout} layout */
  function shotScope(action, layout) {
    if (!action.segmentId || !layout) return action.scope
    if (action.propShotIds) {
      const shots = action.propShotIds.map((id) => layout.labels.get(id) || '已移除')
      return [layout.title, action.name, '镜头 ' + shots.join('、')].join(' · ')
    }
    const number = layout.labels.get(action.segmentId)
    if (!number) return [layout.title, action.shotNumber ? `原镜头 ${action.shotNumber} 已删除` : '镜头已删除'].filter(Boolean).join(' · ')
    let reference
    if (action.referenceShotNumber || action.referenceKind) {
      let referenceId = action.referenceSegmentId
      if (!referenceId && (action.referenceKind === 'shot' || action.referenceShotNumber)) {
        const url = store.get(action.attachmentId)?.url
        const matches = layout.segments.filter((shot) => url && (shot.frame_url === url
          || store.get(shot.scene_version_id)?.reference_url === url))
        if (matches.length === 1) referenceId = matches[0].id
      }
      const referenceNumber = layout.labels.get(referenceId)
      reference = shotReferenceLabel(action.referencePurpose, referenceNumber, action.referenceImageNumber, action.referenceKind, action.referenceLabel)
    }
    return [layout.title, `镜头 ${number}`, action.tool === 'scene' ? action.name : reference].filter(Boolean).join(' · ')
  }

  /** @param {import('../../shared/types/domain.d.ts').CreativeAction} action @param {T.ShotLayout} layout */
  function actionPreview(action, layout) {
    const { tool, submission, status } = action
    if (tool === 'regroup_shots') return { sceneChanges: action.layout.changes }
    if (tool === 'produce_film') {
      /** @type {T.Job} */
      const job = action.task && store.get(action.task.id)
      const reviewedShots = job?.production_shots?.filter((row) => row.accepted || row.attempts.some((a) => a.review)).map((row) => {
        const take = row.attempts.find((a) => a.videoId === row.accepted) || row.attempts.findLast((a) => a.review)
        const video = store.get(row.accepted || take?.videoId)
        return {
          id: row.id, number: row.number, version: video?.version_no, verdict: row.keep ? 'keep' : take?.review?.verdict,
        }
      })
      return { reviewedShots }
    }
    if (tool === 'replace_storyboard') {
      const labels = shotNumbers(action.drafts)
      return {
        aspectRatio: action.ratio, targetDuration: action.targetSeconds,
        shots: action.drafts.map((shot) => ({
          id: status === 'DONE' && layout?.labels.has(shot.id) ? shot.id : undefined,
          number: labels.get(shot.id), seconds: shot.duration_seconds, text: shot.video_prompt,
        })),
      }
    }
    if (tool === 'revise_scene') {
      const { scriptBefore, scriptChange, drafts } = action
      return {
        targetDuration: action.targetSeconds, scriptText: sceneScript({ scriptBefore, scriptChange, drafts })?.replacement,
        scriptStart: action.scriptChange?.start, scriptUntil: action.scriptChange?.until,
        shots: action.drafts.map((draft, index) => ({
          id: draft.id || action.result?.insertedIds?.[index - action.existing],
          number: draft.number, seconds: draft.duration, text: draft.text, added: index >= action.existing,
        })),
      }
    }
    if (tool === 'rewrite_shot_prompts' || tool === 'remove_shots') return { shots: action.drafts }
    const episode = action.episodeId && store.get(action.episodeId)
    const task = action.task && store.get(action.task.id)
    const finished = task ? ['DONE', 'SUCCEEDED'].includes(task.status) : status === 'DONE'
    const portraits = (action.portraitJobs || task?.result_json?.portraits || []).map(/** @param {{id?: string, name: string, error?: string}} item */ (item) => {
      const child = item.id && store.get(item.id)
      return {
        name: item.name, status: child?.status || 'FAILED', error: child?.error_message || item.error,
        url: child?.result_json?.face_url,
      }
    })
    const anchor = tool === 'insert_shots' && layout?.labels.get(action.beforeSegmentId ?? action.afterSegmentId)?.split('-')
    const snapshots = finished && (action.splitStoryboard || ['storyboard', 'insert_shots', 'create_story', 'import_script', 'comic'].includes(tool))
      ? layout?.segments.filter((shot) => tool !== 'insert_shots' || action.result?.insertedIds?.includes(shot.id)) : null
    return {
      aspectRatio: submission?.aspectRatio || (tool === 'video' ? action.ratio : undefined),
      targetDuration: submission?.targetDurationSeconds || submission?.durationSeconds || (tool === 'video' || action.durationBefore != null ? action.duration : undefined),
      durationBefore: action.durationBefore,
      ...(action.continuity ? { continuity: action.continuity } : {}),
      ...(tool === 'video' ? {
        modelName: action.modelName, resolution: action.resolution, candidateOnly: action.candidateOnly,
        localVideo: action.modelName === localModel,
        selectedLooks: action.videoInputs?.lookChoices?.map(({ name, look }) => ({ name, look })),
      } : {}),
      ...(action.sourceVersion ? { sourceVersion: action.sourceVersion } : {}),
      ...(tool === 'post_shot' ? { candidateOnly: true, lightCut: action.lightCut } : {}),
      inputCount: submission?.pages?.length || submission?.referenceAssetIds?.length,
      portraits: portraits.length ? portraits : undefined,
      storyboardDraft: finished && task?.result_json?.method === 'LOCAL_PARAGRAPHS',
      ...(finished && episode && (tool === 'create_story' || tool === 'cast')
        ? portraitPlan(episode.project_id, action.portraitJobs ? [] : task?.result_json?.portrait_candidates || [], portraits)
        : {}),
      scriptText: ['create_story', 'import_script'].includes(tool) ? episode?.script || task?.result_json?.content : undefined,
      promptBefore: domain.cleanShotPrompt(action.promptBefore),
      sourcePrompt: tool === 'apply_shot_prompt' ? domain.cleanShotPrompt(action.sourcePrompt) : undefined,
      shots: snapshots?.slice(0, 120).map((shot) => ({
        id: shot.id, number: layout.labels.get(shot.id), seconds: shot.duration_seconds,
        text: shot.description || shot.video_prompt, image: shot.frame_url,
      })) || (tool === 'insert_shots' && !finished ? action.drafts?.map((shot, i) => ({
        number: anchor ? anchor[0] + '-' + (Number(anchor[1]) + i + (action.beforeSegmentId ? 0 : 1)) : undefined,
        text: shot.text, seconds: shot.duration,
      })) : undefined),
    }
  }

  /** @param {T.Action} action @param {T.ShotLayout} [layout] @returns {T.VisibleAction} */
  function visibleAction(action, layout) {
    const { id, label, scope, status, error, episodeId, segmentId, tool } = action
    if (tool === 'upscale_video') {
      const task = store.get(action.task.id)
      const current = layout?.labels.get(task?.current_segment_id)
      /** @type {Array<{segmentId: string, error: string}>} */
      const failures = task?.upscale_failures || []
      return {
        id, label, episodeId, segmentId, tool, step: segmentId ? 'shots' : 'film',
        scope: segmentId ? shotScope(action, layout) : [layout?.title, scope].filter(Boolean).join(' · '),
        resolution: task ? `${task.payload_json.targetHeight}P` : undefined,
        status: task ? (activeStates.has(task.status) ? 'RUNNING' : task.status) : 'FAILED',
        progress: task?.progress,
        phase: [current && `镜头 ${current}`, task?.message].filter(Boolean).join(' · '),
        error: !task ? '任务记录已移除' : task.error_message,
        upscale: {
          total: task?.payload_json.targets.length, completed: task?.completed_count || 0,
          failures: failures.map((item) => ({ ...item, shot: layout?.labels.get(item.segmentId) })),
        },
        ...assetResult(task?.result_json, 'video'),
      }
    }
    const text = tool === 'apply_shot_prompt' || (tool === 'video' && segmentId) ? domain.cleanShotPrompt(action.text) : action.text
    const removable = tool === 'shot_image' && status === 'PROPOSED'
    const sourceMedia = action.attachmentId ? store.get(action.attachmentId) : null
    const editMedia = action.editReferenceId && store.get(action.editReferenceId)
    const sceneMedia = action.sceneReferenceId && store.get(action.sceneReferenceId)
    const sourceAlsoScene = Boolean(sceneMedia && sceneMedia.id === sourceMedia?.id)
    const editAlsoScene = Boolean(sceneMedia && sceneMedia.id === editMedia?.id)
    const sourceIsBase = action.referencePurpose === 'edit'
    const coverReferenceAssets = action.destination === 'episode_cover' && status === 'PROPOSED'
      ? action.coverReferences?.flatMap((ref) => {
        const media = store.get(ref.id)
        return media?.url ? [{ id: media.id, url: media.url, label: ref.label, usage: ref.usage, referenceKey: media.id }] : []
      }) : undefined
    const sourceLabel = [tool === 'add_shot_image' ? '原图' : sourceIsBase ? '底图' : action.referencePurpose === 'appearance' ? '质感参考' : '参考图', action.referenceLabel].filter(Boolean).join(' · ')
    const sourceAsset = sourceMedia?.url
      ? {
        id: sourceMedia.id, url: sourceMedia.url, label: sourceAlsoScene ? `${sourceLabel}与场景参考` : sourceLabel,
        referenceKey: sourceIsBase && sourceAlsoScene ? 'scene' : 'source', removable: removable && (!sourceIsBase || sourceAlsoScene),
      }
      : null
    const editReferenceAsset = editMedia?.url ? { id: editMedia.id, url: editMedia.url, label: editAlsoScene ? '内容与场景参考' : '内容参考', referenceKey: 'edit', removable } : null
    const sceneReferenceAsset = sceneMedia?.url && !sourceAlsoScene && !editAlsoScene
      ? { id: sceneMedia.id, url: sceneMedia.url, label: '场景参考', referenceKey: 'scene', removable } : null
    const deleted = segmentId && layout && !layout.labels.has(segmentId)
    const anchorRemoved = tool === 'insert_shots' && layout && !layout.labels.has(action.beforeSegmentId ?? action.afterSegmentId)
    const retryToken = deleted || anchorRemoved || tool === 'regroup_shots' ? undefined : action.task?.id || action.attemptId || id
    const reviewStatus = action.reviewStatus || null
    const canReview = !action.submission && !action.splitStoryboard && !['bind_prop', 'stage3d', 'list_projects', 'create_project', 'add_shot_image', ...sceneTitleTools, ...timelineSubtitleTools, 'score_film', 'edit_film', 'edit_subtitles', 'set_project_aspect_ratio', 'regroup_shots', 'remove_shots', 'replace_storyboard', 'apply_shot_prompt', 'rewrite_shot_prompts', 'revise_scene', 'produce_film', 'inspect_shot_appearance'].includes(tool)
    /** @type {T.VisibleAction} */
    const details = {
      ...(action.ratioChange ? {aspectRatio:action.ratioChange.ratio} : {}),
      ...(action.adjustment ? {adjustment:action.adjustment,adjustmentOnly:action.adjustmentOnly,versionName:action.versionName,layerScope:action.layerScope} : {}),
      id, label, autoStarting: status === 'PROPOSED' && Date.now() - action.submittedAt < 15000, ...actionPreview(action, layout), scope: action.submission && layout?.title ? layout.title : layout ? shotScope(action, layout) : scope, text, status, error, episodeId, segmentId, tool,
      shotNumber: layout ? layout.labels.get(segmentId) : action.shotNumber,
      originalShotNumber: layout && layout.labels.get(segmentId) !== action.shotNumber ? action.shotNumber : undefined,
      canReview, reviewStatus, coverId: action.coverId, destination: action.destination,
      ...(coverReferenceAssets?.length ? { coverReferenceAssets } : {}),
      photoResearch: action.photoResearch, splitStoryboard: action.splitStoryboard || tool === 'storyboard',
      ...(sourceAsset ? { sourceAsset } : {}), ...(editReferenceAsset ? { editReferenceAsset } : {}),
      ...(sceneReferenceAsset ? { sceneReferenceAsset } : {}), ...action.result,
    }
    if ((deleted || anchorRemoved) && status === 'PROPOSED') return { ...details, status: 'CANCELLED' }
    const failed = /** @param {string} message */ (message) => ({
      ...details, status: 'FAILED', error: message === 'fetch failed' ? '连接 AI 服务失败。' : message,
      retryToken,
    })
    if (status === 'FAILED') {
      // Older cards stored the instruction to send a new message as their error.
      if (tool === 'shot_image' && action.append === true && retryToken && error === workspaceChanged) return failed('镜头提示词已更新，可直接重试')
      return failed(tool === 'video' && action.inputRevision ? '未能提交视频，请重试' : error)
    }
    if (!action.task && status === 'RUNNING' && action.submission && !executing.has(id)) {
      return { ...details, status: 'FAILED', error: '提交已中断', ...(tool !== 'quick_video' ? { retryToken } : {}) }
    }
    if (!action.task) {
      return {
        ...details,
        ...(status === 'DONE' && reviewStatus === 'REJECTED' && retryToken ? { retryToken } : {}),
      }
    }
    const task = store.get(action.task.id)
    if (!task) return { ...details, status: 'FAILED', error: '任务记录已移除' }
    if (tool === 'edit_film' || tool === 'score_film' || timelineSubtitleTools.includes(tool)) {
      details.reviewOnly = action.reviewOnly === true
      details.mediaInputs = task.media_inputs || task.result_json?.edit_report?.inputs
    }
    if (task.agent_review) {
      details.autoReview = task.agent_review.state || 'pending'
      details.canReview = false
      if (details.autoReview === 'held' || details.autoReview === 'replaced') {
        const { recheckToken, heldRepairToken } = require('../agent-video-review.cjs')
        const retry = recheckToken(store, task)
        const repair = heldRepairToken(store, task)
        const selected = store.get(segmentId)?.current_video_id === task.id
        const uncertain = task.continuity_review?.status === 'uncertain'
        return { ...details, ...assetResult(task, 'video'), status: 'DONE', error: null, takeVersion: task.version_no,
          autoReview: selected ? 'accepted' : 'held', reviewIncomplete: !selected && uncertain,
          phase: selected ? undefined : uncertain ? (task.continuity_review.timeout ? '审片超时' : '审片未完成')
            : task.continuity_review?.status === 'mismatch' ? '审片未通过' : '采用版或分镜已变更',
          retryDecision: retry ? 'recheck' : repair ? 'repair' : undefined, repairable: Boolean(repair), retryToken: retry || repair,
          repairLabel: retry ? '重新审片' : repair && (details.localVideo ? '重新制作' : '付费重拍') }
      }
      if (details.autoReview === 'accepted') details.takeVersion = task.version_no
      if (task.status === 'SUCCEEDED' && task.continuity_review?.status === 'pending') {
        return { ...details, status: 'RUNNING', phase: details.autoReview === 'repairing' ? '正在优化画面' : '正在审片' }
      }
    } else if (tool === 'video' && !action.candidateOnly && !reviewStatus
      && task.continuity_review?.status === 'mismatch' && store.get(segmentId)?.current_video_id === task.id) {
      details.repairable = true
      details.retryDecision = 'repair'
      details.repairLabel = details.localVideo ? '按现稿返修' : '付费重拍'
      details.retryToken = require('../agent-video-review.cjs').manualRepairToken(store.get(segmentId))
    }
    if (activeStates.has(task.status)) return {
      ...details, status: 'RUNNING', progress: task.progress,
      ...(action.task.kind === 'video' ? activeVideoProgress(task) : { phase: task.message }),
    }
    if (task.status === 'FAILED') {
      const stopped = task.retryable === false && !(tool === 'produce_film' && hasCutCandidate(task))
      const row = tool === 'produce_film' && stopped && task.production_shots?.find(/** @param {T.ProductionShot} r */ r => !r.accepted)
      if (row && row.attempts.at(-1)?.review?.verdict === 'retake') {
        return { ...details, status: 'FAILED', autoReview: 'held', phase: filmReviewStop(row), error: null,
          step: 'shots', segmentId: row.id, shotNumber: row.number }
      }
      return { ...failed(task.error_message), ...(stopped ? { retryToken: undefined } : {}) }
    }
    if (task.status === 'CANCELLED') return { ...details, status: 'CANCELLED' }
    const result = action.task.kind === 'video' ? task : task.result_json
    if (!['DONE', 'SUCCEEDED'].includes(task.status)) return { ...details, status: 'FAILED', error: '任务已结束' }
    if (tool === 'score_film') return { ...details, status:'DONE', soundtrack:result.summary }
    if (timelineSubtitleTools.includes(tool)) return { ...details, status: 'DONE',
      subtitleCount: result.subtitleCount, unmatchedCount: result.unmatchedCount }
    if (details.portraits?.some((item) => activeStates.has(item.status))) return { ...details, status: 'RUNNING', phase: '正在生成角色设定图' }
    const take = tool === 'post_shot' ? store.get(result?.video_id) : task
    return {
      ...details, status: 'DONE', ...assetResult(result, action.task.kind === 'video' || (tool === 'stage3d' && action.stagePlan.render === 'shot') || ['produce_film', 'edit_film', 'edit_subtitles', 'post_shot'].includes(tool) ? 'video' : 'image'),
      ...(tool === 'edit_film' && result.edit_report ? {
        targetDuration:result.duration_seconds,
        editReport:{ sourceNotes:result.edit_report.sourceNotes, metrics:result.edit_report.metrics, reviews:result.edit_report.reviews, credits:result.edit_report.credits }
      } : {}),
      ...(result?.inspection ? { inspection: result.inspection } : {}),
      ...(tool === 'post_shot' && take ? { postVersion: take.version_no, post: take.edit?.post } : {}),
      ...(take?.candidate_only && take.appearance_review ? { inspection: take.appearance_review } : {}),
      ...(task.continuity_review?.status === 'pending' ? { continuityReview: { status: 'pending' } } : {}),
      ...(task.payload_json?.deferred_frame_binding ? { deferredFrameBinding: true } : {}),
      ...(reviewStatus === 'REJECTED' && retryToken ? { retryToken } : {}),
    }
  }

  /** @param {T.ChatHistory} chat */
  function visibleChat(chat) {
    const layouts = new Map()
    /** @param {string} episodeId */
    function layoutFor(episodeId) {
      if (!episodeId) return null
      if (!layouts.has(episodeId)) {
        const episode = store.get(episodeId)
        const segments = store.list('segment', episodeId).sort((a, b) => a.segment_index - b.segment_index)
        layouts.set(episodeId, { segments, labels: shotNumbers(segments), title: store.get(episode?.project_id)?.title })
      }
      return layouts.get(episodeId)
    }
    const { text, throughMessageId, messageCount } = summaryContext(chat)
    /** @type {T.Message[]} */
    const messages = chat.messages.map((message) => {
      if (!message.actions?.length) return message
      const actions = message.actions.map((action) => visibleAction(action, layoutFor(action.episodeId)))
      const currentTargets = message.actions.map((action, index) => ({ ...action, shotNumber: actions[index].shotNumber }))
      const skipConfirmation = message.confirmationMode === 'all' || !actions.some(action => action.status === 'PROPOSED')
      const reply = currentTargets.every((action) => action.shotNumber)
        && (sceneImageReply(currentTargets, skipConfirmation) || shotImageReply(currentTargets, skipConfirmation))
      return { ...message, actions, text: reply || message.text }
    })
    const storedUsage = chat.contextUsage
    let contextUsage
    if (storedUsage && storedUsage.messageCount === chat.messages.length && Number.isFinite(storedUsage.usedTokens)) {
      const maxTokens = storedUsage.maxTokens || defaultContextWindow
      const usedTokens = Math.max(0, storedUsage.usedTokens)
      const { inputTokens, historyCount, imageCount } = storedUsage
      contextUsage = { usedTokens, maxTokens, prefixTokens:storedUsage.prefixTokens, toolQueries:storedUsage.toolQueries, cache: storedUsage.cache, planner: storedUsage.planner, source: storedUsage.source || 'estimated', inputTokens, historyCount, imageCount }
    } else {
      const activeMessages = chat.messages.slice(Math.max(messageCount, chat.messages.length - recentMessageCount))
      const recentUserIds = new Set(activeMessages.filter((item) => item.role === 'user').slice(-3).map((item) => item.id))
      const historyTokens = activeMessages.length ? estimateTokens(activeMessages.map((message) => ({
        role: message.role, text: limit(message.text, recentUserIds.has(message.id) ? 24000 : 1600), workspace: message.workspace,
        image: message.attachment?.name,
        actions: message.actions?.map(/** @param {import('../../shared/types/domain.d.ts').CreativeAction} action */ (action) => ({ name: action.label, status: action.status, scope: action.scope })),
      }))) : 0
      const summaryTokens = text ? estimateTokens(text) : 0
      const usedTokens = (activeMessages.length || summaryTokens)
        ? (storedUsage?.prefixTokens || prefixEstimates().home) + summaryTokens + historyTokens : 0
      contextUsage = { usedTokens, maxTokens: storedUsage?.maxTokens || defaultContextWindow, source: 'estimated' }
    }
    return {
      ...chat, ...chatSummary(chat), contextSummary: messageCount ? { text, throughMessageId, messageCount } : null,
      compactableMessages: Math.max(0, chat.messages.length - recentMessageCount - messageCount),
      contextUsage,
      messages,
    }
  }

  /** @param {T.Message[]} messages */
  function historyFor(messages) {
    const recentUserIds = new Set(messages.filter((item) => item.role === 'user').slice(-3).map((item) => item.id))
    return visibleChat({ messages }).messages.map((message) => {
      const withdrawn = message.role === 'assistant' && message.actions?.length
        && message.actions.every((action) => action.status === 'CANCELLED' || action.reviewStatus === 'REJECTED')
      const msgAttachments = Array.isArray(message.attachments) && message.attachments.length
        ? message.attachments : (message.attachment ? [message.attachment] : [])
      return {
        role: message.role, scenePlan: message.scenePlan, choices: message.choices, text: withdrawn ? '该提议已撤销，未成为用户要求或当前工作区内容。' : limit(message.text, recentUserIds.has(message.id) ? 24000 : 1600), workspace: message.workspace,
        ...(msgAttachments.length === 1 ? { imageId: msgAttachments[0].id, image: '用户附图' } : {}),
        ...(msgAttachments.length > 1 ? { attachmentImageIds: msgAttachments.map((item) => item.id), image: `用户附图 ${msgAttachments.length} 张` } : {}),
        ...(message.images?.length ? { images: message.images.map((image) => image.label).filter(Boolean) } : {}),
        actions: message.actions?.map(/** @param {import('../../shared/types/domain.d.ts').CreativeAction} action */ (action) => ({
          actionId: action.id, name: action.label, shot: action.shotNumber,
          formerShot: action.originalShotNumber, status: action.status, scope: action.scope,
          ...(action.tool === 'regroup_shots' && action.status === 'DONE' ? { renumbered: action.sceneChanges.map(({ from, to }) => [from, to]) } : {}),
          ...(action.reviewStatus ? { review: action.reviewStatus } : {}),
          sourceVersion: action.sourceVersion, postVersion: action.postVersion, post: action.post, lightCut: action.lightCut,
          ...(action.inspection?.picture ? { photography: action.inspection.picture } : {}),
          text: action.status === 'CANCELLED' || action.reviewStatus === 'REJECTED' ? undefined : limit(action.text, 700),
          baseImageId: action.sourceAsset?.id, editReferenceImageId: action.editReferenceAsset?.id, sceneReferenceImageId: action.sceneReferenceAsset?.id,
          resultImageId: action.asset?.mediaType === 'image' ? action.asset.id : undefined,
        })),
      }
    })
  }

  return {
    summaryContext,
    assetResult,
    shotReferenceLabel,
    shotImageReply,
    sceneImageReply,
    shotScope,
    actionPreview,
    visibleAction,
    visibleChat,
    historyFor,
  }
}

module.exports = { createPresentation }
