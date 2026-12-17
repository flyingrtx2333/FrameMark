import test from 'node:test'
import assert from 'node:assert/strict'
import { filmDurationEdit, filmDurationLimit } from '../src/utils/filmClipTrim.js'

test('时长上限扣除入点、计入变速，输入显示值保留精确尾帧', () => {
  const clip = { videoUrl:'shot.mp4', trimStart:16/24, limit:12.25, speed:1 }
  assert.equal(filmDurationLimit(clip), 278/24)
  assert.equal(filmDurationEdit(clip, 12.25).end, 12.25)
  assert.equal(filmDurationEdit(clip, 11.58).end, 12.25)
  assert.equal(filmDurationEdit({ ...clip, speed:2 }, 12.25).seconds, 139/24)
  assert.equal(filmDurationEdit({ ...clip, videoUrl:'' }, 14).seconds, 14)
})
