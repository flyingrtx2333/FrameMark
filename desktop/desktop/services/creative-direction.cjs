// @ts-check
/** @import * as T from './types' */
const { propImages } = require('../shot-props.cjs')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { requireText, characterReferenceUrl } = require('../domain.cjs')
const { appendProductionRules } = require('../production-rules.cjs')
const { appendVideoStyle } = require('../video-style.mjs')
const { shotDirectionRequest, readStoryboardJson, castDirectionImages } = require('../storyboard.cjs')
const { shotVideoInputs } = require('../creative-agent/tools.cjs')
const { selectScenePlate, reviewFilmAppearance } = require('../agent-film-appearance.cjs')
const { selectShotLooks, withShotLooks, takePortrait } = require('../agent-shot-looks.cjs')
const { prepareCharacterSheet } = require('../character-sheet.cjs')
const { applyShotAliases, conciseShotGuidance, quotedShotText, shotPromptDialogue, shotPromptMentionedCharacterIds, readStoredShotDialogue } = require('../shot-prompt.cjs')
const { hasShotImageMention, shotImageMentionNameFor } = require('../shot-image-mention.mjs')
const { shotNumbers } = require('../shot-numbers.mjs')

/** @param {T.CreativeDirectionDeps} deps */
function createCreativeDirection({
  store,
  domain,
  directory,
  ffmpeg,
  settings,
  isClosing,
  ai,
  saveMedia,
  rulesFor,
  scheduledExport,
  getVideoHelpers,
  getAssetProduction,
  failure,
}) {
  /** @param {string} projectId */ function projectVisualStyle(projectId) {
    if (!projectId) return ''
    const style = domain.project(projectId).styles[0]
    return [style?.style_name, style?.prompt?.trim() || style?.style_description?.trim()].filter(Boolean).join('。')
  }

  /** @param {T.Cast} person */ function castDirection(person) {
    return {
      look: person.look_name,
      imageStyle: person.image_style?.slice(0, 500) || undefined,
      description: person.description?.slice(0, 600) || undefined,
    }
  }

  /** @param {string} projectId @param {string} [styleVersionId] */ function videoStyle(projectId, styleVersionId) {
    if (!styleVersionId) return projectId ? domain.project(projectId).styles[0] : undefined
    const version = domain.require(styleVersionId, 'style-version')
    if (version.status !== 'LOCKED') throw failure('请选择已定稿的画面风格', 422)
    const style = domain.require(version.style_id, 'style')
    return { ...version, style_name: style.name, style_description: style.description }
  }

  /** @param {string} prompt @param {string} projectId @param {string} [styleVersionId] */ function appendProjectStyle(prompt, projectId, styleVersionId, confirmed = false) {
    const style = videoStyle(projectId, styleVersionId)
    return styleVersionId && confirmed ? prompt : appendVideoStyle(prompt, style, Boolean(styleVersionId))
  }

  /** @param {string} assetId */ function shotReferenceImage(assetId) {
    if (!assetId) return null
    const media = domain.require(assetId, 'media')
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(media.mime_type)) {
      throw failure('请选择 PNG、JPG 或 WebP 参考图', 422)
    }
    if (media.size > 10 * 1024 * 1024) throw failure('参考图不能超过 10 MB', 422)
    return media
  }

  /** @param {T.MediaAsset} media */ async function shotImageInput(media) {
    if (!media) return undefined
    const file = getVideoHelpers().h3Asset(media.url, 'image')
    return { bytes: await file.read(), mimeType: media.mime_type, filename: 'reference' + file.extension }
  }

  /** @param {T.Shot} shot @param {string} source @param {{id: string}[]} characterReferences */ function shotCreativeContext(shot, source, characterReferences) {
    const referenced = new Set(characterReferences.map((item) => item.id))
    const characters = shot.characters.map((item) => [item.extracted_name, item.look_name,
      referenced.has(item.id) ? '' : item.description].filter(Boolean).join('，'))
    return [
      `场景：${[shot.scene?.name || shot.location, shot.time_of_day].filter(Boolean).join('，')}`,
      characters.length && `出镜人物：${characters.join('；')}`,
      source && `镜头的剧情和动作背景：\n${source}`,
      `画面风格：${projectVisualStyle(shot.project_id) || '按分镜描述'}`,
    ].filter(Boolean).join('\n')
  }

  /** @param {T.Shot} segment @param {string} raw */ function shotSourcePrompt(segment, raw) {
    const source = typeof raw === 'string' ? raw.trim() : ''
    const prompt = domain.cleanShotPrompt(source || segment.video_prompt || segment.description || '')
    return prompt.trim() ? requireText(prompt, '分镜提示词') : ''
  }

  /** @param {string} prompt @param {T.Fields[]} images */ function writeDirection(prompt, images, options = {}) {
    if (!images.length) return ai.text(prompt, true, options)
    const { textModel, comicVisionModel, textReasoningEffort } = settings()
    const reasoningEffort = comicVisionModel && comicVisionModel !== textModel ? '' : textReasoningEffort || ''
    return ai.multimodalText(prompt, images.slice(0, 12), true, { maxDimension: 960, ...options, reasoningEffort })
  }

  /** @param {string} prompt @param {T.Project} project */ function withProjectWritingInstruction(prompt, project) {
    const instruction = project?.ai_writer_instruction?.trim()
    return instruction ? `${prompt}\n项目创作要求只用于写作，不抄入正文。本轮明确修改的事项优先。\n${instruction}` : prompt
  }

  /** @param {string} videoUrl @param {T.Fields} [metadata] */ async function saveVideoTail(videoUrl, metadata) {
    if (!ffmpeg) return
    const output = path.join(directory, 'tail-' + randomUUID() + '.jpg')
    try {
      await require('../film.cjs').videoTailFrame({ filename: path.join(directory, 'media', path.basename(videoUrl)), output, ffmpeg })
      if (!isClosing()) return (await saveMedia(await fsp.readFile(output), '.jpg', 'image/jpeg', metadata)).url
    } catch {
      return
    } finally { await fsp.rm(output, { force: true }) }
  }

  /** @param {T.Shot} shot */ function selectedCut(shot) {
    if (!shot?.video?.output_url || shot.video.id !== shot.current_video_id || shot.film_bypassed) return
    const clips = store.get('workbench-' + shot.episode_id)?.data?.film?.clips
    if (!Array.isArray(clips)) return
    const uses = clips.filter((c) => c.segmentId === shot.id && (c.kind || 'video') === 'video' && !c.exportId && !c.mediaId)
    if (uses.length !== 1 || uses[0].planned || uses[0].full !== false) return
    const { start = 0, end } = uses[0]
    if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start) return { start, end }
  }

  /** @param {T.Video} video @param {boolean} matchTail @param {{start: number, end: number}} cut @param {T.ShotDirection['reviewFrame']} [pick] */ async function continuitySamples(video, matchTail, cut, pick) {
    if (!video?.output_url || !['SUCCEEDED', 'STALE'].includes(video.status)) return []
    const available = /** @param {string} url */ (url) => url && fs.existsSync(path.join(directory, 'media', path.basename(url)))
    let tail = available(video.last_frame_url) ? video.last_frame_url : ''
    if (matchTail && !tail) {
      const recovered = await saveVideoTail(video.output_url, { source_video_id: video.id, source_segment_id: video.segment_id })
      const latest = !isClosing() && store.get(video.id)
      if (recovered && latest?.output_url === video.output_url) {
        tail = available(latest.last_frame_url) ? latest.last_frame_url : recovered
        if (tail === recovered) store.put('video', { ...latest, last_frame_url: tail }, video.segment_id)
      }
    }
    const filename = path.join(directory, 'media', path.basename(video.output_url))
    return require('../film-tools.cjs').continuityStills({filename, ffmpeg, tail, cut, pick})
  }

  /** @param {Pick<T.Video, 'output_url'>} video @param {number[]} [cutCandidates] */ async function takeFrames(video, detailed = false, cutCandidates) {
    if (!ffmpeg || !video?.output_url) return null
    return require('../film.cjs').shotReviewFrames({ filename: path.join(directory, 'media', path.basename(video.output_url)), ffmpeg, detailed, cutCandidates }).catch(/** @returns {null} */ () => null)
  }

  /** @param {T.InsertDirection} input */
  async function directInsertedShots({ episode, anchorId, before, drafts, instruction, supplied }) {
    const index = episode.segments.findIndex(shot => shot.id === anchorId)
    if (index < 0) throw failure('目标镜头已移除', 409)
    const at = before ? index : index + 1
    const neighbors = [episode.segments[at - 1], episode.segments[at]]
    const boundaryImages = await Promise.all(neighbors.map(async (shot, i) => {
      const frames = await takeFrames(shot?.video)
      return frames && { dataUrl: frames, label: i ? '插入段之后的原有成片，左上是起幅' : '插入段之前的原有成片，右下是收尾' }
    }))
    const prompt = withProjectWritingInstruction([
      '你是这一段戏的分镜导演。一次审完整组新增镜头。根据创作者原话、插入点两侧镜头与可用的实际取样，为每镜写可单独拍摄的中文提示词。',
      '片头从创作者指定的情境起拍，有前镜则承接其收尾动作。按每镜带来的新信息选择视点、景别、前后景和切点；相继发生的几次相似遭遇可以变换观众先看见谁。留足原话的发声时间，给下一镜留下接得住的动作或视线，不抢拍下一镜的事件。换场时用新地点建立空间。',
      conciseShotGuidance,
      '沿用每镜的时长、剧情、@素材、说话人和全部原话，尊重用户指定的镜头。每句对白另起一行。只输出 JSON 对象 {"prompts":["第一镜完整正文","第二镜完整正文"]}，与输入等长同序。',
      JSON.stringify({
        instruction,
        neighbors: neighbors.map((shot) => shot && { location: shot.location, prompt: shot.video_prompt, selectedTake: shot.video?.source_prompt }),
        style: projectVisualStyle(episode.project_id),
        aspectRatio: episode.project.aspect_ratio,
        drafts,
      }),
    ].join('\n'), episode.project)
    const images = [...boundaryImages.filter(Boolean), ...supplied]
    const request = /** @param {string} extra */ async (extra) => readStoryboardJson(await writeDirection(prompt + extra, images, { stage: '新增分镜导演' }))?.prompts
    const invalid = /** @param {string[]} prompts @param {number} i */ (prompts, i) => {
      const candidate = prompts?.[i]
      if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > 4000) return true
      const original = drafts[i].text
      const preserves = /** @param {(text: string) => unknown} read */ (read) => JSON.stringify(read(original)) === JSON.stringify(read(candidate))
      const castIds = shotPromptMentionedCharacterIds(candidate, episode.cast)
      return !preserves(quotedShotText) || !preserves((text) => shotPromptDialogue(text, episode.cast, drafts[i].speakers))
        || shotPromptMentionedCharacterIds(original, episode.cast).some((id) => !castIds.includes(id))
    }
    let prompts = await request('')
    const bad = () => !Array.isArray(prompts) || prompts.length !== drafts.length || drafts.some((_, i) => invalid(prompts, i))
    if (bad()) prompts = await request('\n上稿有漏项。保留每一镜的角色、引号内原文和对白归属，按原镜数完整返回。')
    return drafts.map((draft, i) => (Array.isArray(prompts) && prompts.length === drafts.length && !invalid(prompts, i)
      ? { ...draft, text: domain.cleanShotPrompt(prompts[i].trim()) } : draft))
  }

  /** @param {T.ShotDirection} input */
  async function directShotPrompt({ episode, shot, source, script, instruction, proposal, supplied = [], format, preserveDialogue = false, target, continuityShotId, requireTake = false, matchTail = false, matchEnvironment = false, allowReferenceChoice = false, chooseLooks = false, signal, reviewFrame, sceneLook }) {
    source = domain.cleanShotPrompt(source)
    proposal = domain.cleanShotPrompt(proposal)
    const index = episode.segments.findIndex((item) => item.id === shot.id)
    const previous = continuityShotId === false || (continuityShotId == null && shot.independent_opening && !matchTail) ? null : continuityShotId
      ? episode.segments.slice(0, index).find((item) => item.id === continuityShotId) : episode.segments[index - 1]
    const previousVideo = previous?.video
    const previousCut = matchTail || allowReferenceChoice ? undefined : selectedCut(previous)
    const samples = await continuitySamples(previousVideo, matchTail, previousCut, reviewFrame)
    const numbers = shotNumbers(episode.segments)
    if (requireTake && !samples.length) throw failure('所选前镜没有可供接戏的成片画面', 422)
    if (matchTail && !samples.some((s) => s.url)) throw failure('所选前镜没有可用的成片末帧', 422)
    let cast = source && source !== shot.video_prompt ? domain.segment(shot, source).characters : shot.characters
    const inputs = chooseLooks && !matchTail && shotVideoInputs(shot, target, shot.independent_opening)
    const choices = inputs && inputs.useCharacterReferences !== false && !inputs.firstFrameUrl ? await selectShotLooks({
      shot, cast, source, instruction, previous: previous?.video_prompt, next: episode.segments[index + 1]?.video_prompt,
      writeDirection, signal,
    }) : []
    if (choices.length) {
      shot = withShotLooks(shot, choices, cast)
      cast = domain.segment(shot, source).characters
    }
    const selectedImages = new Set(getAssetProduction().shotImageReferences(shot, target?.shotImageReferenceIds).map((image) => image.media_id))
    const boards = (shot.shot_images || []).filter((image) => selectedImages.has(image.media_id) || hasShotImageMention(source || '', image.number))
    const images = [...supplied, ...boards.map((image) => ({ url: image.url, label: '本镜构图参考 @' + shotImageMentionNameFor(image.number) })), ...castDirectionImages(cast)]
    for (const prop of propImages(store, shot)) images.push({ url:prop.url, label:'分镜道具 @' + prop.name })
    const referenceId = shotVideoInputs(shot, target, false).videoReferenceAssetId
    const referenceVideo = referenceId && domain.require(referenceId, 'media')
    const referenceFrames = referenceVideo && await takeFrames({ output_url: referenceVideo.url })
    if (referenceVideo && !referenceFrames) throw failure('无法审看本镜引用的视频，请重新选择参考片段', 422)
    const referenceLabel = '本镜将提交的参考视频 · 按时间顺序四帧，仅供理解该视频'
    if (referenceFrames) images.push({ dataUrl: referenceFrames, label: referenceLabel })
    if (shot.scene?.reference_url) images.push({ url: shot.scene.reference_url, label: '本镜绑定场景' })
    if (shot.frame_url) images.push({ url: shot.frame_url, label: '本镜已有构图 @分镜图' })
    const review = shot.video
    /** @type {number[]} */ const cutCandidates = []
    const frames = await takeFrames(review, true, cutCandidates)
    const takeImage = frames ? { dataUrl: frames, label: '本镜上一版成片，八帧从左到右、从上到下按时间排列，仅供审看' }
      : review?.last_frame_url ? { url: review.last_frame_url, label: '上一版成片的末帧，仅供审看' } : null
    if (takeImage) images.unshift(takeImage)
    const { environmentPlate, chooseContinuity } = require('../shot-environment.cjs')
    const plate = requireTake && !matchTail && !reviewFrame && environmentPlate(previous, store, samples, matchEnvironment)
    if (plate) images.unshift(plate)
    images.unshift(...samples)
    const request = shotDirectionRequest({
      sourceBrief: shot.pickup ? undefined : (episode.project.idea || episode.project.summary || '').slice(0, 30000),
      script: (script || episode.script || '').slice(0, 40000),
      previousShot: previous && {
        number: numbers.get(previous.id), location: previous.location, timeOfDay: previous.time_of_day,
        scene: previous.scene_key || previous.scene_order, selectedCut: previousCut, prompt: (previous.video_prompt || previous.description || '').slice(0, 4000),
        samples: samples.map((s) => s.label), matchTail, reviewFrame, matchEnvironment, plate: plate?.label,
      },
      nextShot: shot.pickup ? undefined : episode.segments[index + 1]?.video_prompt?.slice(0, 600),
      scene: shot.scene_key || shot.scene_order,
      setReference: shot.scene?.description || undefined,
      location: shot.location, timeOfDay: shot.time_of_day, seconds: Number(target?.durationSeconds) || shot.duration_seconds,
      aspectRatio: episode.project.aspect_ratio,
      resolution: target?.resolution || shot.video_settings_json?.resolution || shot.video_settings?.resolution || review?.resolution || getVideoHelpers().videoModels().default_resolution,
      style: projectVisualStyle(shot.project_id), framing: shot.framing, cameraAngle: shot.camera_angle !== shot.framing ? shot.camera_angle : undefined,
      cast: cast.map((person) => ({ name: person.extracted_name, ...castDirection(person) })),
      currentPrompt: source, creativeBrief: proposal, instruction,
      sceneLook: allowReferenceChoice ? sceneLook || '' : undefined,
      currentShotLastTake: takeImage ? {
        cutCandidates: frames ? cutCandidates : undefined,
        prompt: review.source_prompt || review.provider_prompt || review.prompt, selectedCut: selectedCut(shot),
        review: review.production_review?.note || review.appearance_review?.note || review.continuity_review?.note,
        cinematography: review.production_review?.appearance?.picture || review.appearance_review?.picture,
      } : undefined,
      videoReference: referenceFrames ? { label: referenceLabel, duration: referenceVideo.duration_seconds, allowChoice: allowReferenceChoice } : undefined,
    }, format)
    const prompt = withProjectWritingInstruction(appendProductionRules(request, rulesFor('storyboard', source, shot)), episode.project)
    /** @type {string[]} */ let seen = []
    const excluded = domain.excludedShotCharacters(shot)
    const plain = new Map(episode.cast.filter(c => excluded.includes(c.id)).map(c => [c.extracted_name, c.extracted_name]))
    const draft = /** @param {string} reqPrompt */ async (reqPrompt) => {
      seen = []
      const result = readStoryboardJson(await writeDirection(reqPrompt, images, { signal, stage: '分镜提示词导演', task: allowReferenceChoice ? 'film' : undefined, ...(frames ? { maxDimension: 1600, detail: 'high' } : {}), onImageInput: /** @param {string[]} labels */ (labels) => { seen = labels } }))
      if (result?.videoPrompt) result.videoPrompt = applyShotAliases(domain.cleanShotPrompt(result.videoPrompt), plain, true)
      return result
    }
    let plan = await draft(prompt)
    const speakers = readStoredShotDialogue(shot.dialogue).map((item) => item.speaker)
    const dialogue = preserveDialogue ? shotPromptDialogue(source || '', episode.cast, speakers) : []
    if (dialogue.length) {
      const matchesDialogue = /** @param {{videoPrompt?: string}} candidate */ (candidate) => {
        const spoken = shotPromptDialogue(typeof candidate?.videoPrompt === 'string' ? candidate.videoPrompt : '', episode.cast, speakers)
        return spoken.length === dialogue.length && spoken.every((item, i) => item.speaker === dialogue[i].speaker && item.line === dialogue[i].line)
      }
      if (!matchesDialogue(plan)) {
        plan = await draft(prompt + '\n上稿的对白或说话人发生了变化。按顺序逐句还原以下对白，保持每句单独一行：' + JSON.stringify(dialogue))
        if (!matchesDialogue(plan)) throw failure('新提示词未保留原对白，请重新调优', 422)
      }
    }
    if (referenceFrames && !seen.includes(referenceLabel)) throw failure('未能审看本镜参考视频，请重试', 422)
    let referenceInput
    if (referenceVideo && allowReferenceChoice && plan?.referenceInput) {
      const { mode, seconds, crop } = plan.referenceInput
      if (!['video', 'still', 'none'].includes(mode) || (mode === 'still' && (!Number.isFinite(seconds) || seconds < 0 || seconds >= referenceVideo.duration_seconds))) throw failure('参考视频取用方式无效，请重新调优', 422)
      if (crop != null && (mode !== 'still' || !Array.isArray(crop) || crop.length !== 4 || !crop.every(Number.isFinite) || crop[0] < 0 || crop[1] < 0 || crop[2] <= 0 || crop[3] <= 0 || crop[0] + crop[2] > 1.001 || crop[1] + crop[3] > 1.001)) throw failure('参考视频裁幅无效，请重新调优', 422)
      referenceInput = { assetId: referenceId, mode, ...(mode === 'still' ? { seconds, ...(crop ? { crop } : {}) } : {}) }
    }
    const reviewedPrevious = samples.some((s) => seen.includes(s.label))
    if (requireTake && !reviewedPrevious) throw failure('未能审看前镜成片，请重试接戏', 422)
    const targetCast = plan?.videoPrompt ? domain.segment(shot, plan.videoPrompt).characters : cast
    const castChanges = previous?.characters?.length && targetCast.length && !previous.characters.some((a) => targetCast.some((b) => a.id === b.id))
    const sample = chooseContinuity({ plan, samples, seen, reviewFrame, matchTail, plate, castChanges, environment: matchEnvironment, failure })
    const continuity = reviewedPrevious ? {
      segmentId: previous.id, videoId: previousVideo.id,
      ...(previousCut ? { selectedCut: previousCut } : {}),
      number: numbers.get(previous.id), version: previousVideo.version_no, adjacent: !continuityShotId,
      mode: sample ? (matchTail ? 'first' : 'reference') : 'cut',
      ...(sample && sample === plate ? { locationPhoto: true } : {}),
      ...(sample && reviewFrame ? { reviewSample: reviewFrame.sample } : {}),
      ...(sample?.url ? { url: sample.url } : sample ? { seconds: sample.seconds } : {}),
    } : null
    return {
      sceneLook: sceneLook || (typeof plan?.sceneLook === 'string' ? plan.sceneLook.trim().slice(0, 240) : ''),
      videoPrompt: requireText(plan?.videoPrompt, '分镜提示词', format ? 30000 : 4000), continuity, referenceInput,
      ...(choices.length && continuity?.mode !== 'first' ? { lookChoices: choices.filter((c) => targetCast.some((p) => p.id === c.castId)) } : {}),
      framing: typeof plan?.framing === 'string' ? plan.framing.trim().slice(0, 300) : '',
      observation: takeImage && seen.includes(takeImage.label) && typeof plan?.observation === 'string' ? plan.observation.trim().slice(0, 240) : '',
    }
  }

  const pendingIdentityCards = new Map()
  /** @param {T.Cast[]} cast @param {T.Video} [video] */ async function filmPortraits(cast, video) {
    /** @type {Array<{id: string, name: string, url: string, cardId?: string}>} */ const result = []
    for (const person of cast) {
      const recorded = video && takePortrait(video, person)
      if (recorded) {
        result.push(recorded)
        continue
      }
      const source = characterReferenceUrl(person)
      if (!source) continue
      const saved = store.list('media').find((m) => m.identity_sheet_url === source && fs.existsSync(path.join(directory, 'media', path.basename(m.url))))
      let card = saved
      if (!card && ffmpeg && source.startsWith('/media/')) {
        if (!pendingIdentityCards.has(source)) {
          const prepare = async () => {
            const bytes = await fsp.readFile(path.join(directory, 'media', path.basename(source)))
            let detail
            try { detail = await prepareCharacterSheet(ffmpeg, bytes, { identityCard: true }) } catch { return null }
            return saveMedia(detail.card, '.png', 'image/png', { identity_sheet_url: source })
          }
          pendingIdentityCards.set(source, prepare().finally(() => pendingIdentityCards.delete(source)))
        }
        card = await pendingIdentityCards.get(source)
      }
      result.push({ id: person.id, name: person.extracted_name, url: card?.url || source, cardId: card?.id, ...castDirection(person) })
    }
    return result
  }

  /** @param {T.Cast} cast @param {T.Input} data */ function videoIdentityUrl(cast, data) {
    if (cast.video_identity_url && fs.existsSync(path.join(directory, 'media', path.basename(cast.video_identity_url)))) return cast.video_identity_url
    const source = characterReferenceUrl(cast)
    const card = store.get(data.identityReferenceIds?.[cast.id])
    return card?.identity_sheet_url === source && card?.url ? card.url : source
  }

  /** @param {T.Cast} person */ function identityMetadata(person) {
    return {
      cast_id: person.id, name: person.extracted_name, look_name: person.look_name,
      description: person.description?.slice(0, 600), image_style: person.image_style?.slice(0, 500),
    }
  }

  /** @param {T.Episode} episode @param {T.ProductionShot[]} rows @param {T.SceneSource} source @param {AbortSignal} signal */ async function lockFilmScene(episode, rows, source, signal) {
    const shot = episode.segments.find((s) => s.id === source.shotId)
    if (!shot?.video?.output_url || shot.video.id !== source.videoId) throw failure('场景来源镜头的采用版本已变更', 409)
    const sameScene = /** @param {T.Shot} s */ (s) => (s.scene_key || s.scene_order || s.location) === (shot.scene_key || shot.scene_order || shot.location)
    const targets = episode.segments.filter((s) => sameScene(s) && rows.some((r) => r.id === s.id))
    let media = store.list('media').find((m) => m.scene_plate_video_id === source.videoId && fs.existsSync(path.join(directory, 'media', path.basename(m.url))))
    if (!media) {
      const plate = await selectScenePlate({ filename: getVideoHelpers().h3Asset(shot.video.output_url, 'video').file, ffmpeg, writeDirection, shot, video: shot.video, signal })
      signal.throwIfAborted()
      media = await saveMedia(plate.bytes, '.jpg', 'image/jpeg', {
        scene_plate_video_id: source.videoId, source_video_id: source.videoId,
        source_time_seconds: plate.seconds, scene_crop: plate.crop, scene_description: plate.description,
      })
    }
    signal.throwIfAborted()
    return store.transaction(() => {
      if (store.get(shot.id)?.current_video_id !== source.videoId || targets.some((s) => store.get(s.id)?.scene_version_id !== s.scene_version_id)) throw failure('场景引用已被编辑', 409)
      const versionId = getAssetProduction().sceneVersionForImage(media.id, shot)
      const version = store.get(versionId)
      store.put('scene-version', { ...version, description: media.scene_description }, version.scene_id)
      for (const target of targets) getAssetProduction().bindSceneReference(target, versionId)
      return { versionId, referenceUrl: media.url, shotIds: targets.map((s) => s.id) }
    })
  }

  /** @param {T.Shot} shot @param {T.Video} video @param {AbortSignal} signal @param {string} [userRequest] */ async function inspectShotAppearance(shot, video, signal, checkPicture = false, userRequest) {
    const renderedCast = domain.segment(shot, video.source_prompt || shot.video_prompt).characters
    const cast = [...new Map([...shot.characters, ...renderedCast].map((person) => [person.id, person])).values()]
    const plate = shot.scene?.reference_media_id && store.get(shot.scene.reference_media_id)
    const source = plate?.scene_plate_video_id && store.get(plate.scene_plate_video_id)
    const file = source?.output_url && getVideoHelpers().h3Asset(source.output_url, 'video').file
    const setView = file && fs.existsSync(file) && { file, seconds: plate.source_time_seconds }
    const arrival = shot.arrival || video.reference_assets_json?.find((ref) => ref.purpose === 'destination_scene')
    const baseline = video.comparison_video_id && store.get(video.comparison_video_id)
    return reviewFilmAppearance({
      shot: { ...shot, arrival }, video, setView, portraits: await filmPortraits(cast, video), directory, ffmpeg, writeDirection, signal,
      checkPicture, userRequest, style: checkPicture ? projectVisualStyle(shot.project_id) : undefined, baseline: baseline?.segment_id === shot.id ? baseline : undefined,
    })
  }

  /** @param {T.Episode} episode @param {T.Shot} shot @param {T.SceneSource} ref @param {AbortSignal} signal @param {string} pickupBrief */ async function locateFilmArrival(episode, shot, ref, signal, pickupBrief) {
    const source = episode.segments.find((s) => s.id === ref.shotId)
    const sameShot = source?.id === shot.id
    const video = sameShot ? store.get(ref.videoId) : source?.video
    if (!video?.output_url || video.id !== ref.videoId || video.segment_id !== source?.id || !['SUCCEEDED', 'STALE'].includes(video.status)) {
      throw failure('场景参考的来源版本不可用或已变更', 409)
    }
    const plate = await selectScenePlate({
      filename: getVideoHelpers().h3Asset(video.output_url, 'video').file, ffmpeg, writeDirection, shot: source, video,
      signal, arrivalBrief: pickupBrief || shot.video_prompt || shot.description,
      ...(sameShot ? { sampleRange: { start: ref.start, end: ref.end } } : {}),
    })
    signal.throwIfAborted()
    const media = await saveMedia(plate.bytes, '.jpg', 'image/jpeg', {
      arrival_source_video_id: ref.videoId, source_time_seconds: plate.seconds,
      scene_crop: plate.crop, scene_description: plate.description,
    })
    return { mediaId: media.id, url: media.url, description: plate.description }
  }

  /** @param {T.Episode} episode @param {T.ProductionShot} row @param {T.Video} pickup @param {string} key @param {() => void} check */ async function joinFilmPickup(episode, row, pickup, key, check) {
    const saved = store.list('video', row.id).find((v) => v.edit?.pickup_key === key)
    if (saved) return saved
    const head = domain.require(row.pickup.videoId, 'video')
    if (head.segment_id !== row.id || pickup.segment_id !== row.id || !head.output_url || !pickup.output_url) throw failure('补拍来源镜头已变更', 409)
    const { probeMedia } = require('../film.cjs')
    const { duration, width, height } = await probeMedia(ffmpeg, getVideoHelpers().h3Asset(pickup.output_url, 'video').file)
    const tailSeconds = row.targetSeconds - (row.pickup.cut - row.pickup.start)
    if (duration < tailSeconds) throw failure('实拍尾段短于剪辑需要的时长', 422)
    const findMedia = /** @param {Pick<T.Video, 'output_url'>} v */ (v) => store.mediaForUrl(v.output_url)?.id
    const clips = [
      { mediaId: findMedia(head), start: row.pickup.start, end: row.pickup.cut },
      { mediaId: findMedia(pickup), start: duration - tailSeconds, end: duration },
    ]
    if (clips.some((c) => !c.mediaId)) throw failure('补拍原片缺少本机媒体', 422)
    const shortEdge = Math.min(width, height)
    if (!Number.isFinite(shortEdge) || shortEdge < 144 || shortEdge > 2160) throw failure('补拍素材的分辨率无效', 422)
    check()
    const movie = await scheduledExport({ episode, film: { clips }, store, directory, ffmpeg, shortEdge })
    if (Math.abs(movie.duration_seconds - row.targetSeconds) > 0.18) throw new Error('补拍剪辑时长与镜稿不符')
    const lastFrameUrl = await saveVideoTail(movie.output_url)
    check()
    const refs = new Map([...(head.reference_assets_json || []), ...(pickup.reference_assets_json || [])].map((r) => [r.url, r]))
    return store.put('video', {
      segment_id: row.id, episode_id: episode.id, project_id: episode.project.id, status: 'SUCCEEDED', billing_mode: 'LOCAL',
      output_url: movie.output_url, last_frame_url: lastFrameUrl, version_no: getVideoHelpers().nextVideoVersion(row.id), duration_seconds: row.targetSeconds,
      actual_duration_seconds: movie.duration_seconds, aspect_ratio: episode.project.aspect_ratio, resolution: pickup.resolution, model_name: pickup.model_name,
      source_prompt: row.revisedPrompt, reference_assets_json: [...refs.values()], production_job_id: pickup.production_job_id,
      edit: { mode: 'PICKUP', pickup_key: key, head_video_id: head.id, pickup_video_id: pickup.id, clips },
    }, row.id)
  }

  return {
    projectVisualStyle,
    castDirection,
    videoStyle,
    appendProjectStyle,
    shotReferenceImage,
    shotImageInput,
    shotCreativeContext,
    shotSourcePrompt,
    writeDirection,
    withProjectWritingInstruction,
    saveVideoTail,
    selectedCut,
    continuitySamples,
    takeFrames,
    directInsertedShots,
    directShotPrompt,
    filmPortraits,
    videoIdentityUrl,
    identityMetadata,
    lockFilmScene,
    inspectShotAppearance,
    locateFilmArrival,
    joinFilmPickup,
  }
}

module.exports = { createCreativeDirection }
