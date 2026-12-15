import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import {createRequire} from 'node:module'
import {createWorkbenchClient,workbenchRoutes} from '../shared/contracts/workbench.mjs'

const require = createRequire(import.meta.url)
const {startServer} = require('../desktop/server.cjs')

test('Workbench template, stale preview, confirmed sheet import and undo round-trip',async t=>{
  const directory = mkdtempSync(path.join(tmpdir(),'fm-sheet-'))
  const srv = await startServer({directory,staticDirectory:directory,port:0})
  t.after(async()=>{await srv.close();rmSync(directory,{recursive:true,force:true})})
  async function request(url,options={}) {
    const headers = options.body instanceof FormData ? {} : {'Content-Type':'application/json'}
    const response = await fetch(srv.origin+url,{...options,headers})
    const result = await response.json()
    if (!response.ok) throw Object.assign(Error(result.detail),{status:response.status})
    return result
  }
  const {id} = await request('/api/story/projects',{method:'POST',body:JSON.stringify({title:'试验',summary:'室内',aspectRatio:'16:9'})})
  const client = createWorkbenchClient(request)
  const template = await fetch(srv.origin+workbenchRoutes.shotTemplate.url(''))
  assert.equal(template.status,200)
  const file = new File([await template.arrayBuffer()],'test.xlsx')
  const {rows,base} = await client.previewShotImport(id,file)
  const XLSX = require('@e965/xlsx')
  const workbook = XLSX.read(await file.arrayBuffer())
  const xls = new File([XLSX.write(workbook,{bookType:'xls',type:'buffer'})],'legacy.xls')
  assert.deepEqual((await client.previewShotImport(id,xls)).rows,rows)
  assert.equal(rows[0].shot,'1-1')
  const result = await client.importShots(id,rows,base,0)
  assert.equal(srv.store.list('segment',id)[0].video_prompt,rows[0].prompt)
  await assert.rejects(client.importShots(id,rows,base,0),{status:409})
  await client.restoreWorkbenchRevision(id,result.undoRevisionId,0)
  assert.equal(srv.store.list('segment',id).length,0)

  const {createJobs} = require('../desktop/local-jobs.cjs')
  let finish
  const operation = new Promise(resolve=>{finish=resolve})
  const job = createJobs(srv.store,()=>false,()=>{})(id,'SCENE_IMAGE',()=>operation)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(srv.store.get(job.id).status,'RUNNING')
  const stopped = await client.cancelWorkbenchMedia(id,job.id)
  assert.equal(stopped.status,'CANCELLED')
  assert.equal(stopped.local_only,true)
  const other = srv.store.put('job',{episode_id:id,job_type:'MEDIA_REGION',status:'DONE'},id)
  await assert.rejects(client.cancelWorkbenchMedia(id,other.id),{status:409})
  assert.equal(srv.store.get(other.id).status,'DONE')
  finish({id:'late-result'})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(srv.store.get(job.id).status,'CANCELLED')
})
