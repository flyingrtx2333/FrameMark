import test from 'node:test'
import assert from 'node:assert/strict'
import { timedCues, captionGroups, proofread } from '../desktop/film-speech-cues.cjs'
import { addCaptions, uncovered } from '../desktop/film-transcription.cjs'
import { alignSubtitles, speechFrames } from '../desktop/film-subtitle-alignment.cjs'

test('剪短后用原声核对位移，保留短喊、跨镜对白、手校文本和题字', () => {
  const fps = 24
  const clips = [2, 2, 2].map((end, i) => ({ id:String(i), start:0, end }))
  const film = { fps, clips, subtitleTracks:[{ id:'voice' }, { id:'title', role:'location' }], subtitles:[
    { id:'a', start:1, end:1.5, text:'开源！' },
    { id:'b', start:3.75, end:4, text:'你！' },
    { id:'c', start:5, end:6.5, text:'梁掌门你看', style:{ size:50 } },
    { id:'d', start:5, end:6, text:'梁掌门你看', trackId:'title' },
  ] }
  const previous = { ...film, clips:[{ ...clips[0], end:3.5 }, ...clips.slice(1)] }
  const inputs = clips.map((clip,i) => ({ clip, speed:1, firstFrame:i*48, start:0,
    effectiveEnd:2, length:2, probe:{hasAudio:true} }))
  const plan = { inputs, preview:{ fps, duration:6 } }
  const speech = [
    ...speechFrames([{ text:'两', time:1.5 }, { text:'掌', time:1.75 }], inputs[1], fps),
    ...speechFrames([{ text:'门', time:0 }, { text:'你', time:.3 }, { text:'看', time:.7 }], inputs[2], fps),
  ]
  const result = alignSubtitles(film, plan, speech, previous)
  assert.deepEqual(result.subtitles, [film.subtitles[0], { ...film.subtitles[1], start:2.25, end:2.5 },
    { ...film.subtitles[2], start:3.5, end:5 }, film.subtitles[3]])
  assert.equal(result.subtitleCount, 2)
  assert.equal(result.unmatchedCount, 1)
  assert.equal(alignSubtitles({ ...film, subtitles:result.subtitles }, plan, speech, film).subtitleCount, 0)
})

test('无历史按变速后的原声定位，跳过隐藏轨和争用同一句原声的重复字幕', () => {
  const plan = { inputs:[], preview:{ fps:25, duration:8 } }
  const line = { id:'a', start:5, end:6, text:'现在走' }
  const hidden = { ...line, id:'b', trackId:'backup' }
  const film = { subtitleTracks:[{ id:'main' }, { id:'backup', hidden:true }], subtitles:[line, hidden] }
  const speech = speechFrames([...'现在走'].map((text,i) => ({ text, time:1+i*.4 })),
    { firstFrame:25, speed:2, length:4 }, 25)
  const result = alignSubtitles(film, plan, speech)
  assert.deepEqual(result.subtitles, [{ ...line, start:38/25, end:56/25 }, hidden])
  const repeat = { ...line, start:6, end:7, id:'c' }
  assert.equal(alignSubtitles({ ...film, subtitles:[line, repeat] }, plan, speech).subtitleCount, 0)
})

test('原声时间从裁切入点起算，按剪辑帧和倍速定位，标点不会拖长对白', () => {
  const cues = timedCues([
    { text: '快', time: .5 }, { text: '走', time: .75 }, { text: '！', time: 1.8 },
    { text: '好', time: 3.75 }, { text: '。', time: 4 },
  ], { firstFrame: 150, speed: 2, length: 2 }, 24)
  assert.deepEqual(cues, [
    { text: '快走！', start: 156 / 24, end: 163 / 24 },
    { text: '好', start: 195 / 24, end: 198 / 24 },
  ])
})

