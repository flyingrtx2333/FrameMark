import assert from 'node:assert/strict'
import { createStudioClient, studioRoutes } from '../shared/contracts/studio.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { startServer } = require('../desktop/server.cjs')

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
    const client = createStudioClient(async (path, options) => {
      const response = await fetch(srv.origin + path, { ...options, headers:{'Content-Type':'application/json'} })
      assert.equal(response.status, 200, path)
      return response.json()
    })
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
