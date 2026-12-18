import assert from 'node:assert/strict'
import { workbenchDocument } from '../src/studio/session/workbenchDocument.js'
import { createWorkbenchClient, workbenchRoutes } from '../shared/contracts/workbench.mjs'
import { createStudioClient, studioRoutes } from '../shared/contracts/studio.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { startServer } = require('../desktop/server.cjs')

test('新增分镜图沿用旧卡片直接重试一次，保留新镜稿与替换保护', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-retry-'))
  const srv = await startServer({ directory:dir, staticDirectory:dir })
  try {
    const { id:episodeId, project_id } = srv.domain.createProject({ title:'分镜图重试' })
    srv.domain.analyze(episodeId, { content:'第一场 室内 日\n小明拿起手机。' })
    const shot = srv.domain.episode(episodeId).segments[0]
    const action = {
      id:'preview', episodeId, segmentId:shot.id, tool:'shot_image', append:true, shotNumber:'1-1',
      status:'FAILED', error:'工作区内容已更新，请在对话中重新提出要求', attemptId:'first',
      text:'手机评论界面', promptBefore:'旧镜稿', sourcePrompt:'旧镜稿', characterIds:[],
    }
    const chat = srv.store.put('creative-agent-chat', {
      project_id, episode_id:episodeId, title:'分镜预览', messages:[{ id:'reply', role:'assistant', text:'', actions:[
        action, { ...action, id:'replace', append:false, frameBefore:'' },
      ] }],
    })
    const path = srv.origin + '/api/story/creative-agent/' + chat.id
    const retry = async id => (await fetch(path + '/actions/' + id, {
      method:'POST', headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ decision:'retry', retryToken:'first' }),
    })).json()
    const before = (await (await fetch(path)).json()).messages[0]
    assert.equal(before.actions[0].error, '镜头提示词已更新，可直接重试')
    assert.ok(!before.text.includes('请确认'))
    assert.equal((await retry('replace')).messages[0].actions[1].status, 'FAILED')
    const submitted = await retry('preview')
    assert.equal(submitted.messages[0].actions[0].status, 'RUNNING')
    await retry('preview')
    const jobs = srv.store.list('job', episodeId).filter(j => j.job_type === 'STORYBOARD_FIRST_FRAME')
    assert.equal(jobs.length, 1)
    const data = jobs[0].payload_json
    assert.ok(data.append && data.deferred_frame_binding && data.prompt.includes(action.text))
    assert.equal(data.segment_id, shot.id)
    assert.equal(srv.domain.episode(episodeId).segments[0].video_prompt, shot.video_prompt)
  } finally {
    await srv.close()
    rmSync(dir, { recursive:true, force:true })
  }
})

