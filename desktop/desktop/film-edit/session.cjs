const fs=require('node:fs/promises')
const path=require('node:path')
const {collect}=require('./sources.cjs')
const {searchLibrary}=require('./library.cjs')
const {direct,review}=require('./planner.cjs')
const {assemble}=require('./timeline.cjs')
const {lockedEdit,reviewTiming,setLayer}=require('./adjustment.cjs')
const {audit}=require('./audit.cjs')
const {saveTimeline}=require('../film-timeline-captions.cjs')
const {filmBypassKey}=require('../film-shot-participation.mjs')

async function render(ctx,edit){
  const {directory,ffmpeg,episode,store,update}=ctx
  const film=edit.film||await assemble(ctx,edit.plan,edit.validated)
  if(ctx.layerAction&&!edit.film){
    setLayer(film,ctx.layerAction,film.clips.slice(edit.plan.first-1,edit.plan.first-1+edit.validated.cuts.length))
    edit.plan.adjustment=film.adjustment
  }
  // The renderer can read generated takes without publishing a half-finished draft.
  const media=[]
  const staged={
    get:(...args)=>store.get(...args),
    list:(kind,id)=>kind==='film-asset'&&id===episode.id?
      [...store.list(kind,id),...ctx.pending.map(x=>x.asset)]:store.list(kind,id),
    put:(kind,item)=>{
      if(kind!=='media')throw Error('意外的导出记录')
      media.push(item)
      ctx.files.add(path.join(directory,'media',path.basename(item.url)))
    }
  }
  const output=await ctx.scheduledExport({directory,ffmpeg,episode,film,store:staged,
    onProgress:({message,progress})=>update({message,progress:55+Math.round(progress*.32)})})
  update({message:'检查帧数、画幅、原声和静音',progress:89})
  if(edit.film)edit.validated=reviewTiming(edit.plan,edit.previous?.timeline||output.timeline)
  const result=await audit(ctx,output,edit.plan,edit.validated,film)
  if(edit.film){
    result.metrics.sync=edit.report?.metrics?.sync||[]
    if(result.metrics.visual.issues.length)throw Error(result.metrics.visual.issues.join('，'))
  }
  if(film.adjustment)result.metrics.adjustment=film.adjustment
  return {film,output,media,...result}
}

async function editFilm(ctx,action){
  const {store,episode,signal,update}=ctx
  ctx.constraints=action.constraints
  let edit
  if(action.adjustmentOnly){
    update({message:'锁定时间线 · 全局调整图层',progress:15})
    edit=await lockedEdit(ctx,action)
  }else{
    const evidence=await collect(ctx,action)
    await searchLibrary(ctx,action,evidence)
    ctx.evidence=evidence
    if(action.adjustment)ctx.layerAction=action
    edit=await direct(ctx,action,evidence)
  }
  let result=await render(ctx,edit)
  const reviews=[]
  for(let i=0;i<=3;i++){
    update({message:'审看剪辑成片',progress:93})
    const r=await review(ctx,edit.film?{...action,reviewOnly:true}:action,edit.plan,result.output,edit.validated,result.metrics,i)
    reviews.push({notes:r.notes,audioNotes:r.audioNotes,changes:r.changed,audioChanges:r.audioChanged,captionChanges:r.captionChanged,issues:r.issues,alignment:result.metrics.repairs})
    if(!r.next)break
    edit=r.next
    update({message:'返修'+[r.changed.length&&'画面 '+r.changed.join('、'),r.audioChanged.length&&'音频 '+r.audioChanged.join('、'),r.captionChanged.length&&'字幕 '+r.captionChanged.join('、')].filter(Boolean).join(' · '),progress:94})
    result=await render(ctx,edit)
  }
  const {film,output,metrics}=result
  metrics.preflightCorrections=ctx.rejections||[]
  const name=String(edit.plan.name||'精剪成片').slice(0,80)
  const ids=new Set([...film.clips,...film.audio].map(c=>c.mediaId))
  const pending=ctx.pending.filter(({asset})=>ids.has(asset.id))
  const credits=edit.report?.credits||[...new Set(edit.validated.cues.map(c=>c.source?.asset?.credit).filter(Boolean))]
  signal.throwIfAborted()
  const payload={agent_edit:true,videos:episode.segments.filter(s=>!s.film_bypassed&&s.video?.output_url).map(s=>({video_id:s.video.id})),
    export_range:film.exportRange,film_bypass_key:filmBypassKey(episode.segments),film_revision:film.revision}
  saveTimeline(ctx,ctx.film,film,'助手精剪前',()=>{
    for(const {media,asset} of pending){
      store.put('media',media)
      store.put('film-asset',asset,episode.id)
    }
    for(const item of result.media)store.put('media',item)
    update({message:'保存剪辑',progress:99,payload_json:payload})
  },name+' · '+output.duration_seconds+' 秒')
  for(const item of result.media)ctx.files.delete(path.join(ctx.directory,'media',path.basename(item.url)))
  for(const {asset} of pending)ctx.files.delete(path.join(ctx.directory,'media',path.basename(asset.url)))
  const bindings={...edit.report?.bindings}
  if(!edit.film)for(const {source} of [...edit.validated.cuts,...edit.validated.cues]){
    if(source)bindings[source.id]=(source.video||source.asset).id
  }
  return {...output,edit_report:{metrics,reviews,credits,bindings,inputs:ctx.receipts,source_sheets:ctx.images,plan:edit.plan}}
}
function startEdit(deps,action){
  const {episode,store,job}=deps
  const film=store.get('workbench-'+episode.id,'workbench')?.data?.film
  return job(episode.id,action.reviewOnly?'FILM_AV_REVIEW':'VIDEO_EXPORT',async(initial,update,signal)=>{
    const temp=await fs.mkdtemp(path.join(deps.directory,'edit-'))
    const files=new Set()
    const ctx={...deps,film,temp,files,signal,update,pending:[],receipts:[],takes:new Map(),ratio:film?.ratio||episode.project.aspect_ratio||'16:9',
      fps:film?.fps||30,edge:film?.targetShortEdge||1080}
    try{
      if(action.reviewOnly)return await require('./review-export.cjs').reviewExport(ctx,action)
      return await editFilm(ctx,action)
    }
    finally{
      await Promise.allSettled([...files].map(file=>fs.unlink(file)))
      await fs.rm(temp,{force:true,recursive:true})
    }
  },{agent_edit:true})
}
module.exports={startEdit}
