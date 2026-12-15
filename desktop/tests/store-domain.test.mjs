import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { Store } = require('../desktop/store.cjs')
const { Domain } = require('../desktop/domain.cjs')

function withTempWorkspace(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-store-test-'))
  const store = new Store(dir)
  try {
    return fn(store, new Domain(store), dir)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('Store persists documents, counts by parent, and looks up media by url', () => {
  withTempWorkspace((store) => {
    const project = store.put('project', { title: '测试短片', summary: '简介' })
    assert.ok(project.id)
    assert.equal(store.get(project.id, 'project').title, '测试短片')
    assert.equal(store.kindOf(project.id), 'project')

    const ep1 = store.put('episode', { project_id: project.id, episode_no: 1, title: '第 1 集' }, project.id)
    const ep2 = store.put('episode', { project_id: project.id, episode_no: 2, title: '第 2 集' }, project.id)
    assert.equal(store.count('episode', project.id), 2)
    assert.deepEqual(store.list('episode', project.id).map((e) => e.id), [ep1.id, ep2.id])

    const media = store.put('media', { url: '/media/sample.png', name: 'sample.png', mime_type: 'image/png', size: 128 })
    assert.equal(store.mediaForUrl('/media/sample.png')?.id, media.id)
    assert.equal(store.mediaForUrl('/media/missing.png'), null)

    store.put('segment', { segment_index:1 }, ep1.id)
    assert.deepEqual(store.entryEpisodes(project.id), [
      { id:ep1.id, segment_count:1 }, { id:ep2.id, segment_count:0 },
    ])
    store.delete(ep2.id)
    assert.equal(store.count('episode', project.id), 1)
  })
})

test('Startup skips archived takes and profile counts follow store changes', () => {
  withTempWorkspace(store => {
    const original = store.put('video', { status:'SUCCEEDED' })
    store.put('video', { status:'SUCCEEDED', copied_from_video_id:original.id })
    store.put('style', { is_preset:true })
    assert.deepEqual(store.profileCounts(), { projects:0, characters:0, generations:1, styles:0 })
    const pending = store.put('video', { status:'RUNNING', local_h3_config:{} })
    const review = store.put('video', { status:'SUCCEEDED', candidate_only:true, appearance_review:{verdict:'pending'} })
    assert.deepEqual(new Set(store.videosForRecovery().map(v => v.id)), new Set([pending.id, review.id]))
    assert.equal(store.profileCounts().generations, 3)
    store.delete(pending.id)
    assert.equal(store.profileCounts().generations, 2)
  })
})

test('Domain creates project, saves script, splits segments, and serves navigation/cards views', () => {
  withTempWorkspace((_store, domain) => {
    const episode = domain.createProject({ title: '雨夜阁楼', summary: '测试项目', aspectRatio: '16:9' })
    assert.equal(episode.title, '第1集')
    assert.ok(episode.project_id)
    const project = domain.project(episode.project_id)
    assert.equal(project.title, '雨夜阁楼')
    assert.equal(project.episodes.length, 1)

    const episodeId = episode.id
    const scriptText = [
      '场次 1：深夜服务器阁楼',
      '暴雨敲打窗玻璃，茶壶冒着热气。',
      '',
      '场次 2：机柜通道',
      'DeepSeek：别烫着手，全部搬走来不及了。',
    ].join('\n')

    domain.saveScript(episodeId, { content: scriptText })
    const job = domain.analyze(episodeId, { content: scriptText, segmentDurationSeconds: 6 })
    assert.equal(job.status, 'DONE')
    assert.equal(job.result_json.segment_count, 2)

    const loaded = domain.episode(episodeId)
    assert.equal(loaded.segments.length, 2)
    assert.equal(loaded.segments[0].scene_order, 1)
    assert.equal(loaded.segments[1].scene_order, 2)

    const nav = domain.projects('', 'navigation')
    assert.deepEqual(nav, [{ id: project.id, title: '雨夜阁楼' }])

    const cards = domain.projects('雨夜', 'cards')
    assert.equal(cards.length, 1)
    assert.equal(cards[0].episode_count, 1)
    assert.equal(cards[0].segment_count, 2)

    domain.saveProjectAspectRatio(project.id, '9:16', '16:9')
    assert.equal(domain.project(project.id).aspect_ratio, '9:16')
    assert.throws(() => domain.saveProjectAspectRatio(project.id, '1:1', '16:9'), (err) => err.status === 409)
  })
})