test('Local HTTP server binds to 127.0.0.1 and enforces core project & security contracts', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-server-test-'))
  const srv = await startServer({
    directory: dir,
    staticDirectory: dir,
    port: 0,
  })
  try {
    assert.match(srv.origin, /^http:\/\/127\.0\.0\.1:\d+$/)

    // 1. Empty project list
    const listRes = await fetch(`${srv.origin}/api/story/projects`)
    assert.equal(listRes.status, 200)
    assert.deepEqual(await listRes.json(), [])

    // 2. Create project (returns initial episode bound to the new project)
    const createRes = await fetch(`${srv.origin}/api/story/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '契约测试项目', summary: 'API contract check', aspectRatio: '16:9' }),
    })
    assert.equal(createRes.status, 200)
    const createdEpisode = await createRes.json()
    assert.equal(createdEpisode.title, '第1集')
    assert.ok(createdEpisode.project_id)
    const projectId = createdEpisode.project_id

    // 3. Read project back
    const getRes = await fetch(`${srv.origin}/api/story/projects/${projectId}`)
    assert.equal(getRes.status, 200)
    const fetched = await getRes.json()
    assert.equal(fetched.id, projectId)
    assert.equal(fetched.title, '契约测试项目')
    assert.equal(fetched.episodes.length, 1)

    // 3b. Rename project trims valid title and rejects blank title
    const blankRenameRes = await fetch(`${srv.origin}/api/story/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '   ' }),
    })
    assert.equal(blankRenameRes.status, 422)
    const renameRes = await fetch(`${srv.origin}/api/story/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '  重命名后的项目  ' }),
    })
    assert.equal(renameRes.status, 200)
    assert.equal((await renameRes.json()).title, '重命名后的项目')

    // 4. Non-existent project returns structured 404
    const missingRes = await fetch(`${srv.origin}/api/story/projects/does-not-exist`)
    assert.equal(missingRes.status, 404)
    const missingBody = await missingRes.json()
    assert.equal(typeof missingBody.detail, 'string')

    // 5. Path traversal outside media root is rejected (403/404, never leaks host files)
    const traversalRes = await fetch(`${srv.origin}/media/%2e%2e/%2e%2e/package.json`)
    assert.ok([403, 404].includes(traversalRes.status))
    assert.doesNotMatch(await traversalRes.text(), /framemark-desktop/)

    // 6. Extracted settings & library routes contracts
    const infoRes = await fetch(`${srv.origin}/api/local/info`)
    assert.equal(infoRes.status, 200)
    const info = await infoRes.json()
    assert.equal(info.projects, 1)

    const rulesRes = await fetch(`${srv.origin}/api/local/production-rules`)
    assert.equal(rulesRes.status, 200)
    const rules = await rulesRes.json()
    assert.ok(Array.isArray(rules.rules))

    const charCreateRes = await fetch(`${srv.origin}/api/story/characters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '测试角色', description: '写实数字人' }),
    })
    assert.equal(charCreateRes.status, 200)
    const character = await charCreateRes.json()
    assert.equal(character.name, '测试角色')

    const charListRes = await fetch(`${srv.origin}/api/story/characters`)
    assert.equal(charListRes.status, 200)
    assert.equal((await charListRes.json()).length, 1)

    const charDelRes = await fetch(`${srv.origin}/api/story/characters/${character.id}`, { method: 'DELETE' })
    assert.equal(charDelRes.status, 200)

    // 7. Extracted segments routes contracts
    const episodeId = createdEpisode.id
    const analyzeRes = await fetch(`${srv.origin}/api/story/episodes/${episodeId}/scripts/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '场次 1：雨夜阁楼\n茶壶冒着热气。', segmentDurationSeconds: 5 }),
    })
    assert.equal(analyzeRes.status, 200)

    const epRes = await fetch(`${srv.origin}/api/story/episodes/${episodeId}`)
    const ep = await epRes.json()
    assert.equal(ep.segments.length, 1)
    const segId = ep.segments[0].id

    const patchSegRes = await fetch(`${srv.origin}/api/story/segments/${segId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ durationSeconds: 8 }),
    })
    assert.equal(patchSegRes.status, 200)
    assert.equal((await patchSegRes.json()).duration_seconds, 8)

    const segVideosRes = await fetch(`${srv.origin}/api/story/segments/${segId}/videos`)
    assert.equal(segVideosRes.status, 200)
    assert.deepEqual(await segVideosRes.json(), [])

    // A legacy draft can lack episode_id. Opening it must not mutate it.
    async function request(path, options) {
      const response = await fetch(srv.origin + path, { ...options, headers:{'Content-Type':'application/json'} })
      if (!response.ok) throw Object.assign(new Error((await response.json()).detail), {status:response.status})
      return response.json()
    }
    const client = {...createStudioClient(request), ...createWorkbenchClient(request)}
    const entry = await client.projectEntry(projectId)
    assert.deepEqual(entry.episodes, [{ id:episodeId, segment_count:1 }])
    const id = 'workbench-' + episodeId
    srv.store.put('workbench', { id, revision:3, data:{ props:[] } }, episodeId)
    const view = await client.studioEntry(episodeId)
    assert.equal(view.episode.segments[0].id, segId)
    assert.equal(view.workbench.episode_id, episodeId)
    assert.equal(srv.store.get(id).episode_id, undefined)
    const saved = await client.saveWorkbench(episodeId, { revision:3, data:{props:[{id:'desk'}]} })
    assert.deepEqual(await client.saveFilm(episodeId, saved.revision, {fps:24}), {revision:5})
    await assert.rejects(client.saveFilm(episodeId, 5, []), {status:422})
    for (const [payload, code] of [[{revision:5, film:[]},422], [{revision:3, film:{}},409]]) {
      const result = await fetch(srv.origin + studioRoutes.saveFilm.url(episodeId), {
        method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
      })
      assert.equal(result.status, code)
    }
    assert.deepEqual((await client.workbench(episodeId)).data, {props:[{id:'desk'}], film:{fps:24}})

    // Two editors and a queued film patch. No stale write can be replayed
    // using the revision fetched after a conflict.
    const state = {}
    const editor = workbenchDocument(state, () => episodeId, client)
    editor.attachDocument(await client.workbench(episodeId))
    await client.saveFilm(episodeId, 5, { fps:30 })
    const stale = editor.persist({props:[]})
    const tail = editor.persist({film:{fps:25}}, {filmOnly:true})
    await Promise.all([assert.rejects(stale, {status:409}), assert.rejects(tail, /取消/)])
    assert.deepEqual(state.data, {props:[{id:'desk'}], film:{fps:30}})
    assert.equal(state.revision, 6)
    const cast = srv.store.put('cast', {project_id:projectId, extracted_name:'测试角色'}, projectId)
    await editor.persistAppearances(cast.id, [segId])
    assert.equal((await client.studioEntry(episodeId)).episode.segments[0].characters[0].id, cast.id)
    await editor.persist({...state.data, props:[]})
    assert.deepEqual((await client.workbench(episodeId)).data, {props:[], film:{fps:30}})

    const changes = await client.studioChanges(episodeId, {segmentIds:[segId],cast:true})
    assert.equal(changes.cast[0].id,cast.id)
    assert.deepEqual(changes.segments.map(item=>item.id),[segId])
    assert.equal('jobs' in changes,false)
    srv.store.put('job',{job_type:'ARCHIVED',status:'DONE',result_json:{description:'x'.repeat(512)}},episodeId)
    const active = srv.store.put('job',{job_type:'VIDEO_EDIT',status:'RUNNING'},episodeId)
    assert.deepEqual((await client.studioEntry(episodeId)).episode.jobs.map(item=>item.id),[active.id])
    const refreshed = await client.studioEpisode(episodeId)
    assert.deepEqual(refreshed.jobs.map(job=>job.id),[active.id])
    assert.equal(refreshed.segments[0].characters[0].id,cast.id)
    const backup = await client.saveWorkbenchRevision(episodeId, {scope:'film', label:'剪辑备份'})
    const list = await client.workbenchHistory(episodeId, 'film')
    assert.deepEqual(list.items.map(row => row.id), [backup.id])
    assert.equal('snapshot' in list.items[0], false)
    assert.equal((await client.workbenchRevision(episodeId, backup.id)).workbench.data.film.fps, 30)
    await editor.persist({film:{fps:24}}, {filmOnly:true})
    const restore = workbenchRoutes.restoreWorkbenchRevision.url(episodeId, backup.id)
    assert.equal((await fetch(srv.origin + restore)).status, 404)
    await assert.rejects(request(restore,{method:'POST',body:'{}'}),{status:422})
    assert.equal((await client.workbench(episodeId)).data.film.fps, 24)
    const props = [{id:'new-prop'}]
    const shotAssets = {[segId]:{props:['new-prop']}}
    await editor.persist({...state.data, props, shotAssets})
    await assert.rejects(client.restoreWorkbenchRevision(episodeId,backup.id,state.revision-1), {status:409})
    assert.equal((await client.workbenchHistory(episodeId,'film')).items.length,1)
    await editor.restoreDocument(backup.id)
    assert.deepEqual(state.data,{props,shotAssets,film:{fps:30}})
    const rollback = (await client.workbenchHistory(episodeId,'film')).items.find(row=>row.id!==backup.id)
    const undo = await client.workbenchRevision(episodeId,rollback.id)
    assert.deepEqual(undo.workbench.data,{film:{fps:24}})
    assert.equal(undo.snapshot,undefined)
    assert.equal((await client.workbench(episodeId)).data.film.fps, 30)
    await assert.rejects(request(workbenchRoutes.createVideoExport.url(episodeId), {method:'POST',body:'{}'}), {status:422})

    // Pagination counts visible media before slicing. Both image binding response shapes must round-trip.
    const media = srv.store.put('media', {url:'/media/one.png', mime_type:'image/png'})
    srv.store.put('media', {url:'/media/preview.png', shot_image_preview:true})
    srv.store.put('media', {url:'/media/two.png', mime_type:'image/png'})
    const first = await request('/api/story/assets?category=all&limit=1')
    const second = await request('/api/story/assets?category=all&limit=1&offset=1')
    assert.equal(first.total, 2)
    assert.equal(first.items.length, 1)
    assert.deepEqual([...first.items,...second.items].map(item => item.url).sort(), ['/media/one.png','/media/two.png'])
    const attached = await client.attachWorkbenchAsset(episodeId, {category:'media',id:media.id,kind:'prop'})
    const position = await client.bindWorkbenchImage(episodeId, segId, {kind:'position',mediaId:attached.id})
    assert.equal(position.data.images['position:' + segId].url, media.url)
    const frame = await client.bindWorkbenchImage(episodeId, segId, {kind:'frame',mediaId:attached.id})
    assert.equal(frame.frame_url, media.url)

    const catalog = filters=>request('/api/story/assets/query',{method:'POST',body:JSON.stringify({category:'all',...filters})})
    assert.deepEqual((await catalog({category:'frame',projectId})).items.map(item=>item.id),[media.id])
    const added = Array.from({length:49},(_,i)=>srv.store.put('media',{
      created_at:'2020-01-01',mime_type:'image/png',url:'/media/sample'+i+'.png',name:'候选'+i,
    }))
    const start = await catalog({})
    assert.equal(start.items.length,48)
    srv.store.put('media',{mime_type:'image/png',url:'/media/new.png'})
    const rest = await catalog({cursor:start.nextCursor})
    assert.equal(rest.nextCursor,null)
    assert.equal(new Set([...start.items,...rest.items].map(row=>row.id)).size,51)
    const target = added[48]
    assert.deepEqual((await catalog({keyword:'候选48'})).items.map(item=>item.id),[target.id])
    srv.store.put('media',{...target,shot_image_preview:true})
    assert.equal((await catalog({favorites:[target.id]})).items.length,0)
    assert.equal((await catalog({favorites:[]})).items.length,0)

    // 8. Delete project
    const delRes = await fetch(`${srv.origin}/api/story/projects/${projectId}`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    const afterRes = await fetch(`${srv.origin}/api/story/projects`)
    assert.deepEqual(await afterRes.json(), [])
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('An unreachable workbench rolls back optimistic edits and resumes only after a successful read', async () => {
  const doc = {episode_id:'e', revision:1, data:{film:{fps:24}}}
  const state = {}
  let online = false
  const editor = workbenchDocument(state, () => 'e', {
    async workbench() {
      if (!online) throw new Error('offline')
      return doc
    },
    async saveFilm(id, revision, film) {
      if (!online) throw new Error('offline')
      assert.equal(revision, 1)
      return {revision:2}
    },
  })
  editor.attachDocument(doc)
  await assert.rejects(editor.persist({film:{fps:30}}, {filmOnly:true}), /offline/)
  assert.equal(state.data.film.fps, 24)
  assert.equal(state.ready, false)
  assert.ok(state.syncError)
  online = true
  await editor.loadDocument()
  await editor.persist({film:{fps:25}}, {filmOnly:true})
  assert.equal(state.data.film.fps, 25)
  assert.equal(state.revision, 2)
  assert.equal(state.syncError, '')
})

test('Project cards, the episode picker and re-entry share the editing cursor and independent completion states', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-episodes-'))
  const srv = await startServer({ directory:dir, staticDirectory:dir, port:0 })
  try {
    const { store } = srv
    const request = async (path, data) => {
      const response = await fetch(srv.origin + '/api/story/projects' + path, data && {
        method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
      })
      assert.equal(response.status, 200)
      return response.json()
    }
    const cards = async () => (await request('?view=cards'))[0]
    store.put('project', {id:'p', title:'九集', status:'COMPLETED'})
    store.put('episode', {id:'one', episode_no:1, title:'第一集', project_id:'p', status:'APPROVED'}, 'p')
    store.put('cover', {url:'/one.png'}, 'one')
    const created = await fetch(srv.origin + '/api/story/projects/p/episodes', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({title:'第二集'}),
    })
    const {id} = await created.json()
    const list = await request('/p/episodes')
    assert.deepEqual(list.map(item => item.production_status), ['COMPLETED','EMPTY'])
    assert.equal(list[1].cover_url, undefined)
    store.put('segment', {frame_url:'/two.png', segment_index:1}, id)
    store.db.prepare("UPDATE documents SET updated='2000-01-01' WHERE id='one'").run()
    assert.equal((await request('/p/entry')).resume_episode_id, id)
    await request('/p/episodes/' + id + '/resume', {step:'film'})
    store.put('workbench', {id:'workbench-one', revision:1}, 'one')
    store.db.prepare("UPDATE documents SET updated='2099-01-01' WHERE id='workbench-one'").run()
    const entry = await request('/p/entry')
    assert.deepEqual([entry.resume_episode_id, entry.resume_step], [id, 'film'])
    const card = await cards()
    assert.equal(card.resume_episode.id, id)
    assert.equal(card.updated_at, '2099-01-01')
    store.db.prepare("UPDATE documents SET updated='2099-01-02' WHERE kind='segment' AND parent=?").run(id)
    assert.equal((await cards()).updated_at, '2099-01-02')
    assert.equal(card.auto_cover.frame_url, '/two.png')
    assert.equal(card.completed_episode_count, 1)
    assert.equal(card.production_status, 'WORKING')
    const done = await request('/p/episodes/' + id + '/completion', {completed:true})
    assert.equal(done.production_status, 'COMPLETED')
    const reopened = await request('/p/episodes/one/completion', {completed:false})
    assert.equal(reopened.production_status, 'WORKING')
    assert.equal(reopened.resume_episode.production_status, 'COMPLETED')
    assert.equal(store.get('one').status, 'APPROVED')
    store.put('project', {...store.get('p'), cover_url:'/manual.png'})
    assert.equal((await cards()).cover_url, '/manual.png')
    store.delete(id)
    assert.equal((await request('/p/entry')).resume_episode_id, 'one')
  } finally {
    await srv.close()
    rmSync(dir, {recursive:true, force:true})
  }
})