test('保留手动字幕和题字，重复识别只填空缺', () => {
  const film = {
    subtitleTracks: [{ id:'sub' }, { id:'title', role:'location' }],
    subtitles: [{ id:'a', start:0, end:1, text:'已校对' }, { id:'b', trackId:'title', start:0, end:4, text:'地点' }],
    subtitleFollowSpeed: false,
  }
  const lines = [{ start:0, end:1, text:'第一句' }, { start:2, end:3, text:'第二句' }]
  const next = addCaptions(film, uncovered(film, lines))
  assert.deepEqual(next.subtitles.slice(0, 2), film.subtitles)
  assert.equal(next.subtitles[2].text, '第二句')
  assert.equal(next.subtitleFollowSpeed, false)
  assert.equal(uncovered(next, lines).length, 0)
})

test('快语速下保留模型识别出的短引导语，按下个字的起音切换字幕', async () => {
  const times = [2.22,2.4,2.58,2.7,2.88,3,3.18,3.3,3.48,3.6,3.72,3.84,3.96,4.14,4.26,4.5,4.68]
  const tokens = [...'我告诉您这座城市剩下的人类都在哪儿'].map((text,i) => ({ text, time:times[i] }))
  const groups = captionGroups(tokens, { firstFrame:316, speed:1.25, length:5.25 }, 24, 28)
  const ai = { text:async () => JSON.stringify({ runs:[['我告诉您，', '这座城市剩下的人类都在哪儿。']] }) }
  await proofread(groups, ai, new AbortController().signal)
  assert.deepEqual(groups[0].cues, [
    { text:'我告诉您', start:359/24, end:371/24 },
    { text:'这座城市剩下的人类都在哪儿', start:371/24, end:413/24 },
  ])
})

test('拒绝悬空句尾和过长整句，保留原话并清理中英文行尾标点', async () => {
  const spoken = text => [...text].map((text, i) => ({ text, time:i / 5 }))
  const clip = { firstFrame:50, speed:1, length:6 }
  const question = '我告诉您这座城市剩下的人类都在哪儿'
  const groups = [question + '。', question, '太阳出来了我们接着赶路'].flatMap(text => captionGroups(spoken(text), clip, 25))
  const ai = { text:async () => JSON.stringify({ runs:[
    ['我告诉您这座城市剩下的人类都在', '哪儿。'],
    [question],
    ['太阳出来了， ', '我们接着赶路,.'],
  ] }) }
  await proofread(groups, ai, new AbortController().signal)
  for (const { cues } of groups.slice(0, 2)) {
    assert.equal(cues.map(c => c.text).join(''), question)
    assert.ok(cues.every(c => c.text.length >= 3 && c.text.length <= 14))
  }
  assert.deepEqual(groups[2].cues, [
    { text:'太阳出来了', start:2, end:3 },
    { text:'我们接着赶路', start:3, end:4.36 },
  ])
})

test('语音检测在词中切换区间时，校对前就应保留完整词和原声时间', () => {
  const times = [6.54, 6.78, 6.96, 7.14, 7.38, 7.62, 7.74, 7.86, 7.98, 8.10, 8.34, 8.46, 8.64]
  const tokens = [...'没关系，他们现在都很安静了'].map((text, i) => ({ text, time:times[i], region:i < 5 ? 0 : 1 }))
  const groups = captionGroups(tokens, { firstFrame:0, speed:1, length:11.58 }, 24)
  assert.deepEqual(groups.map(group => group.cues), [
    [{ text:'没关系', start:157/24, end:176/24 }],
    [{ text:'他们现在都很安静了', start:177/24, end:9 }],
  ])
})

test('语音检测重启时短停顿不拆出单字主语，保留独立短喊', () => {
  const cues = timedCues([
    {text:'啊！',time:0,region:0}, {text:'门',time:.5,region:0},
    {text:'已',time:.8,region:1}, {text:'经',time:.96,region:1},
    {text:'锁',time:1.12,region:1}, {text:'好',time:1.29,region:1}, {text:'了',time:1.45,region:1},
  ], {firstFrame:0,speed:1,length:2},24)
  assert.deepEqual(cues.map(c=>c.text),['啊！','门已经锁好了'])
})
