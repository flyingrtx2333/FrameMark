import test from 'node:test'
import assert from 'node:assert/strict'
import { filmDurationEdit, filmDurationLimit } from '../src/utils/filmClipTrim.js'
import { filterFilmClipsBySegments } from '../desktop/film-shot-participation.mjs'

test('时长上限扣除入点、计入变速，输入显示值保留精确尾帧', () => {
  const clip = { videoUrl:'shot.mp4', trimStart:16/24, limit:12.25, speed:1 }
  assert.equal(filmDurationLimit(clip), 278/24)
  assert.equal(filmDurationEdit(clip, 12.25).end, 12.25)
  assert.equal(filmDurationEdit(clip, 11.58).end, 12.25)
  assert.equal(filmDurationEdit({ ...clip, speed:2 }, 12.25).seconds, 139/24)
  assert.equal(filmDurationEdit({ ...clip, videoUrl:'' }, 14).seconds, 14)
})

test('场次筛选短片时，纯黑与插入片段按时间轴邻接归属（跟前分镜，片头跟后分镜）', () => {
  const clips = [
    { id: 'intro-black', kind: 'color' },
    { id: 'c1', segmentId: 's1' },
    { id: 'mid-black-1', kind: 'color' },
    { id: 'c2', segmentId: 's2' },
    { id: 'between-black', kind: 'color' },
    { id: 'c3', segmentId: 's3' },
    { id: 'mid-black-2', kind: 'color' },
    { id: 'c4', segmentId: 's4' },
    { id: 'outro-black', kind: 'color' },
  ]

  const act1 = filterFilmClipsBySegments(clips, new Set(['s1', 's2'])).map(c => c.id)
  assert.deepEqual(act1, ['intro-black', 'c1', 'mid-black-1', 'c2', 'between-black'])

  const act2 = filterFilmClipsBySegments(clips, new Set(['s3', 's4'])).map(c => c.id)
  assert.deepEqual(act2, ['c3', 'mid-black-2', 'c4', 'outro-black'])

  const blackOnly = [{ id: 'b1', kind: 'color' }, { id: 'b2', kind: 'color' }]
  assert.deepEqual(filterFilmClipsBySegments(blackOnly, new Set(['s1'])).map(c => c.id), ['b1', 'b2'])
})
