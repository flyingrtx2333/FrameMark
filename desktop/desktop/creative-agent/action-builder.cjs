// @ts-check
/** @import * as T from '../services/types' */
const { randomUUID } = require('node:crypto')
const { adjustmentFields } = require('../film-edit/adjustment.cjs')
const { readLightCut } = require('../film-light-cut.cjs')
const { requireText, shotLayout, projectAspectRatios, characterReferenceUrl } = require('../domain.cjs')
const { propLibrary } = require('../shot-props.cjs')
const { normalizeVideoModelName } = require('../vgenv-model.mjs')
const { planSceneRevision } = require('../agent-scene-revision.cjs')
const { planSceneLayout } = require('../scene-layout.cjs')
const { productionRange } = require('../agent-film-production.cjs')
const { normalizeShotImageMention } = require('../shot-image-mention.mjs')
const { shotPromptDialogue, readStoredShotDialogue, formatStoryboardPrompt } = require('../shot-prompt.cjs')
const { planSubtitleEdits } = require('../subtitle-cues.cjs')
const stageAssistant = require('../stage/assistant.cjs')
const { tools, shotTools, sceneTitleTools, timelineSubtitleTools, limit, normalizeShotNumber } = require('./tools.cjs')

/** @param {T.ActionBuilderDeps} deps */
function createActionBuilder({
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
}) {
  /** @param {T.AgentPlan} raw @param {T.ProjectContext} context @param {T.Turn['attachments']} attachments @param {string} previousImageId @param {number[]} durations @param {T.Turn['visualImages']} visualImages @param {string} message */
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
    if (raw.tool === 'create_prop' || raw.tool === 'bind_prop') {
      if (!episode) throw failure('请先打开目标剧集', 422)
      const binding = raw.tool === 'bind_prop'
      const { props } = propLibrary(store, episode.id)
      const matches = props.filter(item => raw.propId ? item.id === raw.propId : item.name === name)
      const prop = matches[0]
      if (matches.length > 1 || (prop && name && name !== prop.name)) throw failure('请指定唯一的道具版本', 422)
      if ((raw.propId && !prop) || (binding && !prop?.url)) throw failure('当前剧集没有对应的道具图', 422)
      const propName = prop?.name || requireText(name, '道具名称', 100)
      const numbers = raw.shots ?? (raw.shot != null || binding ? [raw.shot] : [])
      if (!Array.isArray(numbers) || (binding && !numbers.length)) throw failure('请指定目标镜头', 422)
      const targets = [...new Set(numbers.map(number => {
        const target = resolveShot(number, context)
        if (!target || (!number && (raw.shots || !binding))) throw failure('找不到道具的目标镜头', 422)
        return target.id
      }))]
      const labels = targets.map(id => context.labels.get(id))
      let reference
      if (!binding && raw.source?.kind === 'character') {
        const url = characterReferenceUrl(context.castByName.get(raw.source.name))
        reference = url && store.mediaForUrl(url)
        if (!reference) throw failure('角色没有可用的参考图', 422)
      } else if (!binding && raw.source) {
        reference = resolveShotImageSource(raw.source, 'generate', context, attachmentList, previousImageId, visualImages).asset
      }
      const useOriginal = !binding && raw.useOriginal === true
      if (useOriginal && !reference) throw failure('请指定要保存为道具的原图', 422)
      return {
        id: randomUUID(), tool: raw.tool, label: binding ? tool.label : useOriginal ? '原图存为道具' : prop ? '生成道具新版本' : '新建道具并生成图片',
        status: 'PROPOSED', name: propName, episodeId: episode.id, segmentId: targets[0], shotNumber: labels[0],
        propId: prop?.id, propUrl: prop?.url, propShotIds: targets,
        scope: [episode.project.title, propName, ...labels].join(' · '),
        ...(!binding && { useOriginal, text: requireText(raw.text || (useOriginal && propName), '道具描述', 4000), attachmentId: reference?.id ||
          (raw.reference === 'none' ? null : raw.reference === 'previous' ? previousImageId : attachmentId || prop?.mediaId),
          ratio: projectAspectRatios.includes(raw.ratio) ? raw.ratio : '16:9' }),
      }
    }
    if (raw.tool === 'stage3d') {
      const target = resolveShot(raw.shot, context)
      if (!target) throw failure('请选中三维镜头', 422)
      const stage = store.get('stage-' + episode.id)
      const plan = await stageAssistant.planForStore(store, episode.project_id, stage, target, raw)
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, text: limit(raw.text, 1000), status: 'PROPOSED',
        episodeId: episode.id, segmentId: target.id, shotNumber: context.labels.get(target.id), scope: episode.project.title,
        stagePlan: plan, stageVersion: stage?.version, revision: stage?.revision || 0,
      }
    }
    if (['inspect_shot_appearance', 'post_shot'].includes(raw.tool)) {
      const target = raw.shot ? resolveShot(raw.shot, context) : shot
      const video = target && (raw.version != null ? store.list('video', target.id).find(v => v.version_no === raw.version) : target.video)
      if (!video?.output_url) throw failure('所选镜头版本没有可供核对的视频', 422)
      const lightCut = raw.tool === 'post_shot' && readLightCut(raw.lightCut)
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, status: 'PROPOSED', episodeId: episode.id, segmentId: target.id, videoId: video.id,
        ...(lightCut && { lightCut }),
        sourceVersion: video.version_no,
        ...(raw.tool === 'post_shot' ? { candidateOnly: true, text: requireText(raw.text, '后期要求', 2000) } : { userRequest: limit(message, 2000) }),
        shotNumber: context.labels.get(target.id), scope: episode.project.title + ' · ' + context.labels.get(target.id) + ' · V' + video.version_no,
      }
    }
    if (sceneTitleTools.includes(raw.tool)) {
      const target = episode && resolveShot(raw.shot, context)
      if (!target) throw failure('请指定场景题字的镜头', 422)
      const number = context.labels.get(target.id)
      const action = { id:randomUUID(), tool:raw.tool, label:tool.label, status:'PROPOSED',
        episodeId:episode.id, segmentId:target.id, shotNumber:number, scope:episode.project.title + ' · 镜头 ' + number }
      if (raw.tool === 'add_scene_title') return { ...action, text:requireText(raw.text, '题字', 500) }
      if (context.summary.titleError) throw failure('无法定位场景题字：' + context.summary.titleError, 422)
      const rows = context.sceneTitles?.get(target.id) || []
      if (!rows.length) throw failure(`镜头 ${number} 没有场景题字`, 422)
      const titles = [...new Set(rows.map(row => row.text))]
      const original = raw.original ? requireText(raw.original, '原题字', 500) : titles.length === 1 ? titles[0] : ''
      if (!titles.includes(original)) {
        const question = `镜头 ${number} 要${raw.tool === 'delete_scene_title' ? '删除' : '修改'}哪条题字？`
        throw Object.assign(failure(question, 422), { titleChoices:titles.slice(0, 6) })
      }
      const titleRanges = rows.filter(row => row.text === original).map(({ start, end }) => ({ start, end }))
      return { ...action, original, titleRanges,
        text:raw.tool === 'delete_scene_title' ? original : requireText(raw.text, '新题字', 500) }
    }
    if (raw.tool === 'edit_film') {
      if (!episode?.segments.length) throw failure('请打开已有分镜的剧集',422)
      const range = [raw.firstShot,raw.lastShot].map(n=>n ? resolveShot(n,context)?.id : undefined)
      const reviewOnly = raw.reviewOnly === true
      const constraints = {
        ...(raw.originalSpeed===true?{originalSpeed:true}:{}),
        ...(raw.continuousMusic===true?{continuousMusic:true}:{}),
        ...(raw.captionDesign==='letterbox'?{captionDesign:'letterbox'}:{}),
        ...(raw.titleInMatte===true?{titleInMatte:true,captionDesign:'letterbox'}:{}),
      }
      return {id:randomUUID(),tool:raw.tool,label:reviewOnly?'视听审片':tool.label,reviewOnly,status:'PROPOSED',episodeId:episode.id,
        constraints,...adjustmentFields(raw),versionName:limit(raw.versionName,80),
        text:limit(raw.text,2000),userRequest:message,editRange:range,musicQuery:limit(raw.musicQuery,80),
        scope:episode.project.title+' · 第'+episode.episode_no+'集'}
    }
    if (raw.tool === 'score_film') {
      if (!episode) throw failure('请先打开目标剧集', 422)
      const mode = raw.mode ?? 'both'
      if (!['both','music','effects'].includes(mode)) throw failure('请选择配乐或音效', 422)
      const captions = raw.captions ?? 'none'
      const musicForm = raw.musicForm ?? 'continuous'
      const sound = mode === 'music' ? '自动配乐' : mode === 'effects' ? '自动配音效' : tool.label
      const label = sound + (captions === 'add' ? '并添加原声字幕' : captions === 'align' ? '并对齐字幕' : '')
      return { id:randomUUID(), tool:raw.tool, label, status:'PROPOSED', episodeId:episode.id, mode, captions, musicForm,
        text:limit(raw.text, 1800) || limit(message, 1800), scope:episode.project.title + ' · 第' + episode.episode_no + '集' }
    }
    if (timelineSubtitleTools.includes(raw.tool)) {
      if (!episode) throw failure('请先打开要处理字幕的剧集', 422)
      return { id: randomUUID(), tool: raw.tool, label: tool.label, status: 'PROPOSED',
        episodeId: episode.id, scope: episode.project.title + ' · 第' + episode.episode_no + '集' }
    }
    if (raw.tool === 'produce_film') {
      if (!episode?.segments.length) throw failure('请先打开已有分镜的剧集', 422)
      /** @type {T.ProductionShot[]} */
      const rows = productionRange(raw, episode, context.labels)
      const anchor = raw.sceneSourceShot && resolveShot(raw.sceneSourceShot, context)
      if (raw.sceneSourceShot && !anchor?.video?.output_url) throw failure('请指定已采用成片的场景来源镜头', 422)
      for (const row of rows.filter(row => row.revisedPrompt && !raw.changeDialogue)) {
        const original = episode.segments.find(s => s.id === row.id)
        const names = readStoredShotDialogue(original.dialogue).map(d => d.speaker)
        const read = /** @param {string} prompt */ prompt => shotPromptDialogue(prompt, episode.cast, names)
        if (JSON.stringify(read(row.source)) !== JSON.stringify(read(row.revisedPrompt))) throw failure('镜头 ' + row.number + ' 的改稿需要保留原对白与说话人', 422)
      }
      const options = videoModels()
      const selectedVideo = rows.length === 1 && episode.segments.find(s => s.id === rows[0].id)?.video
      const modelName = normalizeVideoModelName(raw.modelName || selectedVideo?.model_name || episode.project.default_video_model_name || options.default_model)
      const model = options.models.find(m => m.model_name === modelName)
      if (!model) throw failure('请选择已配置的视频模型', 422)
      const resolution = String(raw.resolution || selectedVideo?.resolution || episode.project.default_video_resolution || options.default_resolution).toLowerCase()
      if (model.aspect_ratios?.length && !model.aspect_ratios.includes(episode.project.aspect_ratio)) throw failure('所选视频模型不支持当前画幅', 422)
      if (!model.resolutions.includes(resolution) || rows.some(r => !r.keep && !model.duration_seconds.includes(r.targetSeconds || r.seconds))) {
        throw failure('所选视频模型不支持当前分镜时长或清晰度', 422)
      }
      for (const row of rows.filter(r => r.candidateVersion)) {
        const video = store.list('video', row.id).find(v => v.version_no === row.candidateVersion)
        if (!video?.output_url || !['SUCCEEDED', 'STALE'].includes(video.status) || video.duration_seconds !== row.targetSeconds
          || video.resolution !== resolution || (video.aspect_ratio && video.aspect_ratio !== episode.project.aspect_ratio)) throw failure('镜头 ' + row.number + ' 的候选版本或规格与分镜不符', 422)
        row.candidateVideoId = video.id
      }
      for (const row of rows.filter(r => r.pickup)) {
        const head = store.list('video', row.id).find(v => v.version_no === row.pickup.version)
        if (!head?.output_url || !['SUCCEEDED', 'STALE'].includes(head.status) || head.resolution !== resolution
          || head.aspect_ratio !== episode.project.aspect_ratio || row.pickup.cut > (head.actual_duration_seconds || head.duration_seconds) + 0.05
          || !model.duration_seconds.includes(row.pickup.seconds)) throw failure('镜头 ' + row.number + ' 的原片或补拍时长不符', 422)
        row.pickup.videoId = head.id
        row.arrivalSource ||= { shotId: row.id, videoId: head.id, start: row.pickup.start, end: row.pickup.cut }
        if (row.pickup.tailVersion) {
          /** @type {T.Video} */
          const tail = store.list('video', row.id).find(v => v.version_no === row.pickup.tailVersion)
          if (!tail?.output_url || !['SUCCEEDED', 'STALE'].includes(tail.status) || tail.resolution !== resolution
            || tail.aspect_ratio !== episode.project.aspect_ratio || tail.duration_seconds < row.targetSeconds - (row.pickup.cut - row.pickup.start)) throw failure('已有尾段版本与本镜规格不符', 422)
          row.pickup.tailVideoId = tail.id
          const ref = tail.reference_assets_json?.find(r => r.purpose === 'destination_scene')
          const media = ref?.media_asset_id && store.get(ref.media_asset_id)
          if (media?.arrival_source_video_id === row.arrivalSource.videoId && media.url === ref.url) {
            row.arrival = { mediaId: media.id, url: media.url, description: media.scene_description }
          }
        }
      }
      const maxRetakes = raw.maxRetakes ?? 1
      if (!Number.isInteger(maxRetakes) || maxRetakes < 0 || maxRetakes > 2) throw failure('每镜追加重拍次数须为 0 至 2', 422)
      /** @type {T.Fields} */
      const production = { scope: raw.scope, scene: raw.scene, modelName, resolution, maxRetakes, captureDurations: [...model.duration_seconds].sort((a, b) => a - b), instruction: limit(raw.text || message, 12000), userRequest: limit(message, 12000), ratio: episode.project.aspect_ratio }
      if (anchor) production.sceneSource = { shotId: anchor.id, videoId: anchor.video.id }
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, status: 'PROPOSED', episodeId: episode.id,
        scope: [episode.project.title, rows[0].number + ' 至 ' + rows.at(-1).number].join(' · '),
        text: [rows.length + ' 镜', model.display_name, resolution.toUpperCase(), '每镜最多追加重拍 ' + maxRetakes + ' 次'].join(' · '),
        production, productionShots: rows,
      }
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
        return { id: item.id, number, seconds, durationBefore: item.duration_seconds, text: normalizeShotImageMention(prompt, number) }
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
          .map(/** @param {string} name */ name => context.castByName.get(name)?.extracted_name).filter(Boolean)
        const dialogue = !action && Array.isArray(item.dialogue) ? item.dialogue.map(/** @param {unknown} line */ line => limit(line, 1000)).filter(Boolean).join('\n')
          : shotPromptDialogue(text, episode.cast).map(({ speaker, line }) => `${speaker}：${line}`).join('\n')
        return {
          id: randomUUID(), segment_index: i + 1, scene_key: `scene-${scene}`, scene_order: scene,
          location, time_of_day: time, duration_seconds: item.duration, framing, action_text: action, description: text, video_prompt: text, dialogue, cast_names,
        }
      })
      const targetSeconds = drafts.reduce((sum, item) => sum + item.duration_seconds, 0)
      if (targetSeconds > 600 || targetSeconds < 4 || raw.targetSeconds != null && raw.targetSeconds !== targetSeconds) {
        throw failure(`当前逐镜时长合计 ${targetSeconds} 秒，请重试生成整集预览`, 422)
      }
      return {
        id: randomUUID(), tool: raw.tool, label: tool.label, status: 'PROPOSED',
        text: submittedScript(raw, message) || episode.script || '', scope: episode.project.title,
        episodeId: episode.id, drafts, targetSeconds, ratio: episode.project.aspect_ratio || '16:9',
        scriptBefore: episode.script || '', layoutBefore: shotLayout(episode.segments),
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
      const anchor = raw.afterShot ? resolveShot(raw.afterShot, context) : shot || episode?.segments.at(-1)
      if (!anchor || !Array.isArray(raw.shots) || !raw.shots.length || episode.segments.length + raw.shots.length > 200) return null
      const drafts = raw.shots.map(item => ({
        text: domain.cleanShotPrompt(limit(item?.text, 4000)), duration: Number(item?.duration),
        speakers: Array.isArray(item?.speakers) ? item.speakers.map(/** @param {unknown} name */ name => limit(name, 100)).filter(Boolean) : [],
      }))
      if (drafts.some(item => !item.text || !durations.includes(item.duration))) return null
      const number = context.labels.get(anchor.id)
      return {
        id: randomUUID(), tool: raw.tool, label: `插入 ${drafts.length} 个分镜`,
        scope: `${episode.project.title} · 镜头 ${number} 后`,
        verbatim: raw.verbatim === true,
        status: 'PROPOSED', episodeId: episode.id, afterSegmentId: anchor.id, drafts,
        layoutBefore: episode.segments.map(item => item.id),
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
    if (isShotImage && (!['generate', 'edit'].includes(raw.mode) || raw.save != null && !['append', 'replace'].includes(raw.save))) {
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
      : (isScene || ['character', 'create_character', 'image', 'video'].includes(raw.tool)) && raw.source != null ? resolveShotImageSource(raw.source, 'generate', context, attachmentList, previousImageId, visualImages).asset.id
      : raw.reference === 'none' ? null : raw.reference === 'previous' ? previousImageId : attachmentId
    const shotNumber = target && shotTools.has(raw.tool) ? context.labels.get(target.id) : null
    let continuityShotId
    if (['video', 'apply_shot_prompt'].includes(raw.tool) && target && raw.fromShot != null) {
      if (raw.fromShot === false) continuityShotId = false
      else {
        const from = resolveShot(raw.fromShot, context)
        if (!from || from.segment_index >= target.segment_index) throw failure('请选择目标镜头之前的镜头接戏', 422)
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
      ...(raw.tool === 'apply_shot_prompt' && raw.mode === 'polish' ? { refineDirection: true } : {}),
      ...(raw.tool === 'apply_shot_prompt' && continuityShotId !== undefined ? { continuityShotId } : {}),
      ...(raw.tool === 'video' && target ? {
        continuityShotId: continuityShotId ?? (target.independent_opening && raw.matchTail !== true ? false : undefined), matchTail: raw.matchTail === true,
        candidateOnly: raw.candidateOnly === true,
        modelName: limit(raw.modelName, 120) || undefined, resolution: limit(raw.resolution, 16).toLowerCase() || undefined,
      } : {}),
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
        ? { duration: promptDuration(raw.duration, target, shotNumber), durationBefore: target.duration_seconds }
        : { duration: Number.isFinite(Number(raw.duration)) && Number(raw.duration) > 0 ? Number(raw.duration) : null }),
      scriptBefore: ['apply_script', 'storyboard', 'cast'].includes(raw.tool) ? episode?.script || '' : undefined,
      promptBefore: shotNumber && !isScene ? target.video_prompt || '' : undefined,
      sourcePrompt: ['shot_image', 'apply_shot_prompt', 'video'].includes(raw.tool) && target?.id === shot?.id ? context.draft : undefined,
      append: append || undefined,
      frameBefore: isShotImage && !append ? target?.frame_url || '' : undefined,
      characterIds: selectedCast ? [...selectedCast.keys()] : undefined,
      characterNames: selectedCast ? Object.fromEntries(selectedCast) : undefined,
    }
  }

  return { actionFor }
}

module.exports = { createActionBuilder }
