const { randomUUID } = require('node:crypto')

const snake = object => Object.fromEntries(Object.entries(object || {}).map(([key,value]) => [key.replace(/[A-Z]/g, char => '_'+char.toLowerCase()),value]))
function requireText(value, name, maximum = 100000) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw Object.assign(new Error(`${name}不能为空，且不能超过 ${maximum} 字`),{status:422})
  return value.trim()
}
function splitScript(content, duration = 8) {
  const paragraphs = requireText(content,'剧本').split(/\n\s*\n/).map(text=>text.trim()).filter(Boolean)
  let location = '场次 1', scene = 1
  return paragraphs.map((text,index)=>{
    const heading = text.split('\n')[0].match(/^(?:场次\s*\d+\s*[:：]\s*|(?:内|外)[.·\s]+)(.+)/)
    if (heading) { location = heading[1].slice(0,100); if (index) scene++ }
    const dialogue=text.split('\n').filter(line=>/^[\p{L}\p{N}_·]{1,16}[：:]\s*\S/u.test(line)&&!/^(场次|画面|镜头|环境|光线|动作|音效|音乐|转场|描述|时间|地点)/.test(line)).join('\n')
    return {id:randomUUID(),segment_index:index+1,scene_key:`scene-${scene}`,scene_order:scene,location,time_of_day:'',duration_seconds:Math.max(4,Math.min(15,Number(duration)||8)),description:text,video_prompt:text,dialogue,characters:[],character_ids:[],status:'DRAFT'}
  })
}
class Domain {
  constructor(store) { this.store = store }
  require(id, kind) {
    const value = this.store.get(id)
    if (!value || (kind && !this.store.list(kind).some(item=>item.id===id))) throw Object.assign(new Error('内容不存在或已删除'),{status:404})
    return value
  }
  project(id) {
    const project = this.require(id,'project')
    project.episodes = this.store.list('episode',id).map(item=>({...item,segment_count:this.store.list('segment',item.id).length}))
    project.cast = this.store.list('cast',id).map(item=>this.cast(item))
    project.styles = project.active_style_version_id ? [this.store.get(project.active_style_version_id)].filter(Boolean).map(version=>({...version,style_name:this.store.get(version.style_id)?.name,style_description:this.store.get(version.style_id)?.description})) : []
    return project
  }
  cast(value) {
    const version = value.character_version_id && this.store.get(value.character_version_id)
    const character = version && this.store.get(version.character_id)
    return {...value,...(version?{...version,id:value.id,character_version_id:version.id,extracted_name:value.extracted_name,library_name:character?.name,resolution_status:'MATCHED'}:{resolution_status:'UNRESOLVED'})}
  }
  segment(value) {
    const allCast = this.store.list('cast',value.project_id).map(item=>this.cast(item))
    const videos = this.store.list('video',value.id)
    const scene = value.scene_version_id && this.store.get(value.scene_version_id)
    const activeVideo = videos.find(item => item.billing_mode === 'LOCAL_H3' && ['QUEUED', 'RUNNING'].includes(item.status))
    const videoSettings = value.video_settings_json || value.video_settings || {}
    const reference = this.store.get(videoSettings.video_reference_asset_id || videoSettings.videoReferenceAssetId)
    return {...value,characters:(value.character_ids || []).map(id=>allCast.find(item=>item.id===id)).filter(Boolean),scene:scene?{...scene,name:this.store.get(scene.scene_id)?.name}:null,video:videos.find(item=>item.id===value.current_video_id)||null,
      pending_local_video:activeVideo, draft_video_reference:reference?{...reference,media_asset_id:reference.id}:null}
  }
  episode(id) {
    const episode = this.require(id,'episode'), project = this.project(episode.project_id)
    return {...episode,project,cast:project.cast,styles:project.styles,segments:this.store.list('segment',id).sort((a,b)=>a.segment_index-b.segment_index).map(item=>this.segment(item)),jobs:this.store.list('job',id),storyboards:[],cover_posters:this.store.list('cover',id).reverse(),generation_gate:{ready:true,reasons:[]},latest_export:this.store.list('job',id).filter(item=>item.job_type==='VIDEO_EXPORT').at(-1)||null}
  }
  library(kind) {
    return this.store.list(kind).map(item=>({...item,versions:this.store.list(kind+'-version',item.id),projects:this.store.list(kind==='character'?'cast':'segment').filter(value=>kind==='character'?this.store.get(value.character_version_id)?.character_id===item.id:this.store.get(value.scene_version_id)?.scene_id===item.id).map(value=>this.store.get(value.project_id)).filter(Boolean)}))
  }
  createProject(body, initialize) {
    return this.store.transaction(()=>{
      const project = this.store.put('project',{...snake(body),title:requireText(body.title,'项目名称',120),summary:body.summary||'',genre:body.genre||'剧情短剧',status:'DRAFT',active_step:'script',aspect_ratio:body.aspectRatio||'16:9',target_duration_seconds:Number(body.targetDurationSeconds)||60,segment_duration_seconds:Number(body.segmentDurationSeconds)||8,entry_mode:body.entryMode||'IMPORT'})
      if (body.stylePresetKey) { const style=this.store.list('style').find(item=>item.preset_key===body.stylePresetKey); if(style) this.store.put('project',{...project,active_style_version_id:this.store.list('style-version',style.id)[0]?.id}) }
      const episode = this.createEpisode(project.id,'第1集')
      return initialize ? initialize(episode) : episode
    })
  }
  createEpisode(projectId,title) {
    this.require(projectId,'project')
    const episode=this.store.put('episode',{project_id:projectId,title:title||`第${this.store.list('episode',projectId).length+1}集`,episode_no:this.store.list('episode',projectId).length+1,script:'',status:'DRAFT'},projectId)
    return this.episode(episode.id)
  }
  saveScript(episodeId,body) {
    const episode=this.require(episodeId,'episode')
    this.store.put('episode',{...episode,script:String(body.content||'')},episode.project_id)
    return {content:String(body.content||''),saved:true}
  }
  analyze(episodeId,body) {
    const episode=this.require(episodeId,'episode')
    const segments=splitScript(body.content||episode.script,body.segmentDurationSeconds)
    this.store.transaction(()=>{
      const previous=this.episode(episodeId)
      this.store.put('revision',{scope:'script',content:previous.script,snapshot:previous,title:'拆分前的剧本'},episodeId)
      for(const segment of previous.segments)this.store.delete(segment.id)
      const cast=this.store.list('cast',episode.project_id)
      for(const segment of segments){
        const names=segment.dialogue.split('\n').map(line=>line.match(/^([^：:]+)[：:]/)?.[1]).filter(name=>name&&name!=='台词')
        for(const name of names)if(!cast.some(item=>item.extracted_name===name))cast.push(this.store.put('cast',{project_id:episode.project_id,extracted_name:name,description:'',role_type:'MAJOR'},episode.project_id))
        segment.character_ids=cast.filter(item=>segment.video_prompt.includes(item.extracted_name)).map(item=>item.id)
        this.store.put('segment',{...segment,episode_id:episodeId,project_id:episode.project_id},episodeId)
      }
      this.store.put('episode',{...episode,script:body.content||episode.script,status:'APPROVED',analysis_method:'LOCAL_PARAGRAPHS'},episode.project_id)
      this.store.put('project',{...this.require(episode.project_id,'project'),active_step:'assets',status:'ANALYZED',entry_mode:'IMPORT'})
    })
    return this.store.put('job',{job_type:'SCRIPT_ANALYSIS',status:'DONE',progress:100,message:`已按场次和段落拆分 ${segments.length} 个镜头`,result_json:{segment_count:segments.length,method:'LOCAL_PARAGRAPHS'}},episodeId)
  }
  createLibrary(kind,body,withinTransaction=false) {
    const data=snake(body), name=requireText(body.name,kind==='character'?'角色名称':'素材名称',120)
    const create = () => {
      const item=this.store.put(kind,{...data,name,description:body.description||'',aliases:body.aliases||[],is_preset:false})
      this.version(kind,item.id,{...body,identityPrompt:body.identityPrompt||body.description,referenceUrl:body.referenceUrl})
      return this.library(kind).find(value=>value.id===item.id)
    }
    return withinTransaction ? create() : this.store.transaction(create)
  }
  version(kind,id,body) {
    this.require(id,kind)
    return this.store.put(kind+'-version',{...snake(body),[kind+'_id']:id,version_no:this.store.list(kind+'-version',id).length+1,status:'DRAFT'},id)
  }
  saveSegment(id,body) {
    const current=this.require(id,'segment')
    return this.segment(this.store.put('segment',{...current,...snake(body)},current.episode_id))
  }
  newSegment(episodeId,body,copy) {
    const episode=this.require(episodeId,'episode'),segments=this.episode(episodeId).segments
    const at=body.afterSegmentId ? segments.findIndex(item=>item.id===body.afterSegmentId)+1 : segments.length
    const fresh={...(copy||{}),id:randomUUID(),episode_id:episodeId,project_id:episode.project_id,segment_index:at+1,scene_key:copy?.scene_key||segments[at-1]?.scene_key||'scene-1',scene_order:copy?.scene_order||segments[at-1]?.scene_order||1,location:copy?.location||segments[at-1]?.location||'',duration_seconds:body.durationSeconds||copy?.duration_seconds||8,video_prompt:copy?.video_prompt||'',description:copy?.description||'',dialogue:copy?.dialogue||'',character_ids:copy?.character_ids||[],current_video_id:null,status:'DRAFT'}
    delete fresh.video;delete fresh.scene;delete fresh.characters
    this.store.transaction(()=>{segments.slice(at).forEach((item,index)=>this.saveSegment(item.id,{segmentIndex:at+index+2}));this.store.put('segment',fresh,episodeId)})
    return copy ? this.segment(fresh) : this.episode(episodeId)
  }
}
module.exports = { Domain, splitScript, snake, requireText }
