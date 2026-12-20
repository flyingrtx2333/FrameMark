// @ts-check
/** @import * as T from './types' */
const fs = require('node:fs')
const { activeKeys } = require('../provider-keys.cjs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { snake, requireText, characterReferenceUrl } = require('../domain.cjs')
const { appendProductionRules } = require('../production-rules.cjs')
const { localConfig, modelName: h3ModelName } = require('../local-h3.cjs')
const { cloudProviderForModel } = require('../cloud-h3.cjs')
const { vgenvModelName } = require('../vgenv-model.mjs')
const { appendVideoStyle } = require('../video-style.mjs')
const { DEFAULT_MINIMAX_BASE_URL } = require('../minimax-context-ir.cjs')
const { validateH3Prompt, removeRetentionAnalysis, h3RewriteRequest, h3ActionGuidance, h3RewriteResult } = require('../h3-prompt.cjs')
const { checkShotMentions, reviewShotInput } = require('../agent-shot-preflight.cjs')
const { propImages, shotProps } = require('../shot-props.cjs')
const { withShotLooks } = require('../agent-shot-looks.cjs')
const { shotPromptDialogue, readStoredShotDialogue, applyShotAliases, characterNameIndex } = require('../shot-prompt.cjs')
const { formatShotImageMention } = require('../shot-image-mention.mjs')
const { recordAiUsage } = require('../ai-usage.cjs')

/** @param {T.VideoOrchestratorDeps} deps */
function createVideoOrchestrator({
  store,
  domain,
  directory,
  ffmpeg,
  vault,
  settings,
  sameProvider,
  ai,
  minimaxContextIr,
  rulesFor,
  saveMedia,
  job,
  h3Asset,
  videoPending,
  nextVideoVersion,
  completeGeneratedVideo,
  localVideoConfig,
  localVideoInput,
  generateLocalVideo,
  cloudVideoInput,
  generateCloudVideo,
  shotImageReferences,
  shotReferenceImage,
  projectVisualStyle,
  videoStyle,
  castDirection,
  appendProjectStyle,
  withProjectWritingInstruction,
  writeDirection,
  takeFrames,
  filmPortraits,
  failure,
}) {
  /** @param {T.Shot} segment @param {T.VideoInput} data */
  async function prepareVideoPrompt(segment, data, optimize = false, saveOptimization = true) {
    const config = localConfig(settings())
    const provider = cloudProviderForModel(data.modelName)
    if (!provider && data.modelName !== h3ModelName) throw failure('请选择 MiniMax H3 视频模型', 422)
    const draft = data.prompt ?? segment.video_prompt
    const source = requireText(domain.cleanShotPrompt(draft), '视频提示词')
    const request = { ...data, sourcePrompt: source }
    const cloud = provider && cloudVideoInput(segment, request, source, provider.model)
    const { durationSeconds, aspectRatio, references, signature, frameLabel, extraLabels } = cloud
      ? { frameLabel: undefined, extraLabels: undefined, ...cloud, durationSeconds: cloud.plan.duration, aspectRatio: cloud.plan.ratio }
      : localVideoInput(segment, request, localVideoConfig(config))
    const rewriteReferences = cloud?.plan.first
      ? references.map((reference, index) => ({ ...reference, label: `<Picture ${index + 1}>`, role: index === 0 ? 'first_frame' : 'last_frame' }))
      : references
    const resolvedSource = cloud?.plan.prompt ?? formatShotImageMention(source, frameLabel, extraLabels)
    const result = { references, signature }
    const keys = await vault.load()
    const useMinimaxIr = Boolean(config.useMinimaxIr && keys.minimaxApiKey)
    if (optimize && !useMinimaxIr) {
      if (!config.baseUrl || !config.textModel) throw failure('请在「AI 接口」配置 MiniMax API Key 或文本模型', 422)
      const needsKey = ['https://api.openai.com', 'https://api.deepseek.com'].some((url) => sameProvider(config.baseUrl, url))
      if (needsKey && !activeKeys(keys, config).apiKey) throw failure('请在「AI 接口」保存 API Key', 422)
    }
    const project = domain.project(segment.project_id)
    const storedDialogue = readStoredShotDialogue(segment.dialogue)
    const dialogue = source === segment.video_prompt?.trim() && storedDialogue.length && storedDialogue.every((item) => source.includes(item.line))
      ? storedDialogue : shotPromptDialogue(source, project.cast, storedDialogue.map((item) => item.speaker))
    const silent = !dialogue.length
    const style = data.styleVersionId ? videoStyle(segment.project_id, data.styleVersionId) : project.styles[0]
    const aliases = new Map()
    for (const reference of references) {
      if (reference.role === 'identity' && !aliases.has(reference.name)) aliases.set(reference.name, `<Subject ${aliases.size + 1}>`)
    }
    const shot = domain.segment(segment, source)
    for (const cast of shot.characters) {
      if (!aliases.has(cast.extracted_name)) aliases.set(cast.extracted_name, `Character ${aliases.size + 1}`)
    }
    const sourceAliases = new Map()
    for (const [name, character] of characterNameIndex(project.cast)) {
      const subject = aliases.get(character.extracted_name)
      if (subject) sourceAliases.set(name, subject)
    }
    const aliasSource = applyShotAliases(resolvedSource, sourceAliases)
    const productionRules = rulesFor('video', source, { dialogue: dialogue.map((item) => item.line).join('\n') }).map((item) => item.instruction)
    if (project.ai_writer_instruction?.trim()) productionRules.push(project.ai_writer_instruction.trim())
    const stylePriority = data.styleVersionId ? '本次选定的画面风格优先。保留原稿的角色、动作和对白。' : ''
    if (stylePriority) productionRules.push(stylePriority)
    const rules = [...new Set([...productionRules, typeof data.instruction === 'string' && data.instruction.trim()].filter(Boolean))]
    /** @type {Array<{ label: string, url?: string, dataUrl?: string }>} */
    const visualInputs = cloud?.plan.first
      ? [
        { url: cloud.plan.first, label: '<Picture 1> — strict opening first frame' },
        ...(cloud.plan.last ? [{ url: cloud.plan.last, label: '<Picture 2> — strict closing last frame' }] : []),
      ]
      : rewriteReferences
        .filter((item) => item.kind === 'image' && item.url)
        .map((item) => ({
          url: item.url,
          label: [item.label, aliases.get(item.name) || item.name, item.role === 'composition' ? '参考画面（可按剧情作为起帧、落帧或构图参考）' : item.purpose].filter(Boolean).join(' — '),
        }))
    if (optimize) {
      for (const reference of rewriteReferences.filter((item) => item.kind === 'video')) {
        const frames = await takeFrames({ output_url: reference.url })
        if (!frames) throw failure('无法读取参考视频画面，请重新选择参考片段', 422)
        visualInputs.push({ dataUrl: frames, label: reference.label + ' — time-ordered samples of this reference video, not a separate image asset' })
      }
    }
    const context = {
      source: aliasSource,
      cast: shot.characters.map(item => {
        const appearance = castDirection(item)
        // Global cast notes can contain later plot beats. The approved shot
        // supplies this take's actions, and the bound portrait supplies identity.
        if (data.directed && rewriteReferences.some(r => r.role === 'identity' && r.name === item.extracted_name)) {
          delete appearance.imageStyle
          delete appearance.description
        }
        return { subject: aliases.get(item.extracted_name), ...appearance }
      }),
      dialogue: dialogue.map((item) => ({
        ...item, speaker: sourceAliases.get(item.speaker) || item.speaker,
        language: /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(item.line) ? 'Japanese'
          : /\p{Script=Han}/u.test(item.line) ? 'Mandarin' : null,
      })),
      silent, durationSeconds, aspectRatio,
      references: rewriteReferences.map(({ label, kind, name, role }) => ({ label, kind, role, subject: aliases.get(name) })),
      scene: references.some((item) => item.role === 'location' && item.url === shot.scene?.reference_url)
        ? { name: shot.scene.name, description: shot.scene.description } : undefined,
      style: style && { name: style.style_name, description: style.prompt || style.style_description },
      rules,
      hasVisualInputs: visualInputs.length > 0,
    }
    const rewriteRequest = h3RewriteRequest(context)
    const inputSignature = createHash('sha256').update(JSON.stringify([
      source, signature, rewriteRequest, useMinimaxIr ? (config.minimaxBaseUrl || DEFAULT_MINIMAX_BASE_URL) : config.baseUrl,
      useMinimaxIr ? 'minimax-h3-context-ir' : config.textModel, useMinimaxIr ? '' : (config.comicVisionModel || ''),
    ])).digest('hex')
    const generationSignature = createHash('sha256').update(JSON.stringify([
      source, signature, context.cast, context.dialogue, context.scene, context.style, productionRules,
    ])).digest('hex')
    if (!optimize) {
      const saved = provider ? segment.optimized_video_prompts?.[data.modelName] : segment.optimized_video_prompt
      const hasSaved = typeof saved?.prompt === 'string' && Boolean(saved.prompt.trim())
      const optimized = hasSaved && (saved.generation_signature
        ? saved.generation_signature === generationSignature : saved.input_signature === inputSignature)
      return {
        ...result,
        prompt: optimized ? domain.cleanShotPrompt(saved.prompt) : cloud?.plan.prompt ?? appendVideoStyle(resolvedSource, style, Boolean(data.styleVersionId)),
        optimized,
        ...(hasSaved && !optimized ? { outdated: true } : {}),
      }
    }
    const started = Date.now()
    const compiled = useMinimaxIr
      ? validateH3Prompt(
        await minimaxContextIr.compile({
          baseUrl: config.minimaxBaseUrl || DEFAULT_MINIMAX_BASE_URL,
          apiKey: keys.minimaxApiKey,
          prompt: [withProjectWritingInstruction([resolvedSource, data.instruction, rewriteReferences.some((r) => r.role === 'identity')
            && '定装图锁定人物身份与比例。本镜指定的各人画风、表情、受光和穿戴状态优先。按角色设定和定装风格确定表演媒介，保留混合画风。同一人的局部特写沿用其唯一主体和动作来向，保留接触瞬间、受力结果和现场光影变化。',
            shot.characters.length && '角色档案仅供确认各人的身份和表演媒介：' + JSON.stringify(shot.characters.map((person) => ({ name: person.extracted_name, ...castDirection(person) }))),
          ].filter(Boolean).join('\n'), project), stylePriority].filter(Boolean).join('\n'),
          references: rewriteReferences,
          firstFrame: cloud?.plan.first || null,
          lastFrame: cloud?.plan.last || null,
          ratio: aspectRatio,
          duration: durationSeconds,
          style: context.style,
          onUsage: (/** @type {{ model?: string, prompt?: string, output?: string, usage?: any }} */ entry) => recordAiUsage(store, {
            stage: 'H3 提示词编译', kind: 'text', model: entry.model, prompt: entry.prompt, output: entry.output,
            usage: entry.usage, durationMs: Date.now() - started,
          }),
        }).catch(error => {
          recordAiUsage(store, {
            stage: 'H3 提示词编译', kind: 'text', model: 'MiniMax-H3', ok: false,
            error: error?.message || 'H3 提示词编译失败', durationMs: Date.now() - started,
          })
          throw error
        }),
        rewriteReferences.filter((item) => item.kind === 'image').length,
        rewriteReferences.filter((item) => item.kind === 'video').length,
        rewriteReferences.filter((item) => item.kind === 'audio').length,
      )
      : h3RewriteResult(await ai.multimodalText(`${rewriteRequest}\n${h3ActionGuidance}`, visualInputs, true,
        { stage: '视频提示词优化', task: data.directed ? 'film' : undefined }), context)
    const prompt = domain.cleanShotPrompt(compiled)
    const latest = domain.require(segment.id, 'segment')
    if (latest.updated_at !== segment.updated_at) throw failure('优化时分镜已修改，请用当前设置重试', 409)
    if (!saveOptimization || data.styleVersionId) return { ...result, prompt, optimized: true }
    const optimization = { input_signature: inputSignature, generation_signature: generationSignature, prompt }
    const saved = provider ? { optimizedVideoPrompts: { ...latest.optimized_video_prompts, [data.modelName]: optimization } }
      : { optimizedVideoPrompt: optimization }
    if (data.persistDraft === true) {
      const previousFrameAssetIds = data.previousFrameAssetIds || []
      const previousFrames = previousFrameAssetIds.map((id) => {
        const asset = domain.require(id, 'media')
        return {
          id, url: asset.url, timeSeconds: asset.source_time_seconds ?? null,
          sourceSegmentId: asset.source_segment_id, sourceSegmentIndex: asset.source_segment_index, sourceVideoId: asset.source_video_id,
        }
      })
      /** @type {T.Input} */
      const videoSettings = {
        modelName: data.modelName, resolution: cloud?.plan.resolution || '480p',
        continuityMode: cloud?.plan.first ? 'STRICT_FIRST_FRAME' : 'REFERENCE', usePreviousTail: Boolean(provider && data.usePreviousTail),
        useCurrentFrame: Boolean(data.useCurrentFrame), useSceneReference: Boolean(data.useSceneReference),
        useCharacterReferences: Boolean(data.useCharacterReferences), previousFrames, previousFrameAssetIds,
        customReferenceAssetId: data.customReferenceAssetId || '',
        customReferenceUrl: store.get(data.customReferenceAssetId)?.url || '',
        videoReferenceAssetId: data.videoReferenceAssetId || null,
      }
      if (!cloud?.plan.first && data.shotImageReferenceIds !== undefined) {
        videoSettings.shotImageReferenceIds = shotImageReferences(latest, data.shotImageReferenceIds).map((image) => image.media_id)
      }
      if (cloud) {
        Object.assign(videoSettings, {
          firstFrameUrl: cloud.plan.first || '', lastFrameUrl: cloud.plan.last || '',
          firstFrameKey: data.firstFrameInput?.sourceKey || '', lastFrameKey: data.lastFrameInput?.sourceKey || '',
          generateAudio: cloud.plan.generateAudio, referenceAudioUrls: cloud.plan.audio, seed: cloud.plan.seed,
        })
      }
      Object.assign(saved, {
        videoPrompt: draft, durationSeconds,
        videoSettingsJson: { ...latest.video_settings, ...latest.video_settings_json, ...videoSettings, ...snake(videoSettings) },
      })
    }
    const updated = domain.saveSegment(segment.id, saved)
    return { ...result, prompt, optimized: true, ...(data.persistDraft === true ? { segment: updated } : {}) }
  }

  /** @param {T.Shot} segment @param {T.Input} continuity */
  function checkedContinuityTake(segment, continuity) {
    const ordered = store.list('segment', segment.episode_id).sort((a, b) => a.segment_index - b.segment_index)
    const index = ordered.findIndex((s) => s.id === segment.id)
    const preceding = continuity.adjacent ? ordered[index - 1] : ordered.slice(0, index).find((s) => s.id === continuity.segmentId)
    const video = store.get(preceding?.current_video_id)
    if (preceding?.id !== continuity.segmentId || video?.id !== continuity.videoId || !video?.output_url || !['SUCCEEDED', 'STALE'].includes(video.status)) {
      throw failure('前镜的选用版本或顺序已更改，请按当前版本重新接戏', 409)
    }
    return video
  }

  /** @param {string} id @param {T.Input[]} choices @param {string} source */
  function shotForTake(id, choices, source) {
    const segment = domain.require(id, 'segment')
    return choices?.length ? withShotLooks(segment, choices, domain.segment(segment, source).characters) : segment
  }

  /** @param {T.Shot} segment @param {string} source */
  function checkTakeSource(segment, source) {
    const shot = domain.segment(segment, source)
    checkShotMentions(source, shot, shotProps(store, segment))
    return shot
  }

  /** @param {string} segmentId @param {T.VideoInput} data @param {boolean} quick @param {T.Input} [continuity] @param {string} [actionId] @param {T.Input} [production] */
  async function generateAgentVideo(segmentId, data, quick, continuity, actionId, production = undefined) {
    if (!segmentId) return generateVideo(null, data, quick, true)
    const nativeH3 = data.modelName === h3ModelName || Boolean(cloudProviderForModel(data.modelName))
    const existing = actionId && store.list('video', segmentId).find((v) => v.agent_action_id === actionId && (production || videoPending(v) || v.status === 'SUCCEEDED'))
    if (existing) return existing
    const segment = shotForTake(segmentId, data.lookChoices, data.sourcePrompt)
    if (data.reviewContext?.timing) return require('../agent-shot-timing.cjs').retimeShot({
      store, directory, ffmpeg, h3Asset, saveMedia, nextVideoVersion, completeGeneratedVideo, failure,
    }, segment, data.reviewContext, actionId)
    if (continuity) {
      const video = checkedContinuityTake(segment, continuity)
      if (continuity.mode === 'first') {
        if (!video.last_frame_url || video.last_frame_url !== continuity.url) throw failure('前镜末帧已变更', 409)
        Object.assign(data, {
          firstFrameUrl: video.last_frame_url, firstFrameInput: { url: video.last_frame_url, sourceKey: 'previous' }, shotImageReferenceIds: [],
          useCharacterReferences: false, useCurrentFrame: false, useSceneReference: false,
        })
      } else if (continuity.mode === 'reference' && !data.firstFrameUrl) {
        let media = continuity.url ? store.mediaForUrl(continuity.url) : store.list('media').find((m) =>
          m.source_video_id === video.id && m.source_time_seconds === continuity.seconds && m.mime_type === 'image/jpeg' && fs.existsSync(path.join(directory, 'media', path.basename(m.url))))
        if (!media && Number.isFinite(continuity.seconds)) {
          const bytes = await require('../film.cjs').shotStill({ filename: h3Asset(video.output_url, 'video').file, seconds: continuity.seconds, ffmpeg })
          media = await saveMedia(bytes, '.jpg', 'image/jpeg', {
            source_video_id: video.id, source_time_seconds: continuity.seconds,
            source_segment_id: video.segment_id, source_segment_index: store.get(video.segment_id).segment_index,
          })
        }
        if (!media) throw failure('前镜参考画面已移除', 409)
        if (nativeH3) Object.assign(data, { previousFrameAssetIds: [...(data.previousFrameAssetIds || []), media.id], continuityReferenceId: media.id, continuityVideoId: video.id })
        else data.referenceImageUrls = [...(data.referenceImageUrls || []), media.url]
      }
    }
    let preflight
    if (nativeH3 && data.directed) {
      const shot = checkTakeSource(segment, data.prompt)
      if (data.useCharacterReferences && !data.firstFrameUrl) {
        const cards = await filmPortraits(domain.segment(segment, data.sourcePrompt || data.prompt).characters.filter((c) => !c.video_identity_url))
        data.identityReferenceIds = Object.fromEntries(cards.filter((c) => c.cardId).map((c) => [c.id, c.cardId]))
      }
      // Only recompile a blocked assistant prompt. Video submission stays outside this loop.
      for (let pass = 0; ; pass++) {
        const compiled = await prepareVideoPrompt(segment, data, true, false)
        try {
          preflight = await reviewShotInput({
            source: data.prompt, prompt: compiled.prompt, references: compiled.references,
            shot, seconds: Number(data.durationSeconds || shot.duration_seconds), resolution: data.resolution,
            style: projectVisualStyle(shot.project_id), writeDirection, signal: production?.signal,
          })
        } catch (error) {
          if (pass || production || !data.reviewContext || !error.shotRevision) throw error
          if (domain.require(segmentId, 'segment').updated_at !== segment.updated_at) throw failure('分镜已修改，请重新生成', 409)
          if (continuity) checkedContinuityTake(segment, continuity)
          data = { ...data, instruction: [data.instruction, '以本次开拍检查为准，修正所有相关段落：' + error.shotRevision].filter(Boolean).join('\n') }
          continue
        }
        if (domain.require(segmentId, 'segment').updated_at !== segment.updated_at) throw failure('检查期间分镜已修改，请重新生成', 409)
        data = { ...data, sourcePrompt: data.prompt, prompt: compiled.prompt, referenceSignature: compiled.signature, useOriginalPrompt: true }
        break
      }
    }
    if (continuity) checkedContinuityTake(segment, continuity)
    production?.beforeSubmit()
    return generateVideo(segmentId, data, false, {
      agent_action_id: actionId, source_prompt: domain.cleanShotPrompt(data.sourcePrompt),
      ...(data.reviewContext && !production && !data.candidateOnly ? { agent_review: {
        ...data.reviewContext, baseId: segment.current_video_id || null, changedAt: segment.updated_at,
      } } : {}),
      ...(preflight ? { shot_preflight: preflight } : {}),
      ...(data.candidateOnly && !production ? { candidate_only: true, comparison_video_id: segment.current_video_id || null } : {}),
      ...(production ? { production_job_id: production.jobId } : {}),
      ...(continuity ? { continuity_source: continuity } : {}),
    })
  }

  /**
   * @param {string | null} segmentId
   * @param {T.VideoInput} data
   * @param {boolean} [quick]
   * @param {boolean | Record<string, any>} [agentRequest]
   */
  async function generateVideo(segmentId, data, quick = false, agentRequest = false) {
    const provenance = agentRequest && typeof agentRequest === 'object' ? agentRequest : undefined
    const segment = quick ? null : shotForTake(segmentId, agentRequest && data.lookChoices, data.sourcePrompt)
    const episode = segment?.comic_source_asset_id && store.get(segment.episode_id)
    if (episode?.comic_enrich && !episode.comic_analysis_complete) throw failure('请先完成漫画解析', 409)
    if (data.creationIntent != null) {
      if (data.creationIntent !== 'person_replacement' || !segment || data.modelName !== vgenvModelName) {
        throw failure('人物替换需要使用 vgenv 分镜视频', 422)
      }
      const provider = cloudProviderForModel(vgenvModelName)
      if (!(await vault.load())[provider.key]) throw failure('请在「AI 接口」保存 vgenv 密钥', 422)
      return generateCloudVideo(segment, data, false, data.prompt ?? '', provider.model, provenance)
    }
    if (segment) data = { ...data, prompt: domain.cleanShotPrompt(data.prompt || segment.video_prompt), sourcePrompt: domain.cleanShotPrompt(data.sourcePrompt) }
    const prompt = requireText(data.prompt, '视频提示词')
    if (segment && !provenance?.shot_preflight) checkTakeSource(segment, data.sourcePrompt || prompt)
    const config = localConfig(settings())
    const selectedModel = data.modelName || (config.videoBackend === 'vgenv' ? vgenvModelName : '')
    const provider = cloudProviderForModel(selectedModel)
    if (provider) {
      if (!(await vault.load())[provider.key]) throw failure('请在「AI 接口」保存 ' + provider.model.display_name + ' 密钥', 422)
      if (provenance?.continuity_source) checkedContinuityTake(segment, provenance.continuity_source)
      return generateCloudVideo(segment, data, quick, prompt, provider.model, provenance)
    }
    if (data.modelName === h3ModelName) return generateLocalVideo(segment, data, quick, prompt, localVideoConfig(config), undefined, agentRequest)
    if (data.modelName && data.modelName !== config.videoModel) throw failure('请选择已配置的视频模型', 422)
    if (shotImageReferences(segment, data.shotImageReferenceIds).length) throw failure('请选择支持多张分镜图参考的 MiniMax H3 模型', 422)
    if (!settings().videoBaseUrl || !settings().videoModel) throw failure('请先在 AI 接口配置视频模型', 409)
    if (data.videoReferenceAssetId || data.referenceQuickVideoIds?.length || Number(data.referenceVideoCount)) throw failure('当前方舟接入支持文字与图片参考，视频参考请先移除', 422)
    if (data.usePreviousTail || data.previousFrameAssetIds?.length) throw failure('自动衔接尾帧尚未接入本地引擎，请先关闭衔接尾帧；可手动导入参考图片', 422)
    if (quick && data.autoOptimizePrompt && (!settings().baseUrl || !settings().textModel)) throw failure('开启自动优化需要先配置文本模型，或关闭自动优化', 422)
    const references = [...(data.referenceImageUrls || []), ...(data.referenceAssetIds || []).map((id) => store.get(id)?.url).filter(Boolean)]
    if (segment) {
      const hydrated = domain.segment(segment)
      if (data.useCharacterReferences) {
        for (const cast of hydrated.characters) {
          const assetId = cast.ark_asset_id || cast.ark_asset_ids?.[0]
          if (/seedance/i.test(settings().videoModel) && !assetId) throw failure('此 Seedance 角色尚未绑定方舟素材编号', 422)
          const url = assetId ? 'asset://' + assetId : characterReferenceUrl(cast)
          if (url) references.push({ url, role: 'reference_image' })
        }
      }
      if (data.useSceneReference && hydrated.scene?.reference_url) references.push({ url: hydrated.scene.reference_url, role: 'reference_image' })
      if (data.destinationReferenceId) references.push({ url: shotReferenceImage(data.destinationReferenceId).url, role: 'reference_image' })
      if (data.useCurrentFrame && segment.frame_url) references.push({ url: segment.frame_url, role: 'first_frame' })
      if (data.customReferenceAssetId) {
        const media = domain.require(data.customReferenceAssetId, 'media')
        references.push({ url: media.url, role: 'reference_image' })
      }
    }
    if (segment && !data.firstFrameUrl && !data.firstFrameInput?.url && data.continuityMode !== 'STRICT_FIRST_FRAME') {
      for (const prop of propImages(store, segment)) {
        if (!references.some(item => (item.url || item) === prop.url)) references.push({ url:prop.url, role:'reference_image' })
      }
    }
    if (references.length > 9) throw failure('最多使用 9 张参考图片', 422)
    const frameIndex = data.useCurrentFrame && segment?.frame_url
      ? references.findIndex((reference) => (reference.url || reference) === segment.frame_url) : -1
    const directedPrompt = provenance?.agent_review?.repairOf && data.instruction ? [prompt, data.instruction].join('\n') : prompt
    const providerPrompt = appendProjectStyle(formatShotImageMention(directedPrompt, frameIndex >= 0 ? `图片 ${frameIndex + 1}` : ''), segment?.project_id, data.styleVersionId)
    data = { ...data, durationSeconds: Number(data.durationSeconds) || segment?.duration_seconds || 5, referenceImageUrls: references, aspectRatio: data.aspectRatio || (segment ? domain.project(segment.project_id).aspect_ratio : '16:9') }
    const productionRules = rulesFor('video', prompt, segment)
    const video = store.put('video', {
      segment_id: segmentId || null, episode_id: segment?.episode_id || null, project_id: segment?.project_id || null,
      status: 'QUEUED', version_no: quick ? 1 : nextVideoVersion(segmentId), prompt, model_name: settings().videoModel,
      duration_seconds: Number(data.durationSeconds) || segment?.duration_seconds || 5, aspect_ratio: data.aspectRatio || '16:9',
      resolution: data.resolution || '720p', output_url: '', request_json: data, billing_mode: 'BYOK', ...provenance,
    }, quick ? 'quick' : segmentId)
    const task = job(segment?.episode_id, 'VIDEO_GENERATE', async () => {
      try {
        const optimized = quick && data.autoOptimizePrompt ? removeRetentionAnalysis(await ai.text('把以下内容整理为视频提示词，保留人物与对白，只输出提示词：\n' + providerPrompt, false, { stage: '快速提示词整理' })) : providerPrompt
        const actualPrompt = appendProductionRules(optimized, productionRules)
        store.put('video', { ...store.get(video.id), provider_prompt: actualPrompt }, quick ? 'quick' : segmentId)
        const media = await ai.video(actualPrompt, data, /** @param {string} providerId */ (providerId) => store.put('video', { ...store.get(video.id), provider_task_id: providerId, status: 'RUNNING' }, quick ? 'quick' : segmentId), { stage: '视频生成' })
        return completeGeneratedVideo(video.id, { output_url: media.url, phase: 'done' })
      } catch (error) {
        store.put('video', { ...store.get(video.id), status: 'FAILED', error_message: error.message }, quick ? 'quick' : segmentId)
        throw error
      }
    })
    store.put('video', { ...video, job_id: task.id }, quick ? 'quick' : segmentId)
    return video
  }

  return {
    prepareVideoPrompt,
    checkedContinuityTake,
    shotForTake,
    checkTakeSource,
    generateAgentVideo,
    generateVideo,
  }
}

module.exports = { createVideoOrchestrator }
