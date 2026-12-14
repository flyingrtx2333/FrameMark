// @ts-check
/** @import * as T from '../../shared/types/services.d.ts' */
const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { packEpisode } = require('../episode-transfer.mjs')
const { requireText, characterReferenceUrl } = require('../domain.cjs')
const { appendProductionRules } = require('../production-rules.cjs')
const { isLocal } = require('../local-h3.cjs')
const { removeRetentionAnalysis, referenceFields, textFields } = require('../h3-prompt.cjs')
const { creativeScriptRequest, castExtractionRequest, parseCreativeScript } = require('../creative-script.cjs')
const { storyboardRequest, parseStoryboard, draftStoryboard, castDirectionImages } = require('../storyboard.cjs')
const { characterNameIndex } = require('../shot-prompt.cjs')
const { filmBypassKey } = require('../film-shot-participation.mjs')
/** @param {T.EpisodesRoutesDeps} deps */
function createEpisodesRoutes({
  UNHANDLED,
  store,
  domain,
  directory,
  ffmpeg,
  filmAudioTypes,
  settings,
  isClosing,
  ai,
  job,
  upload,
  saveMedia,
  h3Asset,
  rulesFor,
  videoModels,
  projectVisualStyle,
  withProjectWritingInstruction,
  writeDirection,
  directShotPrompt,
  queueCastPortrait,
  sceneVersionForImage,
  bindSceneReference,
  produceSceneImage,
  selectedCastImage,
  generateCharacterSheet,
  bindWorkbenchImage,
  submitShotRife,
  submitVideoUpscale,
  startComicAnalysis,
  requireFilmExport,
  filmSubtitleSource,
  hasSavedFilmSubtitles,
  filmExportJobs,
  completedFilmExport,
  scheduledExport,
  rifeRemote,
  failure,
}) {
  return /** @param {string} method @param {URL} url @param {string[]} parts @param {T.Input} data */ async function handleEpisodesRoute(method, url, parts, data, { deferFrameBinding = false, searchPublic = true } = {}) {
    if (parts[2] !== 'episodes') return UNHANDLED
    const id = parts[3]
    const suffix = parts[4]
    if (!suffix) {
      const result = domain.episode(id)
      return url.searchParams.get('compact') === 'true' ? packEpisode(result) : result
    }
    const episode = domain.require(id, 'episode')
    if (suffix === 'video-interpolations' && method === 'POST') return submitShotRife(id, /** @type {T.RifeRequest} */ (data))
    if (suffix === 'video-upscales' && method === 'POST') return submitVideoUpscale(episode, /** @type {T.UpscaleRequest} */ (data))
    if (suffix === 'shot-video-state' && method === 'GET') {
      return store.db.prepare(`
        SELECT s.id AS segment_id, json_extract(s.body, '$.current_video_id') AS current_id,
          json_extract(s.body, '$.duration_seconds') AS duration_seconds,
          (SELECT v.id FROM documents v WHERE v.kind = 'video' AND v.parent = s.id
            AND json_extract(v.body, '$.status') IN ('PENDING','SUBMITTING','QUEUED','RUNNING')
            AND (json_extract(v.body, '$.agent_action_id') IS NOT NULL OR json_extract(v.body, '$.cloud_h3_provider') IS NOT NULL
              OR json_extract(v.body, '$.billing_mode') = 'LOCAL_H3' OR json_extract(v.body, '$.production_job_id') IS NOT NULL)
            ORDER BY v.updated DESC LIMIT 1) AS active_id
        FROM documents s WHERE s.kind = 'segment' AND s.parent = ?
      `).all(id)
    }
    if (suffix === 'comic-analysis' && method === 'POST') return startComicAnalysis(episode)
    if (suffix === 'script' && method === 'PUT') return domain.saveScript(id, data)
    if (suffix === 'scripts' && ['analyze', 'generate', 'storyboard', 'cast'].includes(parts[5]) && method === 'POST') {
      if (store.list('job', id).some((task) => ['SCRIPT_GENERATE', 'STORYBOARD_GENERATE', 'CAST_ANALYSIS'].includes(task.job_type) && ['PENDING', 'RUNNING'].includes(task.status))) {
        throw failure('本集已有创作任务正在进行', 409)
      }
      const analyzing = parts[5] === 'analyze'
      if (analyzing && !(data.storyboard === true && settings().textModel && settings().baseUrl)) return domain.analyze(id, data)
      const project = domain.require(episode.project_id, 'project')
      const adjustment = typeof data.adjustment === 'string' ? data.adjustment.trim().slice(0, 4000) : ''
      /** @type {import('../../shared/types/domain.d.ts').CastMemberRecord[]} */
      let projectCast = store.list('cast', episode.project_id)
      const projectNames = characterNameIndex(projectCast)
      const cast = projectCast.map(({ id: castId, extracted_name, aliases, description, looks }) => ({
        name: extracted_name,
        aliases: aliases?.filter((name) => projectNames.get(name)?.id === castId),
        description,
        looks: looks?.map(({ name, description: lookDesc }) => ({ name, description: lookDesc })),
      }))
      const idea = project.idea || project.summary || ''
      const revisingCast = parts[5] === 'cast'
      const storyboardOnly = parts[5] === 'storyboard'
      const initialScriptOnly = parts[5] === 'generate' && data.initialScriptOnly === true
      const preferredSeconds = Math.min(15, Math.max(4, Number(data.segmentDurationSeconds) || project.segment_duration_seconds || 8))
      const targetSeconds = Math.round(Math.min(600, Math.max(4, Number(data.targetDurationSeconds) || project.target_duration_seconds || 60)))
      const shotCount = Math.min(Math.floor(targetSeconds / 4), Math.max(Math.ceil(targetSeconds / 15), Math.round(Number(data.segmentCount) || targetSeconds / preferredSeconds)))
      const before = store.list('segment', id)
      if (storyboardOnly && data.initialOnly === true && before.length) throw failure('本集已有分镜，请选择插入位置', 409)
      if (initialScriptOnly && (episode.script?.trim() || before.length)) throw failure('本集已有剧本或分镜', 409)
      const referenceVersions = !storyboardOnly && Array.isArray(data.characterVersionIds)
        ? [...new Set(data.characterVersionIds)].map((versionId) => domain.require(versionId, 'character-version'))
          .filter((version) => characterReferenceUrl(version)).map((version) => ({
            id: version.id, name: store.get(version.character_id)?.name, description: version.identity_prompt || '',
          }))
        : []
      const shotVersion = () => JSON.stringify(store.list('segment', id).map((item) => [item.id, item.updated_at]))
      const previousVersion = shotVersion()
      let expectedEpisodeUpdate = episode.updated_at
      const references = (Array.isArray(data.referenceAssetIds) ? data.referenceAssetIds.slice(0, 12) : [])
        .map((assetId) => store.get(assetId))
        .filter((item) => item?.url && item.mime_type?.startsWith('image/'))
        .map((item) => ({ url: item.url, label: '创作参考' }))
      const storyboardType = storyboardOnly ? 'STORYBOARD_GENERATE' : 'SCRIPT_GENERATE'
      return job(id, revisingCast ? 'CAST_ANALYSIS' : storyboardType, async (initial) => {
        let script = episode.script
        /** @type {T.CastInput[]} */ let characters
        let title
        if (revisingCast || analyzing) {
          if (analyzing) script = requireText(data.content || script, '剧本')
          const shots = revisingCast ? before.map((shot) => ({ number: shot.segment_index, description: shot.description })) : []
          const request = castExtractionRequest({ idea, script: requireText(script, '剧本'), adjustment, cast, shots })
          characters = parseCreativeScript(await ai.text(withProjectWritingInstruction(request, project), true)).characters
        } else if (storyboardOnly) {
          requireText(script, '剧本')
        } else {
          const request = creativeScriptRequest({
            idea: requireText(data.brief || data.idea || data.instruction || data.content || idea, '创作想法'),
            currentScript: adjustment ? script : '', adjustment, targetSeconds, cast, nameProject: initialScriptOnly || data.autoTitle === true, referenceVersions,
          })
          const scriptRequest = withProjectWritingInstruction(request, project)
          const output = references.length ? await ai.multimodalText(scriptRequest, references, true) : await ai.text(scriptRequest, true)
          const generated = parseCreativeScript(output, true, { nameProject: initialScriptOnly || data.autoTitle === true, referenceVersions })
          script = generated.script
          characters = generated.characters
          title = generated.title
        }
        const ensureCurrent = () => {
          if (isClosing() || store.get(id)?.updated_at !== expectedEpisodeUpdate || (!revisingCast && shotVersion() !== previousVersion)) {
            throw failure('剧本或分镜已变化，请基于当前版本重试', 409)
          }
        }
        ensureCurrent()
        if (revisingCast) return domain.applyCastReview(id, characters, adjustment)
        if (initialScriptOnly || (data.agentSubmissionId && !storyboardOnly)) {
          const saved = domain.applyInitialScript(id, { script, characters, title, expectedTitle: project.title, targetSeconds, preferredSeconds })
          if (initialScriptOnly) return saved
          expectedEpisodeUpdate = store.get(id).updated_at
          projectCast = store.list('cast', episode.project_id)
        }
        store.put('job', {
          ...store.get(initial.id), progress: storyboardOnly ? 25 : 55, message: '正在逐镜编写分镜提示词',
          ...(storyboardType === 'SCRIPT_GENERATE' ? { result_json: { content: script } } : {}),
        }, id)
        const scenes = [...new Map(before.map((shot) => [shot.scene_key, { location: shot.location, timeOfDay: shot.time_of_day }])).values()]
        const sceneImages = new Map()
        for (const shot of before) {
          const sceneUrl = store.get(shot.scene_version_id)?.reference_url
          if (sceneUrl) sceneImages.set(sceneUrl, { url: sceneUrl, label: [shot.location, shot.time_of_day, '场景参考'].filter(Boolean).join(' · ') })
        }
        const boundPeople = projectCast.map((item) => domain.cast(item))
        /** @type {Map<string, T.Cast>} */ const boundCast = characterNameIndex(boundPeople)
        const storyboardCast = (characters || cast).map((item) => {
          const bound = [item.name, ...(item.aliases || [])].map((name) => boundCast.get(name)).find(Boolean)
          const hasReference = Boolean(characterReferenceUrl(bound))
          return {
            name: item.name, aliases: item.aliases, hasReference, description: hasReference ? undefined : item.description,
            looks: item.looks?.map((look) => {
              const hasLookReference = Boolean(characterReferenceUrl(bound?.looks.find((candidate) => candidate.name === look.name)))
              return { name: look.name, hasReference: hasLookReference }
            }),
          }
        })
        const plan = {
          script, sourceBrief: idea?.slice(0, 30000), cast: storyboardCast, scenes, style: projectVisualStyle(episode.project_id),
          aspectRatio: project.aspect_ratio, resolution: videoModels().default_resolution,
          directorStyle: typeof data.directorStyle === 'string' ? data.directorStyle.slice(0, 120) : '',
          targetSeconds, shotCount, preferredSeconds, adaptive: data.adaptive === true, adjustment,
        }
        const request = withProjectWritingInstruction(appendProductionRules(storyboardRequest(plan), rulesFor('storyboard', script)), project)
        let shots
        let methodUsed = 'AI_STORYBOARD'
        const boardImages = [...references, ...castDirectionImages(boundPeople), ...sceneImages.values()]
        const generateBoard = /** @param {string} prompt */ (prompt) => writeDirection(prompt, boardImages, { signal: AbortSignal.timeout(6 * 60_000) })
        try {
          shots = parseStoryboard(await generateBoard(request), plan)
        } catch {
          ensureCurrent()
          store.put('job', { ...store.get(initial.id), progress: 68, message: '正在重试读取分镜' }, id)
          try {
            shots = parseStoryboard(await generateBoard(request + '\n上次未取得可读取的镜头。请只输出包含 shots 的完整 JSON。'), plan)
          } catch (error) {
            ensureCurrent()
            if (before.length && settings().baseUrl && settings().textModel) throw failure('重新生成分镜失败：' + error.message, 502)
            shots = draftStoryboard(plan)
            methodUsed = 'LOCAL_PARAGRAPHS'
          }
        }
        ensureCurrent()
        const storyboard = domain.applyStoryboard(id, { script, characters, shots, adjustment, targetSeconds, preferredSeconds, method: methodUsed })
        const portraitCandidates = []
        if (data.agentSubmissionId && data.generateCharacterImages === true) {
          const outfits = Array.isArray(data.characterOutfits) ? data.characterOutfits : []
          for (const person of domain.episode(id).cast) {
            const outfit = outfits.find((item) => item.versionId === person.character_version_id || item.name === person.extracted_name)?.outfit
            if (person.role_type === 'EXTRA' || (characterReferenceUrl(person) && !outfit)) continue
            portraitCandidates.push({
              id: person.id, name: person.extracted_name, role: person.role_type,
              versionId: person.character_version_id || null,
              instruction: outfit ? `保持同一人物的脸型、五官、年龄、发型与身份特征。仅更换这版造型：${outfit}`.slice(0, 4000) : '',
            })
          }
        }
        return { ...storyboard, character_count: (characters || cast).length, portrait_candidates: portraitCandidates }
      }, data.agentSubmissionId ? { agent_submission_id: data.agentSubmissionId } : undefined)
    }
    if (suffix === 'segments' && parts.length === 5 && method === 'POST') return domain.newSegment(id, data)
    if (suffix === 'segments' && parts[5] === 'order' && method === 'PUT') return domain.reorderSegments(id, /** @type {T.OrderInput} */ (data))
    if (suffix === 'cast' && parts[6] === 'generate-character') return queueCastPortrait(episode, parts[5], data)
    if (suffix === 'segments' && parts[5] === 'ai-write') {
      const fullEpisode = domain.episode(id)
      const selected = fullEpisode.segments.filter((item) => !data.segmentIds?.length || data.segmentIds.includes(item.id))
      const instruction = typeof data.instruction === 'string' ? data.instruction.trim() : ''
      const format = isLocal(settings()) ? '用英文输出 MiniMax H3 提示词，以字段名和冒号分段。有参考素材仅用 ' + referenceFields.join('、') + '，纯文本仅用 ' + textFields.join('、') + '。在主体定义中说明实际 <Picture N> 或 <Video N>。从 [Shot 1] 开始描述，用 <d> 保留原语言对白。' : ''
      return job(id, 'SEGMENT_AI_WRITE', async () => {
        const proposals = []
        for (const shot of selected) {
          const target = Array.isArray(data.segmentContexts) && data.segmentContexts.find((item) => item?.segmentId === shot.id)
          const plan = await directShotPrompt({ episode: fullEpisode, shot, source: shot.video_prompt || shot.description, instruction, format, target })
          const prompt = removeRetentionAnalysis(plan.videoPrompt)
          proposals.push({ segment_id: shot.id, video_prompt: prompt, description: prompt, framing: plan.framing })
        }
        return { proposals }
      })
    }
    if (suffix === 'segment-scenes' && method === 'PUT') {
      const shots = /** @type {string[]} */ (data.segmentIds || []).map((segmentId) => domain.require(segmentId, 'segment'))
      if (shots.some((shot) => shot.episode_id !== id)) throw failure('镜头不属于当前剧集', 422)
      if (shots.length) {
        store.transaction(() => {
          const sceneVersionId = data.mediaId ? sceneVersionForImage(data.mediaId, shots[0]) : (data.sceneVersionId || null)
          for (const shot of shots) bindSceneReference(shot, sceneVersionId)
        })
      }
      return domain.episode(id)
    }
    if (suffix === 'workbench') {
      if (parts[5] === 'assets' && parts[6] === 'attach' && method === 'POST') {
        const source = store.get(data.id)
        let assetUrl
        let media
        if (data.category === 'character' && source) {
          const versions = store.list('character-version', source.id)
            .filter((item) => item.face_url || item.contact_sheet_url)
            .sort((a, b) => b.version_no - a.version_no)
          const version = data.variantId ? versions.find((item) => item.id === data.variantId) : versions[0]
          assetUrl = version?.face_url || version?.contact_sheet_url
          if (assetUrl && data.kind === 'character') return { url: assetUrl, characterVersionId: version.id }
        } else if (data.category === 'scene' && source) {
          assetUrl = source.reference_url
        } else if (data.category === 'project-character' && source?.project_id === episode.project_id) {
          const cast = domain.cast(source)
          assetUrl = cast.face_url || cast.contact_sheet_url
        } else if (['storyboard', 'media'].includes(data.category)) {
          media = source
        }
        if (assetUrl) media = store.mediaForUrl(assetUrl)
        if (!media?.url || !media.mime_type?.startsWith('image/')) throw failure('素材没有可用图片', 404)
        return media
      }
      if (parts.length === 5) {
        const current = store.get('workbench-' + id) || { id: 'workbench-' + id, episode_id: id, revision: 0, data: {} }
        if (method !== 'PUT' && method !== 'PATCH') return current
        if (Number(data.revision) !== current.revision) throw failure('编辑版本已变化，请重新打开项目', 409)
        const filmOnly = method === 'PATCH'
        if (filmOnly && (!data.film || typeof data.film !== 'object' || Array.isArray(data.film))) throw failure('剪辑草稿无效', 422)
        const saved = store.put('workbench', {
          ...current, revision: current.revision + 1,
          data: filmOnly ? { ...current.data, film: data.film } : data.data,
        }, id)
        return filmOnly ? { revision: saved.revision } : saved
      }
      if (parts[5] === 'history') {
        if (!parts[6]) {
          const summary = url.searchParams.get('summary') === 'true'
          if (method === 'POST') {
            const saved = store.put('revision', {
              ...data, episode_id: id, content: data.content || episode.script || '',
              snapshot: domain.episode(id), workbench: store.get('workbench-' + id),
            }, id)
            return summary ? { id: saved.id } : saved
          }
          const scope = url.searchParams.get('scope')
          return { items: summary ? store.revisionList(id, scope) : store.list('revision', id).filter((item) => !scope || item.scope === scope) }
        }
        const revision = domain.require(parts[6], 'revision')
        if (revision.episode_id !== id) throw failure('历史记录不属于当前剧集', 422)
        if (parts[7] === 'restore') {
          if (revision.scope === 'shots' && revision.scene_layout) {
            domain.applySceneLayout(id, revision.scene_layout)
            return domain.episode(id)
          }
          if (!['script', 'shots', 'assets', 'film'].includes(revision.scope)) throw failure('此历史类型暂不支持恢复', 422)
          if (revision.scope !== 'script' && !revision.snapshot) throw failure('此历史记录不包含可恢复快照', 422)
          if (revision.scope === 'film' && !revision.workbench) throw failure('此历史记录不包含剪辑草稿', 422)
          store.transaction(() => {
            store.put('revision', {
              episode_id: id, scope: revision.scope, label: '恢复前自动保存', content: episode.script || '',
              snapshot: domain.episode(id), workbench: store.get('workbench-' + id),
              include_shots: revision.include_shots, restore_target_duration: revision.restore_target_duration,
            }, id)
            if (revision.scope === 'script') domain.saveScript(id, { content: revision.content || revision.snapshot?.script || '' })
            if (revision.scope === 'shots' || (revision.scope === 'script' && revision.include_shots)) {
              for (const segment of store.list('segment', id)) store.delete(segment.id)
              for (const segment of revision.snapshot.segments || []) store.put('segment', segment, id)
            }
            if (revision.restore_target_duration && revision.snapshot?.project?.target_duration_seconds != null) {
              const project = domain.require(episode.project_id, 'project')
              store.put('project', { ...project, target_duration_seconds: revision.snapshot.project.target_duration_seconds })
            }
            if (revision.scope === 'assets') {
              for (const cast of store.list('cast', episode.project_id)) store.delete(cast.id)
              for (const cast of revision.snapshot.cast || []) store.put('cast', cast, episode.project_id)
              const project = domain.require(episode.project_id, 'project')
              store.put('project', { ...project, active_style_version_id: revision.snapshot.project?.active_style_version_id || null })
            }
            if (revision.scope === 'assets' && revision.include_shots) {
              const existing = new Set(store.list('segment', id).map((shot) => shot.id))
              for (const shot of revision.snapshot.segments || []) if (existing.has(shot.id)) domain.saveSegment(shot.id, { characterIds: shot.character_ids || [], characterLookIds: shot.character_look_ids || {} })
            }
            if (revision.workbench) {
              const current = store.get('workbench-' + id)
              store.put('workbench', { ...revision.workbench, revision: (current?.revision || 0) + 1 }, id)
            }
          })
          return domain.episode(id)
        }
        return revision
      }
      if (parts[5] === 'voices' && parts[6] === 'upload') {
        if (!['.mp3', '.wav'].includes(data.extension) || data.bytes.length > 10 * 1024 * 1024) throw failure('请上传 10MB 以内的 MP3 或 WAV 音频')
        const source = await upload(data)
        return require('../film.cjs').extractAudio({ url: source.url, store, directory, ffmpeg })
      }
      if (parts[5] === 'media' && method === 'POST' && data.operation === 'extract_audio') {
        const video = domain.require(data.videoId, 'video')
        if (video.episode_id !== id) throw failure('视频不属于当前剧集')
        return job(id, 'MEDIA_AUDIO', () => require('../film.cjs').extractAudio({ url: video.output_url, store, directory, ffmpeg }))
      }
      if (parts[5] === 'media' && method === 'POST' && data.operation === 'image' && data.targetKind === 'scene') {
        if (data.confirm !== true) throw failure('请确认生成场景图', 422)
        const target = deferFrameBinding ? domain.require(data.segmentId, 'segment') : null
        if (target && target.episode_id !== id) throw failure('镜头不属于当前剧集', 422)
        return job(id, 'SCENE_IMAGE', (_initial, update) => produceSceneImage({
          projectId: episode.project_id, name: requireText(data.name || data.prompt, '场景名称', 4000),
          instruction: requireText(data.prompt, '场景描述', 4000), aspectRatio: data.aspectRatio,
          referenceVersionId: data.referenceVersionId, referenceMediaId: data.referenceMediaIds?.[0], searchPublic,
        }, update), target ? { segment_id: target.id, deferred_frame_binding: true, append: true } : undefined)
      }
      if (parts[5] === 'media' && method === 'POST' && data.operation === 'image' && data.targetKind === 'character') {
        if (data.confirm !== true) throw failure('请确认生成角色三视图', 422)
        const cast = store.get(data.target)
        if (cast && cast.project_id !== episode.project_id) throw failure('角色不属于当前剧集', 422)
        const identity = requireText(data.prompt || cast?.description || cast?.extracted_name || data.target, '角色设定', 4000)
        const style = projectVisualStyle(episode.project_id)
        const referenceId = data.referenceMediaIds?.[0]
        return job(id, 'CHARACTER_IMAGE', async (_initial, update) => {
          let reference
          if (referenceId) {
            const item = selectedCastImage({ faceMediaId: referenceId })
            if (item.size > 10 * 1024 * 1024) throw failure('角色参考图不能超过 10MB', 422)
            const file = h3Asset(item.url, 'image')
            reference = { bytes: await file.read(), mimeType: item.mime_type.split(';')[0], filename: 'character' + file.extension }
          }
          return generateCharacterSheet(identity, style, reference, update)
        })
      }
      if (parts[5] === 'film-assets') {
        if (method !== 'POST') return { items: store.list('film-asset', id) }
        const isAudio = Object.hasOwn(filmAudioTypes, data.extension)
        if (url.searchParams.get('kind') === 'audio' && !isAudio) throw failure('请选择音频文件', 422)
        if (url.searchParams.get('kind') === 'visual' && isAudio) throw failure('请选择视频或图片文件', 422)
        const isVideo = ['.mp4', '.webm'].includes(data.extension)
        if (!isVideo && !isAudio && !['.jpg', '.jpeg', '.png', '.webp'].includes(data.extension)) throw failure('请选择视频、图片或音频文件', 422)
        let duration
        if (isAudio || isVideo) {
          if (!ffmpeg) throw failure('本地媒体引擎未安装', 503)
          const scratch = await fsp.mkdtemp(path.join(directory, 'film-import-'))
          try {
            const source = path.join(scratch, 'source' + data.extension)
            await fsp.writeFile(source, data.bytes)
            const info = await require('../film.cjs').probeMedia(ffmpeg, source)
            if (isAudio && (!info.hasAudio || !info.duration || info.duration > 900)) throw failure('无法读取音频，或音频超过 15 分钟', 422)
            if (isVideo && (!info.width || !info.height || !info.duration)) throw failure('无法读取视频', 422)
            duration = info.duration
          } finally { await fsp.rm(scratch, { recursive: true, force: true }) }
        }
        const media = await upload(data)
        return store.put('film-asset', { ...media, id: randomUUID(), episode_id: id, kind: isAudio ? 'audio' : isVideo ? 'video' : 'image', duration }, id)
      }
      if (parts[5] === 'film-exports') {
        return {
          items: store.list('job', id).filter((item) => item.job_type === 'VIDEO_EXPORT' && item.status === 'DONE').map((item) => ({
            ...item, ...item.result_json, url: item.result_json?.output_url, kind: 'video', exportId: item.id,
            duration: item.result_json?.duration_seconds,
            name: [item.result_json?.burned_subtitle_url ? '带字幕成片' : '成片',
              item.production_shots?.length && item.production_shots[0].number + ' 至 ' + item.production_shots.at(-1).number,
              new Date(item.created_at).toLocaleString('zh-CN')].filter(Boolean).join(' · '),
          })),
        }
      }
      if (parts[5] === 'images' && method === 'POST') return bindWorkbenchImage(id, parts[6], data)
    }
    if (suffix === 'covers') {
      if (method === 'GET') return { items: store.list('cover', id) }
      if (data.confirmGenerate !== true || !data.imageData?.startsWith('data:image/png;base64,')) throw failure('请选择封面画面', 422)
      return job(id, 'COVER_POSTER', async () => {
        const bytes = Buffer.from(data.imageData.slice('data:image/png;base64,'.length), 'base64')
        if (bytes.length > 10 * 1024 * 1024) throw failure('封面图片不能超过 10MB')
        const media = await saveMedia(bytes, '.png', 'image/png')
        return domain.bindEpisodeCover(id, media.id, { title: requireText(data.title, '封面标题', 120), frameTime: Number(data.frameTimeSeconds) || 0 })
      })
    }
    if (suffix === 'subtitles' && method === 'POST') throw failure('请在短片时间线添加字幕', 410)
    if (suffix === 'storyboard-previews' && method === 'POST') {
      const snapshot = domain.episode(id)
      if (!snapshot.segments.length || snapshot.segments.length > 200) throw failure('预演需要 1 至 200 个分镜', 422)
      if (store.list('job', id).some((item) => item.job_type === 'STORYBOARD_PREVIEW' && ['PENDING', 'RUNNING'].includes(item.status))) throw failure('正在导出预演', 409)
      const workbench = store.get('workbench-' + id)?.data
      return job(id, 'STORYBOARD_PREVIEW', (_current, update) => require('../film.cjs').exportStoryboardPreview({
        episode: snapshot, settings: workbench?.storyboardPreview, images: workbench?.images, subtitles: data.subtitles === true, store, directory, ffmpeg, onProgress: /** @param {Partial<T.Job>} patch */ (patch) => update(patch),
      }))
    }
    if (suffix === 'exports' && parts[6] === 'subtitles' && method === 'POST') {
      const exported = requireFilmExport(id, parts[5])
      const source = filmSubtitleSource(exported)
      const result = exported.result_json
      const savedTrack = hasSavedFilmSubtitles(result)
      if (!savedTrack) throw failure('请先在短片时间线添加字幕', 422)
      if (result.burned_subtitle_url === savedTrack) return exported
      const exports = filmExportJobs(id)
      const active = exports.find((item) => ['PENDING', 'RUNNING'].includes(item.status))
      if (active?.payload_json?.subtitleSourceId === source.id) return active
      if (active) throw failure('正在导出成片，请稍后重试', 409)
      const latest = completedFilmExport(exports)
      const latestResult = latest?.result_json
      if (latest?.payload_json?.subtitleSourceId === source.id && hasSavedFilmSubtitles(latestResult)
        && latestResult.burned_subtitle_url === latestResult.subtitle_url
        && savedTrack === latestResult.subtitle_url) return latest
      const media = h3Asset(source.result_json.output_url, 'video')
      const { burnFilmSubtitles } = require('../film.cjs')
      return job(id, 'VIDEO_EXPORT', async (_current, update) => {
        await fsp.access(path.join(directory, 'media', path.basename(savedTrack)))
          .catch(() => { throw new Error('字幕文件缺失，请重新导入') })
        const subtitle = {
          subtitle_url: savedTrack, subtitle_source: result.subtitle_source,
          subtitle_status: result.subtitle_status, subtitle_cue_count: result.subtitle_cue_count,
        }
        const video = await burnFilmSubtitles({
          source: media.file, subtitle: subtitle.subtitle_url, duration: result.duration_seconds, directory, store, ffmpeg, encoder: source.result_json.encoder,
          onProgress: /** @param {Partial<T.Job>} patch */ (patch) => update({ ...patch, progress: Math.round(patch.progress * 0.99) }),
        })
        return { ...source.result_json, ...subtitle, ...video }
      }, { ...source.payload_json, subtitleSourceId: source.id })
    }
    if (suffix === 'export-preview' && method === 'POST') {
      const fullEpisode = domain.episode(id)
      try {
        return await require('../film.cjs').previewFilmExport({ episode: fullEpisode, film: data.film, store, directory, ffmpeg })
      } catch (error) {
        if (error.code) throw failure('无法读取导出素材', 422)
        throw failure(error.message, 422)
      }
    }
    if (suffix === 'exports') {
      if (data.confirmExport !== true) throw failure('请确认导出', 422)
      const snapshot = domain.episode(id)
      if (snapshot.jobs.some((item) => item.job_type === 'VIDEO_EXPORT' && item.payload_json?.subtitleSourceId
        && ['PENDING', 'RUNNING'].includes(item.status))) throw failure('正在添加字幕，请稍后重试', 409)
      const videos = snapshot.segments.filter((shot) => shot.film_bypassed !== true && shot.video?.output_url).map((shot) => ({ video_id: shot.video.id }))
      return job(id, 'VIDEO_EXPORT', (_current, update) => scheduledExport({
        episode: snapshot, film: data.film, store, directory, ffmpeg, remote: data.film?.rifeFps ? rifeRemote() : null, onProgress: /** @param {Partial<T.Job>} patch */ (patch) => update(patch),
      }), {
        videos, ...(data.film?.exportRange ? { export_range: data.film.exportRange } : {}),
        film_bypass_key: filmBypassKey(snapshot.segments),
        film_revision: typeof data.film?.revision === 'string' ? data.film.revision : null,
      })
    }
    return UNHANDLED
  }
}

module.exports = { createEpisodesRoutes }
