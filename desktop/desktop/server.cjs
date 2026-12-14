const http = require('node:http')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { Store } = require('./store.cjs')
const { packEpisode } = require('./episode-transfer.mjs')
const archives = require('./workspace-archive.cjs')
const { Domain, snake, requireText, characterReferenceUrl } = require('./domain.cjs')
const { libraryId, readProductionRules, normalizeProductionRules, applicableRules, appendProductionRules } = require('./production-rules.cjs')
const { aiClient } = require('./ai.cjs')
const { inspectBatch, referenceChoices, comicImages } = require('./comic.cjs')
const { createLocalH3, localConfig, validateConfig, isLocal, model: h3Model, modelName: h3ModelName } = require('./local-h3.cjs')
const { createCloudH3, providerFor, cloudProviderForModel, videoPlan } = require('./cloud-h3.cjs')
const { defaultVgenvTier, vgenvTiers, vgenvModelName, vgenvTierForModel } = require('./vgenv-model.mjs')
const { appendVideoStyle } = require('./video-style.mjs')
const { rifeRates } = require('./film-target.mjs')
const { createMinimaxContextIr, normalizeBaseUrl: normalizeMinimaxBaseUrl, DEFAULT_MINIMAX_BASE_URL } = require('./minimax-context-ir.cjs')
const { validateH3Prompt, validateH3Input, removeRetentionAnalysis, comicH3Prompt, h3RewriteRequest, h3ActionGuidance, h3RewriteResult, referenceFields, textFields } = require('./h3-prompt.cjs')
const { creativeScriptRequest, castExtractionRequest, parseCreativeScript, projectTitleGuidance, parseProjectTitle } = require('./creative-script.cjs')
const { storyboardRequest, parseStoryboard, draftStoryboard, castDirectionImages, shotDirectionRequest, readStoryboardJson } = require('./storyboard.cjs')
const { renderScene } = require('./scene-images.cjs')
const { backfillScenes } = require('./agent-scene-archive.cjs')
const { creativeAgent, shotVideoInputs } = require('./creative-agent.cjs')
const { createFilmProduction } = require('./agent-film-production.cjs')
const { reviewFilmTake } = require('./agent-film-review.cjs')
const { selectScenePlate, reviewFilmAppearance } = require('./agent-film-appearance.cjs')
const { planShotPost } = require('./agent-shot-post.cjs')
const { selectShotLooks, withShotLooks, takePortrait } = require('./agent-shot-looks.cjs')
const { readLightCut } = require('./film-light-cut.cjs')
const { readPost, activePost } = require('./film-post.mjs')
const { createFrameLibrary } = require('./frame-library.cjs')
const { defaultUpscaleHost, defaultUpscaleModel, upscaleModels, upscaleVideo, validUpscaleHost } = require('./video-upscale.cjs')
const comfyImage = require('./comfy-image.cjs')
const { prepareCharacterSheet } = require('./character-sheet.cjs')
const { conciseShotGuidance, quotedShotText, shotPromptDialogue, shotPromptMentionedCharacterIds, readStoredShotDialogue, applyShotAliases, characterNameIndex } = require('./shot-prompt.cjs')
const { formatShotFrameMentions, formatShotImageMention, hasShotImageMention, nextShotImageNumber, removeShotImageMention, shotImageMentionNameFor } = require('./shot-image-mention.mjs')
const { promptMentionParts } = require('./prompt-mentions.mjs')
const { shotNumbers } = require('./shot-numbers.mjs')
const { filmBypassKey } = require('./film-shot-participation.mjs')
const { parseSubRip, serializeSubRip, planSubtitleEdits } = require('./subtitle-cues.cjs')
const presets = require('./style-presets.json')
const styleFamilies = new Map(presets.filter(preset => preset.family).map(preset => [preset.key, preset.family]))

const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav','.woff2':'font/woff2','.srt':'text/plain; charset=utf-8'}
const filmAudioTypes = {'.mp3':'audio/mpeg','.wav':'audio/wav','.m4a':'audio/mp4','.aac':'audio/aac','.flac':'audio/flac','.ogg':'audio/ogg','.opus':'audio/ogg'}
Object.assign(types, filmAudioTypes, {'.glb':'model/gltf-binary','.hdr':'image/vnd.radiance'})
const failure = (message,status=400) => Object.assign(new Error(message),{status})
const sameProvider = (left,right) => URL.canParse(left) && URL.canParse(right) && new URL(left).origin === new URL(right).origin
const textReasoningEfforts = new Set(['', 'low', 'medium', 'high', 'xhigh', 'max'])

function validateTextReasoningEffort(value) {
  if (!textReasoningEfforts.has(value)) throw failure('请选择有效的思考程度', 422)
  return value
}

