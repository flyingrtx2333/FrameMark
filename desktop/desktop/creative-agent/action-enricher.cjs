// @ts-check
const { planEpisodeCover } = require('../agent-episode-cover.cjs')
const { planShotImage } = require('../agent-shot-image.cjs')
const { researchPhoto } = require('../agent-photo-research.cjs')
const { normalizeVideoModelName } = require('../vgenv-model.mjs')
const { normalizeShotImageMention } = require('../shot-image-mention.mjs')
const { precedingShotPrompt, shotVideoInputs } = require('./tools.cjs')

/** @param {import('../services/types').ActionEnricherDeps} deps */
function createActionEnricher({
  store,
  ai,
  failure,
  savePhotoReference,
  directShotPrompt,
  directInsertedShots,
  sampleImageVideo,
  fetchPublic,
}) {
  /** @param {import('../services/types').EnrichmentInput} input */
  async function enrichActions({
    actions,
    reply,
    context,
    data,
    text,
    history,
    attachments,
    visualImages,
    options,
    autoConfirm,
  }) {
    let nextReply = reply
    for (const action of actions) {
      if (action.tool === 'shot_image' && action.referencePurpose !== 'edit') {
        action.photoResearch = await researchPhoto(action, ai, fetchPublic, savePhotoReference)
        const photo = action.photoResearch?.image
        const plan = await planShotImage({
          ai, context, action, request: text, history,
          supplied: [...attachments, ...(photo ? [photo] : [])], sampleVideo: sampleImageVideo,
        }).catch(error => { throw failure(error.message, 502) })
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
        if (!action.verbatim) {
          action.drafts = await directInsertedShots({
            episode: context.episode, anchorId: action.beforeSegmentId ?? action.afterSegmentId, before: Boolean(action.beforeSegmentId),
            drafts: /** @type {import('../../shared/types/domain.d.ts').ShotDraft[]} */ (action.drafts), instruction: text, supplied: attachments.map((image, i) => ({ url: image.url, label: `本轮附图 ${i + 1}` })),
          })
        }
        action.text = action.drafts.map((draft, i) => `新镜头 ${i + 1} · ${draft.duration} 秒\n${draft.text}`).join('\n\n')
        delete action.verbatim
      }
      const directVideo = action.tool === 'video' && Boolean(action.segmentId)
      if (directVideo || action.refineDirection || (action.tool === 'apply_shot_prompt' && data.context?.reviewShot === true && action.segmentId === context.shot?.id)) {
        const shot = context.episode.segments.find(item => item.id === action.segmentId)
        const edit = precedingShotPrompt(actions, action)
        const shotSettings = action.segmentId === context.shot?.id ? data.context?.shotSettings : undefined
        if (directVideo) {
          const saved = shot.video_settings_json || {}
          const project = context.episode.project
          const projectModel = normalizeVideoModelName(project.default_video_model_name)
          action.modelName = normalizeVideoModelName(action.modelName || shotSettings?.targetModel || saved.model_name || saved.modelName ||
            [shot.video?.model_name, projectModel].find(name => options.models.some(m => m.model_name === name)) || options.default_model)
          const model = options.models.find(m => m.model_name === action.modelName)
          if (!model) throw failure('请选择已配置的视频模型', 422)
          action.resolution ||= [shotSettings?.resolution, saved.resolution, shot.video?.resolution,
            action.modelName === projectModel && project.default_video_resolution, options.default_resolution].find(r => model.resolutions.includes(r)) || model.resolutions[0]
          action.duration ||= edit?.duration || shot.duration_seconds || shotSettings?.durationSeconds || model.duration_seconds[0]
          if (!model.resolutions.includes(action.resolution) || !model.duration_seconds.includes(action.duration)) throw failure('所选模型不支持当前清晰度或时长', 422)
          if (action.matchTail && (!model.supports_first_last_frame || model.provider_key === 'autodl')) throw failure('所选模型不支持仅用上一镜末帧续拍', 422)
          action.videoInputs = shotVideoInputs(shot, shotSettings, action.continuityShotId === false, model.provider_key)
          action.ratio ||= project.aspect_ratio
        }
        const matchEnvironment = directVideo && action.matchEnvironment && !action.matchTail
        if (matchEnvironment && (!action.continuityShotId || action.videoInputs.firstFrameUrl)) {
          throw failure('请指定环境来源镜头，并使用画面参考模式', 422)
        }
        const plan = await directShotPrompt({
          matchEnvironment,
          episode: context.episode, shot, script: data.context?.scriptDraft,
          source: edit?.text || action.sourcePrompt || shot.video_prompt || shot.description, proposal: action.text, instruction: text,
          chooseLooks: directVideo,
          preserveDialogue: directVideo || (data.context?.reviewShot === true && action.segmentId === context.shot?.id),
          target: { ...shotSettings, ...(directVideo ? { resolution: action.resolution } : {}), durationSeconds: action.duration },
          continuityShotId: action.continuityShotId, matchTail: action.matchTail,
          requireTake: directVideo && Boolean(action.continuityShotId || action.matchTail),
          supplied: attachments.map((image, index) => ({ url: image.url, label: `本轮附图 ${index + 1}` })),
        })
        action.text = normalizeShotImageMention(plan.videoPrompt, action.shotNumber)
        if (directVideo && plan.lookChoices?.length) action.videoInputs.lookChoices = plan.lookChoices
        if (plan.continuity) {
          action.continuity = directVideo && action.videoInputs.firstFrameUrl && !action.matchTail
            ? { ...plan.continuity, mode: 'cut' } : plan.continuity
        }
        action.framing = plan.framing
        if (plan.framing) action.framingBefore = shot.framing || ''
        if (actions.length === 1) {
          nextReply = directVideo ? `将${matchEnvironment ? '沿用镜头 ' + action.continuity.number + ' 的环境，' : action.continuity ? '接着镜头 ' + action.continuity.number + '，' : ''}${action.candidateOnly ? '试拍' : '生成'}镜头 ${action.shotNumber} 的视频${action.candidateOnly ? '，保留当前版本' : ''}。`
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
        const plan = await planEpisodeCover({
          ai, context, action, request: text, history, supplied,
          maxReferences: store.get('desktop-settings')?.imageBackend === 'comfyui' ? 1 : 4,
        }).catch(error => { throw failure(error.message, 502) })
        action.text = plan.prompt
        action.coverReferences = plan.references
        action.attachmentId = plan.references[0]?.id || null
        action.referenceLabel = plan.references[0]?.label
        if (actions.length === 1) nextReply = plan.reply || '将制作本集封面。'
      }
      if (action.tool !== 'shot_image' || action.referencePurpose === 'edit') action.photoResearch = await researchPhoto(action, ai, fetchPublic)
      delete action.referenceQueries
    }
    return nextReply
  }

  return { enrichActions }
}

module.exports = { createActionEnricher }
