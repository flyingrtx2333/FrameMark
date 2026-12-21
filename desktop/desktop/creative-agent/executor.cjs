// @ts-check
const { saveRevision } = require('../revisions.cjs')
const { checkProp, saveProp } = require('../shot-props.cjs')
/** @import * as T from '../services/types' */
const { applyShotChanges } = require('./shot-changes.cjs')
const { requireText, characterReferenceUrl, snake } = require('../domain.cjs')
const { shotNumbers, shotSceneKey } = require('../shot-numbers.mjs')
const { sceneScript } = require('../agent-scene-revision.cjs')
const { normalizeShotImageMention, hasShotImageMention } = require('../shot-image-mention.mjs')
const { conciseShotGuidance } = require('../shot-prompt.cjs')
const { activeStates, workspaceChanged, shotVideoInputs } = require('./tools.cjs')

/** @param {T.ExecutorDeps} deps */
function createExecutor({
  scheduledExport,
  store,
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
  directory,
  ffmpeg,
}) {
  /** @param {T.Episode} episode @param {string} scope */
  function snapshot(episode, scope) {
    saveRevision(store, episode, {scope, label:'AI Agent 修改前', include_shots:scope === 'shots'})
  }

  /** @param {T.Action} action @param {(created: T.Episode) => void} checkpoint @returns {Promise<Partial<T.Action>>} */
  async function execute(action, checkpoint) {
    const { tool, text, name, episodeId, segmentId, attachmentId } = action
    const photoNotes = action.photoResearch?.notes
      ? `实拍资料中可沿用的细节：${action.photoResearch.notes}` : ''
    const researched = /** @param {number} max */ max => photoNotes ? `${text.slice(0, max - photoNotes.length - 1)}\n${photoNotes}` : text

    const episode = episodeId && domain.episode(episodeId)
    const ratio = action.ratio || episode?.project.aspect_ratio || '16:9'
    const segment = segmentId && episode?.segments.find(item => item.id === segmentId)
    if (segmentId && !segment) throw failure('镜头已删除或移出当前剧集', 409)
    const scriptUnchanged = ['insert_shots', 'replace_storyboard'].includes(tool)
      || action.scriptBefore === undefined || action.scriptBefore === (episode?.script || '')
    const scriptAlreadySaved = action.splitStoryboard && episode?.script === text
    // An appended image is a separate preview. It never writes the shot prompt.
    const promptChanged = action.promptBefore !== undefined && domain.cleanShotPrompt(action.promptBefore) !== (segment?.video_prompt || '')
    if (!scriptUnchanged && !scriptAlreadySaved
      || promptChanged && !(tool === 'shot_image' && action.append === true)
      || action.durationBefore !== undefined && action.durationBefore !== segment.duration_seconds
      || action.framingBefore !== undefined && action.framingBefore !== (segment.framing || '')
      || action.frameBefore !== undefined && action.frameBefore !== (segment.frame_url || '')) {
      throw failure(workspaceChanged, 409)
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
        const prompt = images.length ? await ai.multimodalText(instruction, images, false, { stage: '创作助手提示词润色' }) : await ai.text(instruction, false, { stage: '创作助手提示词润色' })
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
        const current = store.get('stage-' + episodeId)
        const previous = action.stageVersion && store.get(action.stageVersion)
        const unchanged = JSON.stringify(current?.shots[segmentId]) === JSON.stringify(previous?.shots[segmentId])
        const revision = unchanged && current ? current.revision : action.revision
        const response = await invoke(episodePath + '/stage3d/edits', { revision, segmentId, ...action.stagePlan })
        return {
          result: { episodeId, segmentId, step: 'stage3d', revision: response.revision },
          ...(response.job ? { task: { kind: 'job', id: response.job.id } } : {}),
        }
      }
      case 'post_shot': {
        const task = await invoke(segmentPath + '/videos/' + action.videoId + '/post', { instruction: text, lightCut: action.lightCut })
        return {
          task: { kind: 'job', id: task.id }, result: { episodeId, segmentId, step: 'shots' },
          rollback: { currentVideoId: rawSegment.current_video_id || null },
        }
      }
      case 'inspect_shot_appearance': {
        const video = store.get(action.videoId)
        if (video?.segment_id !== segmentId || !video.output_url) throw failure('原镜头视频已变更', 409)
        const inspection = job(episodeId, 'SHOT_APPEARANCE_REVIEW', async () => {
          const previous = episode.segments[episode.segments.indexOf(segment) - 1]
          const take = previous?.video
          const reviewPrevious = take?.output_url && take.id === previous.current_video_id && take.segment_id === previous.id
            && shotSceneKey(segment) && shotSceneKey(previous) === shotSceneKey(segment)
            ? { url: take.output_url, number: shotNumbers(episode.segments).get(previous.id), version: take.version_no,
                cast: previous.characters.map(person => person.name), brief: (take.prompt || previous.description || '').slice(0,550) } : undefined
          const shot = { ...domain.segment(segment, video.source_prompt || segment.video_prompt), reviewPrevious }
          const check = await inspectShotAppearance(shot, video, AbortSignal.timeout(210000), true, action.userRequest)
          const latest = store.get(video.id)
          if (latest?.output_url !== video.output_url) throw failure('原镜头视频已变更', 409)
          store.put('video', { ...latest, appearance_review: check }, segmentId)
          return { inspection: check }
        })
        return { task: { kind: 'job', id: inspection.id }, result: { episodeId, segmentId, step: 'shots' } }
      }
      case 'edit_film': {
        task = require('../film-edit/session.cjs').startEdit({episode,domain,store,ffmpeg,directory,ai,job,scheduledExport},action)
        return {task:{kind:'job',id:task.id},result:{episodeId,step:'film'}}
      }
      case 'produce_film': {
        const production = filmProduction.start(action)
        const singleShot = action.production.scope === 'range' && action.productionShots.length === 1
        return {
          task: { kind: 'job', id: production.id }, result: {
            episodeId,
            ...(singleShot ? { segmentId: action.productionShots[0].id, step: 'shots' } : { step: 'film' }),
          },
        }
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
          task = await invoke(episodePath + '/scripts/storyboard', { initialOnly: true, adjustment: action.storyboardInstruction })
          return { result: { episodeId, step: 'shots' }, task: { kind: 'job', id: task.id } }
        }
        return { result: { episodeId, step: 'script' }, rollback }
      }
      case 'edit_scene_title':
      case 'delete_scene_title':
      case 'add_scene_title': {
        const { addSceneTitle, editSceneTitle } = require('../film-timeline-captions.cjs')
        const deps = { episode, store, domain, directory, ffmpeg, readFilmSubtitles }
        const result = tool === 'add_scene_title' ? await addSceneTitle(deps, { segmentId, text }) : await editSceneTitle(deps, action)
        return { result: { episodeId, step:'film', ...result } }
      }
      case 'score_film': {
        const task = await invoke(episodePath + '/soundtrack', { mode:action.mode, captions:action.captions, musicForm:action.musicForm, text })
        return { result:{ episodeId, step:'film' }, task:{ kind:'job', id:task.id } }
      }
      case 'align_subtitles':
      case 'transcribe_subtitles': {
        const task = await invoke(episodePath + (tool === 'align_subtitles' ? '/subtitles/align' : '/subtitles/transcribe'), {})
        return { result: { episodeId, step: 'film' }, task: { kind: 'job', id: task.id } }
      }
      case 'edit_subtitles': {
        const rendered = await editFilmSubtitles(/** @type {T.Action & T.SubtitleEdit} */ (action))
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
            Object.assign(changes, { usePreviousTail: false, previousFrameAssetIds: [], previousFrames: [] })
            if ((videoSettings.first_frame_key || videoSettings.firstFrameKey)?.startsWith('previous')) {
              Object.assign(changes, { continuityMode: 'REFERENCE', firstFrameKey: '', firstFrameUrl: '' })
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
          domain.saveSegment(segmentId, {
            videoPrompt: prompt,
            ...(action.durationBefore != null ? { durationSeconds: action.duration } : {}),
            ...(action.continuityShotId !== undefined ? { independentOpening: action.continuityShotId === false } : {}),
            ...(action.framing ? {
              framing: action.framing,
              cameraAngle: !segment.camera_angle || segment.camera_angle === segment.framing ? action.framing : segment.camera_angle,
            } : {}),
            ...(Object.keys(changes).length ? { videoSettingsJson: { ...videoSettings, ...changes, ...snake(changes) } } : {}),
          })
        })
        return { result: { episodeId, segmentId, step: 'shots' }, rollback }
      }
      case 'storyboard': {
        if (episode.segments.length) throw failure('本集已有分镜，请在对话里指定要插入的位置', 409)
        const rollback = { script: episode.script || '', segments: store.list('segment', episodeId) }
        task = await invoke(episodePath + '/scripts/storyboard', { adjustment: text, initialOnly: true })
        return { task: { kind: 'job', id: task.id }, rollback }
      }
      case 'regroup_shots': {
        domain.applySceneLayout(episodeId, action.layout.after, action.layout.before)
        return { result: { episodeId, segmentId: action.layout.changes[0].id, step: 'shots' } }
      }
      case 'insert_shots': {
        const rollback = { segments: store.list('segment', episodeId) }
        const insertedIds = domain.insertShots(episodeId, action.beforeSegmentId ?? action.afterSegmentId, /** @type {T.ShotDraft[]} */ (action.drafts), action.layoutBefore, Boolean(action.beforeSegmentId))
        return { result: { episodeId, segmentId: insertedIds[0], insertedIds, step: 'shots' }, rollback }
      }
      case 'revise_scene': {
        const revision = /** @type {T.Action & T.SceneRevision & {scriptChange: T.Input}} */ (action)
        const insertedIds = domain.reviseScene(revision, sceneScript(revision)?.next)
        return { result: { episodeId, segmentId: action.drafts[0].id, insertedIds, step: 'shots' } }
      }
      case 'remove_shots':
      case 'rewrite_shot_prompts':
        return applyShotChanges(action,{domain,store,failure})
      case 'replace_storyboard': {
        domain.applyStoryboard(episodeId, {
          script: text, shots: /** @type {T.StoryboardInput['shots']} */ (action.drafts), targetSeconds: action.targetSeconds,
          preferredSeconds: episode.project.segment_duration_seconds, method: 'AGENT_STORYBOARD',
          expected: { script: action.scriptBefore, layout: action.layoutBefore },
        })
        return { result: { episodeId, segmentId: action.drafts[0].id, step: 'shots' } }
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
      case 'bind_prop': {
        const propId = store.transaction(() => saveProp({ store, domain, failure }, action))
        return { result: { episodeId, segmentId, step:'shots', propId } }
      }
      case 'create_prop': {
        checkProp({ store, domain, failure }, action)
        const result = { episodeId, segmentId, step:segmentId ? 'shots' : 'assets' }
        if (action.useOriginal) {
          const media = imageAsset(attachmentId)
          if (!media) throw failure('道具原图已失效', 422)
          return { result: { ...result, asset:{ id:media.id, url:media.url, mediaType:'image' } } }
        }
        const generated = await invoke(episodePath + '/workbench/media', {
          operation:'image', targetKind:'prop', confirm:true, name, prompt:text, aspectRatio:ratio, referenceMediaIds,
        })
        return { task: { kind:'job', id:generated.id }, result }
      }
      case 'scene':
        task = await invoke(episodePath + '/workbench/media', {
          operation: 'image', targetKind: 'scene', confirm: true,
          name, prompt: researched(4000), aspectRatio: ratio, referenceMediaIds, segmentId,
        }, { deferFrameBinding: Boolean(segmentId), searchPublic: false })
        break
      case 'add_shot_image': {
        const media = imageAsset(attachmentId)
        await invoke(episodePath + '/workbench/images/' + segmentId, { kind: 'frame', mediaId: media.id, append: true })
        return { result: { asset: { id: media.id, url: media.url, mediaType: 'image' } } }
      }
      case 'shot_image': {
        task = await invoke(segmentPath + '/regenerate', {
          sourcePrompt: promptChanged ? undefined : action.sourcePrompt, instruction: researched(2000), referenceAssetId: attachmentId,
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
        ].filter(Boolean).join('\n'), {
          stage: '创作助手生图', size,
          references: await Promise.all((refs ? refs.map(ref => imageAsset(ref.id)) : [reference].filter(Boolean)).map(imageInput)),
          ...(isCover ? { persist: /** @param {Uint8Array} bytes */ bytes => saveCover(bytes, ratio) } : {}),
        }), isCover ? { destination: action.destination, aspectRatio: ratio, references: refs || [] } : undefined)
        break
      }
      case 'video': {
        const options = videoModels()
        const model = options.models.find(item => item.model_name === (action.modelName || options.default_model))
        if (!model) throw failure('请先在「AI 接口」配置视频模型', 422)
        const preferredDuration = segment?.duration_seconds || 5
        const durationSeconds = action.duration || /** @type {number[]} */ (model.duration_seconds).reduce((best, seconds) =>
          Math.abs(seconds - preferredDuration) < Math.abs(best - preferredDuration) ? seconds : best)
        if (!model.duration_seconds.includes(durationSeconds)) throw failure('所选视频模型不支持这个时长，请重新指定', 422)
        const source = imageAsset(attachmentId)
        const rollback = { segmentId: segment?.id || null, currentVideoId: rawSegment?.current_video_id || null, segmentStatus: rawSegment?.status || 'DRAFT' }
        /** @type {T.VideoInput} */
        const payload = {
          modelName: model.model_name, resolution: action.resolution || options.default_resolution,
          aspectRatio: ratio, durationSeconds, prompt: text, sourcePrompt: text,
          instruction: action.repairOf ? action.inputRevision : undefined, reviewContext: action.reviewContext,
          ...(action.repairTier ? { vgenvTier: action.repairTier } : {}),
          directed: Boolean(segment && action.modelName), candidateOnly: action.candidateOnly,
          useCharacterReferences: Boolean(action.videoInputs?.lookChoices?.length || segment?.characters.some(c => c.role_type !== 'EXTRA' && characterReferenceUrl(c))),
          useSceneReference: Boolean(segment?.scene?.reference_url),
          useCurrentFrame: !source && Boolean(segment?.frame_url), useOriginalPrompt: true, generateAudio: Boolean(model.supports_audio),
          ...action.videoInputs,
          customReferenceAssetId: segment ? source?.id || action.videoInputs?.customReferenceAssetId : null,
          referenceAssetIds: !segment && source ? [source.id] : [],
        }
        // Failed preflight cards from older builds discarded all previous stills.
        if (segment && action.status === 'FAILED' && action.inputRevision && !action.repairOf && action.continuityShotId === false
          && !payload.firstFrameUrl && !payload.previousFrameAssetIds?.length) {
          const saved = shotVideoInputs(segment, {}, true, model.provider_key)
          payload.previousFrameAssetIds = saved.previousFrameAssetIds.filter(/** @param {string} id */ id =>
            segment.video?.reference_assets_json?.some(ref => ref.media_asset_id === id))
        }
        const key = action.repairOf ? action.id + '/repair/' + action.repairOf : action.id
        const video = await generateVideo(segmentId, payload, !segment, action.continuity, key)
        return { task: { kind: 'video', id: video.id }, rollback }
      }
      default:
        throw failure('当前操作不可用', 422)
    }
    return { task: { kind: 'job', id: task.id } }
  }

  /** @param {T.Action} action @param {T.VisibleAction} resolved */
  function revertAction(action, resolved) {
    const { tool, episodeId, segmentId, rollback } = action
    if (!rollback && !['scene', 'image', 'shot_image'].includes(tool)) return
    store.transaction(() => {
      if (tool === 'shot_image' && segmentId) {
        /** @type {T.Shot} */
        const current = store.get(segmentId)
        if (!current) return
        const assetId = resolved.asset?.id
        const assetUrl = resolved.asset?.url
        const previousFrame = rollback?.frameUrl ?? action.frameBefore ?? ''
        if (action.append) {
          const matchesAdded = /** @param {T.ShotImageRef} item */ item => (assetId && item.media_id === assetId) || (assetUrl && item.url === assetUrl)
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
        /** @type {T.Shot} */
        const current = store.get(segmentId)
        const prev = rollback.segment
        if (current) {
          store.put('segment', {
            ...current,
            video_prompt: prev.video_prompt,
            ...(action.durationBefore != null ? { duration_seconds: prev.duration_seconds } : {}),
            ...(action.framing ? { framing: prev.framing, camera_angle: prev.camera_angle } : {}),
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

  return { snapshot, execute, revertAction }
}

module.exports = { createExecutor }
