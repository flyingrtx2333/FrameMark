import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { Store } = require('../desktop/store.cjs')
const { Domain } = require('../desktop/domain.cjs')
const { applyEpisodeSceneLayout } = require('../desktop/scene-layout.cjs')
const { shotNumbers } = require('../desktop/shot-numbers.mjs')

function withEpisodeShots(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-scene-layout-'))
  const store = new Store(dir)
  const domain = new Domain(store)
  try {
    const episode = domain.createProject({ title: '分场测试项目', aspectRatio: '16:9' })
    const shots = []
    for (let i = 1; i <= 6; i += 1) {
      shots.push(store.put('segment', {
        id: `seg-${i}`,
        episode_id: episode.id,
        project_id: episode.project_id,
        segment_index: i,
        scene_key: 'scene-orig-1',
        scene_order: 1,
        location: '咖啡馆',
        duration_seconds: 5,
        status: 'DRAFT',
      }, episode.id))
    }
    return fn({ store, domain, episode, shots })
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('applyEpisodeSceneLayout splits by segment id, merges back, and saves revision snapshots', () => {
  withEpisodeShots(({ store, domain, episode }) => {
    // Split before seg-5 so 1-1..1-4 stay in act 1 and seg-5..seg-6 become 2-1..2-2
    const afterSplit = applyEpisodeSceneLayout(domain, store, episode.id, {
      splitBefore: ['seg-5'],
    })
    const splitLabels = shotNumbers(afterSplit.segments)
    assert.equal(splitLabels.get('seg-4'), '1-4')
    assert.equal(splitLabels.get('seg-5'), '2-1')
    assert.equal(splitLabels.get('seg-6'), '2-2')
    assert.equal(afterSplit.segments[0].scene_key, 'scene-orig-1')
    assert.notEqual(afterSplit.segments[4].scene_key, 'scene-orig-1')

    const revisions = store.revisionList(episode.id, 'shots')
    assert.equal(revisions.length, 1)
    assert.equal(revisions[0].label, '调整分场前')

    // Merge act 2 back into act 1
    const afterMerge = applyEpisodeSceneLayout(domain, store, episode.id, {
      mergeBefore: ['seg-5'],
    })
    const mergedLabels = shotNumbers(afterMerge.segments)
    assert.equal(mergedLabels.get('seg-5'), '1-5')
    assert.equal(mergedLabels.get('seg-6'), '1-6')
    assert.equal(afterMerge.segments[4].scene_key, 'scene-orig-1')
  })
})

test('applyEpisodeSceneLayout supports full group rearrangement with location renames and conflict checks', () => {
  withEpisodeShots(({ store, domain, episode }) => {
    const updated = applyEpisodeSceneLayout(domain, store, episode.id, {
      expectedOrder: ['seg-1', 'seg-2', 'seg-3', 'seg-4', 'seg-5', 'seg-6'],
      groups: [
        { sceneKey: 'scene-orig-1', location: '咖啡馆·开场', segmentIds: ['seg-1', 'seg-2', 'seg-3', 'seg-4'] },
        { location: '街头夜雨', segmentIds: ['seg-5', 'seg-6'] },
      ],
    })
    const labels = shotNumbers(updated.segments)
    assert.equal(labels.get('seg-1'), '1-1')
    assert.equal(labels.get('seg-4'), '1-4')
    assert.equal(labels.get('seg-5'), '2-1')
    assert.equal(updated.segments[0].scene_key, 'scene-orig-1')
    assert.equal(updated.segments[0].location, '咖啡馆·开场')
    assert.equal(updated.segments[4].location, '街头夜雨')
    assert.equal(updated.segments[5].location, '街头夜雨')

    assert.throws(
      () => applyEpisodeSceneLayout(domain, store, episode.id, {
        expectedOrder: ['seg-1', 'seg-3', 'seg-2', 'seg-4', 'seg-5', 'seg-6'],
        groups: [{ segmentIds: ['seg-1', 'seg-2', 'seg-3', 'seg-4', 'seg-5', 'seg-6'] }],
      }),
      (err) => err.status === 409,
    )
  })
})