async function startServer({directory,staticDirectory,vault,port=0,ffmpeg,checkUpdate,fetchPublic,fetchCloudVideo=fetch,cloudPollMs=5000,onVideoCompleted,onAgentCompleted}) {
  const store = new Store(directory), domain = new Domain(store)
  let origin, memoryCredentials={},closing=false
  vault ||= {load:async()=>memoryCredentials,save:async value=>{memoryCredentials=value}}
  const settings = () => store.get('desktop-settings') || {}
  async function textConnection(data) {
    const saved = settings()
    const baseUrl = String(data.baseUrl ?? saved.baseUrl ?? '').trim()
    if (!baseUrl) throw failure('请填写接口地址', 422)
    const textModel = String(data.textModel ?? saved.textModel ?? '').trim()
    const sameTextModel = baseUrl === saved.baseUrl && textModel === saved.textModel
    const apiKey = String(data.apiKey || '').trim()
      || (sameProvider(baseUrl, saved.baseUrl) ? (await vault.load()).apiKey : '')
    const textReasoningEffort = validateTextReasoningEffort(data.textReasoningEffort ?? (sameTextModel ? saved.textReasoningEffort : '') ?? '')
    return { baseUrl, apiKey, textModel, textReasoningEffort }
  }
  const rulesFor = (stage, prompt, segment) => applicableRules(readProductionRules(store).rules, stage, prompt, segment)
  const h3 = createLocalH3()
  const mediaController = new AbortController()
  const speechController = new AbortController()
  async function readCloudAsset(url, kind, maxBytes) {
    const asset = h3Asset(url, kind)
    const size = await fsp.stat(asset.file).then(info => info.size, () => 0)
    if (!size || size > maxBytes) throw failure('参考素材不存在或超出服务商文件大小限制', 422)
    if (kind === 'video' && ffmpeg) {
      const bytes = await require('./film.cjs').referenceVideo({ filename: asset.file, directory, ffmpeg, cloud:true })
      if (bytes.length > maxBytes) throw failure('参考视频处理后超出服务商文件大小限制', 422)
      return { extension:'.mp4', bytes }
    }
    return { extension: asset.extension, bytes: await asset.read() }
  }
  const cloudH3 = createCloudH3(fetchCloudVideo, readCloudAsset)
  const minimaxContextIr = createMinimaxContextIr(readCloudAsset)
  const providerKeys = {text:'apiKey', image:'imageApiKey', video:'videoApiKey', compshare:'compshareApiKey', autodl:'autodlApiKey', vgenv:'vgenvApiKey', minimax:'minimaxApiKey'}
  const pendingThumbnails = new Map()
  let thumbnailQueue = Promise.resolve()
  const saveMedia = async (bytes,extension,type,metadata) => {
    const name=randomUUID()+extension
    await fsp.writeFile(path.join(directory,'media',name),bytes,{mode:0o600})
    return store.put('media',{url:'/media/'+name,name,mime_type:type,size:bytes.length,...metadata})
  }
  function resizeImageForVision(bytes, mimeType, { maxDimension, jpegQuality = 80 } = {}) {
    if (!maxDimension) return { bytes, mimeType }
    try {
      const { nativeImage } = require('electron')
      if (!nativeImage?.createFromBuffer) return { bytes, mimeType }
      let image = nativeImage.createFromBuffer(bytes)
      if (image.isEmpty()) return { bytes, mimeType }
      const { width, height } = image.getSize()
      const longest = Math.max(width, height)
      if (longest > maxDimension) {
        const scale = maxDimension / longest
        image = image.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
          quality: 'good',
        })
      }
      const compressed = image.toJPEG(jpegQuality)
      if (compressed.length && compressed.length < bytes.length) {
        return { bytes: compressed, mimeType: 'image/jpeg' }
      }
    } catch {}
    return { bytes, mimeType }
  }
  const ai=aiClient(settings,()=>vault.load(),saveMedia,async (url, imageOptions = {})=>{const media=store.list('media').find(item=>item.url===url);if(!media||!['image/png','image/jpeg','image/webp'].includes(media.mime_type))throw failure('参考图不存在或格式不支持');if(media.size>10*1024*1024)throw failure('单张参考图片不能超过 10MB');const raw=await fsp.readFile(path.join(directory,'media',path.basename(url)));const { bytes, mimeType }=resizeImageForVision(raw, media.mime_type, imageOptions);return 'data:'+mimeType+';base64,'+bytes.toString('base64')})
  for (const preset of presets) {
    const id='preset-'+preset.key
    if(store.get(id))continue
    store.put('style',{...preset,id,preset_key:preset.key,preset_category:preset.category,is_preset:true})
    store.put('style-version',{id:id+'-v1',style_id:id,version_no:1,prompt:preset.prompt,reference_url:preset.preview_url,status:'LOCKED'},id)
  }
  for(const job of store.list('job').filter(item=>item.job_type!=='STAGE_RENDER'&&!item.payload_json?.production && ['PENDING','RUNNING'].includes(item.status)))store.put('job',{...job,status:'FAILED',error_message:'上次任务随应用退出中断。请先检查服务商任务，避免重复生成。'},job.episode_id||null)
  const frameLibrary = createFrameLibrary(store)
  frameLibrary.backfill()
  backfillScenes(store, domain)
  const getProfile=()=>({id:'local-user',creator_id:'LOCAL',user_name:'本机工作区',tenant_id:1,tenant_name:'本机创作空间',is_developer:true,nickname:store.get('local-profile')?.nickname||'本机创作者',avatar_key:store.get('local-profile')?.avatar_key||'creator-avatar-01.webp',stats:{projects:store.list('project').length,characters:store.list('character').length,styles:store.list('style').filter(item=>!item.is_preset).length,generations:store.list('video').filter(video=>!video.copied_from_video_id).length},wallet:{available_cny:'0',frozen_cny:'0',available_credits:'0',frozen_credits:'0'},daily_spending:[]})
  function notifyAgentCompleted(payload) {
    if (!onAgentCompleted || closing) return
    try {
      onAgentCompleted(payload)
    } catch (error) {
      console.warn('Agent 通知发送失败', error.message)
    }
  }
  function notifyAgentJob(jobId, status, errorMessage) {
    for (const chat of store.list('creative-agent-chat')) {
      for (const message of chat.messages || []) {
        const matched = (message.actions || []).find(item => item.task?.kind === 'job' && item.task?.id === jobId)
        if (matched) {
          const summary = status === 'FAILED'
            ? `${matched.label || '任务'}失败${errorMessage ? `：${errorMessage}` : ''}`
            : `${matched.label || '任务'}已完成${matched.scope ? `（${matched.scope}）` : ''}`
          notifyAgentCompleted({ chatId: chat.id, title: chat.title, summary, status })
          return
        }
      }
    }
  }
  const job = (episodeId,type,action,payload) => {
    const initial=store.put('job',{episode_id:episodeId,job_type:type,status:'PENDING',progress:0,message:'等待处理',payload_json:payload},episodeId||null)
    const update = fields => {
      const current = !closing && store.get(initial.id)
      if (current) return store.put('job', { ...current, ...fields }, episodeId || null)
    }
    setImmediate(async () => {
      try {
        if (!update({ status: 'RUNNING', message: '正在处理' })) return
        const result = await action(initial,update)
        update({ status: 'DONE', progress: 100, message: '处理完成', result_json: result })
        notifyAgentJob(initial.id, 'DONE')
      } catch (error) {
        update({ status: 'FAILED', error_message: error.message, message: error.message,
          ...(error.providerError ? { provider_error: error.providerError } : {}) })
        notifyAgentJob(initial.id, 'FAILED', error.message)
      }
    })
    return initial
  }
  function shotVideoFile(segment, videoId) {
    const source = domain.require(videoId, 'video')
    if (source.segment_id !== segment.id) throw failure('视频不属于该镜头', 422)
    if (!source.output_url || !['SUCCEEDED', 'STALE'].includes(source.status)) throw failure('请选择可播放的视频', 422)
    return { source, file: h3Asset(source.output_url, 'video').file }
  }
  function videoUpscaleInput(segment, videoId, targetHeight) {
    if (![768, 1080].includes(targetHeight)) throw failure('请选择 768P 或 1080P', 422)
    return shotVideoFile(segment,videoId)
  }
  async function saveShotTake({segment,source,output,duration,edit,adopt=false,review=false}) {
    const media = await saveMedia(await fsp.readFile(output),'.mp4','video/mp4')
    const tail = await saveVideoTail(media.url)
    if (closing) return
    return store.transaction(()=>{
      const latest = domain.require(segment.id,'segment')
      if (latest.episode_id!==segment.episode_id || store.get(source.id)?.output_url!==source.output_url) throw failure('原镜头视频已变更',409)
      // A later manual version choice takes precedence over a background render.
      const adopted = adopt && latest.current_video_id===source.id
      const saved = store.put('video',{
        segment_id:segment.id,episode_id:segment.episode_id,project_id:segment.project_id,
        status:'SUCCEEDED',output_url:media.url,last_frame_url:tail,version_no:nextVideoVersion(segment.id),
        duration_seconds:source.duration_seconds,actual_duration_seconds:duration,
        prompt:source.prompt,source_prompt:source.source_prompt,model_name:source.model_name,
        reference_assets_json:source.reference_assets_json,
        aspect_ratio:source.aspect_ratio,resolution:source.resolution,billing_mode:'LOCAL',
        candidate_only:!adopted,comparison_video_id:source.id,
        ...(review ? {appearance_review:{verdict:'pending'}} : {}),
        edit:{source_video_id:source.id,source_version:source.version_no,...edit},
      },segment.id)
      if (adopted) domain.saveSegment(segment.id,{currentVideoId:saved.id})
      return {saved,adopted}
    })
  }
  function rifeRemote() {
    const config = settings()
    if (config.rifeDevice !== 'remote') return null
    if (!validUpscaleHost(config.rifeHost)) throw failure('请在 AI 接口中设置补帧 SSH 主机',422)
    return {host:config.rifeHost,signal:mediaController.signal}
  }
  async function renderShotRife({segmentId,videoId,historyOnly},fps,remote,onTime) {
    const segment = domain.require(segmentId,'segment')
    if (!historyOnly && segment.current_video_id!==videoId) return {skipped:true}
    const {source,file} = shotVideoFile(segment,videoId)
    const film = require('./film.cjs')
    const info = await film.probeMedia(ffmpeg,file,true)
    if (info.fps>=fps) return {skipped:true}
    const temp = await fsp.mkdtemp(path.join(directory,'rife-'))
    try {
      const output = path.join(temp,'output.mp4')
      const rendered = await film.renderRifeTake({filename:file,output,fps,ffmpeg,info,onTime,remote})
      if (closing) return
      const take = await saveShotTake({segment,source,output,duration:rendered.duration,adopt:!historyOnly,
        edit:{mode:'RIFE',model:'RIFE 4.6',...rendered}})
      if (!take) return
      const {saved,adopted} = take
      return {segmentId,video_id:saved.id,output_url:saved.output_url,version:saved.version_no,adopted,...rendered}
    } finally {
      await fsp.rm(temp,{recursive:true,force:true})
    }
  }
  function submitShotRife(episodeId,{targets,fps},historyOnly=false) {
    if (!rifeRates.includes(fps)) throw failure('补帧仅支持 48 或 60 FPS',422)
    if (!Array.isArray(targets) || !targets.length) throw failure('请选择需要补帧的分镜',422)
    const unique = new Map()
    for (const target of targets) {
      const segment = domain.require(target?.segmentId,'segment')
      if (segment.episode_id!==episodeId) throw failure('镜头不在当前剧集中',422)
      if (historyOnly) shotVideoFile(segment,target.videoId)
      else if (!target.videoId || segment.current_video_id!==target.videoId) throw failure('分镜已切换版本，请刷新后重试',409)
      unique.set(segment.id,{segmentId:segment.id,videoId:target.videoId,...(historyOnly ? {historyOnly:true} : {})})
    }
    const items = [...unique.values()]
    const active = store.list('job',episodeId).find(item=>item.job_type==='VIDEO_EDIT'
      && item.payload_json?.mode==='RIFE' && ['PENDING','RUNNING'].includes(item.status))
    if (active) {
      if (active.payload_json.fps===fps && JSON.stringify(active.payload_json.targets)===JSON.stringify(items)) return active
      throw failure('本集正在补帧',409)
    }
    const remote = rifeRemote()
    const total = items.length
    return job(episodeId,'VIDEO_EDIT',async (_current,update)=>{
      const results = [], failures = []
      let skipped = 0
      for (const [index,item] of items.entries()) {
        if (closing) return
        let last = -1
        const onTime = fraction=>{
          const percent = Math.min(99,Math.round(fraction*100))
          if (percent<=last) return
          last = percent
          update({progress:Math.floor((100*index+percent)/total),clip_progress:percent,
            current_segment_id:item.segmentId,current_video_id:item.videoId,
            message:`补帧至 ${fps} FPS · ${index+1}/${total} · ${remote?.host || '本机'}`})
        }
        onTime(0)
        try {
          const result = await renderShotRife(item,fps,remote,onTime)
          if (closing) return
          if (result.skipped) skipped++
          else results.push(result)
        } catch (error) {
          failures.push({segmentId:item.segmentId,error:error.message})
        }
        update({completed_count:index+1,failed_count:failures.length,skipped_count:skipped})
      }
      if (!results.length && failures.length) throw failure(failures[0].error)
      return total===1 && results.length ? results[0] : {results,failures,skipped,fps}
    },{mode:'RIFE',targets:items,fps,device:remote?'remote':'local',host:remote?.host})
  }
  function submitShotPost(segment, videoId, data) {
    const { source, file } = shotVideoFile(segment,videoId)
    const manual = readPost(data.post)
    const lightCut = readLightCut(data.lightCut)
    if (data.post != null && !activePost(manual)) throw failure('请选择后期效果',422)
    if (manual && lightCut) throw failure('请分开应用调色和蓝光转场',422)
    const instruction = manual || lightCut ? '' : requireText(data.instruction,'后期要求',2000)
    return job(segment.episode_id,'VIDEO_EDIT',async (_current,update)=>{
      update({progress:5,message:lightCut ? '正在处理切点' : '正在分析光影与焦点'})
      const {post,note} = lightCut ? {note:'蓝光转场'} : manual ? {post:manual} : await planShotPost({filename:file,ffmpeg,video:source,shot:segment,instruction,writeDirection})
      const temp = await fsp.mkdtemp(path.join(directory,'post-'))
      try {
        const output = path.join(temp,'graded.mp4')
        update({progress:25,message:'正在渲染后期版'})
        const rendered = await require('./film.cjs').renderPostTake({filename:file,output,post,lightCut,ffmpeg,
          onTime:t=>update({progress:25+Math.min(70,Math.round(t*70))})})
        if (closing) return
        const media = await saveMedia(await fsp.readFile(output),'.mp4','video/mp4')
        const tail = await saveVideoTail(media.url)
        const latest = domain.require(segment.id,'segment')
        if (latest.episode_id!==segment.episode_id || store.get(videoId)?.output_url!==source.output_url) throw failure('原镜头视频已变更',409)
        const saved = store.put('video',{
          segment_id:segment.id,episode_id:segment.episode_id,project_id:segment.project_id,
          status:'SUCCEEDED',output_url:media.url,last_frame_url:tail,version_no:nextVideoVersion(segment.id),
          duration_seconds:source.duration_seconds,actual_duration_seconds:rendered.duration,
          prompt:source.prompt,source_prompt:source.source_prompt,model_name:source.model_name,
          reference_assets_json:source.reference_assets_json,
          aspect_ratio:source.aspect_ratio,resolution:source.resolution,billing_mode:'LOCAL',
          candidate_only:true,comparison_video_id:source.id,
          ...(!manual ? {appearance_review:{verdict:'pending'}} : {}),
          edit:{mode:'POST',source_video_id:source.id,source_version:source.version_no,post,note,instruction,...(lightCut && {lightCut})},
        },segment.id)
        if (!manual) void reviewCandidate(saved)
        return {video_id:saved.id,output_url:media.url,version:saved.version_no,note}
      } finally {
        await fsp.rm(temp,{recursive:true,force:true})
      }
    },{videoId,mode:'POST'})
  }
  async function renderVideoUpscale({ source, file }, targetHeight, update, adopt = false) {
    const temp = await fsp.mkdtemp(path.join(directory, 'upscale-'))
    try {
      const output = path.join(temp, 'output.mp4')
      const host = settings().upscaleHost || defaultUpscaleHost
      const result = await upscaleVideo({ host, model: settings().upscaleModel, source: file, output, targetHeight, onProgress: update, signal: mediaController.signal })
      if (closing) return
      const media = await saveMedia(await fsp.readFile(output), '.mp4', 'video/mp4')
      return store.transaction(() => {
        const segment = domain.require(source.segment_id, 'segment')
        const saved = store.put('video', {
          segment_id: segment.id, episode_id: segment.episode_id, project_id: segment.project_id,
          status: 'SUCCEEDED', output_url: media.url, duration_seconds: source.duration_seconds,
          version_no: nextVideoVersion(segment.id), prompt: source.prompt, model_name: source.model_name,
          aspect_ratio: source.aspect_ratio, resolution: `${targetHeight}p`, billing_mode: 'LOCAL',
          upscale: { source_video_id: source.id, ...result },
        }, segment.id)
        if (adopt && segment.current_video_id === source.id) domain.saveSegment(segment.id, { currentVideoId: saved.id })
        return { ...result, video_id: saved.id, output_url: media.url }
      })
    } finally {
      await fsp.rm(temp, { recursive: true, force: true })
    }
  }
  function submitVideoUpscale(episode, { targets, targetHeight, adopt, chatId }) {
    if (!Array.isArray(targets) || !targets.length || targets.length > 200
      || new Set(targets.map(item => item?.segmentId)).size !== targets.length) throw failure('请选择要超分的镜头视频', 422)
    const inputs = targets.map(item => {
      const segment = domain.require(item?.segmentId, 'segment')
      if (segment.episode_id !== episode.id) throw failure('镜头不在当前剧集中', 422)
      return videoUpscaleInput(segment, item.videoId, targetHeight)
    })
    if (store.list('job', episode.id).some(item => item.job_type === 'VIDEO_UPSCALE' && ['PENDING', 'RUNNING'].includes(item.status))) {
      throw failure('当前剧集已有超分任务', 409)
    }
    return store.transaction(() => {
      const task = job(episode.id, 'VIDEO_UPSCALE', async (_initial, update) => {
        const results = [], failures = []
        const total = inputs.length
        for (const [index, input] of inputs.entries()) {
          if (closing) return
          const segmentId = input.source.segment_id
          update({ current_segment_id: segmentId, message: '等待超分', progress: Math.round(index * 100 / total) })
          try {
            const result = await renderVideoUpscale(input, targetHeight, patch => update({
              ...patch, progress: Math.round((index * 100 + patch.progress) / total),
            }), adopt === true)
            if (!result) return
            results.push({ segmentId, ...result })
          } catch (error) {
            failures.push({ segmentId, error: error.message })
          }
          update({ completed_count: results.length, upscale_failures: failures })
        }
        if (!results.length) throw failure(total === 1 ? failures[0].error : '全部镜头超分失败')
        return total === 1 ? results[0] : { count: results.length }
      }, { targets, targetHeight, adopt: adopt === true })
      return { job: task, chat: agent.trackUpscale(episode, task, chatId) }
    })
  }
  function requireFilmExport(episodeId, exportId) {
    const exported = store.get(exportId)
    if (!exported || exported.episode_id !== episodeId || exported.job_type !== 'VIDEO_EXPORT'
      || exported.status !== 'DONE' || !exported.result_json?.output_url) {
      throw failure('请选择当前剧集已导出的成片',422)
    }
    return exported
  }
  function filmSubtitleSource(exported) {
    const sourceId = exported.payload_json?.subtitleSourceId
    const source = sourceId ? requireFilmExport(exported.episode_id, sourceId) : exported
    const baseUrl = source.result_json.subtitle_base_url
    return baseUrl ? { ...source, result_json: { ...source.result_json, output_url: baseUrl } } : source
  }
  function recognizeExportSubtitles(source, onProgress) {
    const media = h3Asset(source.result_json.output_url, 'video')
    const host = settings().speechHost || defaultUpscaleHost
    return require('./film.cjs').recognizeFilmSubtitles({
      host, source: media.file, directory, store, ffmpeg, onProgress, signal: speechController.signal,
    })
  }
  const filmExportJobs = episodeId => store.list('job', episodeId).filter(item => item.job_type === 'VIDEO_EXPORT')
  const completedFilmExport = exports => exports.findLast(item => item.status === 'DONE' && item.result_json?.output_url)
  const hasSavedFilmSubtitles = result => ['audio', 'edited'].includes(result?.subtitle_source) && result.subtitle_url
  const filmSubtitleUrl = result => result.burned_subtitle_url || hasSavedFilmSubtitles(result) || null

  async function readFilmSubtitles(episodeId) {
    const exported = completedFilmExport(filmExportJobs(episodeId))
    if (!exported) return null
    const result = exported.result_json
    const subtitleUrl = filmSubtitleUrl(result)
    const track = { exportId: exported.id, subtitleUrl, durationSeconds: result.duration_seconds, cues: [] }
    if (!subtitleUrl) return track
    if (typeof subtitleUrl !== 'string') return { ...track, error: '成片字幕文件无效' }
    const file = path.basename(subtitleUrl)
    if (!file.endsWith('.srt') || subtitleUrl !== '/media/' + file) return { ...track, error: '成片字幕文件无效' }
    try {
      const text = await fsp.readFile(path.join(directory, 'media', file), 'utf8')
      return { ...track, cues: parseSubRip(text) }
    } catch (error) {
      return { ...track, error: error.code === 'ENOENT' ? '找不到成片字幕文件' : '无法读取成片字幕' }
    }
  }

  async function editFilmSubtitles({ episodeId, exportId, subtitleUrl, edits }) {
    const track = await readFilmSubtitles(episodeId)
    const exports = filmExportJobs(episodeId)
    const current = completedFilmExport(exports)
    if (!current || current.id !== exportId || track?.exportId !== exportId
      || track.subtitleUrl !== subtitleUrl || filmSubtitleUrl(current.result_json) !== subtitleUrl) {
      throw failure('成片或字幕已更新，请重新提出字幕修改', 409)
    }
    if (exports.some(item => ['PENDING', 'RUNNING'].includes(item.status))) throw failure('正在导出成片，请稍后重试', 409)
    if (track.error) throw failure(track.error, 422)
    const source = filmSubtitleSource(current)
    const media = h3Asset(source.result_json.output_url, 'video')
    const { cues } = planSubtitleEdits(track.cues, edits, track.durationSeconds, failure)
    const { saveSubtitles, burnFilmSubtitles } = require('./film.cjs')
    return job(episodeId, 'VIDEO_EXPORT', async (_current, update) => {
      const result = { ...source.result_json, subtitle_source: 'edited', subtitle_cue_count: cues.length, subtitle_cues: cues.map(cue => ({start_ms: Math.round(cue.startSeconds * 1000), end_ms: Math.round(cue.endSeconds * 1000), text: cue.text})) }
      if (!cues.length) return { ...result, subtitle_status: 'EMPTY', subtitle_url: null, burned_subtitle_url: null }
      const subtitle = await saveSubtitles(serializeSubRip(cues), directory, store)
      const video = await burnFilmSubtitles({
        source: media.file, subtitle: subtitle.subtitle_url, duration: track.durationSeconds,
        directory, store, ffmpeg, onProgress: update,
      })
      return { ...result, ...subtitle, ...video, subtitle_status: 'READY' }
    }, { ...source.payload_json, subtitleSourceId: source.id })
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
      if(!['.png','.jpg','.jpeg','.webp','.gif','.mp4','.webm','.json','.txt','.md'].includes(extension) && !Object.hasOwn(filmAudioTypes, extension))throw failure('不支持此文件格式',422)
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
  function projectVisualStyle(projectId) {
    if (!projectId) return ''
    const style = domain.project(projectId).styles[0]
    return [style?.style_name,style?.prompt?.trim() || style?.style_description?.trim()].filter(Boolean).join('。')
  }
  function castDirection(person) {
    return {
      look:person.look_name,
      imageStyle:person.image_style?.slice(0,500) || undefined,
      description:person.description?.slice(0,600) || undefined,
    }
  }
  function videoStyle(projectId, styleVersionId) {
    if (!styleVersionId) return projectId ? domain.project(projectId).styles[0] : undefined
    const version = domain.require(styleVersionId, 'style-version')
    if (version.status !== 'LOCKED') throw failure('请选择已定稿的画面风格', 422)
    const style = domain.require(version.style_id, 'style')
    return { ...version, style_name:style.name, style_description:style.description }
  }
  function appendProjectStyle(prompt, projectId, styleVersionId, confirmed = false) {
    const style = videoStyle(projectId, styleVersionId)
    return styleVersionId && confirmed ? prompt : appendVideoStyle(prompt, style, Boolean(styleVersionId))
  }
  function shotReferenceImage(assetId) {
    if (!assetId) return null
    const media = domain.require(assetId, 'media')
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(media.mime_type)) {
      throw failure('请选择 PNG、JPG 或 WebP 参考图', 422)
    }
    if (media.size > 10 * 1024 * 1024) throw failure('参考图不能超过 10 MB', 422)
    return media
  }

  async function shotImageInput(media) {
    if (!media) return undefined
    const file = h3Asset(media.url, 'image')
    return { bytes: await file.read(), mimeType: media.mime_type, filename: 'reference' + file.extension }
  }

  function shotCreativeContext(shot, source, characterReferences) {
    const referenced = new Set(characterReferences.map(item => item.id))
    const characters = shot.characters.map(item => [item.extracted_name, item.look_name,
      referenced.has(item.id) ? '' : item.description].filter(Boolean).join('，'))
    return [
      `场景：${[shot.scene?.name || shot.location, shot.time_of_day].filter(Boolean).join('，')}`,
      characters.length && `出镜人物：${characters.join('；')}`,
      source && `镜头的剧情和动作背景：\n${source}`,
      `画面风格：${projectVisualStyle(shot.project_id) || '按分镜描述'}`,
    ].filter(Boolean).join('\n')
  }

  function shotSourcePrompt(segment, raw) {
    const source = typeof raw === 'string' ? raw.trim() : ''
    const prompt = domain.cleanShotPrompt(source || segment.video_prompt || segment.description || '')
    return prompt.trim() ? requireText(prompt, '分镜提示词') : ''
  }

  function writeDirection(prompt, images, options = {}) {
    if (!images.length) return ai.text(prompt, true, options)
    const { textModel, comicVisionModel, textReasoningEffort } = settings()
    const reasoningEffort = comicVisionModel && comicVisionModel !== textModel ? '' : textReasoningEffort || ''
    return ai.multimodalText(prompt, images.slice(0, 12), true, { maxDimension:960, ...options, reasoningEffort })
  }
  function withProjectWritingInstruction(prompt, project) {
    const instruction = project?.ai_writer_instruction?.trim()
    return instruction ? `${prompt}\n项目创作要求只用于写作，不抄入正文。本轮明确修改的事项优先。\n${instruction}` : prompt
  }

  async function saveVideoTail(videoUrl, metadata) {
    if (!ffmpeg) return
    const output = path.join(directory,'tail-'+randomUUID()+'.jpg')
    try {
      await require('./film.cjs').videoTailFrame({ filename:path.join(directory,'media',path.basename(videoUrl)), output, ffmpeg })
      if (!closing) return (await saveMedia(await fsp.readFile(output),'.jpg','image/jpeg',metadata)).url
    } catch {
      return
    } finally { await fsp.rm(output,{force:true}) }
  }
  function selectedCut(shot) {
    if (!shot?.video?.output_url || shot.video.id !== shot.current_video_id || shot.film_bypassed) return
    const clips = store.get('workbench-'+shot.episode_id)?.data?.film?.clips
    if (!Array.isArray(clips)) return
    const uses = clips.filter(c => c.segmentId===shot.id && (c.kind || 'video')==='video' && !c.exportId && !c.mediaId)
    if (uses.length!==1 || uses[0].planned || uses[0].full!==false) return
    const {start=0,end} = uses[0]
    if (Number.isFinite(start) && Number.isFinite(end) && start>=0 && end>start) return {start,end}
  }

  async function continuitySamples(video, matchTail, cut) {
    if (!video?.output_url || !['SUCCEEDED','STALE'].includes(video.status)) return []
    const available = url => url && fs.existsSync(path.join(directory,'media',path.basename(url)))
    let tail = available(video.last_frame_url) ? video.last_frame_url : ''
    if (matchTail && !tail) {
      const recovered = await saveVideoTail(video.output_url, {source_video_id:video.id, source_segment_id:video.segment_id})
      const latest = !closing && store.get(video.id)
      if (recovered && latest?.output_url === video.output_url) {
        tail = available(latest.last_frame_url) ? latest.last_frame_url : recovered
        if (tail === recovered) store.put('video',{...latest,last_frame_url:tail},video.segment_id)
      }
    }
    const samples = []
    if (ffmpeg) {
      const film = require('./film.cjs')
      const filename = path.join(directory, 'media', path.basename(video.output_url))
      const info = await film.probeMedia(ffmpeg, filename).catch(() => null)
      if (info?.duration > 0) {
        const finish = Math.min(cut?.end ?? info.duration,info.duration)
        const start = cut?.start < finish ? cut.start : 0
        if (finish < info.duration) tail = ''
        const end = Math.max(start,finish - 0.05)
        const times = [Math.min(start+(finish-start)*0.08,end), Math.min((start+finish)/2,end)]
        if (!tail) times.push(end)
        for (const time of times) {
          const seconds = Math.round(time * 1000) / 1000
          const bytes = await film.shotStill({ filename, seconds, ffmpeg }).catch(() => null)
          if (bytes) samples.push({ seconds, dataUrl:'data:image/jpeg;base64,' + bytes.toString('base64') })
        }
      }
    }
    if (tail) samples.push({ url:tail })
    return samples.map((sample,i) => ({ ...sample,
      label:`前镜已选成片 · ${cut ? '剪辑区间 · ' : ''}取样 ${i + 1} · ${sample.url ? '末帧' : sample.seconds.toFixed(2) + ' 秒'}` }))
  }

  async function takeFrames(video, detailed = false) {
    if (!ffmpeg || !video?.output_url) return null
    return require('./film.cjs').shotReviewFrames({ filename:path.join(directory, 'media', path.basename(video.output_url)), ffmpeg, detailed }).catch(() => null)
  }

  async function directInsertedShots({ episode, afterSegmentId, drafts, instruction, supplied }) {
    const index = episode.segments.findIndex(shot => shot.id === afterSegmentId)
    const neighbors = [episode.segments[index], episode.segments[index + 1]]
    const boundaryImages = await Promise.all(neighbors.map(async (shot, i) => {
      const frames = await takeFrames(shot?.video)
      return frames && { dataUrl:frames, label:i ? '插入段之后的原有成片，左上是起幅' : '插入段之前的原有成片，右下是收尾' }
    }))
    const prompt = withProjectWritingInstruction([
      '你是这一段戏的分镜导演。一次审完整组新增镜头。根据创作者原话、插入点两侧镜头与可用的实际取样，为每镜写可单独拍摄的中文提示词。',
      '先找前镜最后吸引目光的动作，再决定新段的第一幅。按每镜带来的新信息选择视点、景别、前后景和切点；相继发生的几次相似遭遇可以变换观众先看见谁。留足原话的发声时间，给下一镜留下接得住的动作或视线，不抢拍下一镜的事件。换场时用新地点建立空间。',
      conciseShotGuidance,
      '沿用每镜的时长、剧情、@素材、说话人和全部原话，尊重用户指定的镜头。每句对白另起一行。只输出 JSON 对象 {"prompts":["第一镜完整正文","第二镜完整正文"]}，与输入等长同序。',
      JSON.stringify({ instruction, neighbors:neighbors.map(shot => shot && { location:shot.location, prompt:shot.video_prompt, selectedTake:shot.video?.source_prompt }),
        style:projectVisualStyle(episode.project_id), aspectRatio:episode.project.aspect_ratio, drafts }),
    ].join('\n'), episode.project)
    const images = [...boundaryImages.filter(Boolean), ...supplied]
    const request = async extra => readStoryboardJson(await writeDirection(prompt + extra, images))?.prompts
    const invalid = (prompts, i) => {
      const candidate = prompts?.[i]
      if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > 4000) return true
      const original = drafts[i].text
      const preserves = read => JSON.stringify(read(original)) === JSON.stringify(read(candidate))
      const castIds = shotPromptMentionedCharacterIds(candidate,episode.cast)
      return !preserves(quotedShotText) || !preserves(text => shotPromptDialogue(text,episode.cast,drafts[i].speakers))
        || shotPromptMentionedCharacterIds(original,episode.cast).some(id => !castIds.includes(id))
    }
    let prompts = await request('')
    const bad = () => !Array.isArray(prompts) || prompts.length !== drafts.length || drafts.some((_, i) => invalid(prompts, i))
    if (bad()) prompts = await request('\n上稿有漏项。保留每一镜的角色、引号内原文和对白归属，按原镜数完整返回。')
    return drafts.map((draft, i) => Array.isArray(prompts) && prompts.length === drafts.length && !invalid(prompts, i)
      ? { ...draft, text:domain.cleanShotPrompt(prompts[i].trim()) } : draft)
  }

  async function directShotPrompt({ episode, shot, source, script, instruction, proposal, supplied = [], format, preserveDialogue = false, target, continuityShotId, requireTake = false, matchTail = false, allowReferenceChoice = false, chooseLooks = false, signal }) {
    source = domain.cleanShotPrompt(source)
    proposal = domain.cleanShotPrompt(proposal)
    const index = episode.segments.findIndex(item => item.id === shot.id)
    const previous = continuityShotId === false || (continuityShotId == null && shot.independent_opening && !matchTail) ? null : continuityShotId
      ? episode.segments.slice(0,index).find(item => item.id === continuityShotId) : episode.segments[index - 1]
    const previousVideo = previous?.video
    const previousCut = matchTail || allowReferenceChoice ? undefined : selectedCut(previous)
    const samples = await continuitySamples(previousVideo, matchTail, previousCut)
    const numbers = shotNumbers(episode.segments)
    if (requireTake && !samples.length) throw failure('所选前镜没有可供接戏的成片画面', 422)
    if (matchTail && !samples.some(s => s.url)) throw failure('所选前镜没有可用的成片末帧',422)
    let cast = source && source !== shot.video_prompt ? domain.segment(shot, source).characters : shot.characters
    const inputs = chooseLooks && !matchTail && shotVideoInputs(shot,target,shot.independent_opening)
    const choices = inputs && inputs.useCharacterReferences!==false && !inputs.firstFrameUrl ? await selectShotLooks({
      shot,cast,source,instruction,previous:previous?.video_prompt,next:episode.segments[index+1]?.video_prompt,
      writeDirection,signal,
    }) : []
    if (choices.length) {
      shot = withShotLooks(shot,choices,cast)
      cast = domain.segment(shot,source).characters
    }
    const selectedImages = new Set(shotImageReferences(shot, target?.shotImageReferenceIds).map(image => image.media_id))
    const boards = (shot.shot_images || []).filter(image => selectedImages.has(image.media_id) || hasShotImageMention(source || '', image.number))
    const images = [...supplied, ...boards.map(image => ({ url:image.url, label:'本镜构图参考 @' + shotImageMentionNameFor(image.number) })), ...castDirectionImages(cast)]
    const referenceId = shotVideoInputs(shot,target,false).videoReferenceAssetId
    const referenceVideo = referenceId && domain.require(referenceId,'media')
    const referenceFrames = referenceVideo && await takeFrames({output_url:referenceVideo.url})
    if (referenceVideo && !referenceFrames) throw failure('无法审看本镜引用的视频，请重新选择参考片段',422)
    const referenceLabel = '本镜将提交的参考视频 · 按时间顺序四帧，仅供理解该视频'
    if (referenceFrames) images.push({dataUrl:referenceFrames,label:referenceLabel})
    if (shot.scene?.reference_url) images.push({ url:shot.scene.reference_url, label:'本镜绑定场景' })
    if (shot.frame_url) images.push({ url:shot.frame_url, label:'本镜已有构图 @分镜图' })
    const review = shot.video
    const frames = await takeFrames(review, true)
    const takeImage = frames ? { dataUrl:frames, label:'本镜上一版成片，八帧从左到右、从上到下按时间排列，仅供审看' }
      : review?.last_frame_url ? { url:review.last_frame_url, label:'上一版成片的末帧，仅供审看' } : null
    if (takeImage) images.unshift(takeImage)
    images.unshift(...samples)
    const request = shotDirectionRequest({
      sourceBrief:shot.pickup ? undefined : (episode.project.idea || episode.project.summary || '').slice(0, 30000),
      script:(script || episode.script || '').slice(0, 40000),
      previousShot: previous && { number:numbers.get(previous.id), location:previous.location, timeOfDay:previous.time_of_day,
        scene:previous.scene_key || previous.scene_order, selectedCut:previousCut, prompt:(previous.video_prompt || previous.description || '').slice(0,4000),
        samples:samples.map(s => s.label), matchTail },
      nextShot:shot.pickup ? undefined : episode.segments[index + 1]?.video_prompt?.slice(0,600), scene:shot.scene_key || shot.scene_order,
      setReference:shot.scene?.description || undefined,
      location:shot.location, timeOfDay:shot.time_of_day, seconds:Number(target?.durationSeconds) || shot.duration_seconds, aspectRatio:episode.project.aspect_ratio,
      resolution:target?.resolution || shot.video_settings_json?.resolution || shot.video_settings?.resolution || review?.resolution || videoModels().default_resolution,
      style:projectVisualStyle(shot.project_id), cameraAngle:shot.camera_angle !== shot.framing ? shot.camera_angle : undefined,
      cast:cast.map(person => ({ name:person.extracted_name, ...castDirection(person) })),
      currentPrompt:source, creativeBrief:proposal, instruction,
      currentShotLastTake:takeImage ? { prompt:review.source_prompt || review.provider_prompt || review.prompt, selectedCut:selectedCut(shot),
        review:review.production_review?.note || review.appearance_review?.note || review.continuity_review?.note,
        cinematography:review.production_review?.appearance?.picture || review.appearance_review?.picture } : undefined,
      videoReference:referenceFrames ? {label:referenceLabel,duration:referenceVideo.duration_seconds,allowChoice:allowReferenceChoice} : undefined,
    }, format)
    const prompt = withProjectWritingInstruction(appendProductionRules(request, rulesFor('storyboard', source, shot)), episode.project)
    let seen = []
    const draft = async request => {
      seen = []
      const result = readStoryboardJson(await writeDirection(request, images, { signal,...(frames ? {maxDimension:1600,detail:'high'} : {}),onImageInput:labels => { seen = labels } }))
      if (result?.videoPrompt) result.videoPrompt = domain.cleanShotPrompt(result.videoPrompt)
      return result
    }
    let plan = await draft(prompt)
    const speakers = readStoredShotDialogue(shot.dialogue).map(item => item.speaker)
    const dialogue = preserveDialogue ? shotPromptDialogue(source || '', cast, speakers) : []
    if (dialogue.length) {
      const matchesDialogue = candidate => {
        const spoken = shotPromptDialogue(typeof candidate?.videoPrompt === 'string' ? candidate.videoPrompt : '', cast, speakers)
        return spoken.length === dialogue.length && spoken.every((item, i) => item.speaker === dialogue[i].speaker && item.line === dialogue[i].line)
      }
      if (!matchesDialogue(plan)) {
        plan = await draft(prompt + '\n上稿的对白或说话人发生了变化。按顺序逐句还原以下对白，保持每句单独一行：' + JSON.stringify(dialogue))
        if (!matchesDialogue(plan)) throw failure('新提示词未保留原对白，请重新调优', 422)
      }
    }
    if (referenceFrames && !seen.includes(referenceLabel)) throw failure('未能审看本镜参考视频，请重试',422)
    let referenceInput
    if (referenceVideo && allowReferenceChoice && plan?.referenceInput) {
      const {mode,seconds,crop} = plan.referenceInput
      if (!['video','still','none'].includes(mode) || (mode==='still' && (!Number.isFinite(seconds) || seconds<0 || seconds>=referenceVideo.duration_seconds))) throw failure('参考视频取用方式无效，请重新调优',422)
      if (crop != null && (mode!=='still' || !Array.isArray(crop) || crop.length!==4 || !crop.every(Number.isFinite) || crop[0]<0 || crop[1]<0 || crop[2]<=0 || crop[3]<=0 || crop[0]+crop[2]>1.001 || crop[1]+crop[3]>1.001)) throw failure('参考视频裁幅无效，请重新调优',422)
      referenceInput = {assetId:referenceId,mode,...(mode==='still' ? {seconds,...(crop ? {crop} : {})} : {})}
    }
    const reviewedPrevious = samples.some(s => seen.includes(s.label))
    if (requireTake && !reviewedPrevious) throw failure('未能审看前镜成片，请重试接戏', 422)
    const chosen = matchTail ? samples.find(s => s.url) : Number.isInteger(plan?.referenceSample) && samples[plan.referenceSample - 1]
    const targetCast = plan?.videoPrompt ? domain.segment(shot,plan.videoPrompt).characters : cast
    const castChanges = previous?.characters?.length && targetCast.length && !previous.characters.some(a => targetCast.some(b => a.id === b.id))
    const sampleFits = plan?.referenceContent !== 'outgoing' && (!castChanges || plan?.referenceContent === 'environment')
    const sample = chosen && seen.includes(chosen.label) && (matchTail || sampleFits) ? chosen : null
    if (matchTail && !sample) throw failure('未能核对用于续拍的末帧，请重试',422)
    const continuity = reviewedPrevious ? { segmentId:previous.id, videoId:previousVideo.id,
      ...(previousCut ? {selectedCut:previousCut} : {}),
      number:numbers.get(previous.id), version:previousVideo.version_no, adjacent:!continuityShotId,
      mode:sample ? (matchTail ? 'first' : 'reference') : 'cut',
      ...(sample?.url ? { url:sample.url } : sample ? { seconds:sample.seconds } : {}) } : null
    return { videoPrompt:requireText(plan?.videoPrompt, '分镜提示词', format ? 30000 : 4000), continuity, referenceInput,
      ...(choices.length && continuity?.mode!=='first' ? {lookChoices:choices.filter(c=>targetCast.some(p=>p.id===c.castId))} : {}),
      framing:typeof plan?.framing === 'string' ? plan.framing.trim().slice(0, 300) : '',
      observation:takeImage && seen.includes(takeImage.label) && typeof plan?.observation === 'string' ? plan.observation.trim().slice(0, 240) : '' }
  }

  const pendingIdentityCards = new Map()
  async function filmPortraits(cast,video) {
    const result = []
    for (const person of cast) {
      const recorded = video && takePortrait(video,person)
      if (recorded) {
        result.push(recorded)
        continue
      }
      const source = characterReferenceUrl(person)
      if (!source) continue
      const saved = store.list('media').find(m=>m.identity_sheet_url===source && fs.existsSync(path.join(directory,'media',path.basename(m.url))))
      let card = saved
      if (!card && ffmpeg && source.startsWith('/media/')) {
        if (!pendingIdentityCards.has(source)) {
          const prepare = async () => {
            const bytes = await fsp.readFile(path.join(directory,'media',path.basename(source)))
            let detail
            try { detail = await prepareCharacterSheet(ffmpeg,bytes,{identityCard:true}) } catch { return null }
            return saveMedia(detail.card,'.png','image/png',{identity_sheet_url:source})
          }
          pendingIdentityCards.set(source,prepare().finally(()=>pendingIdentityCards.delete(source)))
        }
        card = await pendingIdentityCards.get(source)
      }
      result.push({id:person.id,name:person.extracted_name,url:card?.url || source,cardId:card?.id,...castDirection(person)})
    }
    return result
  }
  function videoIdentityUrl(cast,data) {
    if (cast.video_identity_url && fs.existsSync(path.join(directory,'media',path.basename(cast.video_identity_url)))) return cast.video_identity_url
    const source = characterReferenceUrl(cast)
    const card = store.get(data.identityReferenceIds?.[cast.id])
    return card?.identity_sheet_url === source && card?.url ? card.url : source
  }
  function identityMetadata(person) {
    return {cast_id:person.id,name:person.extracted_name,look_name:person.look_name,
      description:person.description?.slice(0,600),image_style:person.image_style?.slice(0,500)}
  }
  async function lockFilmScene(episode,rows,source,signal) {
    const shot = episode.segments.find(s=>s.id===source.shotId)
    if (!shot?.video?.output_url || shot.video.id!==source.videoId) throw failure('场景来源镜头的采用版本已变更',409)
    const sameScene = s => (s.scene_key || s.scene_order || s.location)===(shot.scene_key || shot.scene_order || shot.location)
    const targets = episode.segments.filter(s=>sameScene(s) && rows.some(r=>r.id===s.id))
    let media = store.list('media').find(m=>m.scene_plate_video_id===source.videoId && fs.existsSync(path.join(directory,'media',path.basename(m.url))))
    if (!media) {
      const plate = await selectScenePlate({filename:h3Asset(shot.video.output_url,'video').file,ffmpeg,writeDirection,shot,video:shot.video,signal})
      signal.throwIfAborted()
      media = await saveMedia(plate.bytes,'.jpg','image/jpeg',{scene_plate_video_id:source.videoId,source_video_id:source.videoId,
        source_time_seconds:plate.seconds,scene_crop:plate.crop,scene_description:plate.description})
    }
    signal.throwIfAborted()
    return store.transaction(()=>{
      if (store.get(shot.id)?.current_video_id!==source.videoId || targets.some(s=>store.get(s.id)?.scene_version_id!==s.scene_version_id)) throw failure('场景引用已被编辑',409)
      const versionId = sceneVersionForImage(media.id,shot)
      const version = store.get(versionId)
      store.put('scene-version',{...version,description:media.scene_description},version.scene_id)
      for (const target of targets) bindSceneReference(target,versionId)
      return {versionId,referenceUrl:media.url,shotIds:targets.map(s=>s.id)}
    })
  }
  async function inspectShotAppearance(shot,video,signal,checkPicture=false,userRequest) {
    const renderedCast = domain.segment(shot,video.source_prompt || shot.video_prompt).characters
    const cast = [...new Map([...shot.characters,...renderedCast].map(person=>[person.id,person])).values()]
    const plate = shot.scene?.reference_media_id && store.get(shot.scene.reference_media_id)
    const source = plate?.scene_plate_video_id && store.get(plate.scene_plate_video_id)
    const file = source?.output_url && h3Asset(source.output_url,'video').file
    const setView = file && fs.existsSync(file) && {file,seconds:plate.source_time_seconds}
    const arrival = shot.arrival || video.reference_assets_json?.find(ref=>ref.purpose==='destination_scene')
    const baseline = video.comparison_video_id && store.get(video.comparison_video_id)
    return reviewFilmAppearance({shot:{...shot,arrival},video,setView,portraits:await filmPortraits(cast,video),directory,ffmpeg,writeDirection,signal,
      checkPicture,userRequest,baseline:baseline?.segment_id === shot.id ? baseline : undefined})
  }
  async function locateFilmArrival(episode,shot,ref,signal,pickupBrief) {
    const source = episode.segments.find(s=>s.id===ref.shotId)
    const sameShot = source?.id===shot.id
    const video = sameShot ? store.get(ref.videoId) : source?.video
    if (!video?.output_url || video.id!==ref.videoId || video.segment_id!==source?.id || !['SUCCEEDED','STALE'].includes(video.status)) {
      throw failure('场景参考的来源版本不可用或已变更',409)
    }
    const plate = await selectScenePlate({filename:h3Asset(video.output_url,'video').file,ffmpeg,writeDirection,shot:source,video,
      signal,arrivalBrief:pickupBrief || shot.video_prompt || shot.description,
      ...(sameShot ? {sampleRange:{start:ref.start,end:ref.end}} : {})})
    signal.throwIfAborted()
    const media = await saveMedia(plate.bytes,'.jpg','image/jpeg',{arrival_source_video_id:ref.videoId,source_time_seconds:plate.seconds,
      scene_crop:plate.crop,scene_description:plate.description})
    return {mediaId:media.id,url:media.url,description:plate.description}
  }
  async function joinFilmPickup(episode,row,pickup,key,check) {
    const saved = store.list('video',row.id).find(v=>v.edit?.pickup_key===key)
    if (saved) return saved
    const head = domain.require(row.pickup.videoId,'video')
    if (head.segment_id!==row.id || pickup.segment_id!==row.id || !head.output_url || !pickup.output_url) throw failure('补拍来源镜头已变更',409)
    const {probeMedia,exportFilm} = require('./film.cjs')
    const duration = (await probeMedia(ffmpeg,h3Asset(pickup.output_url,'video').file)).duration
    const tailSeconds = row.targetSeconds-(row.pickup.cut-row.pickup.start)
    if (duration<tailSeconds) throw failure('实拍尾段短于剪辑需要的时长',422)
    const findMedia = v=>store.list('media').find(m=>m.url===v.output_url)?.id
    const clips = [{mediaId:findMedia(head),start:row.pickup.start,end:row.pickup.cut},
      {mediaId:findMedia(pickup),start:duration-tailSeconds,end:duration}]
    if (clips.some(c=>!c.mediaId)) throw failure('补拍原片缺少本机媒体',422)
    const shortEdge = Number.parseInt(pickup.resolution,10)
    if (!Number.isFinite(shortEdge) || shortEdge<144 || shortEdge>2160) throw failure('补拍素材的分辨率无效',422)
    check()
    const movie = await exportFilm({episode,film:{clips},store,directory,ffmpeg,shortEdge})
    if (Math.abs(movie.duration_seconds-row.targetSeconds)>0.18) throw new Error('补拍剪辑时长与镜稿不符')
    const lastFrameUrl = await saveVideoTail(movie.output_url)
    check()
    const refs = new Map([...(head.reference_assets_json || []),...(pickup.reference_assets_json || [])].map(r=>[r.url,r]))
    return store.put('video',{segment_id:row.id,episode_id:episode.id,project_id:episode.project.id,status:'SUCCEEDED',billing_mode:'LOCAL',
      output_url:movie.output_url,last_frame_url:lastFrameUrl,version_no:nextVideoVersion(row.id),duration_seconds:row.targetSeconds,
      actual_duration_seconds:movie.duration_seconds,aspect_ratio:episode.project.aspect_ratio,resolution:pickup.resolution,model_name:pickup.model_name,
      source_prompt:row.revisedPrompt,reference_assets_json:[...refs.values()],production_job_id:pickup.production_job_id,
      edit:{mode:'PICKUP',pickup_key:key,head_video_id:head.id,pickup_video_id:pickup.id,clips}},row.id)
  }
  const filmProduction = createFilmProduction({
    store,domain,notify:notifyAgentJob,lockScene:lockFilmScene,locateArrival:locateFilmArrival,joinPickup:joinFilmPickup,
    planTake:(episode,shot,spec,previous,signal) => directShotPrompt({
      episode,shot:previous?.videoId ? {...shot,video:store.get(previous.videoId)} : shot,signal,
      source:shot.video_prompt || shot.description,preserveDialogue:true,allowReferenceChoice:true,
      chooseLooks:true,
      ...(shot.pickup ? {script:shot.video_prompt,continuityShotId:false} : {}),
      supplied:shot.arrival ? [{url:shot.arrival.url,label:'本镜场景参考 · 来源视频的实际画面'}] : [],
      target:{durationSeconds:shot.duration_seconds,resolution:spec.resolution},
      instruction:[shot.pickup ? '本次只实拍补拍稿指定的尾段。前段动作已由原片保留，剪辑时会接入；按镜稿延续地点、人物、道具与动作状态。' : spec.instruction,'当前只拍这一镜。按工作台本镜剧情确定焦点、发声人和剪出动作，集体行动写出实际在场角色的项目名，沿用绑定造型。把审片意见写成观众能看见的表演、机位和能听见的声音。项目角色可选：'+episode.cast.map(c=>c.extracted_name).join('、'),
        shot.arrival && '场景参考的实际可见内容如下。结合镜稿选择机位，保留动作所需物件和空间关系；只有镜稿要求跨越地点时才安排越界动作：'+shot.arrival.description,
        previous && '本镜最近未通过版本的实际拍法与审片记录（只用于复盘失败，不覆盖本轮剧情）：'+JSON.stringify(store.list('video',shot.id)
          .filter(video=>video.production_review?.verdict==='retake').sort((a,b)=>a.version_no-b.version_no).slice(-3)
          .map(video=>({version:video.version_no,prompt:(video.source_prompt || video.prompt || '').slice(0,2200),review:video.production_review.note}))),
        previous && '比较这些版本。若同一错误重复出现，改变造成它的镜头组织或调度，不仅在原拍法上增加否定句。短镜里跨切导致状态提前或复位时，考虑用一个连续镜头保持因果顺序；多项动作挤占时间时，让静态前提从起幅就成立，把时间留给关键动作。保留已拍对的身份、场地和情节落点。',
        previous?.review && '对照上版实拍与音轨作具体修正：'+previous.review.note+'。'+previous.review.revision].filter(Boolean).join('\n'),
    }),
    submitTake:async (episode,shot,spec,attempt,jobId,beforeSubmit) => {
      const plan = attempt.plan
      const model = videoModels().models.find(m => m.model_name === spec.modelName)
      if (!model) throw failure('制作使用的视频模型已停用',422)
      const cast = domain.segment(shot,plan.videoPrompt).characters
      const inputs = shotVideoInputs(shot,null,shot.independent_opening)
      if (plan.referenceInput && plan.referenceInput.mode!=='video') {
        const reference = plan.referenceInput
        if (inputs.videoReferenceAssetId!==reference.assetId) throw failure('参考视频已变更，请重新调优',409)
        inputs.videoReferenceAssetId = ''
        if (reference.mode==='still') {
          const source = domain.require(reference.assetId,'media')
          const bytes = await require('./film.cjs').shotStill({filename:h3Asset(source.url,'video').file,seconds:reference.seconds,crop:reference.crop,ffmpeg})
          const media = await saveMedia(bytes,'.jpg','image/jpeg',{source_media_id:source.id,source_time_seconds:reference.seconds})
          inputs.previousFrameAssetIds = [...(inputs.previousFrameAssetIds || []),media.id]
        }
      }
      return generateAgentVideo(shot.id,{modelName:spec.modelName,resolution:spec.resolution,aspectRatio:spec.ratio,
        durationSeconds:shot.duration_seconds,prompt:plan.videoPrompt,sourcePrompt:plan.videoPrompt,directed:true,useOriginalPrompt:true,
        generateAudio:model.supports_audio,useCharacterReferences:Boolean(plan.lookChoices?.length) || cast.some(c => characterReferenceUrl(c)),
        destinationReferenceId:shot.arrival?.mediaId,lookChoices:plan.lookChoices,
        useSceneReference:Boolean(shot.scene?.reference_url),useCurrentFrame:Boolean(shot.frame_url),
        ...inputs},false,plan.continuity,attempt.key,{jobId,beforeSubmit})
    },
    reviewTake:(shot,video,previous,spec,signal,nextPrompt,cutNote) => reviewFilmTake({shot,video,previous,nextPrompt,cutNote,instruction:spec.instruction,userRequest:spec.userRequest,
      cast:shot.characters,directory,ffmpeg,writeDirection,signal,inspectAppearance:inspectShotAppearance,
      transcribe:async (source,signal,speechOnly) => {
        const host = settings().speechHost || ''
        const recognize = host => require('./film.cjs').recognizeFilmSubtitles({host,source,directory,store,ffmpeg,signal,allowEmpty:true,speechOnly})
        let result
        try { result = await recognize('') } catch (error) {
          if (!host || signal.aborted) throw error
          result = await recognize(host)
        }
        const url = result.subtitle_url
        const cues = url ? parseSubRip(await fsp.readFile(path.join(directory,'media',path.basename(url)),'utf8')) : []
        return {cues,url}
      },
    }),
    exportFilm:(episode,clips,onProgress) => require('./film.cjs').exportFilm({episode,film:{clips,ratio:episode.project.aspect_ratio},store,directory,ffmpeg,onProgress}),
  })
  const agent = creativeAgent({
    store, domain, ai, job, failure, imageAsset: shotReferenceImage, imageInput: shotImageInput,
    saveCover: async (bytes, ratio) => saveMedia(await comicImages(ffmpeg).fitAspectRatio(bytes, ratio), '.png', 'image/png'),
    savePhotoReference: (image, source) => saveMedia(image.bytes, path.extname(image.filename), image.mimeType, { source }),
    readFilmSubtitles, editFilmSubtitles, fetchPublic,
    readableImage: item => Boolean(item?.url && fs.existsSync(path.join(directory, 'media', path.basename(item.url)))),
    invoke: (pathname, data, options) => route('POST', { pathname }, data, options),
    projectStyle: projectVisualStyle, directShotPrompt, directInsertedShots,
    sampleImageVideo: async video => {
      const existing = store.list('media').find(item => item.source_video_id === video.id && item.shot_image_reference
        && fs.existsSync(path.join(directory, 'media', path.basename(item.url))))
      if (existing) return existing
      const filename = h3Asset(video.output_url, 'video').file
      const info = await require('./film.cjs').probeMedia(ffmpeg, filename)
      const seconds = Math.min(info.duration / 4, 1)
      const bytes = await require('./film.cjs').shotStill({ filename, seconds, ffmpeg })
      return saveMedia(bytes, '.jpg', 'image/jpeg', { source_video_id: video.id, seconds, shot_image_reference: true })
    },
    videoModels, bindGeneratedFrame, queueCastPortrait,
    generateVideo: generateAgentVideo,filmProduction,inspectShotAppearance,
  })
  async function produceSceneImage({projectId,name,description,instruction,aspectRatio,timeOfDay,referenceVersionId,referenceMediaId,reuse,searchPublic}, update) {
    const style = projectId ? projectVisualStyle(projectId) : ''
    const normalize = value => String(value || '').normalize('NFKC').replace(/[\s·/]+/g,'').toLowerCase()
    const localReference = projectId && !referenceVersionId && !referenceMediaId
      ? store.list('segment').find(shot=>shot.project_id===projectId && shot.scene_version_id &&
        normalize(shot.location)===normalize(name) && normalize(shot.time_of_day)===normalize(timeOfDay) &&
        store.get(shot.scene_version_id)?.reference_url)
      : null
    const sourceVersion = referenceVersionId ? domain.require(referenceVersionId,'scene-version') : store.get(localReference?.scene_version_id)
    const sourceMedia = referenceMediaId ? selectedCastImage({faceMediaId:referenceMediaId}) : null
    const referenceUrl = sourceMedia?.url || sourceVersion?.reference_url
    if (reuse && referenceUrl && style && sourceVersion?.image_style===style && sourceVersion.aspect_ratio===aspectRatio) {
      return {url:referenceUrl,reference_url:referenceUrl,output_url:referenceUrl,image_style:style,scene_method:'REUSE',scene_source:sourceVersion.scene_source}
    }
    let reference
    if (referenceUrl) {
      const file = h3Asset(referenceUrl,'image')
      const bytes = await file.read()
      if (bytes.length > 10*1024*1024) throw failure('场景参考图不能超过 10MB',422)
      reference = {bytes,mimeType:types[file.extension],filename:'scene'+file.extension}
    }
    const source = sourceVersion
      ? {...sourceVersion.scene_source,reference_version_id:sourceVersion.id}
      : sourceMedia?.scene_source
    const result = await renderScene({ai,name,description,instruction,style,aspectRatio,reference,source,update,fetchPublic,searchPublic})
    const fields = {image_style:style,scene_method:result.method,scene_source:result.source,provider_prompt:result.prompt}
    store.put('media',{...result.media,...fields})
    return {...result.media,...fields,reference_url:result.media.url,output_url:result.media.url}
  }
  function shouldRetryCharacterSheet(error) {
    if (closing) return false
    const message = String(error?.message || '')
    if (/请先在|请填写有效|接口地址需使用|本机媒体引擎不可用|参考图不能超过|参考图不存在|格式不支持/.test(message)) return false
    const status = error?.providerError?.status ?? Number(message.match(/AI 服务返回 (\d{3})/)?.[1])
    if (status && status >= 400 && status < 500 && status !== 429 && status !== 408) return false
    return /三视图需要纯白背景|角色设定图读取失败|图像接口未返回图片|生成结果下载失败|超时|连接失败/.test(message)
      || status === 429 || status === 408 || status >= 500
  }
  async function generateCharacterSheet(identity, style, reference, update, referenceUsage) {
    if (!ffmpeg) throw failure('本机媒体引擎不可用，无法处理角色三视图', 422)
    const maxAttempts = 3
    const baseLines = [
      '标准角色设定三视图，同一人物在纯白 #FFFFFF 的横版设定画布上分三等宽列排列。左列正面，中列严格 90° 侧面，右列背面。三列均为全身正交平视，头脚完整入画。',
      '统一五官、身高体型、发型、服装、鞋和配饰。自然直立、等比例，头顶和脚线对齐。三个立像分别居中，列间留出至少一指宽的纯白竖向空白，四周留纯白边距。',
      reference && (referenceUsage ? `参考图用途：${referenceUsage}。其余造型按人物设定。`
        : '参考图用于保持同一张脸、发型和体型。三个视角统一穿下面指定的同一套服装，重绘衣服和标识。'),
      identity && `人物设定中的身份、外貌与服装：${identity}`,
      style && `人物的线条、上色和材质风格：${style}`,
      '人物以外整张画布均为平坦纯白 #FFFFFF。画面只保留三个独立的全身立像和衣服上明确指定的字样。场景、地面、投影、特效、边框及标注都留白。',
    ].filter(Boolean)
    let lastError
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const prompt = (attempt > 1
        ? [...baseLines, '重要修正：必须生成左、中、右三列互不接触、互不遮挡的全身人像，禁止暗色背景、地面阴影或多余环境。']
        : baseLines).join('\n')
      try {
        return await ai.image(prompt, { size:'1536x1024', reference, persist: async bytes => {
          try {
            const { sheet, identity } = await prepareCharacterSheet(ffmpeg, bytes)
            const portrait = await saveMedia(identity, '.png', 'image/png')
            const media = await saveMedia(sheet, '.png', 'image/png')
            return store.put('media', { ...media, full_body_url: portrait.url })
          } catch (sheetError) {
            if (settings().imageBackend === 'comfyui' && /三视图需要纯白背景/.test(sheetError.message)) {
              const media = await saveMedia(bytes, '.png', 'image/png')
              return store.put('media', { ...media, full_body_url: media.url })
            }
            throw sheetError
          }
        } })
      } catch (error) {
        lastError = error
        if (attempt >= maxAttempts || !shouldRetryCharacterSheet(error)) throw error
        const sheetIssue = /三视图需要纯白背景|角色设定图读取失败/.test(error.message)
        update?.({ message: `${sheetIssue ? '三视图构图未达标' : '生图服务波动'}，正自动重试（${attempt + 1}/${maxAttempts}）` })
        if (!sheetIssue) await new Promise(resolve => setTimeout(resolve, 900 * attempt))
      }
    }
    throw lastError
  }
  async function characterSourceImage(version) {
    const url = characterReferenceUrl(version)
    if (!url) return undefined
    const file = h3Asset(url, 'image')
    const bytes = await file.read()
    if (bytes.length > 10 * 1024 * 1024) throw failure('角色参考图不能超过 10MB',422)
    return {bytes,mimeType:types[file.extension],filename:'character'+file.extension}
  }
  function saveCastImage(cast, media, style, look) {
    const current = store.get(cast.character_version_id)
    const description = look?.description || cast.description || ''
    const input = {description,identityPrompt:description||cast.extracted_name,faceUrl:media.url,fullBodyUrl:media.full_body_url || '',imageStyle:style,...(look ? {name:look.name} : {})}
    const version = current?.character_id
      ? domain.version('character',current.character_id,input)
      : domain.createLibrary('character',{name:cast.extracted_name,...input},true).versions[0]
    store.put('character-version',{...version,status:'LOCKED'},version.character_id)
    const binding = {character_version_id:version.id,face_media_id:media.id}
    const saved = store.put('cast',{
      ...cast,
      ...(!look || cast.looks[0].id===look.id ? binding : {}),
      ...(look ? {looks:cast.looks.map(item=>item.id===look.id ? {...item,...binding} : item)} : {}),
    },cast.project_id)
    return {cast:saved,version}
  }
  function queueCastPortrait(episode, castId, data = {}, candidate) {
    const id = episode.id
    const cast = domain.require(castId,'cast')
    if (cast.project_id !== episode.project_id) throw failure('角色不属于此项目')
    if (candidate && (cast.extracted_name !== candidate.name || cast.role_type === 'EXTRA'
      || (cast.character_version_id || null) !== candidate.versionId
      || (!candidate.instruction && characterReferenceUrl(domain.cast(cast))))) {
      throw failure('角色设定已更新',409)
    }
    const look = cast.looks?.find(item=>item.id===data.lookId)
    if (data.lookId && !look) throw failure('角色造型不存在',404)
    const style = projectVisualStyle(episode.project_id)
    const instruction = typeof data.instruction === 'string' ? data.instruction.trim() : ''
    if (instruction.length > 4000) throw failure('角色出图要求不能超过 4000 字', 422)
    const sourceImage = shotReferenceImage(data.referenceMediaId)
    const identity = [cast.extracted_name, look?.description || cast.description?.trim(), instruction].filter(Boolean).join('，')
    const target = { cast_id: cast.id, look_id: look?.id || null }
    if (store.list('job',id).some(item => item.job_type === 'CHARACTER_IMAGE'
      && ['PENDING', 'RUNNING'].includes(item.status)
      && item.payload_json?.cast_id === target.cast_id && item.payload_json.look_id === target.look_id)) {
      throw failure('该角色三视图正在生成', 409)
    }
    return job(id,'CHARACTER_IMAGE',async(_initial,update)=>{
      const reference = sourceImage ? await shotImageInput(sourceImage)
        : data.useExistingReference === false ? undefined
          : await characterSourceImage(store.get(look?.character_version_id || cast.character_version_id))
      const referenceUsage = sourceImage && typeof data.referenceUsage === 'string' ? data.referenceUsage.trim().slice(0, 500) : ''
      const media = await generateCharacterSheet(identity,style,reference,update,referenceUsage)
      const latest = store.get(cast.id)
      const latestLook = latest?.looks?.find(item=>item.id===look?.id)
      if (!latest || latest.extracted_name !== cast.extracted_name || latest.description !== cast.description || latest.character_version_id !== cast.character_version_id
        || (look && (!latestLook || latestLook.description!==look.description || latestLook.character_version_id!==look.character_version_id))) {
        throw failure('角色设定已变化，请重新生成',409)
      }
      const {version} = store.transaction(()=>saveCastImage(latest,media,style,latestLook))
      return {character_id:version.character_id,character_version_id:version.id,face_url:media.url}
    },target)
  }

  function selectedCastImage(data) {
    if (!data.faceMediaId) return null
    const media=domain.require(data.faceMediaId,'media')
    if (!media.mime_type?.startsWith('image/')) throw failure('请选择角色图片',422)
    return media
  }
  function sceneVersionForImage(mediaId, shot) {
    const media = domain.require(mediaId, 'media')
    if (!media.url || !media.mime_type?.startsWith('image/')) throw failure('请选择场景图片', 422)
    const versions = store.list('scene-version').filter(version => version.status === 'LOCKED'
      && version.reference_url === media.url && store.get(version.scene_id))
    const current = versions.find(version => version.id === shot.scene_version_id) || versions[0]
    if (current) return current.id
    const name = String(shot.location || '').trim().slice(0, 120) || media.frame_library?.title || '分镜场景'
    const scene = store.put('scene', { name, description: '', aliases: [], is_preset: false })
    const version = domain.version('scene', scene.id, { referenceUrl: media.url, referenceMediaId: media.id })
    return store.put('scene-version', { ...version, status: 'LOCKED' }, scene.id).id
  }

  function bindSceneReference(shot, sceneVersionId) {
    const useSceneReference = Boolean(store.get(sceneVersionId)?.reference_url)
    return domain.saveSegment(shot.id, { sceneVersionId,
      videoSettingsJson: { ...shot.video_settings, ...shot.video_settings_json,
        useSceneReference, use_scene_reference: useSceneReference },
    })
  }
  function shotImageReferences(shot, requestedIds) {
    const images = shot?.shot_images || []
    if (requestedIds !== undefined && (!Array.isArray(requestedIds) ||
      requestedIds.some(id => !images.some(image => image.media_id === id)))) {
      throw failure('请选择当前镜头的分镜图', 422)
    }
    const savedIds = shot?.video_settings_json?.shot_image_reference_ids ?? shot?.video_settings_json?.shotImageReferenceIds
      ?? shot?.video_settings?.shot_image_reference_ids ?? shot?.video_settings?.shotImageReferenceIds
    const ids = new Set(requestedIds ?? (Array.isArray(savedIds) ? savedIds : []))
    return images.filter(image => ids.has(image.media_id))
  }
  function shotImageLabels(images, pictureUrls) {
    return new Map(images.map(image => [image.number, `<Picture ${pictureUrls.indexOf(image.url) + 1}>`]))
  }
  function bindGeneratedFrame(episodeId, segmentId, mediaId, { append, expectedUrl }) {
    const media = domain.require(mediaId, 'media')
    const shot = domain.require(segmentId, 'segment')
    frameLibrary.add(media, { shot, source: 'generated' })
    return bindWorkbenchImage(episodeId, segmentId, { kind: 'frame', mediaId, append, expectedUrl })
  }

  function bindWorkbenchImage(episodeId, segmentId, data) {
    const shot = domain.require(segmentId, 'segment')
    if (shot.episode_id !== episodeId) throw failure('镜头不属于当前剧集', 422)
    const kind = data.kind || 'storyboard'
    if (!['frame', 'storyboard', 'position'].includes(kind)) throw failure('不支持此图片类型', 422)
    const shotImages = shot.shot_images || []
    if (kind === 'frame' && data.removeImageId !== undefined) {
      const image = shotImages.find(item => item.media_id === data.removeImageId)
      if (!image) return domain.segment(shot)
      const shotImageReferenceIds = shotImageReferences(shot).filter(item => item.media_id !== image.media_id).map(item => item.media_id)
      const videoSettings = { ...shot.video_settings, ...shot.video_settings_json }
      const key = `shot-image:${image.number}`
      const roles = (videoSettings.first_frame_key ?? videoSettings.firstFrameKey) === key
        ? { continuityMode:'REFERENCE', firstFrameKey:'', firstFrameUrl:'', lastFrameKey:'', lastFrameUrl:'' }
        : (videoSettings.last_frame_key ?? videoSettings.lastFrameKey) === key ? { lastFrameKey:'', lastFrameUrl:'' } : {}
      return domain.saveSegment(segmentId, {
        shotImages:shotImages.filter(item => item !== image),
        videoPrompt:removeShotImageMention(shot.video_prompt || '', image.number),
        videoSettingsJson:{ ...videoSettings, ...roles, ...snake(roles), shotImageReferenceIds, shot_image_reference_ids:shotImageReferenceIds },
      })
    }
    const media = kind === 'frame' && data.mediaId === null
      ? null
      : data.mediaId
        ? domain.require(data.mediaId, 'media')
        : kind === 'frame' && typeof data.mediaUrl === 'string' && data.mediaUrl
          ? store.list('media').find(item => item.url === data.mediaUrl)
          : domain.require(data.mediaId, 'media')
    if (kind === 'frame' && data.mediaId !== null && !media) throw failure('图片不存在或已删除', 404)
    if (media && !media.mime_type?.startsWith('image/')) throw failure('请选择图片', 422)
    if (kind === 'frame') {
      const previousUrl = shot.frame_url || ''
      if (data.expectedUrl !== undefined && data.expectedUrl !== previousUrl) throw failure('分镜图已变化，请刷新后重试', 409)
      const frameUrl = media?.url || ''
      if (data.replaceImageId) {
        if (!frameUrl) throw failure('请选择图片', 422)
        const existing = shotImages.find(item => item.media_id === data.replaceImageId)
        if (existing) {
          const nextImages = shotImages.map(item => item === existing ? { ...item, media_id: media.id, url: frameUrl } : item)
          const oldRefs = shotImageReferences(shot).map(item => item.media_id)
          const shotImageReferenceIds = oldRefs.includes(existing.media_id)
            ? oldRefs.map(id => id === existing.media_id ? media.id : id)
            : oldRefs
          const videoSettings = { ...shot.video_settings, ...shot.video_settings_json }
          const key = `shot-image:${existing.number}`
          const roles = {}
          if ((videoSettings.first_frame_key ?? videoSettings.firstFrameKey) === key) roles.firstFrameUrl = frameUrl
          if ((videoSettings.last_frame_key ?? videoSettings.lastFrameKey) === key) roles.lastFrameUrl = frameUrl
          frameLibrary.add(media, { shot })
          return domain.saveSegment(segmentId, {
            shotImages: nextImages,
            videoSettingsJson: { ...videoSettings, ...roles, ...snake(roles), shotImageReferenceIds, shot_image_reference_ids: shotImageReferenceIds },
          })
        }
      }
      if (data.append === true) {
        if (!frameUrl) throw failure('请选择图片', 422)
        if (previousUrl === frameUrl || shotImages.some(image => image.url === frameUrl || image.media_id === media.id)) return domain.segment(shot)
        const number = nextShotImageNumber(shot)
        if (number > 1) {
          frameLibrary.add(media, { shot })
          return domain.saveSegment(segmentId, {
            shotImages:[...shotImages, { number, media_id:media.id, url:frameUrl }], nextShotImageNumber:number + 1,
          })
        }
      }
      const videoSettings = { ...shot.video_settings, ...shot.video_settings_json }
      const changes = {}
      if (!frameUrl || typeof data.useCurrentFrame === 'boolean') changes.useCurrentFrame = Boolean(frameUrl && data.useCurrentFrame)
      else if (hasShotImageMention(shot.video_prompt || '')
        && (videoSettings.continuity_mode ?? videoSettings.continuityMode) !== 'STRICT_FIRST_FRAME') changes.useCurrentFrame = true
      const firstKey = videoSettings.first_frame_key ?? videoSettings.firstFrameKey
      const lastKey = videoSettings.last_frame_key ?? videoSettings.lastFrameKey
      if (firstKey === 'current') {
        changes.firstFrameUrl = frameUrl
        if (!frameUrl) Object.assign(changes, {
          firstFrameKey: '', lastFrameKey: '', lastFrameUrl: '', continuityMode: 'REFERENCE',
        })
      }
      if (lastKey === 'current') {
        changes.lastFrameUrl = frameUrl
        if (!frameUrl) changes.lastFrameKey = ''
      }
      const providerMetadata = { ...shot.provider_metadata_json }
      delete providerMetadata.seedance_input_trusted
      if (media) frameLibrary.add(media, { shot })
      const prompt = !frameUrl ? removeShotImageMention(shot.video_prompt || '') : shot.video_prompt
      return domain.saveSegment(segmentId, {
        frameUrl, frameReviewStatus: 'PENDING', providerMetadataJson: providerMetadata,
        ...(prompt !== shot.video_prompt && typeof shot.video_prompt === 'string' ? { videoPrompt:prompt } : {}),
        ...(Object.keys(changes).length ? { videoSettingsJson: { ...videoSettings, ...changes, ...snake(changes) } } : {}),
      })
    }
    const wb = store.get('workbench-' + episodeId) || { id: 'workbench-' + episodeId, revision: 0, data: {} }
    const images = { ...wb.data.images, [kind + ':' + segmentId]: { ...data, url: media.url } }
    return store.put('workbench', { ...wb, revision: wb.revision + 1, data: { ...wb.data, images } }, episodeId)
  }
  function localVideoConfig(config = localConfig(settings())) {
    if (isLocal(config)) return config
    const previous = !config.h3LocalBackend && store.list('video').find(video => ['h3-single','h3-split']
      .includes(video.local_h3_config?.videoBackend))
    return {...config, videoBackend: config.h3LocalBackend || previous?.local_h3_config.videoBackend || 'h3-split'}
  }
  function preferredVgenvTier(config = settings()) {
    return vgenvTiers.find(tier => tier.value === config.vgenvTier)?.value || defaultVgenvTier
  }
  function videoModels(keys = {}) {
    const config = localConfig(settings())
    const models = []
    try {
      const local = localVideoConfig(config)
      validateConfig(local)
      models.push({...h3Model,display_name:`${h3Model.display_name} · ${local.videoBackend === 'h3-single' ? '单机' : '双机'}`})
    } catch { /* An invalid local setup does not hide cloud models. */ }
    for (const key of ['compshare','autodl','vgenv']) {
      const provider = providerFor(key)
      if (keys[provider.key] || config.videoBackend === key) models.push(provider.model)
    }
    if (config.videoModel && !models.some(model => model.model_name === config.videoModel)) {
      models.push({model_name:config.videoModel,display_name:config.videoModel,provider_key:'ark',resolutions:['480p','720p','1080p'],
        duration_seconds:[4,5,6,7,8,9,10,12,15],aspect_ratios:['16:9','9:16','1:1'],supports_audio:true})
    }
    const preferred = isLocal(config) ? h3ModelName : providerFor(config.videoBackend)?.model.model_name || config.videoModel
    const model = models.find(item=>item.model_name===preferred) || models[0]
    return {models, default_model:model?.model_name || '', default_resolution:model?.provider_key === 'ark' ? '720p' : '480p',
      credential_mode:model?.provider_key === 'local-h3' ? 'LOCAL_H3' : 'BYOK'}
  }
  function h3Asset(url, mediaType) {
    const filename = String(url || '').match(/^\/media\/([a-f0-9-]+\.[a-z0-9]+)$/i)?.[1]
    if (!filename) throw failure('请选择已导入帧章的本地素材', 422)
    const extension = path.extname(filename).toLowerCase()
    const extensions = {video:['.mp4', '.webm'], audio:['.mp3', '.wav'], image:['.png', '.jpg', '.jpeg', '.webp']}
    if (!extensions[mediaType]?.includes(extension)) {
      throw failure('H3 参考素材格式不受支持', 422)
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
  const videoPending = video => ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(video?.status)
  const reviewingCuts = new Set()
  async function reviewCandidate(video) {
    let review
    try {
      const segment = domain.require(video.segment_id,'segment')
      review = await inspectShotAppearance(domain.segment(segment,video.source_prompt),video,AbortSignal.timeout(210000),true,video.edit?.instruction)
    } catch {
      review = {verdict:'uncertain',note:'审看未完成，可重新核对画面'}
    }
    const latest = !closing && store.get(video.id)
    if (latest?.appearance_review?.verdict === 'pending' && latest.status === 'SUCCEEDED') {
      store.put('video',{...latest,appearance_review:review},video.segment_id)
    }
  }
  async function reviewCompletedCut(video) {
    if (reviewingCuts.has(video.id)) return
    reviewingCuts.add(video.id)
    try {
      const previous = store.get(video.continuity_source.videoId)
      const shot = store.get(video.segment_id)
      const result = await require('./shot-continuity-review.cjs').reviewShotContinuity({
        video, previous, cast:shot ? domain.segment(shot,video.source_prompt).characters : [], directory, ffmpeg, writeDirection,
      }).catch(() => ({status:'uncertain',note:'未取得画面对比结果，需连看两镜确认。'}))
      const latest = !closing && store.get(video.id)
      if (latest?.output_url === video.output_url) store.put('video',{ ...latest, continuity_review:result },video.segment_id)
    } catch (error) {
      if (!closing) console.warn('接戏审看未能保存', error.message)
    } finally { reviewingCuts.delete(video.id) }
  }
  function nextVideoVersion(segmentId) {
    const versions = store.list('video', segmentId)
    return Math.max(versions.length, ...versions.map(video => Number(video.version_no) || 0)) + 1
  }
  function completeGeneratedVideo(id, fields) {
    const video = !closing && store.get(id)
    if (!videoPending(video)) return
    const shot = store.get(video.segment_id)
    const completed = store.transaction(() => {
      const saved = store.put('video', {...video,...fields,status:'SUCCEEDED',
        ...(video.candidate_only ? { appearance_review:{verdict:'pending'} } : {}),
        ...(video.continuity_source && !video.production_job_id ? { continuity_review:{status:'pending'} } : {})}, video.segment_id || 'quick')
      if (shot && !video.production_job_id && !video.candidate_only) domain.saveSegment(shot.id, { currentVideoId: id, status: 'READY' })
      return saved
    })
    if (completed.continuity_review?.status === 'pending') void reviewCompletedCut(completed)
    if (completed.appearance_review?.verdict === 'pending') void reviewCandidate(completed)
    if (onVideoCompleted) {
      try {
        const projectTitle = store.get(video.project_id)?.title
        const shots = shot ? store.list('segment', shot.episode_id).sort((a,b)=>a.segment_index-b.segment_index) : []
        onVideoCompleted({ id, projectTitle, episodeId:shot?.episode_id, segmentId:shot?.id, shotNumber:shotNumbers(shots).get(shot?.id) })
      } catch (error) {
        console.warn('视频完成通知发送失败', error.message)
      }
    }
    return completed
  }
  const comicOptions = () => {
    const config = settings()
    return {
      vision: Boolean(config.baseUrl && (config.comicVisionModel || config.textModel)),
      edit: config.imageBackend === 'comfyui'
        ? Boolean((config.imageHost || comfyImage.DEFAULT_IMAGE_HOST) && (config.imagePort || comfyImage.DEFAULT_IMAGE_PORT))
        : Boolean((config.imageBaseUrl || config.baseUrl) && (config.comicEditModel || config.imageModel)),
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
    }, false, shot.video_prompt, config, shot.comic_h3_action)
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
      const saved = store.get(episode.id)?.comic_checkpoint
      const checkpoint = saved?.panels.every(panel => panel.h3Action) ? saved : { panels: [], characters: [], summaries: [] }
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
            dialogue, comic_h3_action: panel.h3Action, video_prompt: prompt, duration_seconds: duration, frame_url: panel.cleanUrl,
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
    const included = snapshot.segments.filter(shot => shot.film_bypassed !== true)
    if (!included.length || included.some(shot => shot.video?.status !== 'SUCCEEDED' || !shot.video.output_url)) return
    const exports = snapshot.jobs.filter(item => item.job_type === 'VIDEO_EXPORT')
    if (exports.some(item => item.payload_json?.comic_auto_export || videoPending(item))) return
    const videos = included.map(shot => ({ video_id: shot.video.id }))
    job(episodeId, 'VIDEO_EXPORT', async (_current, update) => {
      const output = await require('./film.cjs').exportFilm({ episode: snapshot, store, directory, ffmpeg, onProgress: patch => update(patch) })
      const project = !closing && store.get(episode.project_id)
      if (project) store.put('project', { ...project, status: 'COMPLETED', active_step: 'film' })
      return output
    }, { comic_auto_export: true, videos, film_bypass_key: filmBypassKey(snapshot.segments) })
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
        useOriginalPrompt: input.useOriginalPrompt,
        seed: video.seed, images: input.referenceImageUrls.map(url => h3Asset(url, 'image')),
        video: source && { extension: '.mp4', read: () => require('./film.cjs').referenceVideo({
          filename: source.file, start: 0, duration: input.durationSeconds, directory, ffmpeg,
        }) },
      }, video.local_h3_checkpoints || {}, put, patch => {
        put({ local_h3_checkpoints: { ...store.get(video.id)?.local_h3_checkpoints, ...patch } })
      })
      if (closing) return
      const media = await saveMedia(bytes, '.mp4', 'video/mp4')
      const completed = completeGeneratedVideo(video.id, { output_url:media.url, phase:'done', queue_position:null, progress_steps:null })
      if (completed) exportComicWhenReady(video.episode_id)
    }).catch(error => {
      put({ status: 'FAILED', error_message: error.message, queue_position: null })
    })
  }
  function localVideoInput(segment, data, config) {
    try { validateConfig(config) } catch (error) { throw failure(error.message, 422) }
    const durationSeconds = Number(data.durationSeconds || segment?.duration_seconds || 5)
    const aspectRatio = data.aspectRatio || (segment ? domain.project(segment.project_id).aspect_ratio : '16:9')
    if (!h3Model.duration_seconds.includes(durationSeconds) || !h3Model.aspect_ratios.includes(aspectRatio) ||
        (data.resolution && data.resolution !== '480p')) throw failure('请选择本地 H3 支持的 480p、画幅和时长', 422)
    if (data.usePreviousTail || data.continuityMode === 'STRICT_FIRST_FRAME' || data.firstFrameInput || data.lastFrameInput) {
      throw failure('本地 H3 支持普通参考，请关闭首尾帧衔接', 422)
    }
    if (data.referenceAudioUrls?.length) throw failure('本地 H3 暂未接入音频参考', 422)
    const assets = (data.referenceAssetIds || []).map(id => domain.require(id, 'media'))
    const shotImages = shotImageReferences(segment, data.shotImageReferenceIds)
    const images = new Map()
    const characterRefs = []
    function addImage(url, name, purpose, role = 'reference') {
      if (url && !images.has(url)) images.set(url, {url, name, purpose, role})
    }
    for (const item of data.referenceImageUrls || []) addImage(typeof item === 'string' ? item : item.url, '参考图', '按分镜说明使用')
    for (const asset of assets) if (asset.mime_type.startsWith('image/')) addImage(asset.url, '参考图', '按分镜说明使用')
    for (const id of data.previousFrameAssetIds || []) {
      const asset = domain.require(id, 'media')
      if (!asset.mime_type.startsWith('image/')) throw failure('请选择视频画面的参考图', 422)
      const carry = id === data.continuityReferenceId
      addImage(asset.url, carry ? '前镜接戏参考' : '分镜参考画面', '环境与光线', carry ? 'continuity' : 'location')
    }
    const videoUrls = [
      ...assets.filter(asset => asset.mime_type.startsWith('video/')).map(asset => asset.url),
      ...(data.referenceQuickVideoIds || []).map(id => domain.require(id, 'video').output_url),
    ]
    if (segment) {
      const hydrated = domain.segment(segment,data.sourcePrompt)
      if (segment.comic_source_asset_id && data.useCurrentFrame) addImage(segment.frame_url, '漫画分镜图', '构图与站位', 'composition')
      if (!segment.comic_source_asset_id) {
        if (data.useCurrentFrame) addImage(segment.frame_url, '当前分镜图', '构图与站位', 'composition')
        const scene = hydrated.scene
        if (data.useSceneReference && scene?.reference_url !== segment.frame_url) {
          addImage(scene?.reference_url, scene?.name || '场景图', '空间与场景', 'location')
        }
      }
      if (data.useCharacterReferences) for (const cast of hydrated.characters.filter(item=>item.role_type!=='EXTRA')) {
        const image = videoIdentityUrl(cast,data)
        if (!image && typeof data.sourcePrompt==='string') throw failure(`缺少角色图：${cast.extracted_name}`,422)
        addImage(image, cast.extracted_name, '角色身份与本场造型', 'identity')
        if (image) characterRefs.push({url:image,media_type:'image',purpose:'character',...identityMetadata(cast)})
      }
      if (segment.comic_source_asset_id && data.useSceneReference) addImage(hydrated.scene?.reference_url, hydrated.scene?.name || '场景图', '空间与场景', 'location')
      if (data.destinationReferenceId) addImage(shotReferenceImage(data.destinationReferenceId).url,'落幅地点参考','动作完成后的去向与地貌','destination')
      for (const image of shotImages) {
        addImage(image.url, shotImageMentionNameFor(image.number), '构图与站位', 'composition')
        images.get(image.url).shot_image_number = image.number
      }
      if (data.customReferenceAssetId) addImage(domain.require(data.customReferenceAssetId, 'media').url, '自定义参考图', '按分镜说明使用')
      if (data.videoReferenceAssetId) videoUrls.push(domain.require(data.videoReferenceAssetId, 'media').url)
    }
    const referenceImageUrls = [...images.keys()]
    if (referenceImageUrls.length > 9 || videoUrls.length > 1) throw failure('本地 H3 最多支持 9 张图和 1 段参考视频', 422)
    if (assets.some(asset => !/^(image|video)\//.test(asset.mime_type))) throw failure('本地 H3 支持图片与视频参考', 422)
    referenceImageUrls.forEach(url => h3Asset(url, 'image'))
    if (videoUrls.length) h3Asset(videoUrls[0], 'video')
    const references = [...images.values()].map((image, index) => ({
      label: `<Picture ${index+1}>`, kind: 'image', ...image,
    }))
    if (videoUrls.length) references.push({
      label: '<Video 1>', kind: 'video', url: videoUrls[0], name: '参考视频', purpose: '动作与节奏', role:'motion',
    })
    const signature = createHash('sha256')
      .update(JSON.stringify([durationSeconds, aspectRatio, references]))
      .digest('hex')
    const frameLabel = data.useCurrentFrame && references.find(item => item.url === segment?.frame_url)?.label
    const extraLabels = shotImageLabels(shotImages, referenceImageUrls)
    return {durationSeconds, aspectRatio, referenceImageUrls, videoUrls, references, signature, frameLabel, extraLabels, shotImages, characterRefs}
  }
  async function prepareVideoPrompt(segment, data, optimize = false, saveOptimization = true) {
    const config = localConfig(settings())
    const provider = cloudProviderForModel(data.modelName)
    if (!provider && data.modelName !== h3ModelName) throw failure('请选择 MiniMax H3 视频模型', 422)
    const draft = data.prompt ?? segment.video_prompt
    const source = requireText(domain.cleanShotPrompt(draft), '视频提示词')
    const request = {...data,sourcePrompt:source}
    const cloud = provider && cloudVideoInput(segment,request,source,provider.model)
    const {durationSeconds, aspectRatio, references, signature, frameLabel, extraLabels} = cloud
      ? { ...cloud, durationSeconds:cloud.plan.duration, aspectRatio:cloud.plan.ratio }
      : localVideoInput(segment, request, localVideoConfig(config))
    const rewriteReferences = cloud?.plan.first
      ? references.map((reference, index) => ({ ...reference, label:`<Picture ${index + 1}>`, role:index === 0 ? 'first_frame' : 'last_frame' }))
      : references
    const resolvedSource = cloud?.plan.prompt ?? formatShotImageMention(source, frameLabel, extraLabels)
    const result = {references, signature}
    const keys = await vault.load()
    const useMinimaxIr = Boolean(config.useMinimaxIr && keys.minimaxApiKey)
    if (optimize && !useMinimaxIr) {
      if (!config.baseUrl || !config.textModel) throw failure('请在「AI 接口」配置 MiniMax API Key 或文本模型', 422)
      const needsKey = ['https://api.openai.com', 'https://api.deepseek.com'].some(url => sameProvider(config.baseUrl, url))
      if (needsKey && !keys.apiKey) throw failure('请在「AI 接口」保存 API Key', 422)
    }
    const project = domain.project(segment.project_id)
    const storedDialogue = readStoredShotDialogue(segment.dialogue)
    const dialogue = source === segment.video_prompt?.trim() && storedDialogue.length && storedDialogue.every(item => source.includes(item.line))
      ? storedDialogue : shotPromptDialogue(source,project.cast,storedDialogue.map(item => item.speaker))
    const silent = !dialogue.length
    const style = data.styleVersionId ? videoStyle(segment.project_id, data.styleVersionId) : project.styles[0]
    const aliases = new Map()
    for (const reference of references) {
      if (reference.role === 'identity' && !aliases.has(reference.name)) aliases.set(reference.name, `<Subject ${aliases.size+1}>`)
    }
    const shot = domain.segment(segment,source)
    for (const cast of shot.characters) {
      if (!aliases.has(cast.extracted_name)) aliases.set(cast.extracted_name,`Character ${aliases.size+1}`)
    }
    const sourceAliases = new Map()
    for (const [name, character] of characterNameIndex(project.cast)) {
      const subject = aliases.get(character.extracted_name)
      if (subject) sourceAliases.set(name, subject)
    }
    const aliasSource = applyShotAliases(resolvedSource,sourceAliases)
    const productionRules = rulesFor('video',source,{dialogue:dialogue.map(item=>item.line).join('\n')}).map(item=>item.instruction)
    if (project.ai_writer_instruction?.trim()) productionRules.push(project.ai_writer_instruction.trim())
    const stylePriority = data.styleVersionId ? '本次选定的画面风格优先。保留原稿的角色、动作和对白。' : ''
    if (stylePriority) productionRules.push(stylePriority)
    const rules = [...new Set([...productionRules, typeof data.instruction === 'string' && data.instruction.trim()].filter(Boolean))]
    const visualInputs = cloud?.plan.first
      ? [
          { url: cloud.plan.first, label: '<Picture 1> — strict opening first frame' },
          ...(cloud.plan.last ? [{ url: cloud.plan.last, label: '<Picture 2> — strict closing last frame' }] : []),
        ]
      : rewriteReferences
          .filter(item => item.kind === 'image' && item.url)
          .map(item => ({
            url: item.url,
            label: [item.label, aliases.get(item.name), item.role === 'composition' ? '参考画面（可按剧情作为起帧、落帧或构图参考）' : item.purpose].filter(Boolean).join(' — '),
          }))
    if (optimize) for (const reference of rewriteReferences.filter(item=>item.kind==='video')) {
      const frames = await takeFrames({output_url:reference.url})
      if (!frames) throw failure('无法读取参考视频画面，请重新选择参考片段',422)
      visualInputs.push({dataUrl:frames,label:reference.label+' — time-ordered samples of this reference video, not a separate image asset'})
    }
    const context = {
      source:aliasSource,
      cast:shot.characters.map(item => ({
        subject:aliases.get(item.extracted_name), ...castDirection(item),
      })),
      dialogue:dialogue.map(item => ({
        ...item, speaker:sourceAliases.get(item.speaker) || item.speaker,
        language:/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(item.line) ? 'Japanese' :
          /\p{Script=Han}/u.test(item.line) ? 'Mandarin' : null,
      })),
      silent, durationSeconds, aspectRatio,
      references: rewriteReferences.map(({label,kind,name,role}) => ({label,kind,role,subject:aliases.get(name)})),
      scene:references.some(item=>item.role==='location' && item.url===shot.scene?.reference_url)
        ? {name:shot.scene.name, description:shot.scene.description} : undefined,
      style: style && {name:style.style_name,description:style.prompt || style.style_description},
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
      return {...result, prompt:optimized ? domain.cleanShotPrompt(saved.prompt) : cloud?.plan.prompt ?? appendVideoStyle(resolvedSource, style, Boolean(data.styleVersionId)), optimized,
        ...(hasSaved && !optimized ? { outdated: true } : {}),
      }
    }
    // Prefer official MiniMax H3-Context-IR API when MiniMax API Key is configured; otherwise fall back to multimodal text model.
    const compiled = useMinimaxIr
      ? validateH3Prompt(
          await minimaxContextIr.compile({
            baseUrl: config.minimaxBaseUrl || DEFAULT_MINIMAX_BASE_URL,
            apiKey: keys.minimaxApiKey,
            prompt: [withProjectWritingInstruction([resolvedSource,rewriteReferences.some(r=>r.role==='identity') &&
              '定装图锁定人物身份与比例。本镜指定的各人画风、表情、受光和穿戴状态优先。按角色设定和定装风格确定表演媒介，保留混合画风。同一人的局部特写沿用其唯一主体和动作来向，保留接触瞬间、受力结果和现场光影变化。',
              shot.characters.length && '角色档案仅供确认各人的身份和表演媒介：'+JSON.stringify(shot.characters.map(person=>({name:person.extracted_name,...castDirection(person)}))),
            ].filter(Boolean).join('\n'),project),stylePriority].filter(Boolean).join('\n'),
            references: rewriteReferences,
            firstFrame: cloud?.plan.first || null,
            lastFrame: cloud?.plan.last || null,
            ratio: aspectRatio,
            duration: durationSeconds,
            style: context.style,
          }),
          rewriteReferences.filter(item => item.kind === 'image').length,
          rewriteReferences.filter(item => item.kind === 'video').length,
          rewriteReferences.filter(item => item.kind === 'audio').length,
        )
      : h3RewriteResult(await ai.multimodalText(`${rewriteRequest}\n${h3ActionGuidance}`, visualInputs, true), context)
    const prompt = domain.cleanShotPrompt(compiled)
    const latest = domain.require(segment.id, 'segment')
    if (latest.updated_at !== segment.updated_at) throw failure('优化时分镜已修改，请用当前设置重试', 409)
    if (!saveOptimization || data.styleVersionId) return { ...result, prompt, optimized:true }
    const optimization = { input_signature:inputSignature, generation_signature:generationSignature, prompt }
    const saved = provider ? { optimizedVideoPrompts:{ ...latest.optimized_video_prompts, [data.modelName]:optimization } }
      : { optimizedVideoPrompt:optimization }
    if (data.persistDraft === true) {
      const previousFrameAssetIds = data.previousFrameAssetIds || []
      const previousFrames = previousFrameAssetIds.map(id => {
        const asset = domain.require(id, 'media')
        return { id, url:asset.url, timeSeconds:asset.source_time_seconds ?? null,
          sourceSegmentId:asset.source_segment_id, sourceSegmentIndex:asset.source_segment_index, sourceVideoId:asset.source_video_id }
      })
      const videoSettings = {
        modelName:data.modelName, resolution:cloud?.plan.resolution || '480p',
        continuityMode:cloud?.plan.first ? 'STRICT_FIRST_FRAME' : 'REFERENCE', usePreviousTail:Boolean(provider && data.usePreviousTail),
        useCurrentFrame:Boolean(data.useCurrentFrame), useSceneReference:Boolean(data.useSceneReference),
        useCharacterReferences:Boolean(data.useCharacterReferences), previousFrames, previousFrameAssetIds,
        customReferenceAssetId:data.customReferenceAssetId || '',
        customReferenceUrl:store.get(data.customReferenceAssetId)?.url || '',
        videoReferenceAssetId:data.videoReferenceAssetId || null,
      }
      if (!cloud?.plan.first && data.shotImageReferenceIds !== undefined) {
        videoSettings.shotImageReferenceIds = shotImageReferences(latest, data.shotImageReferenceIds).map(image => image.media_id)
      }
      if (cloud) Object.assign(videoSettings, {
        firstFrameUrl:cloud.plan.first || '', lastFrameUrl:cloud.plan.last || '',
        firstFrameKey:data.firstFrameInput?.sourceKey || '', lastFrameKey:data.lastFrameInput?.sourceKey || '',
        generateAudio:cloud.plan.generateAudio, referenceAudioUrls:cloud.plan.audio, seed:cloud.plan.seed,
      })
      Object.assign(saved, { videoPrompt:draft, durationSeconds,
        videoSettingsJson:{ ...latest.video_settings, ...latest.video_settings_json, ...videoSettings, ...snake(videoSettings) } })
    }
    const updated = domain.saveSegment(segment.id, saved)
    return {...result, prompt, optimized:true, ...(data.persistDraft === true ? { segment: updated } : {}) }
  }
  function generateLocalVideo(segment, data, quick, prompt, config, comicAction, agentRequest = false) {
    const {durationSeconds, aspectRatio, referenceImageUrls, videoUrls, signature, frameLabel, extraLabels, shotImages, characterRefs} = localVideoInput(segment, data, config)
    if (data.referenceSignature && data.referenceSignature!==signature) throw failure('视频参考素材已变更，请重新确认提示词',409)
    if (segment && store.list('video', segment.id).some(videoPending)) throw failure('该分镜已有进行中的任务', 409)
    const useOriginalPrompt = Boolean((segment || agentRequest) && !comicAction && data.useOriginalPrompt === true)
    const providerPrompt = validateH3Input(comicAction ? comicH3Prompt(comicAction, referenceImageUrls.length) : appendProjectStyle(
      formatShotImageMention(prompt, frameLabel, extraLabels), segment?.project_id, data.styleVersionId, useOriginalPrompt && Boolean(data.referenceSignature)),
      referenceImageUrls.length, Boolean(videoUrls.length), useOriginalPrompt)
    const local_h3_config = Object.fromEntries(Object.entries(config).filter(([key]) => key === 'videoBackend' || key.startsWith('h3')))
    const video = store.put('video', {
      segment_id: segment?.id || null, episode_id: segment?.episode_id || null, project_id: segment?.project_id || null,
      status: 'QUEUED', phase: 'waiting', version_no: quick ? 1 : nextVideoVersion(segment.id),
      prompt, provider_prompt: providerPrompt,
      model_name: h3ModelName, duration_seconds: durationSeconds, aspect_ratio: aspectRatio, resolution: '480p',
      generate_audio: true, output_url: '', billing_mode: 'LOCAL_H3', seed: Math.floor(Math.random() * 2 ** 32),
      ...(characterRefs.length ? {reference_assets_json:characterRefs} : {}),
      request_json: { aspectRatio, durationSeconds, referenceImageUrls, referenceVideoUrl: videoUrls[0],
        useOriginalPrompt,
        previousFrameAssetIds: data.previousFrameAssetIds || [],
        ...(shotImages.length ? { shotImageReferenceIds: shotImages.map(image => image.media_id) } : {}),
        useCurrentFrame: Boolean(data.useCurrentFrame), useCharacterReferences: Boolean(data.useCharacterReferences) },
      local_h3_config, ...(typeof agentRequest === 'object' ? agentRequest : {}),
    }, segment?.id || 'quick')
    runLocalVideo(video)
    return video
  }
  async function cloudKey(provider) {
    const key = (await vault.load())[provider.key]
    if (!key) throw failure('请在「AI 接口」保存 ' + provider.model.display_name + ' 密钥', 422)
    return key
  }
  const vgenvCancellations = new Map()
  async function cancelVgenvVideo(video) {
    if (video.cloud_h3_provider !== 'vgenv') throw failure('此视频任务暂不支持取消', 422)
    if (video.status === 'CANCELLED') return video
    if (vgenvCancellations.has(video.id)) return vgenvCancellations.get(video.id)
    if (video.status === 'RUNNING') throw failure('已开始生成，无法取消', 409)
    if (video.status !== 'QUEUED' || !video.provider_task_id) throw failure('任务当前无法取消', 409)
    const cancellation = (async () => {
      const state = await cloudH3.cancelVgenv(await cloudKey(providerFor('vgenv')), video.provider_task_id)
      const current = domain.require(video.id, 'video')
      if (current.status === 'CANCELLED') return current
      if (state === 'cancelled' && videoPending(current)) {
        return store.put('video', { ...current, status:'CANCELLED', phase:'cancelled', error_message:'' }, video.segment_id)
      }
      if (state === 'running' || current.status === 'RUNNING') {
        if (current.status === 'QUEUED') {
          store.put('video', { ...current, status:'RUNNING', phase:'render', error_message:'' }, video.segment_id)
        }
        throw failure('已开始生成，无法取消', 409)
      }
      if (!videoPending(current) || ['failed', 'succeeded'].includes(state)) throw failure('任务已结束', 409)
      throw failure('取消暂未确认，正在查询任务状态', 503)
    })()
    vgenvCancellations.set(video.id, cancellation)
    try { return await cancellation }
    finally { vgenvCancellations.delete(video.id) }
  }

  async function runCloudVideo(video) {
    const providerKey = video.cloud_h3_provider
    const provider = providerFor(providerKey)
    const parent = video.segment_id || 'quick'
    const readKey = () => cloudKey(provider)
    const isActive = () => !closing && videoPending(store.get(video.id))
    function update(patch) {
      const current = !closing && store.get(video.id)
      if (!videoPending(current)) return
      if (Object.entries(patch).some(([key,value]) => current[key] !== value)) {
        return store.put('video', {...current,...patch}, parent)
      }
      return current
    }
    let taskId = video.provider_task_id
    let submissionStarted = false
    try {
      if (!taskId) {
        const key = await readKey()
        const plan = video.auto_optimize_prompt
          ? videoPlan(providerKey,{...video.request_json,prompt:requireText(removeRetentionAnalysis(await ai.text(
            '把以下内容整理为视频提示词，保留人物、对白和素材顺序，只输出提示词：\n' + video.prompt,
          )), '视频提示词')})
          : video.request_json
        const body = await cloudH3.prepare(providerKey, plan, key)
        if (providerKey === 'compshare' && await cloudH3.balance(key) <= 0) throw failure('优云智算可用积分不足', 422)
        if (providerKey === 'vgenv') await cloudH3.quoteVgenv(key, body)
        if (!update({status:'SUBMITTING',phase:'submit',provider_prompt:plan.prompt})) return
        submissionStarted = true
        taskId = await cloudH3.submit(providerKey, key, plan, body, video.id)
        if (!update({provider_task_id:taskId,status:'QUEUED',phase:'waiting'})) return
      }
      const result = await cloudH3.waitForVideo(providerKey, readKey, taskId, (status, message) => {
        update({ ...(status ? {status,phase:status==='QUEUED'?'waiting':'render'} : {}), error_message:message })
      }, cloudPollMs, isActive)
      if (!result || !isActive()) return
      if (result.cancelled) {
        update({ status:'CANCELLED',phase:'cancelled',error_message:'' })
        return
      }
      const bytes = providerKey === 'vgenv' && !video.generate_audio
        ? await require('./film.cjs').muteVideo({ bytes: result.bytes, directory, ffmpeg })
        : result.bytes
      const media = await saveMedia(bytes,'.mp4','video/mp4')
      const lastFrameUrl = video.segment_id && await saveVideoTail(media.url)
      const completed = completeGeneratedVideo(video.id, {phase:'done',output_url:media.url,error_message:'',
        ...(result.resolution ? {actual_resolution:result.resolution} : {}),
        ...(Number(result.duration)>0 ? {actual_duration_seconds:Number(result.duration)} : {}),
        ...(result.usage ? {usage_json:result.usage} : {}),
        ...(lastFrameUrl ? {last_frame_url:lastFrameUrl} : {}),
      })
      if (completed) exportComicWhenReady(video.episode_id)
    } catch (error) {
      if (submissionStarted && !taskId && !error.rejected) {
        const reason = error.name === 'TimeoutError' ? '连接服务商超时'
          : error.message === 'fetch failed' ? '连接服务商失败' : error.message
        update({status:'FAILED',error_message:`提交结果待核对（${reason}），请查看云平台任务记录`})
      } else {
        update({status:'FAILED',error_message:error.message})
      }
    }
  }
  function cloudVideoInput(segment, data, prompt, model) {
    const providerKey = model.provider_key
    const shot = segment && domain.segment(segment,data.sourcePrompt || prompt)
    const assets = (data.referenceAssetIds || []).map(id => domain.require(id,'media'))
    const first = data.firstFrameUrl || data.firstFrameInput?.url
    const last = data.lastFrameUrl || data.lastFrameInput?.url
    const selectedImages = shotImageReferences(segment, data.shotImageReferenceIds)
    if (first && data.shotImageReferenceIds !== undefined && selectedImages.length) {
      throw failure('切换到参考素材生成后才能引用多张分镜图', 422)
    }
    const shotImages = first ? [] : selectedImages
    const images = new Map()
    const characterImages = new Map()
    function addImage(url,purpose,metadata={}) {
      if (url && !images.has(url)) images.set(url,{url,media_type:'image',purpose,...metadata})
    }
    const videos = []
    const audio = [...(data.referenceAudioUrls || [])]
    for (const asset of assets) {
      if (asset.mime_type?.startsWith('image/')) addImage(asset.url,'reference_image',{media_asset_id:asset.id})
      else if (asset.mime_type?.startsWith('video/')) videos.push(asset.url)
      else if (asset.mime_type?.startsWith('audio/')) audio.push(asset.url)
      else throw failure('请选择图片、视频或音频参考素材',422)
    }
    videos.push(...(data.referenceQuickVideoIds || []).map(id => domain.require(id,'video').output_url))
    if (shot && !first) {
      if (data.useCharacterReferences) for (const character of shot.characters.filter(item=>item.role_type!=='EXTRA')) {
        const image = videoIdentityUrl(character,data)
        if (!image) throw failure('缺少角色图：' + character.extracted_name,422)
        addImage(image,'character',identityMetadata(character))
        characterImages.set(character.id, image)
      }
      if (data.useSceneReference && shot.scene?.reference_url !== shot.frame_url) addImage(shot.scene?.reference_url,'scene',{name:shot.scene?.name})
      if (data.destinationReferenceId) {
        const media = shotReferenceImage(data.destinationReferenceId)
        addImage(media.url,'destination_scene',{media_asset_id:media.id,name:'落幅地点参考'})
      }
      if (data.customReferenceAssetId) {
        const asset=shotReferenceImage(data.customReferenceAssetId)
        addImage(asset.url,'custom_reference',{media_asset_id:asset.id})
      }
      if (data.useCurrentFrame) addImage(shot.frame_url,'current_frame')
      for (const id of data.previousFrameAssetIds || []) {
        const asset=shotReferenceImage(id)
        addImage(asset.url,'continuity_frame',{media_asset_id:asset.id,source_video_id:asset.source_video_id || data.continuityVideoId,source_time_seconds:asset.source_time_seconds,
          ...(id === data.continuityReferenceId ? { role:'continuity' } : {})})
      }
      if (data.videoReferenceAssetId) videos.push(domain.require(data.videoReferenceAssetId,'media').url)
      if (data.usePreviousTail && !data.previousFrameAssetIds?.length) {
        const previous = store.list('segment',segment.episode_id).find(item=>item.segment_index===segment.segment_index-1)
        const tail = store.get(previous?.current_video_id)?.last_frame_url
        if (!tail) throw failure('请先选择上一镜的参考画面',422)
        addImage(tail,'continuity_frame',{source_video_id:previous.current_video_id})
      }
      for (const image of shotImages) {
        addImage(image.url, 'shot_image', { media_asset_id:image.media_id, name:shotImageMentionNameFor(image.number) })
        images.get(image.url).shot_image_number = image.number
      }
    }
    const frame = segment?.frame_url
    const urls = [...images.keys()]
    const frameIndex = data.useCurrentFrame && frame ? urls.indexOf(frame) : -1
    if (['compshare', 'vgenv'].includes(providerKey) && characterImages.size) {
      const mentions = []
      for (const [name, character] of characterNameIndex(store.list('cast',segment.project_id))) {
        const image = characterImages.get(character.id)
        if (image) mentions.push({
          id: character.id, name, kind: '角',
          label: `${character.extracted_name}（<Picture ${urls.indexOf(image) + 1}>）`,
        })
      }
      const confirmedPreview = data.useOriginalPrompt && data.referenceSignature
      prompt = promptMentionParts(prompt, mentions, { markPlain: !confirmedPreview })
        .map(part => part.reference?.label || part.text).join('')
    }
    const formattedPrompt = first && segment
      ? formatShotFrameMentions(prompt, [{ number:1, url:frame }, ...(segment.shot_images || [])], first, last)
      : formatShotImageMention(prompt, frameIndex >= 0 ? `<Picture ${frameIndex + 1}>` : '', shotImageLabels(shotImages, urls))
    const plan = videoPlan(providerKey,{
      prompt:requireText(removeRetentionAnalysis(appendProjectStyle(formattedPrompt, segment?.project_id, data.styleVersionId,
        data.useOriginalPrompt && Boolean(data.referenceSignature))),'视频提示词'),
      resolution:String(data.resolution || '480p').toLowerCase(),
      duration:Number(data.durationSeconds || segment?.duration_seconds || 5),
      ratio:data.aspectRatio || (segment ? domain.project(segment.project_id).aspect_ratio : '9:16'),
      images:urls,videos:[...new Set(videos)],audio:[...new Set(audio)],
      first,last,seed:data.seed,generateAudio:data.generateAudio,
      tier:providerKey === 'vgenv' ? (data.vgenvTier ?? preferredVgenvTier()) : undefined,
    })
    const reference_assets_json = [
      ...(first ? [{url:first,media_type:'image',purpose:'frame_input',mode:'STRICT_FIRST_FRAME',frame_role:'first',source_key:data.firstFrameInput?.sourceKey}] : []),
      ...(last ? [{url:last,media_type:'image',purpose:'frame_input',mode:'STRICT_FIRST_FRAME',frame_role:'last',source_key:data.lastFrameInput?.sourceKey}] : []),
      ...images.values(),
      ...plan.videos.map(url=>{
        const ref=store.get(data.videoReferenceAssetId)
        return {url,media_type:'video',purpose:'motion_reference',...(ref?.url===url
          ? {media_asset_id:ref.id,duration_seconds:ref.duration_seconds,source_video_id:ref.source_video_id,
            source_asset_id:ref.source_asset_id,label:ref.label}
          : {})}
      }),
      ...plan.audio.map(url=>({url,media_type:'audio',purpose:'reference_audio'})),
    ]
    const roles = {
      character:['identity','角色参考图','角色身份与本场造型'], scene:['location','场景图','空间与场景'],
      destination_scene:['destination','落幅地点参考','运动终点的环境、空间和光线'],
      current_frame:['composition','当前分镜图','构图与站位'], continuity_frame:['location','分镜参考画面','环境与光线'],
      shot_image:['composition','分镜图','构图与站位'],
      reference_image:['reference','参考图','按分镜说明使用'], custom_reference:['reference','自定义参考图','按分镜说明使用'],
      motion_reference:['motion','参考视频','动作与节奏'],
      reference_audio:['audio','参考音频','声音与节奏'], frame_input:['frame','','帧画面'],
    }
    const counts = {image:0,video:0,audio:0}
    const referenceTypes = {image:'Picture',video:'Video',audio:'Audio'}
    const references = reference_assets_json.map(item=>{
      const [role,name,purpose] = roles[item.purpose]
      const label = role === 'frame' ? (item.frame_role === 'first' ? '首帧' : '尾帧')
        : `<${referenceTypes[item.media_type]} ${++counts[item.media_type]}>`
      return { label, kind:item.media_type, url:item.url, role:item.role || role, name:item.name || item.label || name || label, purpose,
        ...(item.shot_image_number ? { shot_image_number:item.shot_image_number } : {}) }
    })
    const signature = createHash('sha256').update(JSON.stringify([providerKey,plan.duration,plan.ratio,plan.resolution,references])).digest('hex')
    return { plan, referenceAssets:reference_assets_json, references, signature, shotImages }
  }
  function generateCloudVideo(segment, data, quick, prompt, model, provenance) {
    const providerKey = model.provider_key
    const autoOptimizePrompt = Boolean(quick && providerKey !== 'vgenv' && data.autoOptimizePrompt)
    if (providerKey === 'vgenv' && data.generateAudio === false && !ffmpeg) throw failure('本机媒体引擎不可用，无法移除视频声音', 422)
    const parent = segment?.id || 'quick'
    if (store.list('video',parent).some(videoPending)) throw failure('已有进行中的视频任务',409)
    if (autoOptimizePrompt && (!settings().baseUrl || !settings().textModel)) {
      throw failure('开启自动优化需要先配置文本模型，或关闭自动优化',422)
    }
    const {plan,referenceAssets,signature,shotImages} = cloudVideoInput(segment,data,prompt,model)
    if (providerKey === 'vgenv' && data.expectedModelTier != null && data.expectedModelTier !== plan.tier) {
      throw failure('vgenv 档位已更改，请重新打开生成确认', 409)
    }
    if (data.referenceSignature && data.referenceSignature !== signature) throw failure('视频参考素材已变更，请重新确认提示词',409)
    const video = store.put('video',{
      segment_id:segment?.id || null, episode_id:segment?.episode_id || null, project_id:segment?.project_id || null,
      version_no:quick ? 1 : nextVideoVersion(parent), status:'PENDING',phase:'prepare',output_url:'',
      cloud_h3_provider:providerKey,billing_mode:'BYOK',prompt:plan.prompt,model_name:model.model_name,
      duration_seconds:plan.duration,aspect_ratio:plan.ratio,resolution:plan.resolution,generate_audio:plan.generateAudio!==false,
      request_json:shotImages.length ? { ...plan, shotImageReferenceIds:shotImages.map(image => image.media_id) } : plan,
      reference_assets_json:referenceAssets,auto_optimize_prompt:autoOptimizePrompt,...provenance,
    },parent)
    void runCloudVideo(video)
    return video
  }
  function updateEntity(kind,id,data,parent=null){const current=domain.require(id,kind);return store.put(kind,{...current,...snake(data)},parent)}
  function checkedContinuityTake(segment, continuity) {
    const ordered = store.list('segment',segment.episode_id).sort((a,b) => a.segment_index - b.segment_index)
    const index = ordered.findIndex(s => s.id === segment.id)
    const preceding = continuity.adjacent ? ordered[index - 1] : ordered.slice(0,index).find(s => s.id === continuity.segmentId)
    const video = store.get(preceding?.current_video_id)
    if (preceding?.id !== continuity.segmentId || video?.id !== continuity.videoId || !video?.output_url || !['SUCCEEDED','STALE'].includes(video.status)) {
      throw failure('前镜的选用版本或顺序已更改，请按当前版本重新接戏',409)
    }
    return video
  }
  function shotForTake(id,choices,source) {
    const segment=domain.require(id,'segment')
    return choices?.length ? withShotLooks(segment,choices,domain.segment(segment,source).characters) : segment
  }
  async function generateAgentVideo(segmentId, data, quick, continuity, actionId, production) {
    if (!segmentId) return generateVideo(null, data, quick, true)
    const nativeH3 = data.modelName === h3ModelName || Boolean(cloudProviderForModel(data.modelName))
    const existing = actionId && store.list('video',segmentId).find(v => v.agent_action_id === actionId && (production || videoPending(v) || v.status === 'SUCCEEDED'))
    if (existing) return existing
    const segment = shotForTake(segmentId,data.lookChoices,data.sourcePrompt)
    if (continuity) {
      const video = checkedContinuityTake(segment, continuity)
      if (continuity.mode === 'first') {
        if (!video.last_frame_url || video.last_frame_url !== continuity.url) throw failure('前镜末帧已变更',409)
        Object.assign(data, { firstFrameUrl:video.last_frame_url, firstFrameInput:{ url:video.last_frame_url, sourceKey:'previous' }, shotImageReferenceIds:[],
          useCharacterReferences:false, useCurrentFrame:false, useSceneReference:false })
      } else if (continuity.mode === 'reference' && !data.firstFrameUrl) {
        let media = store.list('media').find(m => continuity.url ? m.url === continuity.url :
          m.source_video_id === video.id && m.source_time_seconds === continuity.seconds && m.mime_type === 'image/jpeg' && fs.existsSync(path.join(directory,'media',path.basename(m.url))))
        if (!media && Number.isFinite(continuity.seconds)) {
          const bytes = await require('./film.cjs').shotStill({ filename:h3Asset(video.output_url,'video').file, seconds:continuity.seconds, ffmpeg })
          media = await saveMedia(bytes,'.jpg','image/jpeg',{source_video_id:video.id, source_time_seconds:continuity.seconds,
            source_segment_id:video.segment_id, source_segment_index:store.get(video.segment_id).segment_index})
        }
        if (!media) throw failure('前镜参考画面已移除',409)
        if (nativeH3) Object.assign(data, { previousFrameAssetIds:[...(data.previousFrameAssetIds || []),media.id], continuityReferenceId:media.id, continuityVideoId:video.id })
        else data.referenceImageUrls = [...(data.referenceImageUrls || []),media.url]
      }
    }
    if (nativeH3 && data.directed) {
      if (data.useCharacterReferences && !data.firstFrameUrl) {
        const cards = await filmPortraits(domain.segment(segment,data.sourcePrompt || data.prompt).characters.filter(c=>!c.video_identity_url))
        data.identityReferenceIds = Object.fromEntries(cards.filter(c=>c.cardId).map(c=>[c.id,c.cardId]))
      }
      const compiled = await prepareVideoPrompt(segment, data, true, false)
      data = { ...data, sourcePrompt:data.prompt, prompt:compiled.prompt, referenceSignature:compiled.signature, useOriginalPrompt:true }
    }
    if (continuity) checkedContinuityTake(segment,continuity)
    production?.beforeSubmit()
    return generateVideo(segmentId, data, false, {agent_action_id:actionId, source_prompt:domain.cleanShotPrompt(data.sourcePrompt),
      ...(data.candidateOnly && !production ? {candidate_only:true,comparison_video_id:segment.current_video_id || null} : {}),
      ...(production ? {production_job_id:production.jobId} : {}),
      ...(continuity ? { continuity_source:continuity } : {})})
  }
  async function generateVideo(segmentId,data,quick=false,agentRequest=false) {
    const segment=quick?null:shotForTake(segmentId,agentRequest && data.lookChoices,data.sourcePrompt)
    const episode = segment?.comic_source_asset_id && store.get(segment.episode_id)
    if (episode?.comic_enrich && !episode.comic_analysis_complete) throw failure('请先完成漫画解析', 409)
    if (segment) data = { ...data, prompt:domain.cleanShotPrompt(data.prompt || segment.video_prompt), sourcePrompt:domain.cleanShotPrompt(data.sourcePrompt) }
    const prompt=requireText(data.prompt,'视频提示词')
    const config = localConfig(settings())
    const selectedModel = data.modelName || (config.videoBackend === 'vgenv' ? vgenvModelName : '')
    const provider = cloudProviderForModel(selectedModel)
    const provenance = typeof agentRequest === 'object' ? agentRequest : undefined
    if (provider) {
      if (!(await vault.load())[provider.key]) throw failure('请在「AI 接口」保存 '+provider.model.display_name+' 密钥',422)
      if (provenance?.continuity_source) checkedContinuityTake(segment,provenance.continuity_source)
      return generateCloudVideo(segment,data,quick,prompt,provider.model,provenance)
    }
    if (data.modelName === h3ModelName) return generateLocalVideo(segment, data, quick, prompt, localVideoConfig(config), undefined, agentRequest)
    if (data.modelName && data.modelName !== config.videoModel) throw failure('请选择已配置的视频模型',422)
    if (shotImageReferences(segment, data.shotImageReferenceIds).length) throw failure('请选择支持多张分镜图参考的 MiniMax H3 模型', 422)
    if(!settings().videoBaseUrl||!settings().videoModel)throw failure('请先在 AI 接口配置视频模型',409)
    if(data.videoReferenceAssetId||data.referenceQuickVideoIds?.length||Number(data.referenceVideoCount))throw failure('当前方舟接入支持文字与图片参考，视频参考请先移除',422)
    if(data.usePreviousTail||data.previousFrameAssetIds?.length)throw failure('自动衔接尾帧尚未接入本地引擎，请先关闭衔接尾帧；可手动导入参考图片',422)
    if(quick&&data.autoOptimizePrompt&&(!settings().baseUrl||!settings().textModel))throw failure('开启自动优化需要先配置文本模型，或关闭自动优化',422)
    const references=[...(data.referenceImageUrls||[]),...(data.referenceAssetIds||[]).map(id=>store.get(id)?.url).filter(Boolean)]
    if(segment){
      const hydrated=domain.segment(segment)
      if (data.useCharacterReferences) for (const cast of hydrated.characters) {
        const assetId = cast.ark_asset_id || cast.ark_asset_ids?.[0]
        if (/seedance/i.test(settings().videoModel) && !assetId) throw failure('此 Seedance 角色尚未绑定方舟素材编号',422)
        const url = assetId ? 'asset://' + assetId : characterReferenceUrl(cast)
        if (url) references.push({url,role:'reference_image'})
      }
      if(data.useSceneReference&&hydrated.scene?.reference_url)references.push({url:hydrated.scene.reference_url,role:'reference_image'})
      if(data.destinationReferenceId)references.push({url:shotReferenceImage(data.destinationReferenceId).url,role:'reference_image'})
      if(data.useCurrentFrame&&segment.frame_url)references.push({url:segment.frame_url,role:'first_frame'})
      if(data.customReferenceAssetId){const media=domain.require(data.customReferenceAssetId,'media');references.push({url:media.url,role:'reference_image'})}
    }
    if(references.length>9)throw failure('最多使用 9 张参考图片',422)
    const frameIndex = data.useCurrentFrame && segment?.frame_url
      ? references.findIndex(reference => (reference.url || reference) === segment.frame_url) : -1
    const providerPrompt = appendProjectStyle(formatShotImageMention(prompt, frameIndex >= 0 ? `图片 ${frameIndex + 1}` : ''), segment?.project_id, data.styleVersionId)
    data={...data,durationSeconds:Number(data.durationSeconds)||segment?.duration_seconds||5,referenceImageUrls:references,aspectRatio:data.aspectRatio||(segment?domain.project(segment.project_id).aspect_ratio:'16:9')}
    const productionRules = rulesFor('video', prompt, segment)
    const video=store.put('video',{segment_id:segmentId||null,episode_id:segment?.episode_id||null,project_id:segment?.project_id||null,status:'QUEUED',version_no:quick?1:nextVideoVersion(segmentId),prompt,model_name:settings().videoModel,duration_seconds:Number(data.durationSeconds)||segment?.duration_seconds||5,aspect_ratio:data.aspectRatio||'16:9',resolution:data.resolution||'720p',output_url:'',request_json:data,billing_mode:'BYOK',...provenance},quick?'quick':segmentId)
    const task=job(segment?.episode_id,'VIDEO_GENERATE',async()=>{
      try {
        const optimized=quick&&data.autoOptimizePrompt?removeRetentionAnalysis(await ai.text('把以下内容整理为视频提示词，保留人物与对白，只输出提示词：\n'+providerPrompt)):providerPrompt
        const actualPrompt=appendProductionRules(optimized,productionRules)
        store.put('video',{...store.get(video.id),provider_prompt:actualPrompt},quick?'quick':segmentId)
        const media=await ai.video(actualPrompt,data,providerId=>store.put('video',{...store.get(video.id),provider_task_id:providerId,status:'RUNNING'},quick?'quick':segmentId))
        return completeGeneratedVideo(video.id, {output_url:media.url,phase:'done'})
      }catch(error){store.put('video',{...store.get(video.id),status:'FAILED',error_message:error.message},quick?'quick':segmentId);throw error}
    })
    store.put('video',{...video,job_id:task.id},quick?'quick':segmentId)
    return video
  }
  const stage = require('./stage/service.cjs').stageService({
    directory, store, domain, ffmpeg, saveMedia, nextVideoVersion,
    host: () => settings().upscaleHost || defaultUpscaleHost, notify: notifyAgentJob,
  })
  async function route(method,url,data,{deferFrameBinding=false,searchPublic=true,importMedia}={}) {
    const p=url.pathname,parts=p.split('/').filter(Boolean)
    if (parts[2] === 'episodes' && parts[4] === 'stage3d' || parts[2] === 'projects' && parts[4] === 'assets-3d') {
      return stage.route(method, parts, data)
    }
    if (parts[2] === 'creative-agent') {
      const [, , , chatId, action, actionId] = parts
      if (chatId === 'submissions' && !action && method === 'POST') return agent.submit(data)
      if (!chatId) {
        if (method === 'GET') return agent.list()
        if (method === 'POST') return agent.create(data)
      }
      if (chatId && !action && method === 'GET') return agent.get(chatId)
      if (chatId && action === 'messages' && method === 'POST') {
        const result = await agent.turn(chatId, data)
        const reply = [...(result?.messages || [])].reverse().find(message => message.role === 'assistant')
        if (reply && !reply.actions?.some(item => item.status === 'RUNNING')) {
          notifyAgentCompleted({ chatId, title: result.title, summary: reply.text?.slice(0, 120) })
        }
        return result
      }
      if (chatId && action === 'compact' && method === 'POST') return agent.compact(chatId)
      if (chatId && action === 'actions' && actionId && method === 'POST') return agent.decide(chatId, actionId, data.decision, data.retryToken, data.referenceKey, data.portraitIds)
      throw failure('对话操作不存在', 404)
    }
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
      if(method==='GET'){
        const keys=await vault.load()
        const maskKey = value => {
          const text = String(value || '').trim()
          if (!text) return ''
          return text.length <= 8 ? `${text.slice(0, 2)}****${text.slice(-2)}` : `${text.slice(0, 4)}****${text.slice(-4)}`
        }
        return {
          ...localConfig(settings()),
          vgenvTier:preferredVgenvTier(),
          vgenvTiers,
          upscaleHost:settings().upscaleHost||defaultUpscaleHost,
          upscaleModel:settings().upscaleModel || defaultUpscaleModel,
          upscaleModels,
          speechHost:settings().speechHost||defaultUpscaleHost,
          imageBackend:settings().imageBackend||'openai',
          imageBaseUrl:settings().imageBaseUrl||'',
          imageHost:settings().imageHost||comfyImage.DEFAULT_IMAGE_HOST,
          imagePort:Number(settings().imagePort||comfyImage.DEFAULT_IMAGE_PORT),
          comfyImageModel:settings().comfyImageModel||comfyImage.DEFAULT_COMFY_MODEL,
          minimaxBaseUrl:settings().minimaxBaseUrl||DEFAULT_MINIMAX_BASE_URL,
          useMinimaxIr:typeof settings().useMinimaxIr==='boolean'?settings().useMinimaxIr:Boolean(keys.minimaxApiKey),
          hasApiKey:Boolean(keys.apiKey),
          hasImageApiKey:Boolean(keys.imageApiKey),
          hasVideoApiKey:Boolean(keys.videoApiKey),
          hasCompshareApiKey:Boolean(keys.compshareApiKey),
          hasAutodlApiKey:Boolean(keys.autodlApiKey),
          hasVgenvApiKey:Boolean(keys.vgenvApiKey),
          hasMinimaxApiKey:Boolean(keys.minimaxApiKey),
          maskedKeys:{
            text:maskKey(keys.apiKey),
            image:maskKey(keys.imageApiKey),
            video:maskKey(keys.videoApiKey),
            compshare:maskKey(keys.compshareApiKey),
            autodl:maskKey(keys.autodlApiKey),
            vgenv:maskKey(keys.vgenvApiKey),
            minimax:maskKey(keys.minimaxApiKey),
          },
        }
      }
      if(method==='PUT'){
        const allowed=['baseUrl','textModel','imageBackend','imageBaseUrl','imageModel','comicVisionModel','comicEditModel','imageHost','imagePort','comfyImageModel','videoBaseUrl','videoModel','videoBackend','h3RenderHost','h3RenderPort','h3EncodeHost','h3EncodePort','h3RestartScript','upscaleHost','speechHost','minimaxBaseUrl']
        for(const field of ['baseUrl','imageBaseUrl','videoBaseUrl'])if(data[field]){try{require('./ai.cjs').endpoint(data[field],'')}catch(error){throw failure(error.message,422)}}
        if(data.minimaxBaseUrl){try{normalizeMinimaxBaseUrl(data.minimaxBaseUrl)}catch(error){throw failure(error.message,422)}}
        const next = localConfig({ ...settings(), ...Object.fromEntries(allowed.filter(key => key in data).map(key => [key, String(data[key] ?? '').trim()])) })
        if ('upscaleModel' in data) {
          if (!upscaleModels.includes(data.upscaleModel)) throw failure('请选择有效的超分模型', 422)
          next.upscaleModel = data.upscaleModel
        }
        if ('vgenvTier' in data) {
          if (!vgenvTiers.some(option => option.value === data.vgenvTier)) throw failure('请选择有效的 vgenv 视频档位', 422)
          next.vgenvTier = data.vgenvTier
        }
        if ('useMinimaxIr' in data) next.useMinimaxIr = Boolean(data.useMinimaxIr)
        next.imageBackend = next.imageBackend === 'comfyui' ? 'comfyui' : 'openai'
        if (next.imageHost && !validUpscaleHost(next.imageHost)) throw failure('请输入有效的图像 SSH 主机名', 422)
        if (next.imagePort != null && next.imagePort !== '') {
          const portNum = Number(next.imagePort)
          if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) throw failure('请输入有效的图像 ComfyUI 端口', 422)
          next.imagePort = portNum
        }
        const sameTextModel = next.baseUrl === settings().baseUrl && next.textModel === settings().textModel
        next.textReasoningEffort = validateTextReasoningEffort(data.textReasoningEffort ?? (sameTextModel ? next.textReasoningEffort : '') ?? '')
        try { validateConfig(next) } catch (error) { throw failure(error.message, 422) }
        if (next.upscaleHost && !validUpscaleHost(next.upscaleHost)) throw failure('请输入有效的超分 SSH 主机名',422)
        if (next.speechHost && !validUpscaleHost(next.speechHost)) throw failure('请输入有效的字幕识别 SSH 主机名',422)
        next.h3LocalBackend = isLocal(next) ? next.videoBackend : localVideoConfig().videoBackend
        const keys=await vault.load()
        for(const field of Object.values(providerKeys))if(typeof data[field]==='string' && data[field].trim())keys[field]=data[field].trim()
        const clearTextKey = keys.apiKey && !data.apiKey && !sameProvider(next.baseUrl,settings().baseUrl)
        if(clearTextKey)delete keys.apiKey
        if(Object.values(providerKeys).some(field=>typeof data[field]==='string' && data[field].trim())||clearTextKey)await vault.save(keys)
        store.put('settings',{id:'desktop-settings',...next})
        return {saved:true}
      }
    }
    if(p==='/api/local/settings/key'&&method==='POST'){
      if(!Object.hasOwn(providerKeys,data.kind))throw failure('无效的密钥类型',422)
      const keys=await vault.load()
      const key=keys[providerKeys[data.kind]]
      if(!key)throw failure('还没有保存 API Key',404)
      return {key}
    }
    if(p==='/api/local/h3-machines'&&method==='GET')return {items:await h3.machineStatus(localConfig(settings()))}
    if (p === '/api/local/h3-machines/start' && method === 'POST') {
      const config = localConfig(settings())
      if (!isLocal(config)) throw failure('请先选择本地 ComfyUI 模式', 422)
      try { await h3.startRender(config) } catch (error) { throw failure(error.message, 503) }
      return { started: true }
    }
    if (p === '/api/local/windows-update' && method === 'GET' && checkUpdate) {
      try { return await checkUpdate() }
      catch { throw failure('暂时无法检查更新，请稍后重试', 502) }
    }
    if(p==='/api/local/info')return {directory,canCheckUpdate:Boolean(checkUpdate),version:require('../package.json').version,projects:store.list('project').length,media:store.list('media').length}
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
      const kinds=new Set(['stage','stage-prefab','stage-asset','stage-version','retired-segment','segment-archived','project','episode','segment','cast','video','job','workbench','revision','character','character-version','scene','scene-version','style','style-version','media','film-asset','profile','settings','template','cover','production-rules','creative-agent-chat'])
      for(const row of backup.documents)if(!kinds.has(row.kind)||typeof row.body?.id!=='string'||row.body.id.length>100||row.body.apiKey||row.body.videoApiKey)throw failure('备份数据无效，未导入',422)
      for (const row of backup.documents) {
        if (row.kind === 'creative-agent-chat' && (!Array.isArray(row.body.messages)
          || row.body.messages.some(message => !message || typeof message.text !== 'string'
            || message.actions && (!Array.isArray(message.actions) || message.actions.some(action => !action?.id))))) {
          throw failure('备份中的创作对话无效', 422)
        }
        if (row.kind !== 'production-rules' && row.body.id !== libraryId) continue
        if (row.kind !== 'production-rules' || row.body.id !== libraryId || !Number.isSafeInteger(row.body.revision) || row.body.revision < 1) {
          throw failure('备份中的制作规则库无效', 422)
        }
        row.body.rules = normalizeProductionRules(row.body.rules)
      }
      for(const item of backup.media){if(!archives.mediaName(item.name)||typeof item.content!=='string')throw failure('备份素材无效，未导入',422)}
      for(const item of backup.media)await fsp.writeFile(path.join(directory,'media',item.name),Buffer.from(item.content,'base64'),{mode:0o600})
      const undo=await importMedia?.()
      try { store.transaction(()=>{for(const row of backup.documents)store.put(row.kind,row.body,row.parent||null)}) }
      catch(error){await undo?.();throw error}
      frameLibrary.backfill()
      backfillScenes(store, domain)
      return {restored:true,documents:backup.documents.length}
    }
    if(p==='/api/local/models'&&method==='POST')return {models:await ai.models(await textConnection(data))}
    if(p==='/api/local/test'&&method==='POST'){
      const connection = await textConnection(data)
      await ai.testText(connection).catch(error => { throw failure(error.message, 502) })
      return {ok:true}
    }
    if (p === '/api/local/vgenv/test' && method === 'POST') {
      const key = typeof data.vgenvApiKey === 'string' && data.vgenvApiKey.trim() || await cloudKey(providerFor('vgenv'))
      await cloudH3.testVgenv(key).catch(error => { throw failure(error.message, 502) })
      return { ok: true }
    }
    if(p==='/api/story/compshare-h3/provider')return {configured:false,enabled:false}
    if(p==='/api/story/ai-credentials')return {configured:Boolean(settings().videoModel),enabled:true,credential_mode:'BYOK',validation_status:settings().videoModel?'CONFIGURED':'UNCONFIGURED'}
    if(p==='/api/story/wallet')return getProfile().wallet
    if(p==='/api/story/wallet/transactions')return []
    if(p==='/api/story/wallet/video-estimate'){
      const provider=cloudProviderForModel(data.modelName)
      if (provider) {
        return {
          sufficient:Boolean((await vault.load())[provider.key]), billing_mode:'BYOK', provider_name:provider.model.display_name,
          ...(provider.model.provider_key === 'vgenv' ? { model_tier:preferredVgenvTier() } : {}),
        }
      }
      return {sufficient:true,billing_mode:data.modelName===h3ModelName?'LOCAL_H3':'BYOK',estimated_cost_cny:null,reserve_amount:null}
    }
    if(p==='/api/story/video-options')return videoModels(await vault.load())
    if(p==='/api/story/comic-options'&&method==='GET')return comicOptions()
    if(p==='/api/story/image-options'){
      const s=settings()
      const active=s.imageBackend==='comfyui'?(s.comfyImageModel||comfyImage.DEFAULT_COMFY_MODEL):(s.imageModel||'')
      return {models:active?[{model_name:active,display_name:active}]:[],default_model:active}
    }
    if(p==='/api/story/style-presets')return presets
    if(p==='/api/story/bootstrap')return {activeEpisode:store.list('episode')[0]?domain.episode(store.list('episode')[0].id):null}
    if(p==='/api/story/comic-projects'&&method==='POST')return createComicProject(data)
    if(p==='/api/story/projects'){
      if (method === 'POST') {
        const { importedScript, ...project } = data
        if (importedScript === undefined) return domain.createProject(project)
        const script = requireText(importedScript,'剧本')
        let { title } = project
        if (settings().textModel && settings().baseUrl) {
          try {
            const prompt = ['为导入的短剧剧本确定片名，只输出 JSON 对象，包含 title。', projectTitleGuidance, JSON.stringify({script})].join('\n')
            title = parseProjectTitle(JSON.parse(await ai.text(prompt,true))?.title)
          } catch {
            // An imported script can still be opened using the filename as its project title.
          }
        }
        return domain.createProject({...project,title}, created => {
          domain.saveScript(created.id,{content:script})
          return domain.episode(created.id)
        })
      }
      const view = url.searchParams.get('navigation_only') === 'true' ? 'navigation' : url.searchParams.get('view')
      return domain.projects(url.searchParams.get('keyword'), view)
    }
    if(parts[2]==='projects'){
      const id=parts[3],project=domain.require(id,'project'),suffix=parts[4]
      if (suffix === 'segments' && parts[6] === 'videos' && parts[8] === 'cancel' && parts.length === 9 && method === 'POST') {
        const segment = domain.require(parts[5], 'segment')
        const video = domain.require(parts[7], 'video')
        if (segment.project_id !== id || video.segment_id !== segment.id) throw failure('找不到此镜头的视频任务', 404)
        return cancelVgenvVideo(video)
      }
      if(!suffix){if(method==='GET')return domain.project(id);if(method==='PATCH')return updateEntity('project',id,data);if(method==='DELETE'){store.transaction(()=>{const episodes=store.list('episode',id).map(item=>item.id),segments=episodes.flatMap(episodeId=>store.list('segment',episodeId).map(item=>item.id)),parents=[id,...episodes,...segments];store.db.prepare(`DELETE FROM documents WHERE parent IN (${parents.map(()=>'?').join(',')}) OR json_extract(body,'$.project_id') = ?`).run(...parents,id);store.delete(id)});return {deleted:true}}}
      if(suffix==='episodes'&&method==='POST')return domain.createEpisode(id,data.title)
      if(suffix==='style'&&method==='PUT'){if(data.styleVersionId)domain.require(data.styleVersionId,'style-version');return store.put('project',{...project,active_style_version_id:data.styleVersionId||null})}
      if(suffix==='cast'){
        const castId=parts[5]
        if(!castId){
          if(method==='GET')return domain.projectCast(id)
          const name=data.name||data.extractedName||data.castName||'新角色'
          const existing=store.list('cast',id).find(item=>item.extracted_name===name)
          const media=selectedCastImage(data)
          return store.transaction(()=>{
            const cast=store.put('cast',{...existing,...snake(data),project_id:id,extracted_name:name,role_type:data.roleType||existing?.role_type||'MAJOR'},id)
            return media ? saveCastImage(cast,media,projectVisualStyle(id)).cast : cast
          })
        }
        const cast=domain.require(castId,'cast')
        if(cast.project_id!==id)throw failure('角色不属于此项目',422)
        if(method==='DELETE'){store.delete(castId);return {deleted:true}}
        if(parts[6]==='name')return store.put('cast',{...cast,extracted_name:requireText(data.name,'角色名称',120),description:data.description||cast.description},id)
        const media=selectedCastImage(data)
        if(media)return store.transaction(()=>saveCastImage({...cast,...snake(data)},media,projectVisualStyle(id)).cast)
        return store.put('cast',{...cast,...snake(data)},id)
      }
    }
    if(p==='/api/story/characters'||p==='/api/story/scene-library'||p==='/api/story/style-library'){
      const kind=parts[2]==='characters'?'character':parts[2]==='scene-library'?'scene':'style'
      if(method==='POST') {
        const media = kind==='scene' && data.referenceMediaId ? selectedCastImage({faceMediaId:data.referenceMediaId}) : null
        return domain.createLibrary(kind,media ? {...data,referenceUrl:media.url,imageStyle:media.image_style,sceneMethod:media.scene_method,sceneSource:media.scene_source} : data)
      }
      const items = domain.library(kind, url.searchParams.get('project_names_only') === 'true')
      return kind === 'style' ? items.map(style => ({
        ...style, family: styleFamilies.get(style.preset_key),
      })) : items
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
      if(parts[4]==='generate'&&method==='POST')return job(null,kind.toUpperCase()+'_IMAGE',async(_initial,update)=>{
        const asset = store.get(parent)
        const prompt = version.identity_prompt || version.prompt || version.description || asset.description || asset.name
        if (kind === 'character') {
          const style = data.projectId ? projectVisualStyle(data.projectId) : version.image_style
          const media = await generateCharacterSheet(prompt,style,await characterSourceImage(version),update)
          const latest = store.get(id)
          if (closing || latest?.updated_at !== version.updated_at) throw failure('角色版本已变化，请重试',409)
          return store.put('character-version',{...latest,face_url:media.url,full_body_url:media.full_body_url,image_style:style},parent)
        }
        if (kind === 'scene') {
          const result = await produceSceneImage({
            projectId:data.projectId,name:version.name||asset.name,description:version.description||asset.description,
            instruction:[prompt,data.sceneContext].filter(Boolean).join('\n').slice(0,7000),
            aspectRatio:version.aspect_ratio || asset.aspect_ratio || '16:9',timeOfDay:version.time_of_day,
            referenceVersionId:data.referenceVersionId || (version.status==='LOCKED' && version.reference_url ? version.id : null),
            referenceMediaId:data.referenceMediaId,reuse:data.reuseReference===true,
          },update)
          const latest = store.get(id)
          if (closing || latest?.updated_at!==version.updated_at) throw failure('场景版本已变化，请重试',409)
          const {reference_url,output_url,image_style,scene_method,scene_source,provider_prompt} = result
          return store.put('scene-version',{...latest,reference_url,output_url,image_style,scene_method,scene_source,provider_prompt},parent)
        }
        const media = await ai.image(prompt)
        return store.put(kind+'-version',{...version,reference_url:media.url},parent)
      })
      if(parts[4]==='ark-asset'&&method==='PUT')return store.put(kind+'-version',{...version,ark_asset_id:requireText(data.assetId||data.arkAssetId,'方舟素材编号',200)},parent)
      if(parts[4]==='ark-asset'&&method==='DELETE')return store.put(kind+'-version',{...version,ark_asset_id:null},parent)
    }
    if(p==='/api/story/media/uploads'&&method==='POST')return upload(data)
    if(p==='/api/story/media/video-info'&&method==='GET') {
      if (!ffmpeg) throw failure('本地视频引擎未安装',503)
      const {file} = h3Asset(url.searchParams.get('url'),'video')
      if (!await fsp.access(file).then(()=>true,()=>false)) throw failure('视频素材不存在',404)
      const info = await require('./film.cjs').probeMedia(ffmpeg,file,true)
      if (!info.width || !info.height) throw failure('无法读取视频参数',422)
      const { size } = await fsp.stat(file)
      return { ...info, size, format: path.extname(file).slice(1).toUpperCase() }
    }
    if(parts[2]==='media' && parts[4]==='wash-tag' && parts.length===5 && method==='PATCH') {
      const media = domain.require(parts[3], 'media')
      if (!media.frame_library || !media.mime_type?.startsWith('image/') || typeof data.isWashed !== 'boolean') {
        throw failure('请选择分镜图并指定洗图标记', 422)
      }
      return store.put('media', { ...media, is_washed: data.isWashed })
    }
    if(p==='/api/story/assets'){
      const category = url.searchParams.get('category')
      const projectFilter = url.searchParams.get('project_id') || ''
      if (category === 'image-library') {
        const characters = domain.library('character').flatMap(character => {
          const variants = character.versions.flatMap(version => {
            const url = version.face_url || version.contact_sheet_url
            return url ? [{ id: version.id, url, title: `第 ${version.version_no} 版` }] : []
          }).sort((a, b) => b.title.localeCompare(a.title, 'zh-CN', { numeric: true }))
          return variants.length ? [{ id: character.id, category: 'character', title: character.name, url: variants[0].url, variants }] : []
        })
        const frames = frameLibrary.listShotImages().map(item => ({
          ...item, category: item.category === 'frame' ? 'storyboard' : item.category,
        }))
        const items = [...characters, ...frames]
        return { items, total: items.length }
      }
      if (category === 'shot-video') {
        const items = store.list('video')
          .filter(item => item.status === 'SUCCEEDED' && item.output_url && !item.copied_from_video_id)
          .map(item => {
            const shot = item.segment_id ? store.get(item.segment_id) : null
            const episodeId = item.episode_id || shot?.episode_id || null
            const sourceEpisode = episodeId ? store.get(episodeId) : null
            const projectId = item.project_id || shot?.project_id || sourceEpisode?.project_id || null
            const sourceProject = projectId ? store.get(projectId) : null
            return {
              id: item.id,
              url: item.output_url,
              output_url: item.output_url,
              thumbnail_url: item.thumbnail_url || shot?.frame_url || '',
              created_at: item.created_at || '',
              duration_seconds: Number(item.duration_seconds || 0),
              version_no: Number(item.version_no || 1),
              model_name: item.model_name || '',
              prompt: item.prompt || shot?.video_prompt || '',
              project_id: projectId,
              project_title: sourceProject?.title || '',
              episode_id: episodeId,
              episode_no: sourceEpisode?.episode_no || null,
              segment_id: item.segment_id || null,
              segment_index: shot?.segment_index || null,
              scene_key: shot ? String(shot.scene_key || shot.location || '') : '',
              location: shot?.location || '',
              is_current: Boolean(shot && shot.current_video_id === item.id),
              label: shot ? `镜头 ${shot.segment_index}` : String(item.prompt || '快速生成').slice(0, 24),
            }
          })
          .filter(item => !projectFilter || item.project_id === projectFilter)
          .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
        return { items, total: items.length }
      }
      const items = category === 'shot-image' ? frameLibrary.listShotImages()
        : category === 'frame' ? frameLibrary.list() : store.list('media').filter(item => !item.shot_image_preview)
      return { items, total: items.length }
    }
    if(parts[2]==='episodes'){
      const id=parts[3],suffix=parts[4]
      if (!suffix) {
        const result = domain.episode(id)
        return url.searchParams.get('compact') === 'true' ? packEpisode(result) : result
      }
      const episode=domain.require(id,'episode')
      if (suffix === 'video-upscales' && method === 'POST') return submitVideoUpscale(episode, data)
      if (suffix === 'shot-video-state' && method === 'GET') {
        return store.db.prepare(`
          SELECT s.id AS segment_id, json_extract(s.body, '$.current_video_id') AS current_id,
            (SELECT v.id FROM documents v WHERE v.kind = 'video' AND v.parent = s.id
              AND json_extract(v.body, '$.status') IN ('PENDING','SUBMITTING','QUEUED','RUNNING')
              AND (json_extract(v.body, '$.agent_action_id') IS NOT NULL OR json_extract(v.body, '$.cloud_h3_provider') IS NOT NULL
                OR json_extract(v.body, '$.billing_mode') = 'LOCAL_H3' OR json_extract(v.body, '$.production_job_id') IS NOT NULL)
              ORDER BY v.updated DESC LIMIT 1) AS active_id
          FROM documents s WHERE s.kind = 'segment' AND s.parent = ?
        `).all(id)
      }
      if(suffix==='comic-analysis'&&method==='POST')return startComicAnalysis(episode)
      if(suffix==='script'&&method==='PUT')return domain.saveScript(id,data)
      if(suffix==='scripts'&&['analyze','generate','storyboard','cast'].includes(parts[5])&&method==='POST') {
        if (store.list('job',id).some(task=>['SCRIPT_GENERATE','STORYBOARD_GENERATE','CAST_ANALYSIS'].includes(task.job_type)&&['PENDING','RUNNING'].includes(task.status))) {
          throw failure('本集已有创作任务正在进行',409)
        }
        const analyzing = parts[5] === 'analyze'
        if (analyzing && !(data.storyboard === true && settings().textModel && settings().baseUrl)) return domain.analyze(id,data)
        const project = domain.require(episode.project_id,'project')
        const adjustment = typeof data.adjustment === 'string' ? data.adjustment.trim().slice(0,4000) : ''
        let projectCast = store.list('cast',episode.project_id)
        const projectNames = characterNameIndex(projectCast)
        const cast = projectCast.map(({id,extracted_name,aliases,description,looks})=>({
          name:extracted_name,aliases:aliases?.filter(name=>projectNames.get(name)?.id===id),
          description,looks:looks?.map(({name,description})=>({name,description})),
        }))
        const idea = project.idea || project.summary || ''
        const revisingCast = parts[5] === 'cast'
        const storyboardOnly = parts[5] === 'storyboard'
        const initialScriptOnly = parts[5] === 'generate' && data.initialScriptOnly === true
        const preferredSeconds = Math.min(15,Math.max(4,Number(data.segmentDurationSeconds)||project.segment_duration_seconds||8))
        const targetSeconds = Math.round(Math.min(600,Math.max(4,Number(data.targetDurationSeconds)||project.target_duration_seconds||60)))
        const shotCount = Math.min(Math.floor(targetSeconds/4),Math.max(Math.ceil(targetSeconds/15),Math.round(Number(data.segmentCount)||targetSeconds/preferredSeconds)))
        const before = store.list('segment',id)
        if (storyboardOnly && data.initialOnly === true && before.length) throw failure('本集已有分镜，请选择插入位置',409)
        if (initialScriptOnly && (episode.script?.trim() || before.length)) throw failure('本集已有剧本或分镜',409)
        const referenceVersions = !storyboardOnly && Array.isArray(data.characterVersionIds)
          ? [...new Set(data.characterVersionIds)].map(versionId => domain.require(versionId,'character-version'))
            .filter(version => characterReferenceUrl(version)).map(version => ({
              id: version.id, name: store.get(version.character_id)?.name, description: version.identity_prompt || '',
            }))
          : []
        const shotVersion = () => JSON.stringify(store.list('segment',id).map(item=>[item.id,item.updated_at]))
        const previousVersion = shotVersion()
        let expectedEpisodeUpdate = episode.updated_at
        const references = (Array.isArray(data.referenceAssetIds) ? data.referenceAssetIds.slice(0, 12) : [])
          .map(assetId => store.get(assetId))
          .filter(item => item?.url && item.mime_type?.startsWith('image/'))
          .map(item => ({ url: item.url, label: '创作参考' }))
        const storyboardType = storyboardOnly ? 'STORYBOARD_GENERATE' : 'SCRIPT_GENERATE'
        return job(id,revisingCast?'CAST_ANALYSIS':storyboardType,async initial=>{
          let script = episode.script
          let characters
          let title
          if (revisingCast || analyzing) {
            if (analyzing) script = requireText(data.content||script,'剧本')
            const shots = revisingCast ? before.map(shot=>({number:shot.segment_index,description:shot.description})) : []
            const request = castExtractionRequest({idea,script:requireText(script,'剧本'),adjustment,cast,shots})
            characters = parseCreativeScript(await ai.text(withProjectWritingInstruction(request, project),true)).characters
          } else if (storyboardOnly) {
            requireText(script,'剧本')
          } else {
            const request = creativeScriptRequest({
              idea:requireText(data.brief||data.idea||data.instruction||data.content||idea,'创作想法'),
              currentScript:adjustment ? script : '',adjustment,targetSeconds,cast,nameProject:initialScriptOnly || data.autoTitle === true,referenceVersions,
            })
            const scriptRequest = withProjectWritingInstruction(request, project)
            const output = references.length ? await ai.multimodalText(scriptRequest, references, true) : await ai.text(scriptRequest, true)
            const generated = parseCreativeScript(output,true,{ nameProject: initialScriptOnly || data.autoTitle === true, referenceVersions })
            script = generated.script
            characters = generated.characters
            title = generated.title
          }
          const ensureCurrent = () => {
            if (closing || store.get(id)?.updated_at !== expectedEpisodeUpdate || (!revisingCast && shotVersion() !== previousVersion)) {
              throw failure('剧本或分镜已变化，请基于当前版本重试',409)
            }
          }
          ensureCurrent()
          if (revisingCast) return domain.applyCastReview(id,characters,adjustment)
          if (initialScriptOnly || data.agentSubmissionId && !storyboardOnly) {
            const saved = domain.applyInitialScript(id, { script, characters, title, expectedTitle: project.title, targetSeconds, preferredSeconds })
            if (initialScriptOnly) return saved
            expectedEpisodeUpdate = store.get(id).updated_at
            projectCast = store.list('cast', episode.project_id)
          }
          store.put('job',{
            ...store.get(initial.id),progress:storyboardOnly?25:55,message:'正在逐镜编写分镜提示词',
            ...(storyboardType === 'SCRIPT_GENERATE' ? {result_json:{content:script}} : {}),
          },id)
          const scenes = [...new Map(before.map(shot=>[shot.scene_key,{location:shot.location,timeOfDay:shot.time_of_day}])).values()]
          const sceneImages = new Map()
          for (const shot of before) {
            const url = store.get(shot.scene_version_id)?.reference_url
            if (url) sceneImages.set(url, { url, label:[shot.location, shot.time_of_day, '场景参考'].filter(Boolean).join(' · ') })
          }
          const boundPeople = projectCast.map(item => domain.cast(item))
          const boundCast = characterNameIndex(boundPeople)
          const storyboardCast = (characters || cast).map(item => {
            const bound = [item.name, ...(item.aliases || [])].map(name => boundCast.get(name)).find(Boolean)
            const hasReference = Boolean(characterReferenceUrl(bound))
            return { name:item.name, aliases:item.aliases, hasReference, description:hasReference ? undefined : item.description,
              looks: item.looks?.map(look => {
                const hasLookReference = Boolean(characterReferenceUrl(bound?.looks.find(candidate => candidate.name === look.name)))
                return { name:look.name, hasReference:hasLookReference }
              }) }
          })
          const plan = {script,sourceBrief:idea?.slice(0, 30000),cast:storyboardCast,scenes,style:projectVisualStyle(episode.project_id),aspectRatio:project.aspect_ratio,resolution:videoModels().default_resolution,
            directorStyle:typeof data.directorStyle === 'string' ? data.directorStyle.slice(0,120) : '',targetSeconds,shotCount,preferredSeconds,adaptive:data.adaptive === true,adjustment}
          const request = withProjectWritingInstruction(appendProductionRules(storyboardRequest(plan), rulesFor('storyboard',script)), project)
          let shots
          let method = 'AI_STORYBOARD'
          const boardImages = [...references, ...castDirectionImages(boundPeople), ...sceneImages.values()]
          const generateBoard = prompt => writeDirection(prompt, boardImages, { signal:AbortSignal.timeout(6 * 60_000) })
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
              method = 'LOCAL_PARAGRAPHS'
            }
          }
          ensureCurrent()
          const storyboard = domain.applyStoryboard(id, { script, characters, shots, adjustment, targetSeconds, preferredSeconds, method })
          const portraitCandidates = []
          if (data.agentSubmissionId && data.generateCharacterImages === true) {
            const outfits = Array.isArray(data.characterOutfits) ? data.characterOutfits : []
            for (const person of domain.episode(id).cast) {
              const outfit = outfits.find(item => item.versionId === person.character_version_id || item.name === person.extracted_name)?.outfit
              if (person.role_type === 'EXTRA' || characterReferenceUrl(person) && !outfit) continue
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
      if(suffix==='segments'&&parts.length===5&&method==='POST')return domain.newSegment(id,data)
      if (suffix === 'segments' && parts[5] === 'order' && method === 'PUT') return domain.reorderSegments(id, data)
      if(suffix==='cast'&&parts[6]==='generate-character') return queueCastPortrait(episode, parts[5], data)
      if (suffix === 'segments' && parts[5] === 'ai-write') {
        const episode = domain.episode(id)
        const selected = episode.segments.filter(item => !data.segmentIds?.length || data.segmentIds.includes(item.id))
        const instruction = typeof data.instruction === 'string' ? data.instruction.trim() : ''
        const format = isLocal(settings()) ? '用英文输出 MiniMax H3 提示词，以字段名和冒号分段。有参考素材仅用 '+referenceFields.join('、')+'，纯文本仅用 '+textFields.join('、')+'。在主体定义中说明实际 <Picture N> 或 <Video N>。从 [Shot 1] 开始描述，用 <d> 保留原语言对白。' : ''
        return job(id, 'SEGMENT_AI_WRITE', async () => {
          const proposals = []
          for (const shot of selected) {
            const target = Array.isArray(data.segmentContexts) && data.segmentContexts.find(item => item?.segmentId === shot.id)
            const plan = await directShotPrompt({ episode, shot, source:shot.video_prompt || shot.description, instruction, format, target })
            const prompt = removeRetentionAnalysis(plan.videoPrompt)
            proposals.push({ segment_id: shot.id, video_prompt: prompt, description: prompt, framing:plan.framing })
          }
          return { proposals }
        })
      }
      if(suffix==='segment-scenes'&&method==='PUT'){
        const shots = (data.segmentIds || []).map(segmentId => domain.require(segmentId, 'segment'))
        if (shots.some(shot => shot.episode_id !== id)) throw failure('镜头不属于当前剧集', 422)
        if (shots.length) store.transaction(() => {
          const sceneVersionId = data.mediaId ? sceneVersionForImage(data.mediaId, shots[0]) : (data.sceneVersionId || null)
          for (const shot of shots) bindSceneReference(shot, sceneVersionId)
        })
        return domain.episode(id)
      }
      if(suffix==='workbench'){
        if (parts[5] === 'assets' && parts[6] === 'attach' && method === 'POST') {
          const source = store.get(data.id)
          let url
          let media
          if (data.category === 'character' && source) {
            const versions = store.list('character-version', source.id)
              .filter(item => item.face_url || item.contact_sheet_url)
              .sort((a, b) => b.version_no - a.version_no)
            const version = data.variantId ? versions.find(item => item.id === data.variantId) : versions[0]
            url = version?.face_url || version?.contact_sheet_url
            if (url && data.kind === 'character') return { url, characterVersionId: version.id }
          } else if (data.category === 'scene' && source) {
            url = source.reference_url
          } else if (data.category === 'project-character' && source?.project_id === episode.project_id) {
            const cast = domain.cast(source)
            url = cast.face_url || cast.contact_sheet_url
          } else if (['storyboard', 'media'].includes(data.category)) {
            media = source
          }
          if (url) media = store.list('media').find(item => item.url === url)
          if (!media?.url || !media.mime_type?.startsWith('image/')) throw failure('素材没有可用图片', 404)
          return media
        }
        if(parts.length===5){const current=store.get('workbench-'+id)||{id:'workbench-'+id,episode_id:id,revision:0,data:{}};if(method==='PUT'){if(Number(data.revision)!==current.revision)throw failure('编辑版本已变化，请重新打开项目',409);return store.put('workbench',{...current,revision:current.revision+1,data:data.data},id)}return current}
        if(parts[5]==='history'){
          if(!parts[6]){if(method==='POST')return store.put('revision',{...data,episode_id:id,content:data.content||episode.script||'',snapshot:domain.episode(id),workbench:store.get('workbench-'+id)},id);return {items:store.list('revision',id).filter(item=>!url.searchParams.get('scope')||item.scope===url.searchParams.get('scope'))}}
          const revision=domain.require(parts[6],'revision')
          if(parts[7]==='restore'){
            if(revision.episode_id!==id)throw failure('历史记录不属于当前剧集',422)
            if (revision.scope === 'shots' && revision.scene_layout) {
              domain.applySceneLayout(id, revision.scene_layout)
              return domain.episode(id)
            }
            if(!['script','shots','assets','film'].includes(revision.scope))throw failure('此历史类型暂不支持恢复',422)
            if(revision.scope!=='script'&&!revision.snapshot)throw failure('此历史记录不包含可恢复快照',422)
            if(revision.scope==='film'&&!revision.workbench)throw failure('此历史记录不包含剪辑草稿',422)
            store.transaction(()=>{
              store.put('revision',{episode_id:id,scope:revision.scope,label:'恢复前自动保存',content:episode.script||'',snapshot:domain.episode(id),workbench:store.get('workbench-'+id),include_shots:revision.include_shots,restore_target_duration:revision.restore_target_duration},id)
              if(revision.scope==='script')domain.saveScript(id,{content:revision.content||revision.snapshot?.script||''})
              if(revision.scope==='shots'||(revision.scope==='script'&&revision.include_shots)){
                for(const segment of store.list('segment',id))store.delete(segment.id)
                for(const segment of revision.snapshot.segments||[])store.put('segment',segment,id)
              }
              if (revision.restore_target_duration && revision.snapshot?.project?.target_duration_seconds != null) {
                const project = domain.require(episode.project_id,'project')
                store.put('project',{...project,target_duration_seconds:revision.snapshot.project.target_duration_seconds})
              }
              if(revision.scope==='assets'){for(const cast of store.list('cast',episode.project_id))store.delete(cast.id);for(const cast of revision.snapshot.cast||[])store.put('cast',cast,episode.project_id);const project=domain.require(episode.project_id,'project');store.put('project',{...project,active_style_version_id:revision.snapshot.project?.active_style_version_id||null})}
              if(revision.scope==='assets'&&revision.include_shots) {
                const existing=new Set(store.list('segment',id).map(shot=>shot.id))
                for(const shot of revision.snapshot.segments||[])if(existing.has(shot.id))domain.saveSegment(shot.id,{characterIds:shot.character_ids||[],characterLookIds:shot.character_look_ids||{}})
              }
              if(revision.workbench){const current=store.get('workbench-'+id);store.put('workbench',{...revision.workbench,revision:(current?.revision||0)+1},id)}
            });return domain.episode(id)
          }
          return revision
        }
        if(parts[5]==='voices'&&parts[6]==='upload'){if(!['.mp3','.wav'].includes(data.extension)||data.bytes.length>10*1024*1024)throw failure('请上传 10MB 以内的 MP3 或 WAV 音频');const source=await upload(data);return require('./film.cjs').extractAudio({url:source.url,store,directory,ffmpeg})}
        if(parts[5]==='media'&&method==='POST'&&data.operation==='extract_audio'){const video=domain.require(data.videoId,'video');if(video.episode_id!==id)throw failure('视频不属于当前剧集');return job(id,'MEDIA_AUDIO',()=>require('./film.cjs').extractAudio({url:video.output_url,store,directory,ffmpeg}))}
        if(parts[5]==='media'&&method==='POST'&&data.operation==='image'&&data.targetKind==='scene'){
          if(data.confirm!==true)throw failure('请确认生成场景图',422)
          const target = deferFrameBinding ? domain.require(data.segmentId, 'segment') : null
          if (target && target.episode_id !== id) throw failure('镜头不属于当前剧集', 422)
          return job(id,'SCENE_IMAGE',(_initial,update)=>produceSceneImage({
            projectId:episode.project_id,name:requireText(data.name||data.prompt,'场景名称',4000),
            instruction:requireText(data.prompt,'场景描述',4000),aspectRatio:data.aspectRatio,
            referenceVersionId:data.referenceVersionId,referenceMediaId:data.referenceMediaIds?.[0],searchPublic,
          },update), target ? { segment_id: target.id, deferred_frame_binding: true, append: true } : undefined)
        }
        if(parts[5]==='media'&&method==='POST'&&data.operation==='image'&&data.targetKind==='character'){
          if(data.confirm!==true)throw failure('请确认生成角色三视图',422)
          const cast=store.get(data.target)
          if(cast && cast.project_id!==episode.project_id)throw failure('角色不属于当前剧集',422)
          const identity=requireText(data.prompt||cast?.description||cast?.extracted_name||data.target,'角色设定',4000)
          const style=projectVisualStyle(episode.project_id)
          const referenceId=data.referenceMediaIds?.[0]
          return job(id,'CHARACTER_IMAGE',async(_initial,update)=>{
            let reference
            if(referenceId) {
              const item=selectedCastImage({faceMediaId:referenceId})
              if(item.size>10*1024*1024)throw failure('角色参考图不能超过 10MB',422)
              const file=h3Asset(item.url,'image')
              reference={bytes:await file.read(),mimeType:item.mime_type.split(';')[0],filename:'character'+file.extension}
            }
            return generateCharacterSheet(identity,style,reference,update)
          })
        }
        if (parts[5] === 'film-assets') {
          if (method !== 'POST') return {items:store.list('film-asset',id)}
          const isAudio = Object.hasOwn(filmAudioTypes, data.extension)
          if (url.searchParams.get('kind') === 'audio' && !isAudio) throw failure('请选择音频文件',422)
          if (url.searchParams.get('kind') === 'visual' && isAudio) throw failure('请选择视频或图片文件',422)
          const isVideo = ['.mp4','.webm'].includes(data.extension)
          if (!isVideo && !isAudio && !['.jpg','.jpeg','.png','.webp'].includes(data.extension)) throw failure('请选择视频、图片或音频文件',422)
          let duration
          if (isAudio || isVideo) {
            if (!ffmpeg) throw failure('本地媒体引擎未安装',503)
            const scratch = await fsp.mkdtemp(path.join(directory,'film-import-'))
            try {
              const source = path.join(scratch, 'source'+data.extension)
              await fsp.writeFile(source,data.bytes)
              const info = await require('./film.cjs').probeMedia(ffmpeg,source)
              if (isAudio && (!info.hasAudio || !info.duration || info.duration > 900)) throw failure('无法读取音频，或音频超过 15 分钟',422)
              if (isVideo && (!info.width || !info.height || !info.duration)) throw failure('无法读取视频',422)
              duration = info.duration
            } finally { await fsp.rm(scratch,{recursive:true,force:true}) }
          }
          const media=await upload(data)
          return store.put('film-asset',{...media,id:randomUUID(),episode_id:id,kind:isAudio?'audio':isVideo?'video':'image',duration},id)
        }
        if (parts[5] === 'film-exports') {
          return { items: store.list('job', id).filter(item => item.job_type === 'VIDEO_EXPORT' && item.status === 'DONE').map(item => ({
            ...item, ...item.result_json, url: item.result_json?.output_url, kind: 'video', exportId: item.id,
            duration: item.result_json?.duration_seconds,
            name: [item.result_json?.burned_subtitle_url ? '带字幕成片' : '成片',
              item.production_shots?.length && item.production_shots[0].number+' 至 '+item.production_shots.at(-1).number,
              new Date(item.created_at).toLocaleString('zh-CN')].filter(Boolean).join(' · '),
          })) }
        }
        if(parts[5]==='images'&&method==='POST')return bindWorkbenchImage(id,parts[6],data)
      }
      if(suffix==='covers'){
        if(method==='GET')return {items:store.list('cover',id)}
        if(data.confirmGenerate!==true||!data.imageData?.startsWith('data:image/png;base64,'))throw failure('请选择封面画面',422)
        return job(id,'COVER_POSTER',async()=>{const bytes=Buffer.from(data.imageData.slice('data:image/png;base64,'.length),'base64');if(bytes.length>10*1024*1024)throw failure('封面图片不能超过 10MB');const media=await saveMedia(bytes,'.png','image/png');return domain.bindEpisodeCover(id,media.id,{title:requireText(data.title,'封面标题',120),frameTime:Number(data.frameTimeSeconds)||0})})
      }
      if (suffix === 'subtitles' && method === 'POST') {
        const exportId = data.exportId || store.list('job', id).findLast(item =>
          item.job_type === 'VIDEO_EXPORT' && item.status === 'DONE')?.id
        const exported = requireFilmExport(id, exportId)
        const source = filmSubtitleSource(exported)
        return job(id, 'VIDEO_SUBTITLE', async (_current, update) => {
          const subtitle = await recognizeExportSubtitles(source, update)
          store.put('job', { ...exported, result_json: { ...exported.result_json, ...subtitle } }, id)
          return subtitle
        })
      }
      if(suffix==='storyboard-previews'&&method==='POST'){
        const snapshot=domain.episode(id)
        if(!snapshot.segments.length||snapshot.segments.length>200)throw failure('预演需要 1 至 200 个分镜',422)
        if(store.list('job',id).some(item=>item.job_type==='STORYBOARD_PREVIEW'&&['PENDING','RUNNING'].includes(item.status)))throw failure('正在导出预演',409)
        const workbench=store.get('workbench-'+id)?.data
        return job(id,'STORYBOARD_PREVIEW',(_current,update)=>require('./film.cjs').exportStoryboardPreview({
          episode:snapshot,settings:workbench?.storyboardPreview,images:workbench?.images,subtitles:data.subtitles===true,store,directory,ffmpeg,onProgress:patch=>update(patch)
        }))
      }
      if (suffix === 'exports' && parts[6] === 'subtitles' && method === 'POST') {
        const exported = requireFilmExport(id, parts[5])
        const source = filmSubtitleSource(exported)
        const result = exported.result_json
        const savedTrack = hasSavedFilmSubtitles(result)
        if (savedTrack && result.burned_subtitle_url === savedTrack) return exported
        const exports = filmExportJobs(id)
        const active = exports.find(item => ['PENDING', 'RUNNING'].includes(item.status))
        if (active?.payload_json?.subtitleSourceId === source.id) return active
        if (active) throw failure('正在导出成片，请稍后重试',409)
        const latest = completedFilmExport(exports)
        const latestResult = latest?.result_json
        if (latest?.payload_json?.subtitleSourceId === source.id && hasSavedFilmSubtitles(latestResult)
          && latestResult.burned_subtitle_url === latestResult.subtitle_url
          && (!savedTrack || savedTrack === latestResult.subtitle_url)) return latest
        const media = h3Asset(source.result_json.output_url, 'video')
        const { burnFilmSubtitles } = require('./film.cjs')
        return job(id, 'VIDEO_EXPORT', async (_current, update) => {
          const savedSubtitle = savedTrack && await fsp.access(path.join(directory, 'media', path.basename(savedTrack)))
            .then(() => true, () => false)
          const subtitle = savedSubtitle ? {
            subtitle_url: savedTrack, subtitle_source: result.subtitle_source,
            subtitle_status: result.subtitle_status, subtitle_cue_count: result.subtitle_cue_count,
          } : await recognizeExportSubtitles(source, update)
          const video = await burnFilmSubtitles({
            source: media.file, subtitle: subtitle.subtitle_url, duration: result.duration_seconds, directory, store, ffmpeg,
            onProgress: patch => update({ ...patch, progress: 55 + Math.round(patch.progress * 0.44) }),
          })
          return { ...source.result_json, ...subtitle, ...video }
        }, { ...source.payload_json, subtitleSourceId: source.id })
      }
      if (suffix === 'export-preview' && method === 'POST') {
        const episode = domain.episode(id)
        try {
          return await require('./film.cjs').previewFilmExport({ episode, film:data.film, store, directory, ffmpeg })
        } catch (error) {
          if (error.code) throw failure('无法读取导出素材', 422)
          throw failure(error.message, 422)
        }
      }
      if(suffix==='exports'){
        if(data.confirmExport!==true)throw failure('请确认导出',422)
        const snapshot=domain.episode(id)
        if (snapshot.jobs.some(item => item.job_type === 'VIDEO_EXPORT' && item.payload_json?.subtitleSourceId
          && ['PENDING', 'RUNNING'].includes(item.status))) throw failure('正在添加字幕，请稍后重试',409)
        const videos=snapshot.segments.filter(shot=>shot.film_bypassed!==true&&shot.video?.output_url).map(shot=>({video_id:shot.video.id}))
        return job(id,'VIDEO_EXPORT',(_current,update)=>require('./film.cjs').exportFilm({episode:snapshot,film:data.film,store,directory,ffmpeg,onProgress:patch=>update(patch)}),{videos,film_bypass_key:filmBypassKey(snapshot.segments),film_revision:typeof data.film?.revision==='string'?data.film.revision:null})
      }
    }
    if(parts[2]==='segments'){
      const id=parts[3],segment=domain.require(id,'segment'),suffix=parts[4]
      if(!suffix){if(method==='PATCH')return domain.saveSegment(id,data);if(method==='DELETE'){store.delete(id);const remaining=store.list('segment',segment.episode_id).sort((a,b)=>a.segment_index-b.segment_index);remaining.forEach((item,index)=>domain.saveSegment(item.id,{segmentIndex:index+1}));return domain.episode(segment.episode_id)}}
      if(suffix==='copy'&&method==='POST')return domain.newSegment(segment.episode_id,{afterSegmentId:id},segment)
      if(suffix==='wash-frame'&&method==='POST'){
        const media = h3Asset(data.url, 'image')
        const bytes = await fsp.readFile(media.file)
        const project = domain.project(segment.project_id)
        const ratio = project.aspect_ratio || '16:9'
        const size = ratio === '9:16' ? '1024x1536' : ratio === '1:1' ? '1024x1024' : '1536x1024'
        const washPrompt = '对参考图进行高清洗图重绘：严格保持原图的构图、机位、人物站位、外貌神态、服装道具与光影关系不变；彻底去除视频压缩伪影、运动模糊、涂抹感与噪点，恢复原生高清静图的皮肤质感、衣物纹理与清晰边缘。'
        const saved = await ai.image(washPrompt, {
          size,
          references: [{ bytes, filename: path.basename(media.file), mimeType: media.mime_type || 'image/png' }],
          persist: (bytes, extension, type) => saveMedia(bytes, extension, type, { is_washed: true }),
        })
        return { media: saved }
      }
      if(suffix==='characters'){
        const ids=new Set(segment.character_ids||[]), manual=new Set(segment.manual_character_ids||[])
        const excluded = new Set(domain.excludedShotCharacters(segment))
        if(method==='PUT'){
          const cast=domain.require(data.projectCharacterId,'cast')
          if(cast.project_id!==segment.project_id)throw failure('角色不属于当前项目',422)
          ids.add(cast.id); manual.add(cast.id); excluded.delete(cast.id)
        } else {
          ids.delete(parts[5]); manual.delete(parts[5]); excluded.add(parts[5])
        }
        return domain.saveSegment(id,{characterIds:[...ids],manualCharacterIds:[...manual],excludedCharacterIds:[...excluded]})
      }
      if(suffix==='scene') {
        if (data.mediaId) return store.transaction(() => bindSceneReference(segment, sceneVersionForImage(data.mediaId, segment)))
        return bindSceneReference(segment, data.sceneVersionId || null)
      }
      if(suffix==='video-settings') {
        const before = segment.video_prompt || ''
        let prompt = data.useCurrentFrame === false ? removeShotImageMention(before) : before
        if (data.shotImageReferenceIds !== undefined) {
          data.shotImageReferenceIds = shotImageReferences(segment, data.shotImageReferenceIds).map(image => image.media_id)
          const ids = new Set(data.shotImageReferenceIds)
          for (const image of shotImageReferences(segment)) {
            if (!ids.has(image.media_id)) prompt = removeShotImageMention(prompt, image.number)
          }
        }
        return domain.saveSegment(id, {
          ...(prompt !== before ? { videoPrompt:prompt } : {}),
          videoSettingsJson:{...segment.video_settings,...segment.video_settings_json,...data,...snake(data)},
        })
      }
      if(suffix==='merge'){const items=store.list('segment',segment.episode_id).sort((a,b)=>a.segment_index-b.segment_index),index=items.findIndex(item=>item.id===id),other=items[index+(data.direction==='previous'?-1:1)];if(!other)throw failure('没有可合并的相邻镜头');domain.saveSegment(other.id,{videoPrompt:[other.video_prompt,segment.video_prompt].join('\n'),durationSeconds:Math.min(15,other.duration_seconds+segment.duration_seconds)});store.delete(id);return domain.episode(segment.episode_id)}
      if(suffix==='videos'){
        if(parts[6]==='note'&&method==='PUT'){
          const video=domain.require(parts[5],'video')
          if(video.segment_id!==id)throw failure('视频不属于该镜头',422)
          if(typeof data.note!=='string'||data.note.length>200)throw failure('备注限 200 字',422)
          // Keep notes separate so editing one never changes video order or generation state.
          const noteId='video-note:'+video.id
          const note=data.note.trim()
          if(note)store.put('video-note',{id:noteId,video_id:video.id,note},id)
          else store.delete(noteId)
          return {note}
        }
        if(parts[6]==='current'&&method==='PUT'){
          const video=domain.require(parts[5],'video')
          if(video.segment_id!==id)throw failure('视频不属于该镜头',422)
          if(!video.output_url||!['SUCCEEDED','STALE'].includes(video.status))throw failure('当前版本还没有可播放的视频',422)
          domain.saveSegment(id,{currentVideoId:video.id})
          return {...video,is_current:true}
        }
        if(parts[6]==='post'&&method==='POST')return submitShotPost(segment,parts[5],data)
        if(parts[6]==='interpolate'&&method==='POST')return submitShotRife(segment.episode_id,{targets:[{segmentId:id,videoId:parts[5]}],fps:data.fps},data.historyOnly===true)
        if(parts[6]==='upscale'&&method==='POST'){
          const { targetHeight = 1080 } = data
          const input = videoUpscaleInput(segment, parts[5], targetHeight)
          const active = store.list('job',segment.episode_id).find(item=>item.job_type==='VIDEO_UPSCALE'
            && ['PENDING','RUNNING'].includes(item.status) && item.payload_json?.videoId===input.source.id
            && (item.payload_json.targetHeight ?? 1080) === targetHeight)
          if(active) return active
          if (store.list('job', segment.episode_id).some(item => item.job_type === 'VIDEO_UPSCALE'
            && ['PENDING', 'RUNNING'].includes(item.status) && item.payload_json?.targets?.some(target => target.videoId === input.source.id))) {
            throw failure('该视频正在超分', 409)
          }
          return job(segment.episode_id, 'VIDEO_UPSCALE', (_current, update) => renderVideoUpscale(input, targetHeight, update),
            { videoId: input.source.id, targetHeight })
        }
        if(parts[6]==='edits'&&method==='POST'){
          const sourceVideo=domain.require(parts[5],'video')
          if(sourceVideo.segment_id!==id)throw failure('视频不属于该镜头',422)
          if(!sourceVideo.output_url||!['SUCCEEDED','STALE'].includes(sourceVideo.status))throw failure('当前版本还没有可剪辑的视频',422)
          const editMode=data.mode==='KEEP_RANGE'?'KEEP_RANGE':'REMOVE_RANGE'
          const { file }=h3Asset(sourceVideo.output_url,'video')
          const probed=ffmpeg?await require('./film.cjs').probeMedia(ffmpeg,file).catch(()=>null):null
          const totalDuration=Math.max(0.1,probed?.duration||Number(sourceVideo.duration_seconds)||Number(segment.duration_seconds)||5)
          const start=Number(data.startSeconds)
          const end=Number(data.endSeconds)
          if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>totalDuration+0.05)throw failure('剪辑时间区间无效',422)
          const clampedEnd=Math.min(end,totalDuration)
          const outputDuration=editMode==='KEEP_RANGE'?(clampedEnd-start):(totalDuration-(clampedEnd-start))
          if(outputDuration<0.2)throw failure('剪辑后视频时长过短',422)
          const roundedDuration=Math.max(0.1,Math.round(outputDuration*100)/100)
          return job(segment.episode_id,'VIDEO_EDIT',async(_current,update)=>{
            update({progress:20,message:'正在剪辑视频片段'})
            const { bytes, durationSeconds }=await require('./film.cjs').editVideoClip({filename:file,mode:editMode,startSeconds:start,endSeconds:clampedEnd,totalDuration,directory,ffmpeg})
            update({progress:75,message:'正在保存剪辑版本'})
            const media=await saveMedia(bytes,'.mp4','video/mp4')
            const lastFrameUrl=await saveVideoTail(media.url)
            const finalDuration=Math.max(0.1,Math.round((durationSeconds||roundedDuration)*100)/100)
            const editedVideo=store.transaction(()=>{
              const versionNo=nextVideoVersion(id)
              const saved=store.put('video',{
                segment_id:id,
                episode_id:segment.episode_id,
                project_id:segment.project_id,
                status:'SUCCEEDED',
                output_url:media.url,
                duration_seconds:finalDuration,
                version_no:versionNo,
                prompt:sourceVideo.prompt||segment.video_prompt||'',
                model_name:sourceVideo.model_name||'',
                aspect_ratio:sourceVideo.aspect_ratio||domain.project(segment.project_id).aspect_ratio,
                resolution:sourceVideo.resolution||'480p',
                billing_mode:'LOCAL',
                ...(lastFrameUrl?{last_frame_url:lastFrameUrl}:{}),
                edit:{mode:editMode,source_video_id:sourceVideo.id,start_seconds:start,end_seconds:clampedEnd},
              },id)
              domain.saveSegment(id,{currentVideoId:saved.id,status:'READY'})
              return saved
            })
            return {video_id:editedVideo.id,output_url:editedVideo.output_url,duration_seconds:editedVideo.duration_seconds}
          })
        }
        if(method==='GET'){
          const notes=new Map(store.list('video-note',id).map(item=>[item.video_id,item.note]))
          return store.list('video',id).map(item=>({...item,version_note:notes.get(item.id)||'',is_current:segment.current_video_id===item.id}))
        }
        if(method==='POST')return generateVideo(id,data)
      }
      if(suffix==='video-prompt-preview'&&method==='POST')return prepareVideoPrompt(segment,data)
      if(suffix==='video-prompt-optimize'&&method==='POST')return prepareVideoPrompt(segment,data,true)
      if(suffix==='external-videos'&&method==='PUT'){if(!store.list('media').some(item=>item.url===data.outputUrl&&item.mime_type.startsWith('video/')))throw failure('请选择本机已导入的视频');const video=store.put('video',{segment_id:id,episode_id:segment.episode_id,project_id:segment.project_id,status:'SUCCEEDED',output_url:data.outputUrl,duration_seconds:Number(data.durationSeconds)||segment.duration_seconds,version_no:nextVideoVersion(id),model_name:'本机导入',aspect_ratio:domain.project(segment.project_id).aspect_ratio,billing_mode:'LOCAL'},id);domain.saveSegment(id,{currentVideoId:video.id,status:'READY'});return video}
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
      if (['regenerate','regenerate-chain'].includes(suffix) && method === 'POST') {
        const edit = data.referencePurpose === 'edit'
        const source = edit ? '' : shotSourcePrompt(segment, data.sourcePrompt)
        const instruction = typeof data.instruction === 'string' && data.instruction.trim() ? requireText(data.instruction, '画面要求', 2000) : ''
        if (data.useInstructionOnly === true && !instruction) throw failure('请填写画面要求', 422)
        const reference = shotReferenceImage(data.referenceAssetId)
        const editReference = edit ? shotReferenceImage(data.editReferenceAssetId) : null
        const sceneReference = shotReferenceImage(data.sceneReferenceAssetId)
        if (edit && (!reference || !instruction)) throw failure('微调分镜图需要底图和修改内容', 422)
        if (editReference?.id && editReference.id === reference.id) throw failure('请选择不同的底图和内容参考图', 422)
        const hasSelectedCast = Array.isArray(data.characterIds)
        const shot = hasSelectedCast ? domain.segment({ ...segment, character_ids: data.characterIds }) : domain.segment(segment, source)
        const characterReferences = data.referenceMode === 'VIDEO' ? [] : shot.characters.filter(character =>
          character.role_type !== 'EXTRA' && characterReferenceUrl(character)
          && (!edit || hasSelectedCast && data.characterIds.includes(character.id)))
        const inputImages = [...new Map([reference, editReference, sceneReference]
          .filter(Boolean).map(image => [image.id, image])).values()]
        if (characterReferences.length + inputImages.length > 16) throw failure('分镜图最多支持 16 张参考图', 422)
        const ratio = domain.project(segment.project_id).aspect_ratio
        const size = ratio === '9:16' ? '1024x1536' : ratio === '1:1' ? '1024x1024' : '1536x1024'
        const rules = rulesFor('storyboard', source, segment)
        const castLabel = character => {
          const role = data.characterNames?.[character.id]
          return role && [character.extracted_name, character.library_name, ...(character.aliases || [])].includes(role) ? role : character.extracted_name
        }
        const scenePosition = inputImages.findIndex(image => image.id === sceneReference?.id) + 1
          + (edit ? 0 : characterReferences.length)
        const sceneCue = sceneReference && `第 ${scenePosition} 张图提供空间布局和陈设位置。按本镜要求选择可见的墙面和物件，按本镜的光源和明暗关系绘制。`
        const referencePosition = characterReferences.length + 1
        const referenceCue = reference && (data.referencePurpose === 'scene'
          ? `第 ${referencePosition} 张附图用于延续环境、建筑布局和光线。景别、构图、角色站位和动作按当前镜头及补充要求绘制。`
          : data.referencePurpose === 'composition'
            ? `第 ${referencePosition} 张附图${reference.id === sceneReference?.id ? '也用于' : '只用于'}读取本镜要求沿用的站位或构图。已指定的机位、出镜角色、动作与光线按本镜的画面要求绘制。`
            : data.referencePurpose === 'appearance'
              ? `第 ${referencePosition} 张附图只提供质感依据：参考实际曝光、明暗层次、表面反光与光学表现。建筑布局、人物、机位和动作按本镜及场景参考；每个角色保留自身画风。`
            : `参照第 ${referencePosition} 张附图的空间结构、景别、构图和光线。角色外貌和服装按各自的角色参考图及本镜设定绘制。`)
        const opening = [
          `生成一张 ${ratio || '16:9'} 的电影静帧，单一构图铺满画面。按静帧要求选定一个瞬间，未指定时用镜头的起始画面。`,
          shotCreativeContext(shot, source, characterReferences),
          ...characterReferences.map((character, index) =>
            `第 ${index + 1} 张参考图：${character.extracted_name}${character.look_name ? `（${character.look_name}）` : ''}。保留此角色的五官、发型、体型、服装和配饰，按本镜重画姿态、背景和光线。`),
          referenceCue,
          sceneCue,
          instruction && `本帧的画面要求：${instruction}`,
          characterReferences.length && '参照角色图还原固定外观和服装。以本镜明确要求的道具、状态变化、入画字样和细节为准。',
          hasSelectedCast && `本帧出镜的项目角色：${shot.characters.map(character => character.extracted_name).join('、') || '无'}。其余项目角色留在画外。`,
        ].filter(Boolean).join('\n')
        const prompt = edit ? [
          '对第 1 张图做局部编辑。保留底图其余部分的机位、构图、人物站位与姿势、背景、光线和画风。',
          editReference && '第 2 张图是指定区域的内容参考。按下方要求将内容应用到第 1 张图的指定区域，保留第 1 张图的画面边界、视角和其余内容。',
          sceneCue,
          instruction,
          ...characterReferences.map((character, index) => `第 ${index + inputImages.length + 1} 张图提供新增角色 ${castLabel(character)} 的外貌与服装。`),
        ].filter(Boolean).join('\n') : data.useInstructionOnly === true
          ? [appendProjectStyle(instruction, segment.project_id),
            ...characterReferences.map((character, index) => `第 ${index + 1} 张图提供${castLabel(character)}的身份、外形与服装设计。角色画法按本帧明确要求，未另行指定时沿用定装；材质、姿态和照明按本帧及质感参考绘制，不继承定装图中不符要求的表面质感。背景及其他人物的画风分别按画面要求。`),
            referenceCue, sceneCue].filter(Boolean).join('\n')
          : `${appendProductionRules(opening, rules)}\n\n最终画面只呈现所选瞬间的可见内容，保留场景和衣物本身的文字。去掉分格、动作连环示意、边框、镜头编号、时间码、标题、字幕及制作说明。`
        const append = data.append === true
        const inProgress = store.list('job', segment.episode_id).some(item => item.job_type === 'STORYBOARD_FIRST_FRAME'
          && item.payload_json?.segment_id === id && ['PENDING', 'RUNNING'].includes(item.status)
          && (!append || item.payload_json.append !== true))
        if (inProgress) throw failure('当前分镜图正在生成', 409)
        const expectedUrl = append ? undefined : segment.frame_url || ''
        return job(segment.episode_id, 'STORYBOARD_FIRST_FRAME', async () => {
          const references = await Promise.all(characterReferences.map(characterSourceImage))
          const inputs = await Promise.all(inputImages.map(shotImageInput))
          const media = await ai.image(prompt, { size, references: edit ? [...inputs, ...references] : [...references, ...inputs],
            persist: deferFrameBinding ? (bytes, extension, type) => saveMedia(bytes, extension, type, { shot_image_preview: true }) : undefined,
          })
          if (!deferFrameBinding) bindGeneratedFrame(segment.episode_id, id, media.id, { append, expectedUrl })
          return { id: media.id, url: media.url }
        }, { segment_id: id, reference_asset_id: reference?.id || null, prompt,
          ...(editReference ? { edit_reference_asset_id: editReference.id } : {}),
          ...(sceneReference ? { scene_reference_asset_id: sceneReference.id } : {}),
          ...(deferFrameBinding ? { deferred_frame_binding: true, expected_frame_url: expectedUrl } : {}),
          ...(data.referencePurpose ? { reference_purpose: data.referencePurpose } : {}),
          ...(append ? { append:true } : {}),
          character_references: characterReferences.map(character => ({ character_id: character.id,
            version_id: character.character_version_id, url: characterReferenceUrl(character) })) })
      }
      if(suffix==='approve-frame')return domain.saveSegment(id,{status:'APPROVED'})
      if (suffix === 'reference-videos' || suffix === 'continuity-videos') {
        const projectFilter = url.searchParams.get('project_id')
        const activeProjectFilter = projectFilter && projectFilter !== '__all__' ? projectFilter : ''
        const keywordFilter = (url.searchParams.get('keyword') || '').trim().toLowerCase()
        const episodeShots = store.list('segment', segment.episode_id).sort((a, b) => a.segment_index - b.segment_index)
        const currentPos = episodeShots.findIndex(item => item.id === segment.id)
        const previousShot = currentPos > 0 ? episodeShots[currentPos - 1] : null
        const items = store.list('video')
          .filter(item => item.status === 'SUCCEEDED' && item.output_url)
          .filter(item => !activeProjectFilter || item.project_id === activeProjectFilter)
          .map(item => {
            const shot = item.segment_id ? store.get(item.segment_id) : null
            const sourceEpisode = (item.episode_id || shot?.episode_id) ? store.get(item.episode_id || shot?.episode_id) : null
            const sourceProject = item.project_id ? store.get(item.project_id) : null
            const label = shot ? `镜头 ${shot.segment_index}` : String(item.prompt || '快速生成').slice(0, 24)
            return {
              ...item,
              source_type: 'VIDEO',
              url: item.output_url,
              label,
              title: item.prompt || '',
              project_title: sourceProject?.title || '',
              source_project_title: sourceProject?.title || '',
              source_segment_index: shot?.segment_index || '',
              source_episode_no: sourceEpisode?.episode_no || '',
              is_current: Boolean(shot && shot.current_video_id === item.id),
              thumbnail_url: item.thumbnail_url || shot?.frame_url || '',
              is_default_previous: Boolean(previousShot && item.segment_id === previousShot.id && previousShot.current_video_id === item.id),
            }
          })
          .filter(item => !keywordFilter || [item.prompt, item.label, item.project_title].some(text => String(text || '').toLowerCase().includes(keywordFilter)))
        return { items }
      }
    }
    if(parts[2]==='jobs'&&method==='GET')return domain.require(parts[3],'job')
    if(parts[2]==='videos'&&method==='GET')return domain.require(parts[3],'video')
    if(p==='/api/story/quick-videos/conversation')return {items:store.list('video','quick').reverse(),has_more:false,next_cursor:null}
    if(p==='/api/story/quick-videos/history'||p==='/api/story/generation-history'){
      const state = url.searchParams.get('state') || 'ALL'
      const keyword = (url.searchParams.get('keyword') || '').trim().toLowerCase()
      const offset = Number(url.searchParams.get('offset')) || 0
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 20))
      const videos = store.list('video')
      const videoById = new Map(videos.map(video => [video.id, video]))
      const items = videos.filter(video => !video.copied_from_video_id
        && (state === 'ALL' || (state === 'ACTIVE' ? videoPending(video) : video.status === state)))
        .map(video => {
          const segment = video.segment_id && store.get(video.segment_id)
          return {
            ...video,
            prompt_snapshot: video.prompt_snapshot || video.prompt || segment?.video_prompt || '',
            source_type: video.segment_id ? 'SEGMENT' : 'QUICK',
            episode_id: video.episode_id || segment?.episode_id,
            project_title: store.get(video.project_id || segment?.project_id)?.title,
            segment_index: segment?.segment_index,
          }
        })
        .filter(video => !keyword || [video.project_title, video.prompt_snapshot, video.original_prompt_snapshot]
          .some(value => String(value || '').toLowerCase().includes(keyword)))
      function generationProviderInfo(video) {
        let original = video
        const seen = new Set([video.id])
        while (original.edit?.source_video_id || original.upscale?.source_video_id) {
          const source = videoById.get(original.edit?.source_video_id || original.upscale?.source_video_id)
          if (!source || seen.has(source.id)) break
          seen.add(source.id)
          original = source
        }
        const provider = original.cloud_h3_provider || cloudProviderForModel(original.model_name)?.model.provider_key
          || (String(original.model_name || '').startsWith('优云 ') ? 'compshare' : undefined)
        return {
          generation_provider: provider,
          generation_tier: provider === 'vgenv' ? original.request_json?.tier || vgenvTierForModel(original.model_name) : undefined,
        }
      }
      return { items: items.slice(offset, offset + limit).map(video => ({ ...video, ...generationProviderInfo(video) })), total: items.length }
    }
    if(p==='/api/story/quick-videos'){if(method==='POST')return generateVideo(null,data,true);return store.list('video','quick')}
    if(parts[2]==='quick-videos'&&parts[3]&&parts.length===4){
      const video=domain.require(parts[3],'video')
      if(method==='DELETE'){
        if (video.cloud_h3_provider && videoPending(video)) throw failure('云端任务仍在处理',409)
        store.delete(video.id)
        return {deleted:true}
      }
      return video
    }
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
  async function serveFile(req,res,filename,downloadFilename='') {
    let stat
    try{stat=await fsp.stat(filename);if(!stat.isFile())throw new Error()}catch{throw failure('文件不存在',404)}
    res.setHeader('Content-Type',types[path.extname(filename)]||'application/octet-stream')
    res.setHeader('Accept-Ranges','bytes')
    if(downloadFilename){
      const ext=path.extname(filename)
      const safeName=String(downloadFilename).replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').trim().slice(0,150)
      if(safeName){
        const finalName=ext&&!safeName.toLowerCase().endsWith(ext.toLowerCase())?`${safeName}${ext}`:safeName
        res.setHeader('Content-Disposition',`attachment; filename="export${ext}"; filename*=UTF-8''${encodeURIComponent(finalName)}`)
      }
    }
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
      // Only the bundled mesh simplifier worker compiles WebAssembly.
      if (req.headers['sec-fetch-dest'] === 'worker' && url.pathname.startsWith('/assets/lod-worker-') && url.pathname.endsWith('.js'))
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'")
      if(url.pathname==='/health'){res.writeHead(200,{'Content-Type':'application/json'});return res.end('{"status":"ok","mode":"desktop-local"}')}
      if(req.headers.origin&&req.headers.origin!==origin)throw failure('不允许跨站请求',403)
      if(req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))throw failure('不允许跨站请求',403)
      const thumbnailId = url.pathname.match(/^\/api\/story\/videos\/([\w-]+)\/thumbnail$/)?.[1]
      if (thumbnailId && ['GET', 'HEAD'].includes(req.method)) {
        const thumbnail = await generationThumbnail(thumbnailId)
        res.setHeader('Cache-Control', 'private, max-age=86400')
        return await serveFile(req, res, thumbnail)
      }
      if(url.pathname.startsWith('/api/')){
        if(req.method==='POST'&&url.pathname==='/api/stage/native')return await stage.trace(req,res)
        const parts=url.pathname.split('/').filter(Boolean)
        if(req.method==='GET'&&parts.length===8&&parts[1]==='story'&&parts[2]==='projects'&&parts[4]==='assets-3d'&&parts[6]==='geometry'){
          const file=await stage.geometry(parts[3],parts[5],parts[7],url.searchParams.has('verify'))
          res.setHeader('Cache-Control','no-store')
          if(!file){res.writeHead(204);return res.end()}
          return await serveFile(req,res,file)
        }
        if(req.method==='GET'&&parts.length===8&&parts[1]==='story'&&parts[2]==='episodes'&&parts[4]==='stage3d'&&parts[5]==='masters'&&parts[7]==='archive'){
          return await stage.archive(parts[3],parts[6],res)
        }
        const isStageUpload=req.method==='POST'&&parts.length===5&&parts[1]==='story'&&parts[2]==='projects'&&parts[4]==='assets-3d'
        if (url.pathname==='/api/local/backup'&&req.method==='GET'&&url.searchParams.get('format')==='archive') {
          return await archives.download(directory,store,res,url.searchParams.get('project'))
        }
        const isArchive=url.pathname==='/api/local/restore'&&req.method==='POST'&&url.searchParams.get('confirm')==='archive'
        const result=isArchive ? await archives.restore(directory,req,(backup,importMedia)=>route('POST',url,{backup,confirm:true},{importMedia}))
          : isStageUpload ? await stage.upload(req,url,parts[3]) : await route(req.method,url,['GET','HEAD'].includes(req.method)?{}:await body(req))
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(JSON.stringify(result))
      }
      const relative=decodeURIComponent(url.pathname).replace(/^\/+/,''),base=relative.startsWith('media/')?directory:staticDirectory
      let filename=path.resolve(base,relative||'index.html')
      if(!filename.startsWith(path.resolve(base)+path.sep))throw failure('无效路径',403)
      if(!relative.startsWith('media/')&&!path.extname(relative))filename=path.join(staticDirectory,'index.html')
      const downloadFilename=relative.startsWith('media/')?(url.searchParams.get('filename')||''):''
      return await serveFile(req,res,filename,downloadFilename)
    }catch(error){if(res.headersSent)return res.destroy();res.writeHead(error.status||500,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({detail:error.status?error.message:'本地操作失败，请重试；已有数据仍保存在本机'}))}
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)})
  origin='http://127.0.0.1:'+server.address().port
  for (const video of store.list('video').filter(v => v.status === 'SUCCEEDED')) {
    if (video.continuity_source && video.continuity_review?.status === 'pending') void reviewCompletedCut(video)
    if (video.candidate_only && video.appearance_review?.verdict === 'pending') void reviewCandidate(video)
  }
  for (const video of store.list('video').filter(item => item.local_h3_config && videoPending(item)).reverse()) runLocalVideo(video)
  for (const video of store.list('video').filter(item=>item.cloud_h3_provider && videoPending(item))) {
    if (video.provider_task_id) void runCloudVideo(video)
    else store.put('video',{...video,status:'FAILED',error_message:video.status==='SUBMITTING'
      ? '提交结果待核对，请先查看云平台任务记录再重试' : '提交前应用已退出，请重新生成'},video.segment_id || 'quick')
  }
  for (const project of store.list('project').filter(item => item.entry_mode === 'COMIC')) {
    for (const episode of store.list('episode', project.id)) exportComicWhenReady(episode.id)
  }
  stage.resume()
  filmProduction.resume()
  return {origin,store,domain,close:async()=>{closing=true;const drained=filmProduction.close();mediaController.abort();speechController.abort();comfyImage.closeTunnels();cloudH3.close();h3.close();require('./film.cjs').cancelAll();await stage.close();await drained;return new Promise(resolve=>server.close(()=>{store.close();resolve()}))}}
}
module.exports={startServer}
