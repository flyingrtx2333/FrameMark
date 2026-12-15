const {createHash,randomUUID} = require('node:crypto')
const {shotNumbers,shotSceneKey} = require('./shot-numbers.mjs')
const {saveRevision} = require('./revisions.cjs')
const sheet = require('./shot-sheet.cjs')

function layout(store,id,rows) {
  const shots = store.list('segment',id).sort((a,b)=>a.segment_index-b.segment_index)
  const groups = new Map()
  for (const shot of shots) {
    const key = shotSceneKey(shot)
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push(shot)
  }
  const scenes = [...groups.values()]
  const labels = shotNumbers(shots)
  const updates = new Map()
  for (const row of rows) {
    const number = Number(row.shot.split('-')[0])
    if (number > scenes.length + 1) throw Error('新增场次需连续编号')
    if (number > scenes.length) scenes.push([])
    if (!updates.has(number)) updates.set(number,[])
    updates.get(number).push(row)
  }
  const removed = scenes.flatMap((group,i)=>group.slice(updates.get(i+1)?.length ?? group.length))
  const base = createHash('sha256').update(JSON.stringify([id,shots,rows])).digest('hex')
  return {scenes,updates,base,removed,labels}
}

async function previewImport({store,failure},episode,data) {
  try {
    const rows = await sheet.preview(data.bytes)
    const {base,removed,labels} = layout(store,episode.id,rows)
    return {rows,base,removed:removed.map(shot=>labels.get(shot.id))}
  } catch(error) { throw failure(error.message,422) }
}

function importShots({store,domain,failure},episode,data) {
  const id = episode.id
  return store.transaction(()=>{
    let plan
    try { plan=layout(store,id,sheet.validate(data.rows)) }
    catch(error) { throw failure(error.message,422) }
    const {scenes,updates,removed,base} = plan
    const document = store.get('workbench-'+id,'workbench')
    if (base !== data.base || (document?.revision ?? 0) !== data.revision) throw failure('分镜或草稿已更新，请重新预览',409)
    const affected = scenes.flatMap((shots,i)=>updates.has(i+1) ? shots : [])
    const takes = store.projectReads.shotVideos(affected)
    if (affected.some(shot=>takes.get(shot.id)?.pending_local_video)
      || store.projectReads.studioJobs(id).some(job=>['RUNNING','PENDING'].includes(job.status))) {
      throw failure('本集任务进行中，请完成后再导入',409)
    }
    const backup = saveRevision(store,episode,{scope:'shots',label:'导入分镜前'})
    let index=0
    for (const [i,group] of scenes.entries()) {
      const rows = updates.get(i+1)
      if (!rows) {
        for (const shot of group) {
          index++
          if (shot.segment_index!==index) store.put('segment',{...shot,segment_index:index},id)
        }
        continue
      }
      const anchor = group[0]
      const sceneKey = anchor ? anchor.scene_key : 'import-'+randomUUID()
      for (const [n,row] of rows.entries()) {
        const shot = group[n] || store.put('segment',{
          episode_id:id,project_id:episode.project_id,status:'DRAFT',scene_key:sceneKey,scene_order:anchor ? anchor.scene_order : i+1,
          location:anchor ? anchor.location : '',time_of_day:anchor?.time_of_day || '',scene_version_id:anchor?.scene_version_id,
          film_bypassed:Array.isArray(document?.data?.film?.clips),
        },id)
        domain.saveSegment(shot.id,{segmentIndex:++index,videoPrompt:row.prompt,description:row.prompt,durationSeconds:row.duration})
      }
    }
    // The undo snapshot retains the IDs of removed shots. Their takes and the
    // user's film edit are left in place, so undo also reconnects those sources.
    for (const shot of removed) store.delete(shot.id)
    return {undoRevisionId:backup.id}
  })
}

module.exports = {previewImport,importShots}
