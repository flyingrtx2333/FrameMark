// @ts-check
/** @import * as T from '../services/types' */
const { randomUUID } = require('node:crypto')
const { filmContinuation, filmReply } = require('../agent-film-production.cjs')
const { fieldRepair, mergeRatioPlan, orderDraftPlans, sameDraftScope, removalReply } = require('./shot-changes.cjs')
const { projectResearch } = require('../agent-project-research.cjs')
const { plannerImages, readMaterials, includeRequested } = require('./planner-images.cjs')
const { requireText } = require('../domain.cjs')
const {
  recentMessageCount,
  sceneTitleTools,
  timelineSubtitleTools,
  scriptLimit,
  limit,
  estimateTokens,
  contextWindowFor,
} = require('./tools.cjs')
const { cacheUsage, plannerUsage } = require('./cache-usage.cjs')
const { buildTurnPromptParts } = require('./prompt.cjs')
const { createActionEnricher } = require('./action-enricher.cjs')
const { isReferenceImage } = require('./source-resolver.cjs')

/** @param {T.TurnPlannerDeps} deps */
function createTurnPlanner({
  kind,
  directory,
  ffmpeg,
  store,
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
}) {
  const { enrichActions } = createActionEnricher({
    store,
    ai,
    failure,
    savePhotoReference,
    directShotPrompt,
    directInsertedShots,
    sampleImageVideo,
    fetchPublic,
  })

  /** @param {string} chatId @param {T.Input & T.EnrichmentInput['data']} data */
  async function turn(chatId, data) {
    /** @type {T.Chat} */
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

  /** @param {T.Chat} chat @param {T.Input & T.EnrichmentInput['data']} data @param {string} requestId */
  async function planTurn(chat, data, requestId) {
    const text = requireText(data.text, '消息', scriptLimit)
    const autoConfirm = data.confirmationMode === 'all'
    const episodeId = data.context?.episodeId || chat.messages.toReversed().flatMap(message => [
      message.workspace?.episodeId, ...(message.actions || []).map(action => action.result?.episodeId || action.episodeId),
    ]).find(id => id && store.get(id)?.project_id) || chat.episode_id
    const context = projectContext({ ...data.context, episodeId })
    if (context.episode) {
      context.unsavedScript = typeof data.context?.scriptDraft === 'string' && data.context.scriptDraft !== (context.episode.script || '')
      const film = store.get('workbench-' + context.episode.id, 'workbench')?.data?.film
      if (film?.clips?.length) {
        context.summary.timeline = {clips:film.clips.length, audio:film.audio?.length || 0,
          imported:film.clips.filter(/** @param {T.Input} clip */ clip=>clip.mediaId).length}
      }
      context.summary.timelineDialogueCount = require('../film-subtitle-alignment.cjs').dialogueRows(film).length
      if (film?.subtitles?.length) {
        const { sceneTitleIndex } = require('../film-timeline-captions.cjs')
        try {
          context.sceneTitles = await sceneTitleIndex({ episode:context.episode, store, directory, ffmpeg }, film)
          const titles = [...context.sceneTitles].map(([id, rows]) => ({
            shot:context.labels.get(id), texts:[...new Set(rows.map(row => row.text))],
          }))
          const focus = context.labels.get(context.shot?.id)
          context.summary.sceneTitles = titles.sort((a,b) => Number(b.shot === focus) - Number(a.shot === focus)).slice(0, 30)
        } catch (error) {
          context.summary.titleError = error.message
        }
      }
      context.subtitleTrack = await readFilmSubtitles(context.episode.id)
      const track = context.subtitleTrack
      context.research = projectResearch({ store, episode:context.episode, chat, scriptDraft:data.context?.scriptDraft,
        readable:readableImage, currentShot:context.summary.currentShot, cues:track?.cues, stage:context.summary.stage3d })
      context.summary.filmSubtitles = track && {
        durationSeconds: track.durationSeconds, count: track.cues.length, error: track.error,
        cues: track.cues,
      }
    }
    const scopedMessages = context.research?.currentMessages || chat.messages
    /** @type {T.Message[]} */
    const recent = scopedMessages.slice(-12)
    const priorActions = recent.flatMap(message => message.actions || [])
    if (context.episode) context.summary.filmContinuation = filmContinuation(context.episode, context.labels, priorActions)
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
    const conversation = conversationImages(scopedMessages, attachments).filter(image =>
      isReferenceImage(store.mediaForUrl(image.url)) && readableImage(image))
    const previousImageId = recent.flatMap(message => [
      ...(Array.isArray(message.attachments) ? message.attachments.map(item => item.id) : []),
      message.attachment?.id,
      ...(message.images || []).map(image => image.id),
      ...(message.actions || []).filter(action => action.status !== 'CANCELLED').map(action => visibleAction(action))
        .map(action => action.asset?.mediaType === 'image' && action.reviewStatus !== 'REJECTED' ? action.asset.id : null),
    ]).findLast(id => id && isReferenceImage(store.get(id, 'media')))
    const { pool, initial, current, deferred } = plannerImages(context, conversation, attachments, previousImageId)
    let visualImages = initial
    const memory = summaryContext(chat)
    const scopedIds = new Set(scopedMessages.map(message => message.id))
    if (chat.messages.slice(0, memory.messageCount).some(message => !scopedIds.has(message.id))) {
      memory.text = ''
      memory.messageCount = 0
    }
    const history = historyFor(scopedMessages.slice(Math.max(memory.messageCount, scopedMessages.length - recentMessageCount)))
    const options = context.episode?.segments.length ? videoModels() : null
    const durations = options?.models.find(model => model.model_name === options.default_model)?.duration_seconds
      || Array.from({ length: 12 }, (_, i) => i + 4)
    const actionLimit = Math.max(3, context.selectedCharacters.length)
    const { prompt, staticPrefix, dynamicSuffix, toolDetails, selectedTake } = buildTurnPromptParts({
      context, options, durations, actionLimit, autoConfirm, memory, history, attachments, rawAttachmentIds, visualImages, deferred, text,
    })

    /** @param {T.AgentPlan} parsed */
    async function prepareReply(parsed) {
      let plans = Array.isArray(parsed?.actions) ? parsed.actions : []
      if (plans.length > 1 && plans.some(plan => plan.tool === 'remove_shots')) throw failure('移除和调整分镜需要合并为一份预览', 422)
      const titles = plans.filter(plan => sceneTitleTools.includes(plan.tool))
      const score = plans.find(plan => plan.tool === 'score_film')
      const subtitle = plans.find(plan => timelineSubtitleTools.includes(plan.tool))
      const timelineAction = score && subtitle
        ? { ...score, captions:subtitle.tool === 'align_subtitles' ? 'align' : 'add' }
        : score || subtitle
      const edit = plans.find(plan => plan.tool === 'edit_film')
      if (edit) plans = [edit]
      else if (titles.length) plans = titles
      else if (timelineAction) plans = [timelineAction]
      const lastPlan = scopedMessages.at(-1)?.scenePlan
      const scenePlan = lastPlan?.episodeId === context.episode?.id ? lastPlan : null
      plans = orderDraftPlans(plans, titles.length || timelineAction ? null : scenePlan, failure)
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
      const propNames = new Set(plans.filter(plan => ['create_prop','bind_prop'].includes(plan.tool)).map(plan => limit(plan.name, 100)).filter(Boolean))
      plans = plans.filter(plan => !['character','create_character'].includes(plan.tool) || !propNames.has(limit(plan.name, 100)))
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
      const images = resolveMessageImages(parsed?.images, context, attachments, previousImageId, pool)
      const lookup = plans.find(plan => plan.tool === 'list_subtitles')
      const listing = lookup && listSubtitles(lookup, context)
      /** @type {import('../../shared/types/domain.d.ts').CreativeAction[]} */
      const actions = []
      for (const plan of plans) {
        if (plan.tool === 'list_subtitles') continue
        const action = await actionFor(plan, context, attachments, previousImageId, durations, pool, text)
        if (action) actions.push(action)
      }
      if (context.selectedCharacters.length && actions.length) {
        const targetKey = /** @param {{castId?: string, lookId?: string}} item */ item => `${item.castId}:${item.lookId || ''}`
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
        ? { episodeId: context.episode.id, scene: goal.scene, shotCount: goal.shotCount, targetSeconds: goal.targetSeconds, syncScript: goal.syncScript === true } : undefined
      return { rejectedRebuild, actions, images, reply, choices, pendingScene }
    }

    const notes = [], usage = []
    /** @type {Partial<Awaited<ReturnType<typeof prepareReply>>>} */
    let prepared
    let answer, apiUsage, modelName
    let lookups = 0, toolQueries = 0, repairing = false
    /** @type {T.AgentPlan} */
    let productionRepair
    /** @type {T.AgentPlan} */
    let draftRepair
    /** @type {T.AgentPlan} */
    let castPlan
    /** @type {ReturnType<typeof fieldRepair>} */
    let patch
    let sceneRepair = false, replyRepair = '', reviewedCover = false
    let sceneRatio
    let candidates = []
    while (!prepared) {
      const request = [dynamicSuffix, ...notes].join('\n')
      // staticPrefix stays byte-identical across turns; sending it as a system
      // message lets the provider reuse its prompt cache for every planner call.
      const planOptions = { stage: '创作助手对话规划', system: staticPrefix }
      const raw = await (visualImages.length
        ? ai.visionWithUsage(request, visualImages, true, { maxDimension: 960 }, planOptions)
        : ai.textWithUsage(request, true, planOptions)).catch(error => { throw failure(error.message, 502) })
      answer = typeof raw === 'string' ? raw : raw.content
      apiUsage = raw?.usage
      usage.push(apiUsage)
      modelName = raw?.model
      /** @type {T.AgentPlan} */
      let parsed
      try { parsed = JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) }
      catch { throw failure('AI 未返回有效的创作结果，请重试', 502) }
      const lookup = parsed?.lookup
      const toolsRequested = Array.isArray(lookup?.tools)
      if (toolsRequested) {
        if (toolQueries >= 2) throw failure('本轮工具说明查询次数已用完',422)
        const details = toolDetails(lookup.tools)
        toolQueries++
        notes.push(details || '工具说明已给出或当前不可用，按可用工具完成原请求。')
      }
      if (context.research && lookup && lookups < 3 && (!toolsRequested || lookup.ids || lookup.kinds || lookup.terms)) {
        const {result, matches, read} = readMaterials(context.research, lookup, pool)
        if (matches.length) candidates = matches
        if (read && matches.length) visualImages = includeRequested(current, matches, visualImages)
        notes.push('项目查询结果：' + JSON.stringify(result))
        if (++lookups === 3) notes.push('请根据已读取的资料给出最终答复和操作。')
        continue
      }
      if (toolsRequested) continue
      try {
        if (patch) {
          const corrected = patch.apply(parsed)
          if (!corrected || parsed.actions?.length) throw storyboardDraftError('未能修正指定字段，已保留原分镜')
          parsed = {actions:[corrected]}
        }
        if (Array.isArray(parsed?.actions)) {
          parsed.actions = mergeRatioPlan(parsed.actions.filter(Boolean), failure, draftRepair?.projectRatio || sceneRatio)
        }
        if (draftRepair) {
          const revision = Array.isArray(parsed?.actions) && parsed.actions.find(plan => plan?.tool === draftRepair.tool)
          if (!sameDraftScope(revision, draftRepair)) throw storyboardDraftError('改稿范围、画幅或时长发生变化，已保留原分镜')
          parsed.actions = [revision]
        }
        if (castPlan && parsed.actions?.length === 1 && ['revise_scene','rewrite_shot_prompts'].includes(parsed.actions[0].tool)) {
          parsed.actions.push(castPlan)
        }
        if (productionRepair) {
          const revision = Array.isArray(parsed?.actions) && parsed.actions.find(plan => plan?.tool === 'produce_film')
          const range = ['scope', 'scene', 'firstShot', 'lastShot', 'reviewFrom', 'rework']
          if (!revision || range.some(key => revision[key] !== productionRepair[key])) {
            throw failure('制作范围在参数重试时发生变化', 422)
          }
          parsed.actions = [revision]
        }
        if (selectedTake && !parsed?.actions?.length && !parsed?.images?.length && parsed?.reply &&
            (!parsed.replyType || (parsed.replyType === 'answer' && parsed.final !== true))) {
          if (replyRepair) throw failure('助手没有提交审片操作或给出完整答复，请重试', 422)
          replyRepair = 'shot'
          notes.push('上轮没有执行任何操作。重新核对用户原话。要看实拍请直接返回 {"actions":[{"tool":"inspect_shot_appearance"}]}。无需审片则给出完整答复并标 final:true，或按需提问。')
          continue
        }
        if (!replyRepair && !parsed?.actions?.length && parsed?.reply && (!['answer', 'confirm', 'choose'].includes(parsed.replyType)
          || parsed.replyType === 'choose' && (!Array.isArray(parsed.choices) || parsed.choices.length < 2))) {
          replyRepair = 'interaction'
          notes.push('上一答复缺少互动类型。保留答复内容，补全 replyType（answer、confirm 或 choose）。choose 需填 choices。仅返回完整答复，不添加新操作。', JSON.stringify(parsed))
          continue
        }
        if (replyRepair && parsed?.actions?.length && !(replyRepair === 'shot' && parsed.actions.length === 1 &&
          parsed.actions[0]?.tool === 'inspect_shot_appearance')) throw failure('互动答复不能追加操作，请重试', 422)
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
          const cast = parsed.actions.filter(plan => plan.tool === 'cast')
          if (cast.length === 1) castPlan = cast[0]
          sceneRatio = parsed.actions.find(plan => ['revise_scene','rewrite_shot_prompts'].includes(plan.tool))?.projectRatio
          notes.push(error.message, '上次操作：' + parsed.actions.map(plan => plan.tool).join('、'),
            '重新提交完整计划。角色设定合入一个 cast，分镜只发一份改稿。同步剧本用 revise_scene，填 script。跨场改提示词用一次 rewrite_shot_prompts，省略 script。兼改画幅填同一操作的 projectRatio。')
          continue
        }
        if (error.storyboardDraft && !draftRepair) {
          const plans = Array.isArray(parsed?.actions) ? parsed.actions : []
          draftRepair = plans.find(plan => plan?.tool === 'revise_scene')
            || plans.find(plan => plan?.tool === 'rewrite_shot_prompts')
            || plans.find(plan => plan?.tool === 'replace_storyboard')
          if (draftRepair) {
            castPlan = plans.find(plan => plan.tool === 'cast')
            const { tool, firstShot, lastShot, scene, shotCount, targetSeconds, script, projectRatio } = draftRepair
            const range = JSON.stringify({tool,firstShot,lastShot,scene,shotCount,targetSeconds,projectRatio,syncScript:Boolean(script)})
            patch = fieldRepair(draftRepair, error)
            notes.push(`预览校验：${error.message}。保持范围 ${range}。` + (patch?.instruction || '返回完整修正草案，每镜提示词 1 至 4000 字。'))
            continue
          }
        }
        if (error.imageReference && !repairing) {
          repairing = true
          const available = context.research?.search({ kinds: ['scene', 'result', 'frame', 'upload'] }).items.filter(item => item.imageId) || []
          if (!candidates.length) candidates = [...visualImages, ...available.map(item => context.research.images.get(item.imageId))]
          notes.push('图片引用校验失败，本轮没有执行操作：' + error.message,
            '原计划：' + JSON.stringify({ actions: parsed.actions, images: parsed.images }),
            '有效图片：' + JSON.stringify([...visualImages.map(({ id, label }) => ({ imageId: id, title: label })), ...available]),
            '请从有效图片中选取符合原要求的实际 imageId，修正一次。可用 lookup 查找其他候选；新分镜按需使用参考。确实无法确定必需底图时，用 images 展示相关候选并只问具体差异。')
          continue
        }
        const images = error.imageReference ? [...new Map(candidates.map(item => [item.id, item])).values()].slice(0, 4) : []
        prepared = {
          actions: [], images, choices: error.titleChoices, reply: images.length ? '这次要沿用哪张参考图？'
            : error.storyboardDraft ? `预览未生成，分镜未修改。${error.message}。` : error.message,
        }
      }
      if (parsed?.lookup && !prepared.reply && !prepared.actions.length) {
        prepared.reply = '目前的项目资料还不足以确定目标。你指的是哪一个场景或镜头？'
      }
    }

    const { rejectedRebuild, images } = prepared
    let { reply, actions } = prepared
    if (actions.length === 1 && actions[0].tool === 'inspect_shot_appearance') {
      reply = autoConfirm ? '' : '请确认审看镜头 ' + actions[0].shotNumber + ' · V' + actions[0].sourceVersion + '。'
    }
    if (!actions.length && rejectedRebuild) reply = '本集已有分镜。要在哪一镜前或后新增？'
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
    if (actions[0]?.tool === 'remove_shots') reply = removalReply(actions[0])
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
    if (actions[0]?.ratioChange) reply = '项目画幅改为 ' + actions[0].ratioChange.ratio + '。' + reply
    if (actions[0]?.drafts && actions[1]?.tool === 'cast') reply += '随后整理角色设定。'
    reply = await enrichActions({
      actions, reply, context, data, text, history, attachments, visualImages:pool, options, autoConfirm,
    })
    reply = sceneImageReply(actions, autoConfirm) || shotImageReply(actions, autoConfirm) || reply
    if (actions.length && actions.every(action => action.tool === 'list_projects')) reply = ''
    if (actions[0]?.tool === 'produce_film' && actions[0].production.scope !== 'range') reply = filmReply(actions[0].productionShots, actions[0].production.scope)
    const scoring = actions.length === 1 && actions[0].tool === 'score_film'
    if (scoring) reply = '按当前剪辑的画面和原声' + actions[0].label + '。'
    const transcribing = actions.length === 1 && timelineSubtitleTools.includes(actions[0].tool)
    const titling = actions.length > 0 && actions.every(action => sceneTitleTools.includes(action.tool))
    if (titling) reply = actions.map(action => {
      const content = action.tool === 'edit_scene_title' ? `${action.original} → ${action.text}`
        : action.tool === 'delete_scene_title' ? `删除「${action.original}」` : action.text
      return `镜头 ${action.shotNumber} · ${content}`
    }).join('\n')
    if (transcribing) reply = actions[0].tool === 'align_subtitles' ? '按当前剪辑的原声逐条对齐已有字幕。' : '按当前剪辑的原声添加字幕。'
    if (!reply && actions.some(action => action.status === 'PROPOSED')) reply = autoConfirm ? '正在提交本轮操作。' : '请确认这次操作。'
    if (!reply && !actions.length) throw failure('AI 未返回可用的回复，请重试', 502)
    const latest = domain.require(chat.id, kind)
    const messages = [
      ...latest.messages,
      {
        id: requestId, role: 'user', text, sentAt: new Date().toISOString(),
        attachment: attachment && { id: attachment.id, url: attachment.url, name: '参考图' },
        ...(attachments.length ? { attachments: attachments.map((item, idx) => ({ id: item.id, url: item.url, name: attachments.length > 1 ? `参考图 ${idx + 1}` : '参考图' })) } : {}),
        workspace: context.summary ? {
          episodeId: context.episode.id, segmentId: context.shot?.id,
          project: context.summary.project, episode: context.summary.episode, shot: context.summary.currentShot?.number,
        } : undefined,
      },
      {
        id: randomUUID(), role: 'assistant', text: reply,
        ...(prepared.choices?.length ? { choices: prepared.choices, scenePlan: prepared.pendingScene } : {}),
        ...(images.length ? { images } : {}), actions, ...(autoConfirm || scoring || transcribing || titling ? { confirmationMode: 'all' } : {}),
      },
    ]
    const promptTokens = Number(apiUsage?.prompt_tokens ?? apiUsage?.input_tokens)
    const completionTokens = Number(apiUsage?.completion_tokens ?? apiUsage?.output_tokens)
    const totalTokens = Number(apiUsage?.total_tokens)
    const hasApiUsage = Number.isFinite(totalTokens) && totalTokens > 0 || (Number.isFinite(promptTokens) && promptTokens > 0)
    const usedTokens = Number.isFinite(totalTokens) && totalTokens > 0 ? totalTokens
      : Number.isFinite(promptTokens) && promptTokens > 0
        ? promptTokens + (Number.isFinite(completionTokens) && completionTokens > 0 ? completionTokens : estimateTokens(answer))
        : estimateTokens([prompt, ...notes].join('\n')) + estimateTokens(answer)
    return store.put(kind, {
      ...latest, title: latest.messages.length ? latest.title : text.slice(0, 24), messages,
      project_id: chatProject(latest).projectId || context.episode?.project_id || null,
      episode_id: chatProject(latest).episodeId || context.episode?.id || null,
      contextUsage: {
        usedTokens, prefixTokens:estimateTokens(staticPrefix), toolQueries, maxTokens: contextWindowFor(modelName), messageCount: messages.length,
        source: hasApiUsage ? 'api' : 'estimated',
        inputTokens: promptTokens > 0 && Number.isFinite(promptTokens) ? promptTokens : undefined,
        cache: cacheUsage(usage), planner: plannerUsage(usage),
        historyCount: history.length, imageCount: visualImages.length,
      },
    })
  }

  return { turn }
}

module.exports = { createTurnPlanner }
