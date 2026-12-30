import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { startServer } = require('../desktop/server.cjs')

test('storage center cleans one project and its exclusive media while keeping shared files', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-storage-project-'))
  const srv = await startServer({ directory: dir, staticDirectory: dir, port: 0 })
  try {
    const media = path.join(dir, 'media')
    for (const [name, content] of [['only-a.mp4', 'aaaa'], ['shared.mp4', 'bbbb'], ['global.png', 'cccc']])
      writeFileSync(path.join(media, name), content)
    const projectA = srv.domain.createProject({ title: '待清理项目' })
    const projectB = srv.domain.createProject({ title: '保留项目' })
    const projectAId = projectA.project_id || projectA.project?.id
    const projectBId = projectB.project_id || projectB.project?.id
    const episodeA = projectA.id
    const episodeB = projectB.id
    assert.ok(projectAId && projectBId)

    srv.store.put('character', { id: 'character-cleanup', name: '共用角色' })
    srv.store.put('character-version', { id: 'character-cleanup-version', face_url: '/media/global.png' }, 'character-cleanup')
    const projectRecord = srv.store.get(projectAId, 'project')
    srv.store.put('project', { ...projectRecord, linked_character: 'character-cleanup' })
    srv.store.put('segment', { id: 'segment-a', project_id: projectAId, episode_id: episodeA, video_url: '/media/only-a.mp4', poster_url: '/media/shared.mp4' }, episodeA)
    srv.store.put('segment', { id: 'segment-b', project_id: projectBId, episode_id: episodeB, video_url: '/media/shared.mp4' }, episodeB)
    for (const [id, name, type] of [['media-only-a', 'only-a.mp4', 'video/mp4'], ['media-shared', 'shared.mp4', 'video/mp4'], ['media-global', 'global.png', 'image/png']])
      srv.store.put('media', { id, url: '/media/' + name, name, mime_type: type, size: 4 })

    const report = await (await fetch(srv.origin + '/api/local/storage')).json()
    const item = report.projects.find(project => project.id === projectAId)
    assert.equal(item.exclusiveCount, 1)
    assert.equal(item.exclusiveBytes, 4)
    assert.equal(item.sharedCount, 2)
    assert.equal(item.sharedBytes, 8)

    const rejected = await fetch(srv.origin + '/api/local/storage/project-clean', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: projectAId }),
    })
    assert.equal(rejected.status, 422)

    const response = await fetch(srv.origin + '/api/local/storage/project-clean', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, projectId: projectAId }),
    })
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.removed, 4)
    assert.equal(result.failed, 0)
    assert.equal(result.kept, 2)
    assert.equal(result.keptBytes, 8)

    assert.equal(existsSync(path.join(media, 'only-a.mp4')), false)
    assert.equal(existsSync(path.join(media, 'shared.mp4')), true)
    assert.equal(existsSync(path.join(media, 'global.png')), true)
    assert.equal(srv.store.get(projectAId, 'project'), null)
    assert.equal(srv.store.get('segment-a'), null)
    assert.equal(srv.store.get('media-only-a'), null)
    assert.ok(srv.store.get('segment-b'))
    assert.ok(srv.store.get('media-shared'))
    assert.ok(srv.store.get('media-global'))
    assert.ok(srv.store.get(projectBId, 'project'))

    const missing = await fetch(srv.origin + '/api/local/storage/project-clean', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, projectId: projectAId }),
    })
    assert.equal(missing.status, 404)
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
