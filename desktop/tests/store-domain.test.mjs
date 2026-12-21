import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { Store } = require('../desktop/store.cjs')
const { Domain } = require('../desktop/domain.cjs')
const { parseCreativeScript } = require('../desktop/creative-script.cjs')
const { resolveCastReferences, needsPortrait, isCurrentPortraitCandidate } = require('../desktop/cast-references.cjs')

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

test('Shot costume notes keep the approved sheet until a dedicated image is assigned', () => {
  withTempWorkspace((store, domain) => {
    const base = domain.createLibrary('character', { name:'船长', faceUrl:'/media/base.png' }).versions[0]
    store.put('cast', { id:'captain', project_id:'p', extracted_name:'船长', character_version_id:base.id,
      looks:[{ id:'note', name:'礼服', description:'蓝色礼服' }, { id:'photo', name:'制服', full_body_url:'/media/look.png' }],
    }, 'p')
    const read = id => domain.segment({ id:'s', episode_id:'e', project_id:'p',
      character_ids:['captain'], character_look_ids:{ captain:id } }).characters[0]
    const note = read('note')
    assert.equal(note.character_version_id, base.id)
    assert.equal(note.face_url, '/media/base.png')
    assert.equal(note.look_name, '礼服')
    assert.equal(note.description, '蓝色礼服')
    const photo = read('photo')
    assert.equal(photo.full_body_url, '/media/look.png')
    assert.equal(photo.face_url, '')
    assert.equal(photo.character_version_id, null)
  })
})

test('Requested sheets stay out of portrait generation even when a match is missing or a prior choice changes', () => {
  withTempWorkspace((store, domain) => {
    const asset = domain.createLibrary('character', { name:'船长', aliases:['Captain'], faceUrl:'/media/one.png' })
    const adopted = store.put('character-version', { ...asset.versions[0], status:'LOCKED' }, asset.id)
    const newer = domain.version('character', asset.id, { faceUrl:'/media/two.png' })
    store.put('character-version', { ...newer, status:'LOCKED' }, asset.id)
    store.put('cast', { project_id:'prior', extracted_name:'队长', character_version_id:adopted.id }, 'prior')
    const { characters } = parseCreativeScript(JSON.stringify({ characters:[
      { name:'队长', referenceName:'队长' }, { name:'来客', referenceName:'不存在' },
      { name:'船长', referenceName:null }, { name:'水手', referenceName:'captain' },
    ] }))
    resolveCastReferences(store, 'current', characters, [])
    domain.mergeCast('current', characters)
    const [leader, guest, fresh, sailor] = domain.projectCast('current')
    assert.equal(leader.character_version_id, adopted.id)
    assert.equal(sailor.character_version_id, newer.id)
    assert.ok(!guest.character_version_id && !fresh.character_version_id)
    assert.deepEqual([leader, guest, fresh, sailor].map(person => needsPortrait(person)), [false, false, true, false])
    assert.equal(needsPortrait(leader, '雨衣'), true)
    const pending = { id:fresh.id, name:fresh.extracted_name, versionId:null }
    assert.equal(isCurrentPortraitCandidate({ ...fresh, character_version_id:adopted.id }, pending), false)
  })
})

test('Saving a typed character mention restores image inputs without replacing shot images or frame mode', () => {
  withTempWorkspace((store, domain) => {
    store.put('cast', { id:'fish', extracted_name:'大肥鱼', role_type:'MAJOR', project_id:'p' }, 'p')
    const settings = { useCharacterReferences:false, use_character_references:false, shotImageReferenceIds:['frame10'] }
    store.put('segment', { id:'s', episode_id:'e', project_id:'p', character_ids:['fish'], video_settings_json:settings }, 'e')
    const saved = domain.saveSegment('s', { videoPrompt:'@大肥鱼 在雨中回头。' })
    assert.deepEqual(saved.video_settings_json, { ...settings, useCharacterReferences:true, use_character_references:true })
    assert.deepEqual(saved.characters.map(c => c.id), ['fish'])
    const strict = { ...settings, continuityMode:'STRICT_FIRST_FRAME', firstFrameUrl:'/first.png' }
    domain.saveSegment('s', { videoSettingsJson:strict })
    assert.deepEqual(domain.saveSegment('s', { videoPrompt:'@大肥鱼 走近。' }).video_settings_json, strict)
    domain.saveSegment('s', { videoSettingsJson:settings, excludedCharacterIds:['fish'] })
    const excluded = domain.saveSegment('s', { videoPrompt:'@大肥鱼 回头。' })
    assert.deepEqual(excluded.characters, [])
    assert.equal(excluded.video_settings_json.useCharacterReferences, false)
  })
})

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

test('Studio reads only the selected shots and keeps project totals, cover order and active takes', () => {
  withTempWorkspace((store, domain) => {
    store.put('project', { id:'p', title:'项目' })
    for (const n of [2,1]) {
      const id = 'e' + n
      store.put('episode', { id, project_id:'p', episode_no:n, title:id, script:'正文' }, 'p')
      store.put('segment', { id:'s'+n, episode_id:id, project_id:'p', current_video_id:'v'+n,
        duration_seconds:5, frame_url:n === 2 ? '/frame' : '' }, id)
    }
    const video = { project_id:'p', output_url:'/video', duration_seconds:5, status:'STALE' }
    store.put('video', { ...video, id:'v1' }, 's1')
    store.put('video', { ...video, id:'v2', status:'RUNNING', billing_mode:'LOCAL_H3',
      credential_mode:'LOCAL_COMPSHARE', usage_json:{ provider_status:'Succeeded' } }, 's2')
    for (const skip of [{copied_from_video_id:'v1'}, {upscale:{}}, {edit:{}}, {model_name:'本机导入'}, {status:'FAILED'}]) {
      store.put('video', { ...video, ...skip }, 's2')
    }
    const original = store.list.bind(store)
    store.list = (kind, parent) => {
      assert.notEqual(kind, 'video')
      if (kind === 'segment') assert.equal(parent, 'e2')
      return original(kind, parent)
    }
    const { project,segments } = domain.episode('e2',true)
    assert.deepEqual(project.video_generation_stats, {count:2, duration_seconds:10})
    assert.equal(project.episodes.find(e => e.id === 'e2').produced_design_seconds, 5)
    assert.equal(project.episodes.find(e => e.id === 'e1').script, undefined)
    assert.equal(segments[0].video.id, 'v2')
    assert.equal(segments[0].pending_local_video.id, 'v2')
    assert.equal(project.auto_cover.video.id, 'v1')
    assert.equal(project.auto_cover.frame_url, '/frame')
    assert.equal(project.auto_cover.pending, false)
    store.delete('v1')
    assert.equal(domain.project('p').auto_cover.pending, true)
    assert.equal(domain.project('p').video_generation_stats.count, 1)
  })
})
