// @ts-check
/** @import * as T from '../../shared/types/services.d.ts' */
const { requireText } = require('../domain.cjs')
const { inspectBatch, referenceChoices, comicImages } = require('../comic.cjs')
const { localConfig, validateConfig, isLocal, model: h3Model } = require('../local-h3.cjs')
const { filmBypassKey } = require('../film-shot-participation.mjs')

/** @param {T.ComicPipelineDeps} deps */
function createComicPipeline({
  store,
  domain,
  directory,
  ffmpeg,
  failure,
  settings,
  isClosing,
  ai,
  comicOptions,
  h3Asset,
  saveMedia,
  job,
  generateLocalVideo,
  videoPending,
  scheduledExport,
}) {
  function requireComicModels() {
    const options = comicOptions()
    if (!options.vision || !options.edit) throw failure('请先在「AI 接口」配置漫画解析与遮罩修图模型', 422)
  }

  /** @param {T.Shot} shot @param {ReturnType<typeof localConfig>} config @param {T.Project} project */
  function queueComicShot(shot, config, project, withCast = false) {
    const video = generateLocalVideo(shot, {
      useCharacterReferences: withCast, useCurrentFrame: true,
      aspectRatio: project.aspect_ratio, durationSeconds: shot.duration_seconds,
    }, false, shot.video_prompt, config, shot.comic_h3_action)
    domain.saveSegment(shot.id, { currentVideoId: video.id })
  }

  /** @param {T.Episode} episode */
  function startComicAnalysis(episode) {
    if (!episode.comic_enrich) throw failure('本集使用快速动画模式', 422)
    const existing = store.list('job', episode.id).filter((item) => item.job_type === 'COMIC_ANALYSIS').at(-1)
    if (existing && ['PENDING', 'RUNNING', 'DONE'].includes(existing.status)) return existing
    requireComicModels()
    return job(episode.id, 'COMIC_ANALYSIS', async (initial) => {
      const rawShots = domain.episode(episode.id).segments
      const images = comicImages(ffmpeg)
      if (!rawShots.length || rawShots.some((shot) => !shot.comic_original_frame_url || store.list('video', shot.id).length)) {
        throw new Error('漫画分镜已变化，请重新导入漫画')
      }
      /** @type {T.ComicCheckpoint} */
      const saved = store.get(episode.id)?.comic_checkpoint
      /** @type {T.ComicCheckpoint} */
      const checkpoint = saved?.panels.every((panel) => panel.h3Action) ? saved : { panels: [], characters: [], summaries: [] }
      if (checkpoint.panels.some((panel, index) => panel.id !== rawShots[index]?.id)) throw new Error('漫画分镜顺序已变化，请重新导入漫画')
      /** @param {string} message @param {number} progress */
      function update(message, progress) {
        if (isClosing() || !store.get(episode.id)) throw new Error('漫画项目已关闭或删除')
        store.put('job', { ...store.get(initial.id), message, progress }, episode.id)
      }
      function saveCheckpoint() {
        const current = !isClosing() && store.get(episode.id)
        if (!current) throw new Error('漫画项目已关闭或删除')
        store.put('episode', { ...current, comic_checkpoint: checkpoint }, episode.project_id)
      }

      for (let index = checkpoint.panels.length; index < rawShots.length; index += 4) {
        update(`正在识别剧情与对白 ${index}/${rawShots.length} 格`, Math.round(35 * index / rawShots.length))
        const batch = await inspectBatch(ai, rawShots.slice(index, index + 4), checkpoint.characters, checkpoint.summaries.at(-1) || '')
        update(`已识别 ${index + batch.panels.length}/${rawShots.length} 格`, Math.round(35 * (index + batch.panels.length) / rawShots.length))
        checkpoint.panels.push(...batch.panels)
        checkpoint.characters = batch.characters
        checkpoint.summaries.push(batch.summary)
        saveCheckpoint()
      }
      for (const [index, panel] of checkpoint.panels.entries()) {
        if (panel.cleanUrl) continue
        update(`正在处理气泡 ${index + 1}/${rawShots.length} 格`, 36 + Math.round(43 * index / rawShots.length))
        const original = rawShots[index].comic_original_frame_url
        if (panel.bubbles.length) {
          const source = await h3Asset(original, 'image').read()
          const clean = await images.clean(source, panel.bubbles, ai.comicEdit)
          update(`已处理第 ${index + 1} 格`, 36 + Math.round(43 * (index + 1) / rawShots.length))
          panel.cleanUrl = (await saveMedia(clean, '.png', 'image/png')).url
        } else {
          panel.cleanUrl = original
        }
        saveCheckpoint()
      }

      update('正在建立角色参考', 82)
      const choices = referenceChoices(checkpoint.panels)
      const panels = new Map(checkpoint.panels.map((panel) => [panel.id, panel]))
      const referenceAssets = checkpoint.referenceAssets ||= {}
      for (const character of checkpoint.characters) {
        const selected = choices.get(character.id) || {}
        const assets = referenceAssets[character.id] ||= {}
        for (const kind of ['face', 'body']) {
          const choice = selected[kind]
          if (!choice || assets[kind]) continue
          const source = await h3Asset(panels.get(choice.panelId).cleanUrl, 'image').read()
          const crop = await images.crop(source, choice.box)
          update('正在建立角色参考', 85)
          assets[kind] = { url: (await saveMedia(crop, '.png', 'image/png')).url, segment_id: choice.panelId }
          saveCheckpoint()
        }
      }

      update('正在保存分镜并提交视频队列', 95)
      const config = localConfig(settings())
      if (!isLocal(config)) throw new Error('请启用本地 ComfyUI 视频模式后重试')
      validateConfig(config)
      return store.transaction(() => {
        const latest = domain.episode(episode.id)
        if (latest.segments.length !== rawShots.length || latest.segments.some((shot, index) => shot.id !== rawShots[index].id || store.list('video', shot.id).length)) {
          throw new Error('漫画分镜已变化，请重新导入漫画')
        }
        const cast = new Map()
        for (const character of checkpoint.characters) {
          const refs = referenceAssets[character.id] || {}
          let version
          if (refs.face || refs.body) {
            const asset = domain.createLibrary('character', {
              name: character.name, description: character.description, identityPrompt: character.description,
              identitySource: 'VIRTUAL', faceUrl: refs.face?.url || refs.body?.url, fullBodyUrl: refs.body?.url,
              comicReferenceSources: refs,
            }, true)
            version = store.put('character-version', { ...asset.versions[0], status: 'LOCKED' }, asset.id)
          }
          cast.set(character.id, store.put('cast', {
            project_id: episode.project_id, character_version_id: version?.id,
            extracted_name: character.name, description: character.description, role_type: 'MAJOR',
          }, episode.project_id))
        }
        const script = []
        const shots = []
        const project = domain.require(episode.project_id, 'project')
        let scene = 0
        let location = ''
        for (const [index, panel] of checkpoint.panels.entries()) {
          const shot = latest.segments[index]
          const sceneName = panel.scene || shot.location
          const newScene = sceneName !== location || index === 0
          if (newScene) { location = sceneName; scene += 1 }
          const dialogue = panel.dialogue.map((line) => `${cast.get(line.speaker)?.extracted_name || (line.speaker === 'NARRATOR' ? '旁白' : '对白')}：${line.text}`).join('\n')
          const dialogueLength = panel.dialogue.reduce((length, line) => length + [...line.text].length, 0)
          const duration = h3Model.duration_seconds.find((value) => value >= Math.max(4, Math.ceil(dialogueLength / 5 + 1))) || 15
          const scriptBlock = [newScene ? `场次${scene}：${location}` : '', `画面：${panel.action}`, dialogue].filter(Boolean).join('\n')
          const audio = dialogue ? `按原文演绎以下对白和旁白，声音自然。\n${dialogue}` : '声音使用场景环境音和动作音效。'
          const prompt = `延续参考画格的线条、配色、角色和构图。场景：${location}。动作：${panel.action}。画面只呈现人物和场景。\n${audio}`
          script.push(scriptBlock)
          shots.push(store.put('segment', {
            ...shot, scene_key: `comic-scene-${scene}`, scene_order: scene, location, description: panel.action,
            dialogue, comic_h3_action: panel.h3Action, video_prompt: prompt, duration_seconds: duration, frame_url: panel.cleanUrl,
            comic_dialogue: panel.dialogue, comic_bubble_boxes: panel.bubbles,
            character_ids: panel.cast.slice(0, 8).map((id) => cast.get(id).id),
            video_settings_json: { ...shot.video_settings_json, durationSeconds: duration, useCharacterReferences: true },
          }, episode.id))
        }
        store.put('project', {
          ...project,
          summary: checkpoint.summaries.join('\n').slice(0, 1800),
          cover_url: shots[0].frame_url,
          target_duration_seconds: shots.reduce((sum, shot) => sum + shot.duration_seconds, 0),
        })
        const { comic_checkpoint, ...current } = store.get(episode.id)
        store.put('episode', { ...current, script: script.join('\n\n'), status: 'APPROVED', comic_analysis_complete: true }, episode.project_id)
        for (const shot of shots) queueComicShot(shot, config, project, true)
        const result = { segment_count: shots.length, character_count: cast.size }
        store.put('job', { ...store.get(initial.id), status: 'DONE', progress: 100, result_json: result }, episode.id)
        return result
      })
    })
  }

  /** @param {string} episodeId */
  function exportComicWhenReady(episodeId) {
    const episode = store.get(episodeId)
    if (episode?.analysis_method !== 'COMIC_PANELS' || store.get(episode.project_id)?.entry_mode !== 'COMIC') return
    const snapshot = domain.episode(episodeId)
    const included = snapshot.segments.filter((shot) => shot.film_bypassed !== true)
    if (!included.length || included.some((shot) => shot.video?.status !== 'SUCCEEDED' || !shot.video.output_url)) return
    const exports = snapshot.jobs.filter((item) => item.job_type === 'VIDEO_EXPORT')
    if (exports.some((item) => item.payload_json?.comic_auto_export || videoPending(item))) return
    const videos = included.map((shot) => ({ video_id: shot.video.id }))
    job(episodeId, 'VIDEO_EXPORT', async (_current, update) => {
      const output = await scheduledExport({ episode: snapshot, store, directory, ffmpeg, onProgress: /** @param {Partial<T.Job>} patch */ (patch) => update(patch) })
      const project = !isClosing() && store.get(episode.project_id)
      if (project) store.put('project', { ...project, status: 'COMPLETED', active_step: 'film' })
      return output
    }, { comic_auto_export: true, videos, film_bypass_key: filmBypassKey(snapshot.segments) })
  }

  /** @param {T.Input} data */
  function createComicProject(data) {
    const requestId = data?.requestId
    if (typeof requestId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId)) {
      throw failure('漫剧请求编号无效', 422)
    }
    const existing = store.list('project').find((item) => item.entry_mode === 'COMIC' && item.comic_request_id === requestId)
    if (existing) return domain.episode(store.list('episode', existing.id).find((item) => item.episode_no === 1).id)
    const config = localConfig(settings())
    const ratio = data.aspectRatio
    const duration = 4
    const enrich = data.enrich === true
    if (enrich) requireComicModels()
    if (!isLocal(config) || !ffmpeg) throw failure('请配置本地 ComfyUI 视频生成和本地视频引擎', 422)
    try { validateConfig(config) } catch (error) { throw failure(error.message, 422) }
    if (!h3Model.aspect_ratios.includes(ratio)) throw failure('请选择有效的漫剧画幅', 422)
    if (!Array.isArray(data.pages) || !data.pages.length || data.pages.length > 8) throw failure('请导入 1–8 张漫画图', 422)
    const sourceImage = /** @param {string} id */ (id) => {
      const asset = domain.require(id, 'media')
      h3Asset(asset.url, 'image')
      if (asset.size > 10 * 1024 * 1024) throw failure('漫画图不能超过 10 MB', 422)
      return asset
    }
    let shotCount = 0
    const pages = data.pages.map((page) => {
      if (!Array.isArray(page?.shotAssetIds) || !page.shotAssetIds.length || (shotCount += page.shotAssetIds.length) > 24) {
        throw failure('一次最多生成 24 镜，每页至少包含 1 镜', 422)
      }
      return {
        name: requireText(page.name, '漫画文件名', 255),
        source: sourceImage(page.assetId),
        frames: page.shotAssetIds.map(sourceImage),
      }
    })
    const title = pages[0].name.replace(/\.(png|jpe?g|webp)$/i, '').trim().slice(0, 120) || '漫画漫剧'
    const prompt = '以参考漫画画格为基础制作一个连续的动态镜头。保持角色造型、服装、线条、配色、构图和视线关系。让画面中可见的动作自然展开。画面只呈现人物和场景，声音使用贴合画面的环境音与动作音效。'
    return domain.createProject({
      title, genre: '漫剧', entryMode: 'COMIC', aspectRatio: ratio, segmentDurationSeconds: duration,
      targetDurationSeconds: shotCount * duration, comicRequestId: requestId,
      comicPageAssetIds: pages.map((page) => page.source.id), coverUrl: pages[0].frames[0].url,
    }, (initial) => {
      const { id: episodeId, project_id: projectId } = initial
      const project = domain.require(projectId, 'project')
      store.put('project', { ...project, active_step: 'shots', status: 'ANALYZED' })
      const episode = domain.require(episodeId, 'episode')
      const script = pages.map((page, index) => `第 ${index + 1} 页　${page.name}（${page.frames.length} 镜）`).join('\n')
      const imported = store.put('episode', { ...episode, script, status: 'APPROVED', analysis_method: 'COMIC_PANELS', comic_enrich: enrich }, projectId)
      let segmentIndex = 0
      for (const [pageIndex, page] of pages.entries()) {
        const location = `漫画第 ${pageIndex + 1} 页`
        for (const [panelIndex, frame] of page.frames.entries()) {
          const description = `${location} · 画格 ${panelIndex + 1}`
          const shot = store.put('segment', {
            episode_id: episodeId, project_id: projectId, segment_index: ++segmentIndex,
            scene_key: `comic-page-${pageIndex + 1}`, scene_order: pageIndex + 1, location,
            description, comic_h3_action: 'The figures in <Picture 1> carry their visible gesture through to its natural conclusion. Keep their eyelines and show the surroundings reacting to their movement.', video_prompt: prompt, dialogue: '', duration_seconds: duration, status: 'APPROVED',
            character_ids: [], frame_url: frame.url, comic_original_frame_url: frame.url, comic_source_asset_id: page.source.id,
            video_settings_json: { useCurrentFrame: true, resolution: '480p', durationSeconds: duration },
          }, episodeId)
          if (!enrich) queueComicShot(shot, config, project)
        }
      }
      if (enrich) startComicAnalysis(imported)
      return domain.episode(episodeId)
    })
  }

  return {
    requireComicModels,
    queueComicShot,
    startComicAnalysis,
    exportComicWhenReady,
    createComicProject,
  }
}

module.exports = { createComicPipeline }
