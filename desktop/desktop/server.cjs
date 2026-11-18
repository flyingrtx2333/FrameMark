const http = require('node:http')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomBytes, randomUUID, timingSafeEqual } = require('node:crypto')
const { Store } = require('./store.cjs')
const { Domain, snake, requireText } = require('./domain.cjs')
const { aiClient } = require('./ai.cjs')
const presets = require('./style-presets.json')

const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav','.woff2':'font/woff2','.srt':'text/plain; charset=utf-8'}
const failure = (message,status=400) => Object.assign(new Error(message),{status})
const equal = (a,b) => {const left=Buffer.from(a||''),right=Buffer.from(b||'');return left.length===right.length&&timingSafeEqual(left,right)}

async function startServer({directory,staticDirectory,vault,port=0,ffmpeg}) {
  const store = new Store(directory), domain = new Domain(store),secret=randomBytes(32).toString('hex')
  let origin, memoryCredentials={},closing=false
  vault ||= {load:async()=>memoryCredentials,save:async value=>{memoryCredentials=value}}
  const settings = () => store.get('desktop-settings') || {}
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
  const job = (episodeId,type,action) => {
    const initial=store.put('job',{episode_id:episodeId,job_type:type,status:'PENDING',progress:0,message:'等待处理'},episodeId||null)
    setImmediate(async()=>{try{if(closing)return;store.put('job',{...initial,status:'RUNNING',message:'正在处理'},episodeId||null);const result=await action(initial);if(!closing)store.put('job',{...store.get(initial.id),status:'DONE',progress:100,message:'处理完成',result_json:result},episodeId||null)}catch(error){if(!closing)store.put('job',{...store.get(initial.id),status:'FAILED',error_message:error.message,message:error.message},episodeId||null)}})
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
  function videoModels() { const config=settings();return {models:config.videoModel?[{model_name:config.videoModel,display_name:config.videoModel,provider_key:'ark',resolutions:['480p','720p','1080p'],duration_seconds:[4,5,6,7,8,9,10,12,15],aspect_ratios:['16:9','9:16','1:1'],supports_audio:true}]:[],default_model:config.videoModel||'',default_resolution:'720p',credential_mode:'BYOK'} }
  function updateEntity(kind,id,data,parent=null){const current=domain.require(id,kind);return store.put(kind,{...current,...snake(data)},parent)}
  function generateVideo(segmentId,data,quick=false) {
    const segment=quick?null:domain.require(segmentId,'segment')
    const prompt=requireText(data.prompt||segment?.video_prompt,'视频提示词')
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
    const video=store.put('video',{segment_id:segmentId||null,episode_id:segment?.episode_id||null,project_id:segment?.project_id||null,status:'QUEUED',version_no:quick?1:store.list('video',segmentId).length+1,prompt,model_name:settings().videoModel,duration_seconds:Number(data.durationSeconds)||segment?.duration_seconds||5,aspect_ratio:data.aspectRatio||'16:9',resolution:data.resolution||'720p',output_url:'',request_json:data},quick?'quick':segmentId)
    const task=job(segment?.episode_id,'VIDEO_GENERATE',async()=>{
      try {
        const actualPrompt=quick&&data.autoOptimizePrompt?await ai.text('把以下内容整理为视频提示词，保留人物与对白，只输出提示词：\n'+prompt):prompt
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
    if(p==='/api/local/settings'){
      if(method==='GET'){const keys=await vault.load();return {...settings(),hasApiKey:Boolean(keys.apiKey),hasVideoApiKey:Boolean(keys.videoApiKey)}}
      if(method==='PUT'){
        const allowed=['baseUrl','textModel','imageModel','videoBaseUrl','videoModel']
        for(const field of ['baseUrl','videoBaseUrl'])if(data[field]){try{require('./ai.cjs').endpoint(data[field],'')}catch(error){throw failure(error.message,422)}}
        const keys=await vault.load()
        for(const field of ['apiKey','videoApiKey'])if(data[field])keys[field]=String(data[field]).trim()
        if(data.apiKey||data.videoApiKey)await vault.save(keys)
        store.put('settings',{id:'desktop-settings',...settings(),...Object.fromEntries(allowed.map(key=>[key,String(data[key]||'').trim()]))})
        return {saved:true}
      }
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
      const kinds=new Set(['project','episode','segment','cast','video','job','workbench','revision','character','character-version','scene','scene-version','style','style-version','media','film-asset','profile','settings','template','cover'])
      for(const row of backup.documents)if(!kinds.has(row.kind)||typeof row.body?.id!=='string'||row.body.id.length>100||row.body.apiKey||row.body.videoApiKey)throw failure('备份数据无效，未导入',422)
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
    if(p==='/api/story/wallet/video-estimate')return {sufficient:true,billing_mode:'BYOK',estimated_cost_cny:null,reserve_amount:null,notice:'费用由你配置的接口服务商结算'}
    if(p==='/api/story/video-options')return videoModels()
    if(p==='/api/story/image-options')return {models:settings().imageModel?[{model_name:settings().imageModel,display_name:settings().imageModel}]:[],default_model:settings().imageModel||''}
    if(p==='/api/story/style-presets')return presets
    if(p==='/api/story/bootstrap')return {activeEpisode:store.list('episode')[0]?domain.episode(store.list('episode')[0].id):null}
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
      if(suffix==='script'&&method==='PUT')return domain.saveScript(id,data)
      if(suffix==='scripts'&&parts[5]==='analyze')return domain.analyze(id,data)
      if(suffix==='scripts'&&parts[5]==='generate')return job(id,'SCRIPT_GENERATE',async()=>{const content=await ai.text('请根据以下要求编写中文短剧剧本，以空行分隔场次与段落，场次标题用「场次1：地点 时间」，人物对白用「人物名：对白」。只输出剧本：\n'+(data.brief||data.idea||data.instruction||data.content||domain.project(episode.project_id).summary));domain.saveScript(id,{content});domain.analyze(id,{content,segmentDurationSeconds:data.segmentDurationSeconds});return {content}})
      if(suffix==='segments'&&parts.length===5&&method==='POST')return domain.newSegment(id,data)
      if(suffix==='cast'&&parts[6]==='generate-character')return job(id,'CHARACTER_IMAGE',async()=>{const cast=domain.require(parts[5],'cast');if(cast.project_id!==episode.project_id)throw failure('角色不属于此项目');const prompt=cast.description||`${cast.extracted_name}，角色设计，清晰的正面全身形象，无文字`;const media=await ai.image(prompt);const character=domain.createLibrary('character',{name:cast.extracted_name,description:cast.description||'',identityPrompt:prompt,faceUrl:media.url});const version=character.versions[0];store.put('character-version',{...version,status:'LOCKED'},character.id);store.put('cast',{...cast,character_version_id:version.id},episode.project_id);return {character_id:character.id,character_version_id:version.id}})
      if(suffix==='segments'&&parts[5]==='ai-write')return job(id,'SEGMENT_AI_WRITE',async()=>{const selected=domain.episode(id).segments.filter(item=>!data.segmentIds?.length||data.segmentIds.includes(item.id));const proposals=[];for(const item of selected){const prompt=await ai.text('将以下分镜优化为视频提示词，保留原对白和人物，只输出提示词：\n'+item.video_prompt);proposals.push({segment_id:item.id,video_prompt:prompt,description:prompt})}return {proposals}})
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
      if(suffix==='exports'){if(data.confirmExport!==true)throw failure('请确认导出',422);return job(id,'VIDEO_EXPORT',()=>require('./film.cjs').exportFilm({episode:domain.episode(id),film:data.film,store,directory,ffmpeg}))}
    }
    if(parts[2]==='segments'){
      const id=parts[3],segment=domain.require(id,'segment'),suffix=parts[4]
      if(!suffix){if(method==='PATCH')return domain.saveSegment(id,data);if(method==='DELETE'){store.delete(id);const remaining=store.list('segment',segment.episode_id).sort((a,b)=>a.segment_index-b.segment_index);remaining.forEach((item,index)=>domain.saveSegment(item.id,{segmentIndex:index+1}));return domain.episode(segment.episode_id)}}
      if(suffix==='copy')return domain.newSegment(segment.episode_id,{afterSegmentId:id},segment)
      if(suffix==='characters'){const ids=new Set(segment.character_ids||[]);if(method==='PUT'){const cast=domain.require(data.projectCharacterId,'cast');if(cast.project_id!==segment.project_id)throw failure('角色不属于当前项目',422);ids.add(data.projectCharacterId)}else ids.delete(parts[5]);return domain.saveSegment(id,{characterIds:[...ids]})}
      if(suffix==='scene')return domain.saveSegment(id,{sceneVersionId:data.sceneVersionId||null})
      if(suffix==='video-settings')return domain.saveSegment(id,{videoSettings:data})
      if(suffix==='merge'){const items=store.list('segment',segment.episode_id).sort((a,b)=>a.segment_index-b.segment_index),index=items.findIndex(item=>item.id===id),other=items[index+(data.direction==='previous'?-1:1)];if(!other)throw failure('没有可合并的相邻镜头');domain.saveSegment(other.id,{videoPrompt:[other.video_prompt,segment.video_prompt].join('\n'),durationSeconds:Math.min(15,other.duration_seconds+segment.duration_seconds)});store.delete(id);return domain.episode(segment.episode_id)}
      if(suffix==='videos'){
        if(parts[6]==='current'){const video=domain.require(parts[5],'video');if(video.segment_id!==id)throw failure('视频不属于该镜头',422);domain.saveSegment(id,{currentVideoId:video.id});return domain.segment(store.get(id))}
        if(method==='GET')return store.list('video',id).map(item=>({...item,is_current:segment.current_video_id===item.id}))
        if(method==='POST')return generateVideo(id,data)
      }
      if(suffix==='external-videos'&&method==='PUT'){if(!store.list('media').some(item=>item.url===data.outputUrl&&item.mime_type.startsWith('video/')))throw failure('请选择本机已导入的视频');const video=store.put('video',{segment_id:id,episode_id:segment.episode_id,project_id:segment.project_id,status:'SUCCEEDED',output_url:data.outputUrl,duration_seconds:Number(data.durationSeconds)||segment.duration_seconds,version_no:store.list('video',id).length+1,model_name:'本机导入',aspect_ratio:domain.project(segment.project_id).aspect_ratio,billing_mode:'LOCAL'},id);domain.saveSegment(id,{currentVideoId:video.id,status:'READY'});return video}
      if(['regenerate','regenerate-chain'].includes(suffix))return job(segment.episode_id,'STORYBOARD_FIRST_FRAME',async()=>{const media=await ai.image(segment.video_prompt||segment.description);domain.saveSegment(id,{frameUrl:media.url});return {url:media.url}})
      if(suffix==='approve-frame')return domain.saveSegment(id,{status:'APPROVED'})
      if(['reference-videos','continuity-videos'].includes(suffix))return {items:store.list('video').filter(item=>item.status==='SUCCEEDED')}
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
  return {origin,secret,store,domain,close:()=>{closing=true;require('./film.cjs').cancelAll();return new Promise(resolve=>server.close(()=>{store.close();resolve()}))}}
}
module.exports={startServer}
