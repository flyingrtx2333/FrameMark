const {randomUUID}=require('node:crypto')
const {readAdjustment,layerDefaults}=require('../film-adjustment.mjs')
const {captionTimeline}=require('../film-timeline-captions.cjs')
const {sec}=require('./sources.cjs')

function adjustmentFields(raw){
  if(raw.adjustment==null&&!raw.adjustmentOnly)return {}
  const values=raw.adjustment,parsed=readAdjustment(values)
  if(!parsed||!Object.keys(values).length||raw.reviewOnly)throw Error('请指定调整图层参数并启用导出')
  for(const key of Object.keys(values)){
    if(!Object.hasOwn(layerDefaults,key)||parsed[key]!==values[key])throw Error('调整图层参数无效 · '+key)
  }
  return {adjustmentOnly:raw.adjustmentOnly!==false,adjustment:values,layerScope:raw.layerScope==='all'?'all':'export'}
}

function setLayer(film,action,part){
  const layer=readAdjustment({...film.adjustment,...action.adjustment})
  delete layer.clipIds
  if(action.layerScope!=='all'&&film.exportRange)layer.clipIds=part.filter(c=>c.kind!=='color').map(c=>c.id)
  film.adjustment=layer
}

async function lockedEdit(ctx,action){
  const {episode,fps}=ctx
  if(!ctx.film?.clips?.length)throw Error('请先保存剪辑时间线')
  const film=structuredClone(ctx.film)
  const previous=episode.jobs?.findLast(j=>j.job_type==='VIDEO_EXPORT'&&j.status==='DONE'&&
    j.payload_json?.film_revision===film.revision&&j.result_json?.timeline?.length)?.result_json
  const report=previous?.edit_report
  const {inputs}=await captionTimeline(ctx,film)
  const range=film.exportRange
  const rows=inputs.filter(i=>!range||i.firstFrame<Math.round(range.end*fps)&&i.firstFrame+Math.round(i.length*fps)>Math.round(range.start*fps))
  if(!rows.some(i=>i.clip.kind!=='color'))throw Error('导出范围内没有可调画面')
  setLayer(film,action,rows.map(i=>i.clip))
  film.revision=randomUUID()
  const plan=structuredClone(report?.plan)||{cuts:rows.map(i=>({shot:i.clip.kind==='color'?'black':i.clip.id})),frame:'source',audio:[]}
  plan.name=action.versionName||'全局调整 · '+film.adjustment.stock
  plan.adjustment=film.adjustment
  return {film,plan,previous,report}
}

// Audit against the saved cut lengths, never run the edit planner on a grade-only pass.
function reviewTiming(plan,timeline){
  let time=0
  const cuts=timeline.map((row,i)=>{
    const start=time
    time+=row.duration_seconds
    return {...plan.cuts[i],start,end:time,duration:row.duration_seconds,black:plan.cuts[i]?.shot==='black'}
  })
  return {length:sec(time),silence:cuts.at(-1).black?cuts.at(-1).duration:0,cuts,cues:plan.audio||[],captions:plan.captions||[]}
}
module.exports={adjustmentFields,setLayer,lockedEdit,reviewTiming}
