// @ts-check
/** @import * as T from '../shared/types/domain.d.ts' */
const { randomUUID } = require('node:crypto')
const { removeShotReferenceIds, shotPromptDialogue, readStoredShotDialogue, shotPromptMentionedCharacterIds, shotPromptCharacterIds, characterNameIndex } = require('./shot-prompt.cjs')
const { characterReferenceUrl } = require('./character-reference.mjs')
const { sceneLayout } = require('./scene-layout.cjs')
const projectAspectRatios = ['16:9', '9:16', '1:1']
const shotReferenceKinds = new Set(['media','cast','character','character-version','scene','scene-version','segment','video'])
/** @param {Partial<T.CastMemberRecord>} cast */ function castNames(cast) {
  return [cast.extracted_name, ...(Array.isArray(cast.aliases) ? cast.aliases : [])].filter(Boolean)
}

const snake = /** @param {T.DocumentInput} object */ object => Object.fromEntries(Object.entries(object || {}).map(([key,value]) => [key.replace(/[A-Z]/g, char => '_'+char.toLowerCase()),value]))
const shotLayout = /** @param {T.SegmentRecord[]} shots */ shots => JSON.stringify(shots.map(shot=>[shot.id,shot.updated_at]))
/** @param {unknown} value @param {string} name */ function requireText(value, name, maximum = 100000) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw Object.assign(new Error(`${name}不能为空，且不能超过 ${maximum} 字`),{status:422})
  return value.trim()
}
/** @param {string} content */ function splitScript(content, duration = 8) {
  const paragraphs = requireText(content,'剧本').split(/\n\s*\n/).map(text=>text.trim()).filter(Boolean)
  let location = '场次 1', scene = 1
  return paragraphs.map((text,index)=>{
    const heading = text.split('\n')[0].match(/^(?:场次\s*\d+\s*[:：]\s*|(?:内|外)[.·\s]+)(.+)/)
    if (heading) { location = heading[1].slice(0,100); if (index) scene++ }
    const dialogue=text.split('\n').filter(line=>/^[\p{L}\p{N}_·]{1,16}[：:]\s*\S/u.test(line)&&!/^(场次|画面|镜头|环境|光线|动作|音效|音乐|转场|描述|时间|地点)/.test(line)).join('\n')
    return {id:randomUUID(),segment_index:index+1,scene_key:`scene-${scene}`,scene_order:scene,location,time_of_day:'',duration_seconds:Math.max(4,Math.min(15,Number(duration)||8)),description:text,video_prompt:text,dialogue,characters:/** @type {T.CastMemberRecord[]} */ ([]),character_ids:/** @type {string[]} */ ([]),status:'DRAFT'}
  })
}
class Domain {
  /** @param {InstanceType<typeof import('./store.cjs').Store>} store */ constructor(store) { this.store = store }
  /** @param {string} text */ cleanShotPrompt(text) {
    return removeShotReferenceIds(text, /** @param {string} id */ id => shotReferenceKinds.has(this.store.kindOf(id)))
  }
  /** @param {string} id @param {string} kind */ require(id, kind) {
    const value = this.store.get(id, kind)
    if (!value) throw Object.assign(new Error('内容不存在或已删除'),{status:404})
    return value
  }
  /** @param {string} [keyword] @param {string} [view] */ projects(keyword, view) {
    const projects = this.store.list('project').filter(item => !keyword || item.title.includes(keyword))
    if (view === 'navigation') return projects.map(({id, title}) => ({id, title}))
    if (view === 'cards') return projects.map(project => {
      const {id, title, summary, genre, pinned, status, created_at, updated_at,
        target_duration_seconds, cover_url, cover_video_url} = project
      const episodes = this.store.list('episode', id).sort((a, b) => a.episode_no - b.episode_no)
      const card = {id, title, summary, genre, pinned, status, created_at, updated_at,
        target_duration_seconds, cover_url, cover_video_url, episode_count:episodes.length,
        first_episode_id:episodes[0]?.id,
        segment_count:episodes.reduce((total, item) => total + this.store.count('segment', item.id), 0)}
      this.resolveProjectCover(card, episodes.map(item => ({item})))
      return card
    })
    return projects.map(project => this.projectDetails(project))
  }
  /** @param {Partial<T.ProjectRecord>} project @param {{item: T.StoreDocument, shots?: T.SegmentRecord[]}[]} episodes */ resolveProjectCover(project, episodes) {
    if (!project.cover_url && !project.cover_video_url) {
      const latestPoster = episodes
        .map(({ item }) => this.store.list('cover', item.id).findLast(cover => cover.url))
        .filter(Boolean)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]
      if (latestPoster) project.cover_url = latestPoster.url
    }
    if (!project.cover_url && !project.cover_video_url) {
      const shots = episodes.sort((a,b) => a.item.episode_no - b.item.episode_no)
        .flatMap(({item, shots}) => (shots ?? this.store.list('segment', item.id)).sort((a,b) => a.segment_index - b.segment_index))
      let pending = false
      let video = null
      for (const shot of shots) {
        const versions = this.store.list('video',shot.id)
        pending ||= versions.some(item => item.billing_mode === 'LOCAL_H3' && ['PENDING','QUEUED','RUNNING'].includes(item.status))
        video = versions.find(item => item.id === shot.current_video_id && item.output_url && ['SUCCEEDED','STALE'].includes(item.status))
        if (video) break
      }
      project.auto_cover = {
        video:video ? {id:video.id, output_url:video.output_url, first_frame_url:video.first_frame_url} : null,
        frame_url:shots.find(shot => shot.frame_url)?.frame_url || '',
        pending,
      }
    }
  }
  /** @param {string} id @returns {T.ProjectRecord & { cast: T.CastMemberRecord[] }} */ project(id) {
    return this.projectDetails(this.require(id,'project'))
  }
  /** @param {T.ProjectRecord} project @returns {T.ProjectRecord & { cast: T.CastMemberRecord[] }} */ projectDetails(project) {
    const id = project.id
    const episodes = this.store.list('episode',id).map(item => ({item, shots:this.store.list('segment',item.id)}))
    project.episodes = episodes.map(({item, shots}) => {
      let planned = 0, produced = 0
      for (const shot of shots) {
        const seconds = Number(shot.duration_seconds || 0)
        planned += seconds
        const video = this.store.get(shot.current_video_id)
        if (video?.output_url && (['SUCCEEDED','STALE'].includes(video.status)
          || video.credential_mode === 'LOCAL_COMPSHARE' && String(video.usage_json?.provider_status).toLowerCase() === 'succeeded')) produced += seconds
      }
      return {...item, segment_count:shots.length, planned_duration_seconds:planned, produced_design_seconds:produced}
    })
    this.resolveProjectCover(project, episodes)
    project.cast = this.projectCast(id)
    const version = this.store.get(project.active_style_version_id)
    const style = version && this.store.get(version.style_id)
    project.styles = version ? [{...version, style_name:style?.name, style_description:style?.description}] : []
    const generatedVideos = this.store.projectVideos(id).filter(video =>
      !video.copied_from_video_id
      && !video.upscale
      && !video.edit
      && video.model_name !== '本机导入'
      && Boolean(video.output_url)
      && video.status !== 'FAILED'
    )
    project.video_generation_stats = {
      count: generatedVideos.length,
      duration_seconds: Math.round(generatedVideos.reduce((sum, video) => sum + (Number(video.duration_seconds) || 0), 0) * 10) / 10,
    }
    return /** @type {T.ProjectRecord & { cast: T.CastMemberRecord[] }} */ (project)
  }
  /** @param {string} id @returns {T.CastMemberRecord[]} */ projectCast(id) {
    return this.store.list('cast', id).map(item => this.cast(item))
  }
  /** @param {T.CastMemberRecord} value */ cast(value) {
    const version = value.character_version_id && this.store.get(value.character_version_id)
    const character = version && this.store.get(version.character_id)
    const looks = (value.looks || []).map(look => {
      const image = this.store.get(look.character_version_id)
      const media = this.store.get(look.face_media_id)
      const mediaUrl = media?.mime_type?.startsWith('image/') ? media.url : ''
      return {...look,face_url:image?.face_url || mediaUrl || look.face_url || '',
        full_body_url:image?.full_body_url || look.full_body_url || '',
        half_body_url:image?.half_body_url || look.half_body_url || '',
        contact_sheet_url:image?.contact_sheet_url || look.contact_sheet_url || ''}
    })
    return {...value,...(version?{...version,id:value.id,character_version_id:version.id,extracted_name:value.extracted_name,description:value.description || version.description,library_name:character?.name,resolution_status:'MATCHED'}:{resolution_status:'UNRESOLVED'}),looks}
  }
  /** @param {T.SegmentRecord} value @param {T.ShotContext} [context] */ excludedShotCharacters(value, context) {
    if (value.excluded_character_ids != null) return value.excluded_character_ids
    const assets = context ? context.shotAssets : this.store.get('workbench-'+value.episode_id)?.data?.shotAssets
    return assets?.[value.id]?.excludedCharacters ?? []
  }
  /** @param {T.SegmentRecord} value @param {string} source @param {T.CastMemberRecord[]} cast @param {T.ShotContext} [context] */ shotCharacterIds(value, source, cast, context) {
    const excluded = this.excludedShotCharacters(value, context)
    return typeof source === 'string'
      ? shotPromptCharacterIds(source,value,cast,excluded)
      : (value.character_ids || []).filter(id=>value.manual_character_ids?.includes(id) || !excluded.includes(id))
  }
  /** @param {T.CastMemberRecord} cast @param {T.SegmentRecord} value @returns {T.CastMemberRecord} */ shotCast(cast, value) {
    const look = cast.looks.find(item=>item.id===value.character_look_ids?.[cast.id])
    if (!look) return cast
    return {...cast,character_version_id:look.character_version_id || null,face_media_id:look.face_media_id || null,
      description:look.description,look_name:look.name,face_url:look.face_url,full_body_url:look.full_body_url,half_body_url:look.half_body_url,contact_sheet_url:look.contact_sheet_url,ark_asset_id:null,ark_asset_ids:[]}
  }
  /** @param {T.SegmentRecord} value @param {string} [source] @param {T.ShotContext} [context] */ segment(value, source, context) {
    const allCast = context?.cast ?? this.projectCast(value.project_id)
    const characters = this.shotCharacterIds(value, source, allCast, context).flatMap(id => {
      const base = context ? context.castById.get(id) : allCast.find(item => item.id === id)
      if (!base) return []
      const cast = this.shotCast(base, value)
      // Only use the single figure extracted from this exact sheet, never another look's portrait.
      const sheet = cast.face_media_id && this.store.get(cast.face_media_id)
      const portrait = sheet?.url && sheet.url === cast.face_url && sheet.full_body_url
      return [{...cast,...(portrait ? {video_identity_url:portrait} : {}),
        link_source:value.manual_character_ids?.includes(id) ? 'MANUAL' : 'SCRIPT'}]
    })
    const videos = this.store.list('video',value.id)
    const scene = value.scene_version_id && this.store.get(value.scene_version_id)
    const activeVideo = videos.find(item => (item.billing_mode === 'LOCAL_H3' || item.cloud_h3_provider)
      && ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(item.status))
    const videoSettings = value.video_settings_json || value.video_settings || {}
    const reference = this.store.get(videoSettings.video_reference_asset_id || videoSettings.videoReferenceAssetId)
    return {...value,video_prompt:this.cleanShotPrompt(value.video_prompt),description:this.cleanShotPrompt(value.description),
      characters,scene:scene?{...scene,name:this.store.get(scene.scene_id)?.name}:null,video:videos.find(item=>item.id===value.current_video_id)||null,
      pending_local_video:activeVideo, draft_video_reference:reference?{...reference,media_asset_id:reference.id}:null}
  }
  /** @param {string} id @returns {T.EpisodeView} */ episode(id) {
    const episode = this.require(id,'episode'), project = this.project(episode.project_id)
    const context = {
      cast: project.cast,
      castById: new Map(project.cast.map(cast => [cast.id, cast])),
      shotAssets: this.store.get('workbench-' + id)?.data?.shotAssets,
    }
    const segments = this.store.list('segment', id).sort((a,b) => a.segment_index - b.segment_index)
      .map(item => this.segment(item, undefined, context))
    const jobs = this.store.list('job', id)
    return {...episode, project, cast:project.cast, styles:project.styles, segments, jobs, storyboards:[],
      cover_posters:this.store.list('cover', id).reverse(), generation_gate:{ready:true, reasons:[]},
      latest_export:jobs.findLast(item=>item.job_type==='VIDEO_EXPORT' && (!item.payload_json?.export_range || ['PENDING','RUNNING'].includes(item.status))) || null}
  }
  /** @param {string} episodeId @param {string} mediaId @param {T.CoverOptions} [input] */ bindEpisodeCover(episodeId, mediaId, { title = undefined, frameTime = undefined } = {}) {
    const episode = this.require(episodeId, 'episode')
    const media = this.require(mediaId, 'media')
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(media.mime_type) || !media.url) {
      throw Object.assign(new Error('封面必须使用可用的图片'), { status: 422 })
    }
    const latest = this.store.list('cover', episodeId).at(-1)
    if (latest?.source_media_id === mediaId) return latest
    return this.store.put('cover', {
      episode_id: episodeId,
      project_id: episode.project_id,
      source_media_id: media.id,
      url: media.url,
      title: requireText(title || this.require(episode.project_id, 'project').title, '封面标题', 120),
      ...(Number.isFinite(frameTime) ? { frame_time_seconds: frameTime } : {}),
    }, episodeId)
  }
  /** @param {string} kind */ library(kind, compact = false) {
    const items = this.store.list(kind).map(item => ({
      ...item, versions:this.store.list(kind + '-version', item.id), projects:[],
    }))
    if (kind === 'style' || !items.length) return items

    const byVersion = new Map()
    for (const item of items) {
      for (const version of item.versions) byVersion.set(version.id, item)
    }
    const projects = new Map()
    const links = this.store.list(kind === 'character' ? 'cast' : 'segment')
    for (const link of links) {
      const item = byVersion.get(kind === 'character' ? link.character_version_id : link.scene_version_id)
      if (!item) continue
      if (!projects.has(link.project_id)) {
        const project = this.store.get(link.project_id, 'project')
        projects.set(link.project_id, compact && project ? {id:project.id, title:project.title} : project)
      }
      const project = projects.get(link.project_id)
      if (project && (!compact || !item.projects.includes(project))) item.projects.push(project)
    }
    return items
  }
  /** @param {T.DocumentInput} body @param {(episode: T.EpisodeView) => T.EpisodeView} [initialize] */ createProject(body, initialize) {
    return this.store.transaction(()=>{
      let styleVersionId
      if (body.stylePresetKey) {
        const preset = this.store.list('style').find(item=>item.preset_key===body.stylePresetKey)
        if (preset) styleVersionId = this.store.list('style-version',preset.id)[0]?.id
      } else if (body.styleVersionId) {
        styleVersionId = this.require(body.styleVersionId,'style-version').id
      }
      const project = this.store.put('project',{
        ...snake(body), title:requireText(body.title,'项目名称',120), summary:body.summary||'',
        genre:body.genre||'剧情短剧', status:'DRAFT', active_step:'script', aspect_ratio:body.aspectRatio||'16:9',
        target_duration_seconds:Number(body.targetDurationSeconds)||60, segment_duration_seconds:Number(body.segmentDurationSeconds)||8,
        entry_mode:body.entryMode||'IMPORT', ...(styleVersionId ? {active_style_version_id:styleVersionId} : {}),
      })
      const episode = this.createEpisode(project.id,'第1集')
      return initialize ? initialize(episode) : episode
    })
  }
  /** @param {string} projectId @param {string} title */ createEpisode(projectId,title) {
    this.require(projectId,'project')
    const number = this.store.count('episode', projectId) + 1
    const episode = this.store.put('episode', {project_id:projectId, title:title || `第${number}集`,
      episode_no:number, script:'', status:'DRAFT'}, projectId)
    return this.episode(episode.id)
  }
  /** @param {string} projectId @param {string} ratio @param {string} previousRatio */ saveProjectAspectRatio(projectId, ratio, previousRatio) {
    if (!projectAspectRatios.includes(ratio)) throw Object.assign(new Error('请选择有效的项目画幅'), { status: 422 })
    return this.store.transaction(() => {
      const project = this.require(projectId, 'project')
      const currentRatio = project.aspect_ratio || '16:9'
      if (currentRatio !== ratio && currentRatio !== previousRatio) {
        throw Object.assign(new Error('项目画幅已更新，请重新提出修改要求'), { status: 409 })
      }
      if (project.aspect_ratio !== ratio) this.store.put('project', { ...project, aspect_ratio: ratio })
      for (const episode of this.store.list('episode', projectId)) {
        const workbench = this.store.get('workbench-' + episode.id)
        const film = workbench?.data?.film
        if (!film?.ratio || film.ratio === ratio) continue
        this.store.put('workbench', {
          ...workbench, revision: workbench.revision + 1,
          data: { ...workbench.data, film: { ...film, ratio } },
        }, episode.id)
      }
    })
  }
  /** @param {string} episodeId @param {T.DocumentInput} body */ saveScript(episodeId,body) {
    const episode=this.require(episodeId,'episode')
    this.store.put('episode',{...episode,script:String(body.content||'')},episode.project_id)
    return {content:String(body.content||''),saved:true}
  }
  /** @param {string} projectId @param {T.CastInput[]} characters */ mergeCast(projectId, characters) {
    /** @type {T.CastMemberRecord[]} */ const cast = this.store.list('cast',projectId)
    for (const {name, aliases, description, role, looks = [], referenceVersionId} of characters) {
      const existing = cast.find(item => item.extracted_name === name)
        || cast.find(item => aliases.includes(item.extracted_name) || castNames(item).includes(name))
      const appearance = new Map((existing?.looks || []).map(look=>[look.name,look]))
      for (const {name, description, character_version_id, face_media_id} of looks) {
        const previous = appearance.get(name)
        appearance.set(name,{id:randomUUID(),...previous,name,description,
          ...(character_version_id ? {character_version_id,face_media_id} : {})})
      }
      const saved = this.store.put('cast',{
        ...existing, project_id:projectId, extracted_name:existing?.extracted_name || name,
        aliases:[...new Set([...castNames(existing || {}),name,...aliases])].filter(alias => alias !== (existing?.extracted_name || name)),
        description:description || existing?.description || '', role_type:role,
        ...(referenceVersionId ? { character_version_id: referenceVersionId } : {}),
        ...(appearance.size ? {looks:[...appearance.values()]} : {}),
      },projectId)
      if (existing) cast[cast.indexOf(existing)] = saved
      else cast.push(saved)
    }
    return cast
  }
  /** @param {string} episodeId @param {T.ScriptInput} input */ applyInitialScript(episodeId, { script, characters, title, expectedTitle, targetSeconds, preferredSeconds }) {
    return this.store.transaction(() => {
      const episode = this.require(episodeId,'episode')
      const project = this.require(episode.project_id,'project')
      this.mergeCast(project.id, characters)
      this.store.put('episode',{...episode,script,status:'APPROVED',analysis_method:'AI_SCRIPT'},project.id)
      this.store.put('project',{
        ...project,status:'ANALYZED',active_step:'assets',
        target_duration_seconds:targetSeconds,segment_duration_seconds:preferredSeconds,
        ...(title && project.title === expectedTitle ? { title } : {}),
      })
      return { content:script, character_count:characters.length }
    })
  }
  /** @param {string} episodeId @param {T.CastInput[]} characters @param {string} adjustment */ applyCastReview(episodeId, characters, adjustment) {
    const episode = this.require(episodeId,'episode')
    return this.store.transaction(() => {
      this.store.put('revision',{episode_id:episodeId,scope:'assets',label:'调整角色设定前',snapshot:this.episode(episodeId),include_shots:true},episodeId)
      const cast = this.mergeCast(episode.project_id, characters)
      const reviewedLooks = new Map(characters.filter(item=>item.looks?.length).flatMap(item=>{
        const person = cast.find(value=>castNames(value).includes(item.name))
        return person ? [[person.id,item.looks.map(look=>({...look,id:person.looks.find(item=>item.name===look.name).id}))]] : []
      }))
      for (const shot of this.store.list('segment',episodeId)) {
        const source = [shot.script_text, shot.description, shot.dialogue, shot.video_prompt].filter(Boolean).join('\n')
        const added = shotPromptMentionedCharacterIds(source,cast)
        const characterIds = [...new Set([...(shot.character_ids || []),...added])]
        const characterLookIds = {...shot.character_look_ids}
        for (const id of characterIds) {
          const look = reviewedLooks.get(id)?.find(item=>item.shotNumbers?.includes(shot.segment_index))
          if (look) characterLookIds[id] = look.id
        }
        if (characterIds.length !== (shot.character_ids || []).length || JSON.stringify(characterLookIds)!==JSON.stringify(shot.character_look_ids || {})) {
          this.saveSegment(shot.id,{characterIds,characterLookIds})
        }
      }
      this.store.put('episode',{...episode,cast_revision_request:adjustment},episode.project_id)
      const pendingLookCount = cast.flatMap(item=>this.cast(item).looks).filter(look=>!characterReferenceUrl(look)).length
      return {character_count:characters.length,pending_look_count:pendingLookCount}
    })
  }
  /** @param {string} episodeId @param {T.DocumentInput} body */ analyze(episodeId,body) {
    const episode=this.require(episodeId,'episode')
    const segments=splitScript(body.content||episode.script,body.segmentDurationSeconds)
    this.store.transaction(()=>{
      const previous=this.episode(episodeId)
      this.store.put('revision',{
        episode_id:episodeId,scope:'script',content:previous.script,snapshot:previous,
        title:'拆分前的剧本',include_shots:true,workbench:this.store.get('workbench-'+episodeId),
      },episodeId)
      for(const segment of previous.segments)this.store.delete(segment.id)
      const cast=this.store.list('cast',episode.project_id)
      for(const segment of segments){
        const names=segment.dialogue.split('\n').map(line=>line.match(/^([^：:]+)[：:]/)?.[1]).filter(name=>name&&name!=='台词')
        for(const name of names)if(!cast.some(item=>item.extracted_name===name))cast.push(this.store.put('cast',{project_id:episode.project_id,extracted_name:name,description:'',role_type:'MAJOR'},episode.project_id))
        segment.character_ids=shotPromptMentionedCharacterIds(segment.video_prompt,cast)
        this.store.put('segment',{...segment,episode_id:episodeId,project_id:episode.project_id},episodeId)
      }
      this.store.put('episode',{...episode,script:body.content||episode.script,status:'APPROVED',analysis_method:'LOCAL_PARAGRAPHS'},episode.project_id)
      const project = this.require(episode.project_id,'project')
      this.store.put('project',{...project,active_step:'assets',status:'ANALYZED',entry_mode:'IMPORT'})
    })
    return this.store.put('job',{job_type:'SCRIPT_ANALYSIS',status:'DONE',progress:100,message:`已按场次和段落拆分 ${segments.length} 个镜头`,result_json:{segment_count:segments.length,method:'LOCAL_PARAGRAPHS'}},episodeId)
  }
  /** @param {string} episodeId @param {T.StoryboardInput} input */ applyStoryboard(episodeId, {script, characters = undefined, shots, adjustment = undefined, targetSeconds, preferredSeconds, method = 'AI_STORYBOARD', expected = undefined}) {
    return this.store.transaction(() => {
      const previous = this.episode(episodeId)
      const episode = this.require(episodeId,'episode')
      const projectId = episode.project_id
      const rewritesScript = Boolean(characters)
      if (expected) {
        if (previous.segments.length === shots.length && previous.segments.every((shot, i) => shot.id === shots[i].id)) return
        if (previous.script !== expected.script || shotLayout(previous.segments) !== expected.layout) {
          throw Object.assign(new Error('预览后剧本或分镜有改动，请重新生成整集预览'), {status:409})
        }
        const active = new Set(['PENDING','QUEUED','RUNNING','SUBMITTED','SUBMITTING'])
        if (this.store.list('job',episodeId).some(item => active.has(item.status))
            || previous.segments.some(shot => this.store.list('video',shot.id).some(item => active.has(item.status)))) {
          throw Object.assign(new Error('本集有生成任务正在进行，完成后可重试'), {status:409})
        }
      }
      this.store.put('revision',{
        episode_id:episodeId,scope:rewritesScript||expected?'script':'shots',content:previous.script,snapshot:previous,
        label:expected?'整集重做前的剧本与分镜':rewritesScript?'AI 创作前的剧本与分镜':'重新提取前的分镜',
        ...(expected ? {restore_target_duration:true} : {}),
        include_shots:true,workbench:this.store.get('workbench-'+episodeId),
      },episodeId)
      const cast = rewritesScript ? this.mergeCast(projectId,characters) : previous.cast
      const byName = characterNameIndex(cast)
      const sceneKey = /** @param {string} location @param {string} time */ (location, time) => (location + (time || '')).replace(/[\s/／·]+/gu, '')
      const sceneBindings = new Map()
      for (const shot of previous.segments) {
        if (!shot.scene_version_id || !shot.scene) continue
        const key = sceneKey(shot.location || '',shot.time_of_day)
        if (!sceneBindings.has(key)) sceneBindings.set(key,new Set())
        sceneBindings.get(key).add(shot.scene_version_id)
      }
      for (const shot of previous.segments) this.store.delete(shot.id)
      for (const {cast_names, ...shot} of shots) {
        const bindings = sceneBindings.get(sceneKey(shot.location,shot.time_of_day))
        const people = new Set(cast_names.map(name => byName.get(name)))
        this.store.put('segment',{
          ...shot,video_prompt:this.cleanShotPrompt(shot.video_prompt),description:this.cleanShotPrompt(shot.description),
          episode_id:episodeId,project_id:projectId,status:'DRAFT',
          scene_version_id:bindings?.size === 1 ? [...bindings][0] : null,
          character_ids:cast.filter(item => people.has(item)).map(item => item.id),
        },episodeId)
      }
      this.store.put('episode',{
        ...episode,script,status:'APPROVED',analysis_method:method,
        ...(rewritesScript ? {script_revision_request:adjustment || ''} : {}),
      },projectId)
      const project = this.require(projectId,'project')
      this.store.put('project',{
        ...project,target_duration_seconds:targetSeconds,segment_duration_seconds:preferredSeconds,
        ...(rewritesScript ? {active_step:'assets',status:'ANALYZED'} : {active_step:'storyboard'}),
      })
      return {content:script,segment_count:shots.length,method}
    })
  }
  /** @param {string} episodeId @param {string} afterSegmentId @param {T.ShotDraft[]} drafts @param {string[] | string} expectedLayout */ insertShots(episodeId, afterSegmentId, drafts, expectedLayout) {
    return this.store.transaction(() => {
      const previous = this.episode(episodeId)
      const anchorIndex = previous.segments.findIndex(shot=>shot.id===afterSegmentId)
      const expectedIds = Array.isArray(expectedLayout) ? expectedLayout : /** @type {[string, string][]} */ (JSON.parse(expectedLayout)).map(([id]) => id)
      if (anchorIndex < 0 || expectedIds.length !== previous.segments.length
          || previous.segments.some((shot, i) => shot.id !== expectedIds[i])) {
        throw Object.assign(new Error('分镜已变化，请重新确认插入位置'),{status:409})
      }
      if (!Array.isArray(drafts) || !drafts.length || previous.segments.length+drafts.length>200
        || drafts.some(item=>!Number.isInteger(item?.duration) || item.duration<1 || item.duration>30)) {
        throw Object.assign(new Error('新增分镜数量或时长无效'),{status:422})
      }
      this.snapshotShots(previous, '插入分镜前')
      const ids = this.insertShotRows(previous, anchorIndex, drafts)
      this.insertFilmClips(episodeId, ids)
      return ids
    })
  }
  /** @param {T.EpisodeView} previous @param {string} label */ snapshotShots(previous, label) {
    this.store.put('revision', { episode_id:previous.id, scope:'shots', content:previous.script,
      snapshot:previous, label, include_shots:true, workbench:this.store.get('workbench-'+previous.id) }, previous.id)
  }
  // Caller owns the transaction, revision and timeline policy.
  /** @param {T.EpisodeView} previous @param {number} anchorIndex @param {T.ShotDraft[]} drafts */ insertShotRows(previous, anchorIndex, drafts) {
    const episodeId = previous.id
    const anchor = previous.segments[anchorIndex]
    const cast = this.store.list('cast',previous.project_id)
    const ids = drafts.map(({text,duration,speakers},index)=>{
      text = requireText(this.cleanShotPrompt(text),'分镜提示词',4000)
      /** @type {Omit<T.SegmentRecord, 'id'>} */ const shot = {
        episode_id:episodeId,project_id:previous.project_id,segment_index:anchorIndex+index+2,
        scene_key:anchor.scene_key,scene_order:anchor.scene_order,location:anchor.location,
        time_of_day:anchor.time_of_day,scene_version_id:anchor.scene_version_id,status:'DRAFT',
        duration_seconds:duration,video_prompt:text,description:text,
        dialogue:shotPromptDialogue(text,cast,speakers).map(({speaker,line})=>`${speaker}：${line}`).join('\n'),
      }
      shot.character_ids = shotPromptCharacterIds(text,shot,cast,[])
      shot.character_look_ids = Object.fromEntries(Object.entries(anchor.character_look_ids || {})
        .filter(([id])=>shot.character_ids.includes(id)))
      return this.store.put('segment',shot,episodeId).id
    })
    for (const [index,shot] of previous.segments.entries()) {
      if (index <= anchorIndex) continue
      this.store.put('segment',{...this.require(shot.id,'segment'),segment_index:index+1+ids.length},episodeId)
    }
    return ids
  }
  /** @param {T.SceneRevision} input @param {string} nextScript */ reviseScene({ episodeId, drafts, existing, layoutBefore, scriptBefore }, nextScript) {
    return this.store.transaction(() => {
      const previous = this.episode(episodeId)
      if (shotLayout(previous.segments) !== layoutBefore || (previous.script || '') !== scriptBefore) {
        throw Object.assign(new Error('剧本或分镜已变更，请重新预览整场'), { status:409 })
      }
      this.snapshotShots(previous, '更新整场分镜前')
      for (const { id, text, duration } of drafts.slice(0, existing)) {
        const shot = this.require(id, 'segment')
        this.saveSegment(id, { durationSeconds:duration, videoPrompt:text, description:text,
          dialogue:shotPromptDialogue(text, previous.cast, readStoredShotDialogue(shot.dialogue).map(row => row.speaker))
            .map(({speaker,line}) => speaker + '：' + line).join('\n') })
      }
      const anchorIndex = previous.segments.findIndex(item => item.id === drafts[existing - 1].id)
      const insertedIds = drafts.length > existing ? this.insertShotRows(previous, anchorIndex, drafts.slice(existing)) : []
      // Keep saved cuts unchanged. Mark new shots as known so reopening won't ripple existing edits.
      const workbench = this.store.get('workbench-' + episodeId)
      const film = workbench?.data?.film
      if (insertedIds.length && Array.isArray(film?.clips)) {
        for (const id of insertedIds) {
          this.store.put('segment', { ...this.require(id, 'segment'), film_bypassed:true }, episodeId)
        }
        const storyboardIds = [...(film.storyboardIds || previous.segments.map(item => item.id)), ...insertedIds]
        this.store.put('workbench', { ...workbench, revision:workbench.revision + 1,
          data:{ ...workbench.data, film:{ ...film, storyboardIds } } }, episodeId)
      }
      if (nextScript) this.saveScript(episodeId, { content:nextScript })
      return insertedIds
    })
  }
  /** @param {string} episodeId @param {T.StoreDocument[]} after @param {T.StoreDocument[]} [before] */ applySceneLayout(episodeId, after, before) {
    return this.store.transaction(() => {
      const shots = this.store.list('segment', episodeId).sort((a, b) => a.segment_index - b.segment_index)
      const current = sceneLayout(shots)
      if (!Array.isArray(after) || after.length !== shots.length || shots.some((shot, i) => shot.id !== after[i]?.id)) {
        throw Object.assign(new Error('分镜或镜序已变化，请重新分场'), { status: 409 })
      }
      if (JSON.stringify(current) === JSON.stringify(after)) return
      if (before && JSON.stringify(current) !== JSON.stringify(before)) {
        throw Object.assign(new Error('预览后分场有变化，请重新分场'), { status: 409 })
      }
      this.store.put('revision', {
        episode_id: episodeId, scope: 'shots', label: before ? '调整分场前' : '恢复分场前',
        scene_layout: current, data: { segments: shots },
      }, episodeId)
      for (const [i, shot] of shots.entries()) {
        const { scene_key, scene_order } = after[i]
        if (shot.scene_key !== scene_key || shot.scene_order !== scene_order) {
          this.store.put('segment', { ...shot, scene_key, scene_order }, episodeId)
        }
      }
    })
  }
  /** @param {string} episodeId @param {T.OrderInput} input */ reorderSegments(episodeId, { segmentIds, expectedOrder }) {
    return this.store.transaction(() => {
      const current = this.require(episodeId, 'episode')
      const shots = this.store.list('segment', episodeId).sort((a, b) => a.segment_index - b.segment_index)
      const matchesOrder = /** @param {string[]} ids */ ids => Array.isArray(ids) && ids.length === shots.length
        && shots.every((shot, index) => shot.id === ids[index])
      if (matchesOrder(segmentIds)) return this.episode(episodeId)
      if (!matchesOrder(expectedOrder)) {
        throw Object.assign(new Error('分镜顺序已变化，请重新拖动'), { status: 409 })
      }
      const byId = new Map(shots.map(shot => [shot.id, shot]))
      if (!Array.isArray(segmentIds) || segmentIds.length !== shots.length
        || new Set(segmentIds).size !== shots.length || segmentIds.some(id => !byId.has(id))) {
        throw Object.assign(new Error('分镜顺序无效'), { status: 422 })
      }
      this.store.put('revision', {
        episode_id: episodeId, scope: 'shots', label: '调整分镜顺序前', content: current.script,
        snapshot: this.episode(episodeId), include_shots: true, workbench: this.store.get('workbench-' + episodeId),
      }, episodeId)
      for (const [index, id] of segmentIds.entries()) {
        const shot = byId.get(id)
        if (shot.segment_index !== index + 1) this.store.put('segment', { ...shot, segment_index: index + 1 }, episodeId)
      }
      return this.episode(episodeId)
    })
  }
  /** @param {string} kind @param {T.DocumentInput} body */ createLibrary(kind,body,withinTransaction=false) {
    const data=snake(body), name=requireText(body.name,kind==='character'?'角色名称':'素材名称',120)
    const create = () => {
      const item=this.store.put(kind,{...data,name,description:body.description||'',aliases:body.aliases||[],is_preset:false})
      this.version(kind,item.id,{...body,identityPrompt:body.identityPrompt||body.description,referenceUrl:body.referenceUrl})
      return this.library(kind).find(value=>value.id===item.id)
    }
    return withinTransaction ? create() : this.store.transaction(create)
  }
  /** @param {string} kind @param {string} id @param {T.DocumentInput} body */ version(kind,id,body) {
    this.require(id,kind)
    return this.store.put(kind+'-version',{...snake(body),[kind+'_id']:id,version_no:this.store.list(kind+'-version',id).length+1,status:'DRAFT'},id)
  }
  /** @param {string} id @param {T.DocumentInput} body */ saveSegment(id,body) {
    /** @type {T.SegmentRecord} */ const current=this.require(id,'segment')
    const patch = snake(body)
    if (typeof patch.description === 'string') patch.description = this.cleanShotPrompt(patch.description)
    if (typeof patch.video_prompt === 'string') {
      patch.video_prompt = this.cleanShotPrompt(patch.video_prompt)
      const cast = this.store.list('cast',current.project_id)
      const nextMentions = shotPromptMentionedCharacterIds(patch.video_prompt, cast)
      if (patch.manual_character_ids === undefined) {
        patch.manual_character_ids = (current.manual_character_ids || []).filter(cid => nextMentions.includes(cid))
      }
      if (patch.character_ids === undefined) {
        const excluded = this.excludedShotCharacters(current)
        patch.character_ids = nextMentions.filter(cid => !excluded.includes(cid))
      }
      if (patch.video_prompt !== current.video_prompt) {
        const speakers = readStoredShotDialogue(current.dialogue).map(item => item.speaker)
        patch.dialogue ??= shotPromptDialogue(patch.video_prompt,cast,speakers).map(({speaker,line})=>`${speaker}：${line}`).join('\n')
      }
    }
    const save = () => this.segment(this.store.put('segment',{...current,...patch},current.episode_id))
    if (patch.film_bypassed !== false || current.film_bypassed !== true) return save()
    return this.store.transaction(() => {
      const updated = save()
      this.insertFilmClips(current.episode_id, [id])
      return updated
    })
  }
  /** @param {string} episodeId @param {string[]} segmentIds */ insertFilmClips(episodeId, segmentIds) {
    const workbench = this.store.get('workbench-'+episodeId)
    if (!Array.isArray(workbench?.data?.film?.clips)) return
    const shots = this.store.list('segment',episodeId).sort((a,b)=>a.segment_index-b.segment_index)
    const clips = [...workbench.data.film.clips]
    for (const id of segmentIds) {
      const index = shots.findIndex(shot=>shot.id===id)
      if (index<0 || clips.some(clip=>clip.segmentId===id)) continue
      const following = new Set(shots.slice(index+1).map(shot=>shot.id))
      const before = clips.findIndex(clip=>following.has(clip.segmentId))
      clips.splice(before<0 ? clips.length : before,0,{
        id,segmentId:id,kind:'video',start:0,end:shots[index].duration_seconds || 8,
        full:false,speed:1,volume:1,muted:false,
      })
    }
    if (clips.length===workbench.data.film.clips.length) return
    this.store.put('workbench',{
      ...workbench,revision:workbench.revision+1,
      data:{...workbench.data,film:{...workbench.data.film,clips,revision:randomUUID(),
        storyboardIds:shots.map(shot=>shot.id)}},
    },episodeId)
  }
  /** @param {string} episodeId @param {T.DocumentInput} body @param {T.SegmentRecord} [copy] */ newSegment(episodeId,body,copy) {
    const episode=this.require(episodeId,'episode'),segments=this.episode(episodeId).segments
    const at=body.afterSegmentId ? segments.findIndex(item=>item.id===body.afterSegmentId)+1 : segments.length
    /** @type {T.SegmentRecord} */ const fresh={...(copy||{}),id:randomUUID(),episode_id:episodeId,project_id:episode.project_id,segment_index:at+1,scene_key:copy?.scene_key||segments[at-1]?.scene_key||'scene-1',scene_order:copy?.scene_order||segments[at-1]?.scene_order||1,location:copy?.location||segments[at-1]?.location||'',duration_seconds:body.durationSeconds||copy?.duration_seconds||8,video_prompt:copy?.video_prompt||'',description:copy?.description||'',dialogue:copy?.dialogue||'',character_ids:copy?.character_ids||[],current_video_id:null,status:'DRAFT'}
    fresh.video_prompt = this.cleanShotPrompt(fresh.video_prompt)
    fresh.description = this.cleanShotPrompt(fresh.description)
    delete fresh.video;delete fresh.scene;delete fresh.characters
    this.store.transaction(() => {
      segments.slice(at).forEach((item,index) => this.saveSegment(item.id,{segmentIndex:at+index+2}))
      if (copy) {
        const versions = this.store.list('video',copy.id)
          .filter(video => video.output_url && ['SUCCEEDED', 'STALE'].includes(video.status))
        const current = versions.find(video => video.id === copy.current_video_id) || versions.at(-1)
        for (const version of versions) {
          const video = {
            ...version, id: randomUUID(), segment_id: fresh.id, episode_id: episodeId,
            project_id: fresh.project_id, copied_from_video_id: version.id,
          }
          delete video.provider_task_id
          delete video.job_id
          delete video.local_h3_config
          delete video.local_h3_checkpoints
          this.store.put('video', video, fresh.id)
          if (version === current) {
            fresh.current_video_id = video.id
            fresh.status = 'READY'
          }
        }
      }
      this.store.put('segment',fresh,episodeId)
      this.insertFilmClips(episodeId,[fresh.id])
    })
    return copy ? this.segment(fresh) : this.episode(episodeId)
  }
}
module.exports = { Domain, splitScript, snake, requireText, shotLayout, characterReferenceUrl, projectAspectRatios }
