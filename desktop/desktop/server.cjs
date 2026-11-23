const http = require('node:http')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomBytes, randomUUID, timingSafeEqual } = require('node:crypto')
const { Store } = require('./store.cjs')
const { Domain, snake, requireText } = require('./domain.cjs')
const { libraryId, readProductionRules, normalizeProductionRules, applicableRules, appendProductionRules } = require('./production-rules.cjs')
const { aiClient } = require('./ai.cjs')
const { inspectBatch, referenceChoices, comicImages } = require('./comic.cjs')
const { createLocalH3, localConfig, validateConfig, isLocal, model: h3Model, modelName: h3ModelName } = require('./local-h3.cjs')
const presets = require('./style-presets.json')

const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav','.woff2':'font/woff2','.srt':'text/plain; charset=utf-8'}
const failure = (message,status=400) => Object.assign(new Error(message),{status})
const equal = (a,b) => {const left=Buffer.from(a||''),right=Buffer.from(b||'');return left.length===right.length&&timingSafeEqual(left,right)}

async function startServer({directory,staticDirectory,vault,port=0,ffmpeg}) {
  const store = new Store(directory), domain = new Domain(store),secret=randomBytes(32).toString('hex')
  let origin, memoryCredentials={},closing=false
  vault ||= {load:async()=>memoryCredentials,save:async value=>{memoryCredentials=value}}
  const settings = () => store.get('desktop-settings') || {}
  const rulesFor = (stage, prompt, segment) => applicableRules(readProductionRules(store).rules, stage, prompt, segment)
  const h3 = createLocalH3()
  const pendingThumbnails = new Map()
  let thumbnailQueue = Promise.resolve()
  const saveMedia = async (bytes,extension,type) => {
    const name=randomUUID()+extension
    await fsp.writeFile(path.join(directory,'media',name),bytes,{mode:0o600})
    return store.put('media',{url:'/media/'+name,name,mime_type:type,size:bytes.length})
  }
  const ai=aiClient(settings,()=>vault.load(),saveMedia,async url=>{const media=store.list('media').find(item=>item.url===url);if(!media||!['image/png','image/jpeg','image/webp'].includes(media.mime_type))throw failure('参考图不存在或格式不支持');if(media.size>10*1024*1024)throw failure('单张参考图片不能超过 10MB');return 'data:'+media.mime_type+';base64,'+(await fsp.readFile(path.join(directory,'media',path.basename(url)))).toString('base64')})
  for (const preset of presets) {
    const id='preset-'+preset.key
    if(store.get(id))continue
    store.put('style',{...preset,id,preset_key:preset.key,preset_category:preset.category,is_preset:true})
    store.put('style-version',{id:id+'-v1',style_id:id,version_no:1,prompt:preset.prompt,reference_url:preset.preview_url,status:'LOCKED'},id)
  }
  for(const job of store.list('job').filter(item=>['PENDING','RUNNING'].includes(item.status)))store.put('job',{...job,status:'FAILED',error_message:'上次任务随应用退出中断。请先检查服务商任务，避免重复生成。'},job.episode_id||null)
  const getProfile=()=>({id:'local-user',creator_id:'LOCAL',user_name:'本机工作区',tenant_id:1,tenant_name:'本机创作空间',is_developer:true,nickname:store.get('local-profile')?.nickname||'本机创作者',avatar_key:store.get('local-profile')?.avatar_key||'creator-avatar-01.webp',stats:{projects:store.list('project').length,characters:store.list('character').length,styles:store.list('style').filter(item=>!item.is_preset).length,generations:store.list('video').length},wallet:{available_cny:'0',frozen_cny:'0',available_credits:'0',frozen_credits:'0'},daily_spending:[]})
  const job = (episodeId,type,action,payload) => {
    const initial=store.put('job',{episode_id:episodeId,job_type:type,status:'PENDING',progress:0,message:'等待处理',payload_json:payload},episodeId||null)
    const update = fields => {
      const current = !closing && store.get(initial.id)
      if (current) return store.put('job', { ...current, ...fields }, episodeId || null)
    }
    setImmediate(async () => {
      try {
        if (!update({ status: 'RUNNING', message: '正在处理' })) return
        const result = await action(initial)
        update({ status: 'DONE', progress: 100, message: '处理完成', result_json: result })
      } catch (error) {
        update({ status: 'FAILED', error_message: error.message, message: error.message })
      }
    })
    return initial
  }
  async function body(req) {
    const chunks=[];let size=0
    for await(const chunk of req){size+=chunk.length;if(size>512*1024*1024)throw failure('文件不能超过 512MB',413);chunks.push(chunk)}
    const bytes=Buffer.concat(chunks)
    if(req.headers['content-type']?.startsWith('multipart/form-data')) {
      const request=new Request('http://localhost/upload',{method:'POST',headers:{'content-type':req.headers['content-type']},body:bytes})
      const form=await request.formData(),file=form.get('file')
      if(!file||typeof file.arrayBuffer!=='function')throw failure('请选择文件',422)
      const extension=path.extname(file.name).toLowerCase()
      if(!['.png','.jpg','.jpeg','.webp','.gif','.mp4','.webm','.mp3','.wav','.json','.txt','.md'].includes(extension))throw failure('不支持此文件格式',422)
      return {file,bytes:Buffer.from(await file.arrayBuffer()),extension}
    }
    if(!bytes.length)return {}
    try{return JSON.parse(bytes.toString('utf8'))}catch{throw failure('请求内容不是有效 JSON',422)}
  }
  async function upload(data) {
    if(!data.file)throw failure('请选择素材',422)
    const media=await saveMedia(data.bytes,data.extension,types[data.extension]||'application/octet-stream')
    return {...media,name:data.file.name,filename:data.file.name,asset_id:media.id}
  }
  function videoModels() {
    const config = settings()
    if (isLocal(config)) return { models: [h3Model], default_model: h3ModelName, default_resolution: '480p', credential_mode: 'LOCAL_H3' }
    return {models:config.videoModel?[{model_name:config.videoModel,display_name:config.videoModel,provider_key:'ark',resolutions:['480p','720p','1080p'],duration_seconds:[4,5,6,7,8,9,10,12,15],aspect_ratios:['16:9','9:16','1:1'],supports_audio:true}]:[],default_model:config.videoModel||'',default_resolution:'720p',credential_mode:'BYOK'}
  }
  function h3Asset(url, mediaType) {
    const filename = String(url || '').match(/^\/media\/([a-f0-9-]+\.[a-z0-9]+)$/i)?.[1]
    if (!filename) throw failure('请选择已导入帧章的本地素材', 422)
    const extension = path.extname(filename).toLowerCase()
    if (!(mediaType === 'video' ? ['.mp4', '.webm'] : ['.png', '.jpg', '.jpeg', '.webp']).includes(extension)) {
      throw failure('本地 H3 参考素材格式不受支持', 422)
    }
    const file = path.join(directory, 'media', filename)
    return { extension, file, read: () => fsp.readFile(file) }
  }
  async function generationThumbnail(id) {
    const source = domain.require(id, 'video').output_url
    if (!ffmpeg || !/^\/media\/[a-f0-9-]+\.(mp4|webm)$/i.test(source || '')) throw failure('暂无视频缩略图', 404)
    const filename = path.join(directory, source.slice(1))
    const thumbnailDirectory = path.join(directory, 'thumbnails')
    const thumbnail = path.join(thumbnailDirectory, path.basename(source) + '.jpg')
    if (await fsp.access(thumbnail).then(() => true, () => false)) return thumbnail
    if (pendingThumbnails.has(thumbnail)) return pendingThumbnails.get(thumbnail)

    const operation = thumbnailQueue.then(async () => {
      if (closing) throw failure('帧章正在退出', 503)
      await fsp.mkdir(thumbnailDirectory, { recursive: true })
      const output = thumbnail + '.' + randomUUID() + '.jpg'
      try {
        await require('./film.cjs').videoThumbnail({ filename, output, ffmpeg })
        await fsp.rename(output, thumbnail)
        return thumbnail
      } catch {
        throw failure('暂无视频缩略图', 404)
      } finally {
        await fsp.rm(output, { force: true })
      }
    })
    pendingThumbnails.set(thumbnail, operation)
    thumbnailQueue = operation.catch(() => {})
    try { return await operation } finally { pendingThumbnails.delete(thumbnail) }
  }
  const videoPending = video => ['PENDING', 'QUEUED', 'RUNNING'].includes(video?.status)
  const comicOptions = () => {
    const config = settings()
    return {
      vision: Boolean(config.baseUrl && (config.comicVisionModel || config.textModel)),
      edit: Boolean(config.baseUrl && (config.comicEditModel || config.imageModel)),
    }
  }
  function requireComicModels() {
    const options = comicOptions()
    if (!options.vision || !options.edit) throw failure('请先在「AI 接口」配置漫画解析与遮罩修图模型', 422)
  }
  function queueComicShot(shot, config, project, withCast = false) {
    const video = generateLocalVideo(shot, {
      useCharacterReferences: withCast, useCurrentFrame: true,
      aspectRatio: project.aspect_ratio, durationSeconds: shot.duration_seconds,
    }, false, shot.video_prompt, config)
    domain.saveSegment(shot.id, { currentVideoId: video.id })
  }

  function startComicAnalysis(episode) {
    if (!episode.comic_enrich) throw failure('本集使用快速动画模式', 422)
    const existing = store.list('job', episode.id).filter(item => item.job_type === 'COMIC_ANALYSIS').at(-1)
    if (existing && ['PENDING', 'RUNNING', 'DONE'].includes(existing.status)) return existing
    requireComicModels()
    return job(episode.id, 'COMIC_ANALYSIS', async initial => {
      const rawShots = domain.episode(episode.id).segments
      const images = comicImages(ffmpeg)
      if (!rawShots.length || rawShots.some(shot => !shot.comic_original_frame_url || store.list('video', shot.id).length)) {
        throw new Error('漫画分镜已变化，请重新导入漫画')
      }
      const checkpoint = store.get(episode.id)?.comic_checkpoint || { panels: [], characters: [], summaries: [] }
      if (checkpoint.panels.some((panel, index) => panel.id !== rawShots[index]?.id)) throw new Error('漫画分镜顺序已变化，请重新导入漫画')
      function update(message, progress) {
        if (closing || !store.get(episode.id)) throw new Error('漫画项目已关闭或删除')
        store.put('job', { ...store.get(initial.id), message, progress }, episode.id)
      }
      function saveCheckpoint() {
        const current = !closing && store.get(episode.id)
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
      const panels = new Map(checkpoint.panels.map(panel => [panel.id, panel]))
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
        const script = [], shots = [], project = domain.require(episode.project_id, 'project')
        let scene = 0, location = ''
        for (const [index, panel] of checkpoint.panels.entries()) {
          const shot = latest.segments[index], sceneName = panel.scene || shot.location
          const newScene = sceneName !== location || index === 0
          if (newScene) { location = sceneName; scene += 1 }
          const dialogue = panel.dialogue.map(line => `${cast.get(line.speaker)?.extracted_name || (line.speaker === 'NARRATOR' ? '旁白' : '对白')}：${line.text}`).join('\n')
          const dialogueLength = panel.dialogue.reduce((length, line) => length + [...line.text].length, 0)
          const duration = h3Model.duration_seconds.find(value => value >= Math.max(4, Math.ceil(dialogueLength / 5 + 1))) || 15
          const scriptBlock = [newScene ? `场次${scene}：${location}` : '', `画面：${panel.action}`, dialogue].filter(Boolean).join('\n')
          const audio = dialogue ? `按原文演绎以下对白和旁白，声音自然。\n${dialogue}` : '声音使用场景环境音和动作音效。'
          const prompt = `延续参考画格的线条、配色、角色和构图。场景：${location}。动作：${panel.action}。画面只呈现人物和场景。\n${audio}`
          script.push(scriptBlock)
          shots.push(store.put('segment', {
            ...shot, scene_key: `comic-scene-${scene}`, scene_order: scene, location, description: panel.action,
            dialogue, video_prompt: prompt, duration_seconds: duration, frame_url: panel.cleanUrl,
            comic_dialogue: panel.dialogue, comic_bubble_boxes: panel.bubbles,
            character_ids: panel.cast.slice(0, 8).map(id => cast.get(id).id),
            video_settings_json: { ...shot.video_settings_json, durationSeconds: duration, useCharacterReferences: true },
          }, episode.id))
        }
        store.put('project', { ...project, summary: checkpoint.summaries.join('\n').slice(0, 1800),
          cover_url: shots[0].frame_url, target_duration_seconds: shots.reduce((sum, shot) => sum + shot.duration_seconds, 0) })
        const { comic_checkpoint, ...current } = store.get(episode.id)
        store.put('episode', { ...current, script: script.join('\n\n'), status: 'APPROVED', comic_analysis_complete: true }, episode.project_id)
        for (const shot of shots) queueComicShot(shot, config, project, true)
        const result = { segment_count: shots.length, character_count: cast.size }
        store.put('job', { ...store.get(initial.id), status: 'DONE', progress: 100, result_json: result }, episode.id)
        return result
      })
    })
  }
  function exportComicWhenReady(episodeId) {
    const episode = store.get(episodeId)
    if (episode?.analysis_method !== 'COMIC_PANELS' || store.get(episode.project_id)?.entry_mode !== 'COMIC') return
    const snapshot = domain.episode(episodeId)
    if (!snapshot.segments.length || snapshot.segments.some(shot => shot.video?.status !== 'SUCCEEDED' || !shot.video.output_url)) return
    const exports = snapshot.jobs.filter(item => item.job_type === 'VIDEO_EXPORT')
    if (exports.some(item => item.payload_json?.comic_auto_export || videoPending(item))) return
    const videos = snapshot.segments.map(shot => ({ video_id: shot.video.id }))
    job(episodeId, 'VIDEO_EXPORT', async () => {
      const output = await require('./film.cjs').exportFilm({ episode: snapshot, store, directory, ffmpeg })
      const project = !closing && store.get(episode.project_id)
      if (project) store.put('project', { ...project, status: 'COMPLETED', active_step: 'film' })
      return output
    }, { comic_auto_export: true, videos })
  }

  function createComicProject(data) {
    const requestId = data?.requestId
    if (typeof requestId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId)) {
      throw failure('漫剧请求编号无效', 422)
    }
    const existing = store.list('project').find(item => item.entry_mode === 'COMIC' && item.comic_request_id === requestId)
    if (existing) return domain.episode(store.list('episode', existing.id).find(item => item.episode_no === 1).id)
    const config = localConfig(settings()), ratio = data.aspectRatio, duration = 4
    const enrich = data.enrich === true
    if (enrich) requireComicModels()
    if (!isLocal(config) || !ffmpeg) throw failure('请配置本地 ComfyUI 视频生成和本地视频引擎', 422)
    try { validateConfig(config) } catch (error) { throw failure(error.message, 422) }
    if (!h3Model.aspect_ratios.includes(ratio)) throw failure('请选择有效的漫剧画幅', 422)
    if (!Array.isArray(data.pages) || !data.pages.length || data.pages.length > 8) throw failure('请导入 1–8 张漫画图', 422)
    const sourceImage = id => {
      const asset = domain.require(id, 'media')
      h3Asset(asset.url, 'image')
      if (asset.size > 10 * 1024 * 1024) throw failure('漫画图不能超过 10 MB', 422)
      return asset
    }
    let shotCount = 0
    const pages = data.pages.map(page => {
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
      comicPageAssetIds: pages.map(page => page.source.id), coverUrl: pages[0].frames[0].url,
    }, initial => {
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
            description, video_prompt: prompt, dialogue: '', duration_seconds: duration, status: 'APPROVED',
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
  function runLocalVideo(video) {
    const parent = video.segment_id || 'quick'
    const put = patch => {
      const current = !closing && store.get(video.id)
      if (!current) return
      return store.put('video', { ...current, ...patch }, parent)
    }
    h3.schedule(async () => {
      if (closing || !store.get(video.id)) return
      const input = video.request_json
      const source = input.referenceVideoUrl ? h3Asset(input.referenceVideoUrl, 'video') : null
      const bytes = await h3.generate(video.local_h3_config, {
        id: video.id, prompt: video.provider_prompt ?? video.prompt, aspectRatio: input.aspectRatio, durationSeconds: input.durationSeconds,
        seed: video.seed, images: input.referenceImageUrls.map(url => h3Asset(url, 'image')),
        video: source && { extension: '.mp4', read: () => require('./film.cjs').referenceVideo({
          filename: source.file, start: 0, duration: input.durationSeconds, directory, ffmpeg,
        }) },
      }, video.local_h3_checkpoints || {}, put, patch => {
        put({ local_h3_checkpoints: { ...store.get(video.id)?.local_h3_checkpoints, ...patch } })
      })
      if (closing) return
      const media = await saveMedia(bytes, '.mp4', 'video/mp4')
      if (closing) return
      store.transaction(() => {
        put({ status: 'SUCCEEDED', output_url: media.url, phase: 'done', queue_position: null, progress_steps: null })
        if (video.segment_id && store.get(video.segment_id)) domain.saveSegment(video.segment_id, { currentVideoId: video.id, status: 'READY' })
      })
      exportComicWhenReady(video.episode_id)
    }).catch(error => {
      put({ status: 'FAILED', error_message: error.message, queue_position: null })
    })
  }
  function generateLocalVideo(segment, data, quick, prompt, config) {
    try { validateConfig(config) } catch (error) { throw failure(error.message, 422) }
    const durationSeconds = Number(data.durationSeconds || segment?.duration_seconds || 5)
    const aspectRatio = data.aspectRatio || (segment ? domain.project(segment.project_id).aspect_ratio : '16:9')
    if (!h3Model.duration_seconds.includes(durationSeconds) || !h3Model.aspect_ratios.includes(aspectRatio) ||
        (data.resolution && data.resolution !== '480p')) throw failure('请选择本地 H3 支持的 480p、画幅和时长', 422)
    if (data.usePreviousTail || data.previousFrameAssetIds?.length || data.firstFrameInput || data.lastFrameInput) {
      throw failure('本地 H3 支持普通参考，请关闭首尾帧衔接', 422)
    }
    if (data.referenceAudioUrls?.length) throw failure('本地 H3 暂未接入音频参考', 422)
    const assets = (data.referenceAssetIds || []).map(id => domain.require(id, 'media'))
    const imageUrls = [
      ...(data.referenceImageUrls || []).map(item => typeof item === 'string' ? item : item.url),
      ...assets.filter(asset => asset.mime_type.startsWith('image/')).map(asset => asset.url),
    ]
    const videoUrls = [
      ...assets.filter(asset => asset.mime_type.startsWith('video/')).map(asset => asset.url),
      ...(data.referenceQuickVideoIds || []).map(id => domain.require(id, 'video').output_url),
    ]
    if (segment) {
      const hydrated = domain.segment(segment)
      if (segment.comic_source_asset_id && data.useCurrentFrame && segment.frame_url) imageUrls.push(segment.frame_url)
      if (data.useCharacterReferences) for (const cast of hydrated.characters) {
        const image = cast.full_body_url || cast.half_body_url || cast.face_url || cast.contact_sheet_url
        if (image) imageUrls.push(image)
      }
      if (data.useSceneReference && hydrated.scene?.reference_url) imageUrls.push(hydrated.scene.reference_url)
      if (data.useCurrentFrame && segment.frame_url) imageUrls.push(segment.frame_url)
      if (data.customReferenceAssetId) imageUrls.push(domain.require(data.customReferenceAssetId, 'media').url)
      if (data.videoReferenceAssetId) videoUrls.push(domain.require(data.videoReferenceAssetId, 'media').url)
    }
    const referenceImageUrls = [...new Set(imageUrls)]
    if (referenceImageUrls.length > 9 || videoUrls.length > 1) throw failure('本地 H3 最多支持 9 张图和 1 段参考视频', 422)
    if (assets.some(asset => !/^(image|video)\//.test(asset.mime_type))) throw failure('本地 H3 支持图片与视频参考', 422)
    referenceImageUrls.forEach(url => h3Asset(url, 'image'))
    if (videoUrls.length) h3Asset(videoUrls[0], 'video')
    if (segment && store.list('video', segment.id).some(videoPending)) throw failure('该分镜已有进行中的任务', 409)
    const local_h3_config = Object.fromEntries(Object.entries(config).filter(([key]) => key === 'videoBackend' || key.startsWith('h3')))
    const video = store.put('video', {
      segment_id: segment?.id || null, episode_id: segment?.episode_id || null, project_id: segment?.project_id || null,
      status: 'QUEUED', phase: 'waiting', version_no: quick ? 1 : store.list('video', segment.id).length + 1,
      prompt, provider_prompt: appendProductionRules(prompt, rulesFor('video', prompt, segment)),
      model_name: h3ModelName, duration_seconds: durationSeconds, aspect_ratio: aspectRatio, resolution: '480p',
      generate_audio: true, output_url: '', billing_mode: 'LOCAL_H3', seed: Math.floor(Math.random() * 2 ** 32),
      request_json: { aspectRatio, durationSeconds, referenceImageUrls, referenceVideoUrl: videoUrls[0],
        useCurrentFrame: Boolean(data.useCurrentFrame), useCharacterReferences: Boolean(data.useCharacterReferences) },
      local_h3_config,
    }, segment?.id || 'quick')
    runLocalVideo(video)
    return video
  }
  function updateEntity(kind,id,data,parent=null){const current=domain.require(id,kind);return store.put(kind,{...current,...snake(data)},parent)}
  function generateVideo(segmentId,data,quick=false) {
    const segment=quick?null:domain.require(segmentId,'segment')
    const episode = segment?.comic_source_asset_id && store.get(segment.episode_id)
    if (episode?.comic_enrich && !episode.comic_analysis_complete) throw failure('请先完成漫画解析', 409)
    const prompt=requireText(data.prompt||segment?.video_prompt,'视频提示词')
    const config = localConfig(settings())
    if (isLocal(config)) {
      if (data.modelName !== h3ModelName) throw failure('请先在 AI 接口配置或选择本地 H3 视频模型', 409)
      return generateLocalVideo(segment, data, quick, prompt, config)
    }
    if (data.modelName === h3ModelName) throw failure('视频生成模式已更改，请重新打开页面', 409)
    if(!settings().videoBaseUrl||!settings().videoModel)throw failure('请先在 AI 接口配置视频模型',409)
    if(data.videoReferenceAssetId||data.referenceQuickVideoIds?.length||Number(data.referenceVideoCount))throw failure('当前方舟接入支持文字与图片参考，视频参考请先移除',422)
    if(data.usePreviousTail||data.previousFrameAssetIds?.length)throw failure('自动衔接尾帧尚未接入本地引擎，请先关闭衔接尾帧；可手动导入参考图片',422)
    if(quick&&data.autoOptimizePrompt&&(!settings().baseUrl||!settings().textModel))throw failure('开启自动优化需要先配置文本模型，或关闭自动优化',422)
    const references=[...(data.referenceImageUrls||[]),...(data.referenceAssetIds||[]).map(id=>store.get(id)?.url).filter(Boolean)]
    if(segment){
      const hydrated=domain.segment(segment)
      if(data.useCharacterReferences)for(const cast of hydrated.characters){const assetId=cast.ark_asset_id||cast.ark_asset_ids?.[0];if(/seedance/i.test(settings().videoModel)&&!assetId)throw failure('此 Seedance 角色尚未绑定方舟素材编号',422);if(assetId||cast.face_url)references.push({url:assetId?'asset://'+assetId:cast.face_url,role:'reference_image'})}
      if(data.useSceneReference&&hydrated.scene?.reference_url)references.push({url:hydrated.scene.reference_url,role:'reference_image'})
      if(data.useCurrentFrame&&segment.frame_url)references.push({url:segment.frame_url,role:'first_frame'})
      if(data.customReferenceAssetId){const media=domain.require(data.customReferenceAssetId,'media');references.push({url:media.url,role:'reference_image'})}
    }
    if(references.length>9)throw failure('最多使用 9 张参考图片',422)
    data={...data,durationSeconds:Number(data.durationSeconds)||segment?.duration_seconds||5,referenceImageUrls:references,aspectRatio:data.aspectRatio||(segment?domain.project(segment.project_id).aspect_ratio:'16:9')}
    const productionRules = rulesFor('video', prompt, segment)
    const video=store.put('video',{segment_id:segmentId||null,episode_id:segment?.episode_id||null,project_id:segment?.project_id||null,status:'QUEUED',version_no:quick?1:store.list('video',segmentId).length+1,prompt,model_name:settings().videoModel,duration_seconds:Number(data.durationSeconds)||segment?.duration_seconds||5,aspect_ratio:data.aspectRatio||'16:9',resolution:data.resolution||'720p',output_url:'',request_json:data},quick?'quick':segmentId)
    const task=job(segment?.episode_id,'VIDEO_GENERATE',async()=>{
      try {
        const optimized=quick&&data.autoOptimizePrompt?await ai.text('把以下内容整理为视频提示词，保留人物与对白，只输出提示词：\n'+prompt):prompt
        const actualPrompt=appendProductionRules(optimized,productionRules)
        store.put('video',{...store.get(video.id),provider_prompt:actualPrompt},quick?'quick':segmentId)
        const media=await ai.video(actualPrompt,data,providerId=>store.put('video',{...store.get(video.id),provider_task_id:providerId,status:'RUNNING'},quick?'quick':segmentId))
        const result=store.put('video',{...store.get(video.id),status:'SUCCEEDED',output_url:media.url},quick?'quick':segmentId)
        if(segment)domain.saveSegment(segment.id,{currentVideoId:video.id,status:'READY'})
        return result
      }catch(error){store.put('video',{...store.get(video.id),status:'FAILED',error_message:error.message},quick?'quick':segmentId);throw error}
    })
    store.put('video',{...video,job_id:task.id},quick?'quick':segmentId)
    return video
  }
  async function route(method,url,data) {
    const p=url.pathname,parts=p.split('/').filter(Boolean)
    if(p==='/api/auth/me'||p==='/api/story/profile'&&method==='GET')return getProfile()
    if(p==='/api/story/profile'&&method==='PATCH'){store.put('profile',{id:'local-profile',...store.get('local-profile'),...data});return getProfile()}
    if (p === '/api/local/production-rules') {
      const current = readProductionRules(store)
      if (method === 'GET') return current
      if (method === 'PUT') {
        if (data.revision !== current.revision) throw failure('规则库已更新，请重新打开后编辑', 409)
        const rules = normalizeProductionRules(data.rules)
        return store.put('production-rules', { id: libraryId, revision: current.revision + 1, rules })
      }
    }
    if(p==='/api/local/settings'){
      if(method==='GET'){const keys=await vault.load();return {...localConfig(settings()),hasApiKey:Boolean(keys.apiKey),hasVideoApiKey:Boolean(keys.videoApiKey)}}
      if(method==='PUT'){
        const allowed=['baseUrl','textModel','imageModel','comicVisionModel','comicEditModel','videoBaseUrl','videoModel','videoBackend','h3RenderHost','h3RenderPort','h3EncodeHost','h3EncodePort','h3RestartScript']
        for(const field of ['baseUrl','videoBaseUrl'])if(data[field]){try{require('./ai.cjs').endpoint(data[field],'')}catch(error){throw failure(error.message,422)}}
        const next = localConfig({ ...settings(), ...Object.fromEntries(allowed.filter(key => key in data).map(key => [key, String(data[key] ?? '').trim()])) })
        try { validateConfig(next) } catch (error) { throw failure(error.message, 422) }
        const keys=await vault.load()
        for(const field of ['apiKey','videoApiKey'])if(data[field])keys[field]=String(data[field]).trim()
        if(data.apiKey||data.videoApiKey)await vault.save(keys)
        store.put('settings',{id:'desktop-settings',...next})
        return {saved:true}
      }
    }
    if(p==='/api/local/h3-machines'&&method==='GET')return {items:await h3.machineStatus(localConfig(settings()))}
    if (p === '/api/local/h3-machines/start' && method === 'POST') {
      const config = localConfig(settings())
      if (!isLocal(config)) throw failure('请先选择本地 ComfyUI 模式', 422)
      try { await h3.startRender(config) } catch (error) { throw failure(error.message, 503) }
      return { started: true }
    }
    if(p==='/api/local/info')return {directory,version:require('../package.json').version,projects:store.list('project').length,media:store.list('media').length}
    if(p==='/api/local/backup'&&method==='GET'){
      const documents=store.db.prepare('SELECT kind,parent,body FROM documents').all().map(row=>({...row,body:JSON.parse(row.body)}))
      const media=[]
      for(const item of store.list('media'))media.push({name:path.basename(item.url),content:(await fsp.readFile(path.join(directory,'media',path.basename(item.url)))).toString('base64')})
      return {format:'framemark-desktop',version:1,createdAt:new Date().toISOString(),documents,media}
    }
    if(p==='/api/local/restore'&&method==='POST'){
      if(data.confirm!==true)throw failure('请确认导入备份，已有相同编号内容将被覆盖',422)
      const backup=data.backup
      if(backup?.format!=='framemark-desktop'||backup.version!==1||!Array.isArray(backup.documents)||!Array.isArray(backup.media)||backup.documents.length>100000)throw failure('不是有效的帧章备份',422)
      const kinds=new Set(['project','episode','segment','cast','video','job','workbench','revision','character','character-version','scene','scene-version','style','style-version','media','film-asset','profile','settings','template','cover','production-rules'])
      for(const row of backup.documents)if(!kinds.has(row.kind)||typeof row.body?.id!=='string'||row.body.id.length>100||row.body.apiKey||row.body.videoApiKey)throw failure('备份数据无效，未导入',422)
      for (const row of backup.documents) {
        if (row.kind !== 'production-rules' && row.body.id !== libraryId) continue
        if (row.kind !== 'production-rules' || row.body.id !== libraryId || !Number.isSafeInteger(row.body.revision) || row.body.revision < 1) {
          throw failure('备份中的制作规则库无效', 422)
        }
        row.body.rules = normalizeProductionRules(row.body.rules)
      }
      for(const item of backup.media){if(!/^[a-f0-9-]+\.(png|jpe?g|webp|gif|mp4|webm|mp3|wav|json|txt|md|srt)$/.test(item.name)||typeof item.content!=='string')throw failure('备份素材无效，未导入',422)}
      for(const item of backup.media)await fsp.writeFile(path.join(directory,'media',item.name),Buffer.from(item.content,'base64'),{mode:0o600})
      store.transaction(()=>{for(const row of backup.documents)store.put(row.kind,row.body,row.parent||null)})
      return {restored:true,documents:backup.documents.length}
    }
    if(p==='/api/local/test'&&method==='POST'){await ai.text('只回复 OK');return {ok:true}}
    if(p==='/api/story/compshare-h3/provider')return {configured:false,enabled:false}
    if(p==='/api/story/ai-credentials')return {configured:Boolean(settings().videoModel),enabled:true,credential_mode:'BYOK',validation_status:settings().videoModel?'CONFIGURED':'UNCONFIGURED'}
    if(p==='/api/story/wallet')return getProfile().wallet
    if(p==='/api/story/wallet/transactions')return []
    if(p==='/api/story/wallet/video-estimate')return {sufficient:true,billing_mode:isLocal(settings())?'LOCAL_H3':'BYOK',estimated_cost_cny:null,reserve_amount:null}
    if(p==='/api/story/video-options')return videoModels()
    if(p==='/api/story/comic-options'&&method==='GET')return comicOptions()
    if(p==='/api/story/image-options')return {models:settings().imageModel?[{model_name:settings().imageModel,display_name:settings().imageModel}]:[],default_model:settings().imageModel||''}
    if(p==='/api/story/style-presets')return presets
    if(p==='/api/story/bootstrap')return {activeEpisode:store.list('episode')[0]?domain.episode(store.list('episode')[0].id):null}
    if(p==='/api/story/comic-projects'&&method==='POST')return createComicProject(data)
    if(p==='/api/story/projects'){
      if(method==='POST')return domain.createProject(data)
      return store.list('project').filter(item=>!url.searchParams.get('keyword')||item.title.includes(url.searchParams.get('keyword'))).map(item=>domain.project(item.id))
    }
    if(parts[2]==='projects'){
      const id=parts[3],project=domain.require(id,'project'),suffix=parts[4]
      if(!suffix){if(method==='GET')return domain.project(id);if(method==='PATCH')return updateEntity('project',id,data);if(method==='DELETE'){store.transaction(()=>{const episodes=store.list('episode',id).map(item=>item.id),segments=episodes.flatMap(episodeId=>store.list('segment',episodeId).map(item=>item.id)),parents=[id,...episodes,...segments];store.db.prepare(`DELETE FROM documents WHERE parent IN (${parents.map(()=>'?').join(',')}) OR json_extract(body,'$.project_id') = ?`).run(...parents,id);store.delete(id)});return {deleted:true}}}
      if(suffix==='episodes'&&method==='POST')return domain.createEpisode(id,data.title)
      if(suffix==='style'&&method==='PUT'){if(data.styleVersionId)domain.require(data.styleVersionId,'style-version');return store.put('project',{...project,active_style_version_id:data.styleVersionId||null})}
      if(suffix==='cast'){
        const castId=parts[5]
        if(!castId){if(method==='GET')return domain.project(id).cast;const name=data.name||data.extractedName||'新角色',existing=store.list('cast',id).find(item=>item.extracted_name===name);return store.put('cast',{...existing,...snake(data),project_id:id,extracted_name:name,role_type:data.roleType||existing?.role_type||'MAJOR'},id)}
        const cast=domain.require(castId,'cast')
        if(method==='DELETE'){store.delete(castId);return {deleted:true}}
        if(parts[6]==='name')return store.put('cast',{...cast,extracted_name:requireText(data.name,'角色名称',120),description:data.description||cast.description},id)
        return store.put('cast',{...cast,...snake(data)},id)
      }
    }
    if(p==='/api/story/characters'||p==='/api/story/scene-library'||p==='/api/story/style-library'){
      const kind=parts[2]==='characters'?'character':parts[2]==='scene-library'?'scene':'style'
      if(method==='POST')return domain.createLibrary(kind,data)
      return domain.library(kind)
    }
    if(['characters','scene-library','style-library'].includes(parts[2])&&parts[3]){
      const kind=parts[2]==='characters'?'character':parts[2]==='scene-library'?'scene':'style',id=parts[3]
      if(parts[4]==='versions'&&method==='POST')return domain.version(kind,id,data)
      if(parts.length===4&&method==='PATCH')return updateEntity(kind,id,data)
      if(parts.length===4&&method==='DELETE'){domain.require(id,kind);for(const version of store.list(kind+'-version',id))store.delete(version.id);store.delete(id);return {deleted:true}}
    }
    if(['character-versions','scene-versions','styles'].includes(parts[2])){
      const kind=parts[2]==='character-versions'?'character':parts[2]==='scene-versions'?'scene':'style',id=parts[3],version=domain.require(id,kind+'-version'),parent=version[kind+'_id']
      if(method==='PATCH'&&parts.length===4){if(version.status==='LOCKED')throw failure('此版本已锁定，请创建新版本再修改',409);return updateEntity(kind+'-version',id,data,parent)}
      if(method==='DELETE'&&parts.length===4){store.delete(id);return {deleted:true}}
      if(parts[4]==='lock'){if(kind!=='style'&&!version.reference_url&&!version.face_url)throw failure('请先上传或生成素材图片',422);return store.put(kind+'-version',{...version,status:'LOCKED'},parent)}
      if(parts[4]==='generate')return job(null,kind.toUpperCase()+'_IMAGE',async()=>{const media=await ai.image(version.identity_prompt||version.prompt||version.description||store.get(parent).description);return store.put(kind+'-version',{...version,[kind==='character'?'face_url':'reference_url']:media.url},parent)})
      if(parts[4]==='ark-asset'&&method==='PUT')return store.put(kind+'-version',{...version,ark_asset_id:requireText(data.assetId||data.arkAssetId,'方舟素材编号',200)},parent)
      if(parts[4]==='ark-asset'&&method==='DELETE')return store.put(kind+'-version',{...version,ark_asset_id:null},parent)
    }
    if(p==='/api/story/media/uploads'&&method==='POST')return upload(data)
    if(p==='/api/story/assets')return {items:store.list('media'),total:store.list('media').length}
    if(parts[2]==='episodes'){
      const id=parts[3],episode=domain.require(id,'episode'),suffix=parts[4]
      if(!suffix)return domain.episode(id)
      if(suffix==='comic-analysis'&&method==='POST')return startComicAnalysis(episode)
      if(suffix==='script'&&method==='PUT')return domain.saveScript(id,data)
      if(suffix==='scripts'&&parts[5]==='analyze')return domain.analyze(id,data)
      if(suffix==='scripts'&&parts[5]==='generate')return job(id,'SCRIPT_GENERATE',async()=>{const content=await ai.text('请根据以下要求编写中文短剧剧本，以空行分隔场次与段落，场次标题用「场次1：地点 时间」，人物对白用「人物名：对白」。只输出剧本：\n'+(data.brief||data.idea||data.instruction||data.content||domain.project(episode.project_id).summary));domain.saveScript(id,{content});domain.analyze(id,{content,segmentDurationSeconds:data.segmentDurationSeconds});return {content}})
      if(suffix==='segments'&&parts.length===5&&method==='POST')return domain.newSegment(id,data)
      if(suffix==='cast'&&parts[6]==='generate-character')return job(id,'CHARACTER_IMAGE',async()=>{const cast=domain.require(parts[5],'cast');if(cast.project_id!==episode.project_id)throw failure('角色不属于此项目');const prompt=cast.description||`${cast.extracted_name}，角色设计，清晰的正面全身形象，无文字`;const media=await ai.image(prompt);const character=domain.createLibrary('character',{name:cast.extracted_name,description:cast.description||'',identityPrompt:prompt,faceUrl:media.url});const version=character.versions[0];store.put('character-version',{...version,status:'LOCKED'},character.id);store.put('cast',{...cast,character_version_id:version.id},episode.project_id);return {character_id:character.id,character_version_id:version.id}})
      if (suffix === 'segments' && parts[5] === 'ai-write') {
        const selected = domain.episode(id).segments.filter(item => !data.segmentIds?.length || data.segmentIds.includes(item.id))
        const requests = selected.map(item => {
          const instruction = typeof data.instruction === 'string' ? data.instruction.trim() : ''
          const source = [item.video_prompt || item.description, instruction].filter(Boolean).join('\n\n')
          const prompt = '将以下分镜优化为视频提示词，保留原对白和人物。只输出可直接生成的镜头提示词。\n' + source
          return [item.id, appendProductionRules(prompt, rulesFor('storyboard', source, item))]
        })
        return job(id, 'SEGMENT_AI_WRITE', async () => {
          const proposals = []
          for (const [segmentId, request] of requests) {
            const prompt = await ai.text(request)
            proposals.push({ segment_id: segmentId, video_prompt: prompt, description: prompt })
          }
          return { proposals }
        })
      }
      if(suffix==='segment-scenes'&&method==='PUT'){for(const segmentId of data.segmentIds||[])domain.saveSegment(segmentId,{sceneVersionId:data.sceneVersionId||null});return domain.episode(id)}
      if(suffix==='workbench'){
        if(parts.length===5){const current=store.get('workbench-'+id)||{id:'workbench-'+id,episode_id:id,revision:0,data:{}};if(method==='PUT'){if(Number(data.revision)!==current.revision)throw failure('编辑版本已变化，请重新打开项目',409);return store.put('workbench',{...current,revision:current.revision+1,data:data.data},id)}return current}
        if(parts[5]==='history'){
          if(!parts[6]){if(method==='POST')return store.put('revision',{...data,episode_id:id,content:data.content||episode.script||'',snapshot:domain.episode(id),workbench:store.get('workbench-'+id)},id);return {items:store.list('revision',id).filter(item=>!url.searchParams.get('scope')||item.scope===url.searchParams.get('scope'))}}
          const revision=domain.require(parts[6],'revision')
          if(parts[7]==='restore'){
            if(revision.episode_id!==id)throw failure('历史记录不属于当前剧集',422)
            if(!['script','shots','assets','film'].includes(revision.scope))throw failure('此历史类型暂不支持恢复',422)
            if(revision.scope!=='script'&&!revision.snapshot)throw failure('此历史记录不包含可恢复快照',422)
            if(revision.scope==='film'&&!revision.workbench)throw failure('此历史记录不包含剪辑草稿',422)
            store.transaction(()=>{
              store.put('revision',{episode_id:id,scope:revision.scope,label:'恢复前自动保存',content:episode.script||'',snapshot:domain.episode(id),workbench:store.get('workbench-'+id)},id)
              if(revision.scope==='script')domain.saveScript(id,{content:revision.content||revision.snapshot?.script||''})
              if(revision.scope==='shots'){for(const segment of store.list('segment',id))store.delete(segment.id);for(const segment of revision.snapshot.segments||[])store.put('segment',segment,id)}
              if(revision.scope==='assets'){for(const cast of store.list('cast',episode.project_id))store.delete(cast.id);for(const cast of revision.snapshot.cast||[])store.put('cast',cast,episode.project_id);const project=domain.require(episode.project_id,'project');store.put('project',{...project,active_style_version_id:revision.snapshot.project?.active_style_version_id||null})}
              if(revision.workbench){const current=store.get('workbench-'+id);store.put('workbench',{...revision.workbench,revision:(current?.revision||0)+1},id)}
            });return domain.episode(id)
          }
          return revision
        }
        if(parts[5]==='voices'&&parts[6]==='upload'){if(!['.mp3','.wav'].includes(data.extension)||data.bytes.length>10*1024*1024)throw failure('请上传 10MB 以内的 MP3 或 WAV 音频');const source=await upload(data);return require('./film.cjs').extractAudio({url:source.url,store,directory,ffmpeg})}
        if(parts[5]==='media'&&method==='POST'&&data.operation==='extract_audio'){const video=domain.require(data.videoId,'video');if(video.episode_id!==id)throw failure('视频不属于当前剧集');return job(id,'MEDIA_AUDIO',()=>require('./film.cjs').extractAudio({url:video.output_url,store,directory,ffmpeg}))}
        if(parts[5]==='film-assets'){if(method==='POST'){const media=await upload(data);return store.put('film-asset',{...media,episode_id:id,kind:data.file.type.startsWith('image/')?'image':data.file.type.startsWith('audio/')?'audio':'video'},id)}return {items:store.list('film-asset',id)}}
        if(parts[5]==='film-exports')return {items:store.list('job',id).filter(item=>item.job_type==='VIDEO_EXPORT'&&item.status==='DONE').map(item=>({...item,...item.result_json,url:item.result_json?.output_url}))}
        if(parts[5]==='images'&&method==='POST'){const wb=store.get('workbench-'+id)||{id:'workbench-'+id,revision:0,data:{}};const next=structuredClone(wb.data);next.images||={};next.images[(data.kind||'storyboard')+':'+parts[6]]=data;return store.put('workbench',{...wb,revision:wb.revision+1,data:next},id)}
      }
      if(suffix==='covers'){
        if(method==='GET')return {items:store.list('cover',id)}
        if(data.confirmGenerate!==true||!data.imageData?.startsWith('data:image/png;base64,'))throw failure('请选择封面画面',422)
        return job(id,'COVER_POSTER',async()=>{const bytes=Buffer.from(data.imageData.slice('data:image/png;base64,'.length),'base64');if(bytes.length>10*1024*1024)throw failure('封面图片不能超过 10MB');const media=await saveMedia(bytes,'.png','image/png');return store.put('cover',{...media,episode_id:id,title:requireText(data.title,'封面标题',120),frame_time_seconds:Number(data.frameTimeSeconds)||0},id)})
      }
      if(suffix==='subtitles')return job(id,'VIDEO_SUBTITLE',async()=>{const subtitle=await require('./film.cjs').writeSubtitles({episode:domain.episode(id),store,directory});if(!subtitle.subtitle_url)throw failure('请先在分镜中填写台词');const exported=domain.episode(id).latest_export;if(exported)store.put('job',{...exported,result_json:{...exported.result_json,...subtitle}},id);return subtitle})
      if(suffix==='storyboard-previews'&&method==='POST'){
        const snapshot=domain.episode(id)
        if(!snapshot.segments.length||snapshot.segments.length>200)throw failure('预演需要 1 至 200 个分镜',422)
        if(store.list('job',id).some(item=>item.job_type==='STORYBOARD_PREVIEW'&&['PENDING','RUNNING'].includes(item.status)))throw failure('正在导出预演',409)
        const workbench=store.get('workbench-'+id)?.data
        return job(id,'STORYBOARD_PREVIEW',()=>require('./film.cjs').exportStoryboardPreview({
          episode:snapshot,settings:workbench?.storyboardPreview,images:workbench?.images,subtitles:data.subtitles===true,store,directory,ffmpeg
        }))
      }
      if(suffix==='exports'){if(data.confirmExport!==true)throw failure('请确认导出',422);return job(id,'VIDEO_EXPORT',()=>require('./film.cjs').exportFilm({episode:domain.episode(id),film:data.film,store,directory,ffmpeg}))}
    }
    if(parts[2]==='segments'){
      const id=parts[3],segment=domain.require(id,'segment'),suffix=parts[4]
      if(!suffix){if(method==='PATCH')return domain.saveSegment(id,data);if(method==='DELETE'){store.delete(id);const remaining=store.list('segment',segment.episode_id).sort((a,b)=>a.segment_index-b.segment_index);remaining.forEach((item,index)=>domain.saveSegment(item.id,{segmentIndex:index+1}));return domain.episode(segment.episode_id)}}
      if(suffix==='copy')return domain.newSegment(segment.episode_id,{afterSegmentId:id},segment)
      if(suffix==='characters'){const ids=new Set(segment.character_ids||[]);if(method==='PUT'){const cast=domain.require(data.projectCharacterId,'cast');if(cast.project_id!==segment.project_id)throw failure('角色不属于当前项目',422);ids.add(data.projectCharacterId)}else ids.delete(parts[5]);return domain.saveSegment(id,{characterIds:[...ids]})}
      if(suffix==='scene')return domain.saveSegment(id,{sceneVersionId:data.sceneVersionId||null})
      if(suffix==='video-settings')return domain.saveSegment(id,{videoSettingsJson:{...segment.video_settings,...segment.video_settings_json,...data,...snake(data)}})
      if(suffix==='merge'){const items=store.list('segment',segment.episode_id).sort((a,b)=>a.segment_index-b.segment_index),index=items.findIndex(item=>item.id===id),other=items[index+(data.direction==='previous'?-1:1)];if(!other)throw failure('没有可合并的相邻镜头');domain.saveSegment(other.id,{videoPrompt:[other.video_prompt,segment.video_prompt].join('\n'),durationSeconds:Math.min(15,other.duration_seconds+segment.duration_seconds)});store.delete(id);return domain.episode(segment.episode_id)}
      if(suffix==='videos'){
        if(parts[6]==='current'){const video=domain.require(parts[5],'video');if(video.segment_id!==id)throw failure('视频不属于该镜头',422);domain.saveSegment(id,{currentVideoId:video.id});return domain.segment(store.get(id))}
        if(method==='GET')return store.list('video',id).map(item=>({...item,is_current:segment.current_video_id===item.id}))
        if(method==='POST')return generateVideo(id,data)
      }
      if(suffix==='external-videos'&&method==='PUT'){if(!store.list('media').some(item=>item.url===data.outputUrl&&item.mime_type.startsWith('video/')))throw failure('请选择本机已导入的视频');const video=store.put('video',{segment_id:id,episode_id:segment.episode_id,project_id:segment.project_id,status:'SUCCEEDED',output_url:data.outputUrl,duration_seconds:Number(data.durationSeconds)||segment.duration_seconds,version_no:store.list('video',id).length+1,model_name:'本机导入',aspect_ratio:domain.project(segment.project_id).aspect_ratio,billing_mode:'LOCAL'},id);domain.saveSegment(id,{currentVideoId:video.id,status:'READY'});return video}
      if(suffix==='reference-video-clip'&&method==='POST'){
        const sourceVideo = data.sourceVideoId ? domain.require(data.sourceVideoId, 'video') : null
        const sourceAsset = data.sourceAssetId ? domain.require(data.sourceAssetId, 'media') : null
        const start = Number(data.startSeconds), duration = Number(data.endSeconds) - start
        if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0 || duration > 15) {
          throw failure('请选择不超过 15 秒的视频参考片段', 422)
        }
        const { file } = h3Asset(sourceVideo?.output_url || sourceAsset?.url, 'video')
        const bytes = await require('./film.cjs').referenceVideo({filename:file,start,duration,directory,ffmpeg})
        const clip = await saveMedia(bytes, '.mp4', 'video/mp4')
        return store.put('media', { ...clip, duration_seconds: duration, source_video_id: sourceVideo?.id,
          source_asset_id: sourceAsset?.id, label: '视频参考' })
      }
      if (['regenerate','regenerate-chain'].includes(suffix)) {
        const prompt = segment.video_prompt || segment.description
        const rules = rulesFor('storyboard', prompt, segment)
        return job(segment.episode_id, 'STORYBOARD_FIRST_FRAME', async () => {
          const opening = rules.length ? '生成分镜的起始画面，取制作规则中适用于这一帧的画面要求。\n' + (prompt || '') : prompt
          const media = await ai.image(appendProductionRules(opening, rules))
          domain.saveSegment(id, { frameUrl: media.url })
          return { url: media.url }
        })
      }
      if(suffix==='approve-frame')return domain.saveSegment(id,{status:'APPROVED'})
      if(suffix==='reference-videos')return {items:store.list('video').filter(item=>item.status==='SUCCEEDED'&&item.output_url&&
        (!url.searchParams.get('project_id')||item.project_id===url.searchParams.get('project_id'))&&
        (!url.searchParams.get('keyword')||String(item.prompt||'').includes(url.searchParams.get('keyword'))))
        .map(item=>({...item,source_type:'VIDEO',url:item.output_url,label:'镜头 '+(store.get(item.segment_id)?.segment_index||''),title:item.prompt}))}
      if(suffix==='continuity-videos')return {items:store.list('video').filter(item=>item.status==='SUCCEEDED')}
    }
    if(parts[2]==='jobs'&&method==='GET')return domain.require(parts[3],'job')
    if(parts[2]==='videos'&&method==='GET')return domain.require(parts[3],'video')
    if(p==='/api/story/quick-videos/conversation')return {items:store.list('video','quick').reverse(),has_more:false,next_cursor:null}
    if(p==='/api/story/quick-videos/history'||p==='/api/story/generation-history'){
      const state=url.searchParams.get('state')||'ALL',keyword=url.searchParams.get('keyword')||'',offset=Number(url.searchParams.get('offset'))||0,limit=Math.max(1,Math.min(100,Number(url.searchParams.get('limit'))||20))
      const items=store.list('video').map(item=>{const segment=item.segment_id&&store.get(item.segment_id);return {...item,prompt_snapshot:item.prompt||segment?.video_prompt||'',source_type:item.segment_id?'SEGMENT':'QUICK',project_title:store.get(item.project_id)?.title,segment_index:segment?.segment_index,billing_mode:item.billing_mode||'BYOK'}}).filter(item=>(state==='ALL'||(state==='ACTIVE'?['PENDING','RUNNING','QUEUED'].includes(item.status):item.status===state))&&(!keyword||item.prompt_snapshot.includes(keyword)))
      return {items:items.slice(offset,offset+limit),total:items.length}
    }
    if(p==='/api/story/quick-videos'){if(method==='POST')return generateVideo(null,data,true);return store.list('video','quick')}
    if(parts[2]==='quick-videos'&&parts[3]&&parts.length===4){if(method==='DELETE'){store.delete(parts[3]);return {deleted:true}}return domain.require(parts[3],'video')}
    if(p==='/api/story/workbench/voices')return {items:[]}
    if(p==='/api/story/admin/video-templates'&&method==='POST'){
      const cover=domain.require(data.coverAssetId,'media')
      const slots=(data.slots||[]).map((slot,index)=>{const asset=domain.require(slot.assetId,'media');return {key:'slot-'+index,asset_id:asset.id,label:slot.label,replaceable:Boolean(slot.replaceable),reference:{url:asset.url,media_type:asset.mime_type.startsWith('video/')?'video':'image'}}})
      return store.put('template',{name:requireText(data.name,'模板名称',120),description:data.description||'',status:'DRAFT',version:1,cover_url:cover.url,example_url:data.exampleAssetId?store.get(data.exampleAssetId)?.url:null,config:data.config,spec:data.config,editor_slots:slots,slots})
    }
    if(parts[2]==='admin'&&parts[3]==='video-templates'&&parts[4]){
      const current=domain.require(parts[4],'template')
      if(data.version!==current.version)throw failure('模板版本已更新，请重新打开',409)
      if(parts[5]==='status'){return store.put('template',{...current,status:data.status==='PUBLISHED'?'PUBLISHED':'DRAFT',version:current.version+1})}
      const cover=data.coverAssetId==='existing'?current.cover_url:domain.require(data.coverAssetId,'media').url
      const slots=(data.slots||[]).map((slot,index)=>{const asset=domain.require(slot.assetId,'media');return {key:'slot-'+index,asset_id:asset.id,label:slot.label,replaceable:Boolean(slot.replaceable),reference:{url:asset.url,media_type:asset.mime_type.startsWith('video/')?'video':'image'}}})
      return store.put('template',{...current,name:requireText(data.name,'模板名称',120),description:data.description||'',cover_url:cover,config:data.config,spec:data.config,editor_slots:slots,slots,version:current.version+1})
    }
    if(p==='/api/story/video-templates'||p==='/api/story/admin/video-templates')return store.list('template').filter(item=>p.includes('/admin/')||item.status==='PUBLISHED')
    if(parts[2]==='video-templates'&&parts[3]){
      const template=domain.require(parts[3],'template')
      if(!parts[4])return template
      if(data.version!==template.version)throw failure('模板已更新，请重新打开',409)
      if(parts[4]==='estimate')return {sufficient:Boolean(settings().videoModel),billing_mode:'BYOK',estimated_cost_cny:null,reserve_amount:null}
      if(parts[4]==='generate'){
        if(data.confirmCost!==true)throw failure('请确认使用接口生成',422)
        const previous=store.list('video','quick').find(item=>data.idempotencyKey&&item.request_json?.idempotencyKey===data.idempotencyKey)
        if(previous)return previous
        const ids=template.slots.map(slot=>slot.replaceable&&data.replacements?.[slot.key]||slot.asset_id)
        return generateVideo(null,{...template.config,referenceAssetIds:ids,idempotencyKey:data.idempotencyKey},true)
      }
    }
    throw failure(method==='GET'?'本地版没有此数据接口':'此功能暂未接入本地引擎，当前数据未修改',method==='GET'?404:501)
  }
  async function serveFile(req,res,filename) {
    let stat
    try{stat=await fsp.stat(filename);if(!stat.isFile())throw new Error()}catch{throw failure('文件不存在',404)}
    res.setHeader('Content-Type',types[path.extname(filename)]||'application/octet-stream')
    res.setHeader('Accept-Ranges','bytes')
    let start=0,end=stat.size-1,status=200
    if(req.headers.range){const match=req.headers.range.match(/^bytes=(\d+)-(\d*)$/);if(!match)throw failure('不支持此文件范围',416);start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),end):end;if(start>end||start>=stat.size)throw failure('文件范围无效',416);status=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${stat.size}`)}
    res.writeHead(status,{'Content-Length':Math.max(0,end-start+1)})
    if(req.method==='HEAD')return res.end()
    fs.createReadStream(filename,{start,end}).on('error',()=>res.destroy()).pipe(res)
  }
  const server=http.createServer(async(req,res)=>{
    try {
      if(req.headers.host!==new URL(origin).host)throw failure('无效主机',403)
      const url=new URL(req.url,origin)
      res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
      if(url.pathname==='/health'){res.writeHead(200,{'Content-Type':'application/json'});return res.end('{"status":"ok","mode":"desktop-local"}')}
      const cookie=Object.fromEntries((req.headers.cookie||'').split(';').map(item=>item.trim().split('=')))
      if(!equal(cookie.framemark_desktop_session,secret))throw failure('本机会话无效，请重新打开桌面应用',401)
      if(req.headers.origin&&req.headers.origin!==origin)throw failure('不允许跨站请求',403)
      const thumbnailId = url.pathname.match(/^\/api\/story\/videos\/([\w-]+)\/thumbnail$/)?.[1]
      if (thumbnailId && ['GET', 'HEAD'].includes(req.method)) {
        const thumbnail = await generationThumbnail(thumbnailId)
        res.setHeader('Cache-Control', 'private, max-age=86400')
        return await serveFile(req, res, thumbnail)
      }
      if(url.pathname.startsWith('/api/')){
        const result=await route(req.method,url,['GET','HEAD'].includes(req.method)?{}:await body(req))
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(JSON.stringify(result))
      }
      const relative=decodeURIComponent(url.pathname).replace(/^\/+/,''),base=relative.startsWith('media/')?directory:staticDirectory
      let filename=path.resolve(base,relative||'index.html')
      if(!filename.startsWith(path.resolve(base)+path.sep))throw failure('无效路径',403)
      if(!relative.startsWith('media/')&&!path.extname(relative))filename=path.join(staticDirectory,'index.html')
      return await serveFile(req,res,filename)
    }catch(error){if(res.headersSent)return res.destroy();res.writeHead(error.status||500,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({detail:error.status?error.message:'本地操作失败，请重试；已有数据仍保存在本机'}))}
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)})
  origin='http://127.0.0.1:'+server.address().port
  for (const video of store.list('video').filter(item => item.local_h3_config && videoPending(item)).reverse()) runLocalVideo(video)
  for (const project of store.list('project').filter(item => item.entry_mode === 'COMIC')) {
    for (const episode of store.list('episode', project.id)) exportComicWhenReady(episode.id)
  }
  return {origin,secret,store,domain,close:()=>{closing=true;h3.close();require('./film.cjs').cancelAll();return new Promise(resolve=>server.close(()=>{store.close();resolve()}))}}
}
module.exports={startServer}
