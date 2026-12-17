import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scoreDraft } from '../desktop/film-soundtrack.cjs'
import { continuousTheme, readCues } from '../desktop/film-sound-plan.cjs'

test('只重配音效时保留手工素材、助手配乐、轨道混音和原片', () => {
  const film = { clips:[{id:'take', start:1, end:4, muted:false}], subtitles:[{text:'你好'}],
    audioTracks:[{id:'voice'}, {id:'sfx',scoreRole:'effects',volume:.45}],
    audio:[{id:'manual',trackId:'sfx'}, {id:'oldMusic',scoreRole:'music'}, {id:'oldFX',scoreRole:'effects'}] }
  const cues = readCues({ music:[{tone:'drone',start:0,end:2,chords:[1]}], effects:[
    {sound:'hit',start:2.88,duration:.6}, {sound:'wind',start:4}, {start:1,sound:'unknown'},
  ] }, 'effects', { fps:24,duration:3 })
  assert.deepEqual(cues.map(c=>[c.start,c.end]),[[69/24,3]])
  const next = scoreDraft(film,cues)
  assert.deepEqual(next.audio,film.audio.slice(0,2))
  assert.deepEqual(next.audioTracks,film.audioTracks)
  assert.deepEqual(next.clips,film.clips)
  assert.deepEqual(next.subtitles,film.subtitles)
  assert.equal(film.audio.length,3)
})

test('多段配乐草案按一个主题连续演奏至剪辑尾帧，音效另计', () => {
  const cues = readCues({ music:[
    { tone:'pluck',start:0,end:.8,bpm:144,chords:[1],motif:[1,3] },
    { tone:'box',start:1,end:5,bpm:88,chords:[1,5],motif:[1,0,5,3] },
    { tone:'drone',start:5,end:9.7,bpm:52,chords:[1] },
  ], effects:[{sound:'hit',start:4}] },'both',{fps:24,duration:12.25})
  const theme = continuousTheme(cues,0,12.25)
  assert.deepEqual([theme.start,theme.end,theme.tone,theme.bpm],[0,12.25,'box',88])
  assert.equal(cues.find(c=>c.role==='effects').start,4)
})
