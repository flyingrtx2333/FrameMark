const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { captionTimeline, saveTimeline } = require('./film-timeline-captions.cjs')
const { filmTracks } = require('./film-tracks.mjs')
const { prepareCaptions } = require('./film-transcription.cjs')
const { evidence } = require('./film-sound-evidence.cjs')
const { planSoundtrack } = require('./film-sound-plan.cjs')
const { renderSound } = require('./film-sound-synth.cjs')

function scoreDraft(film, cues) {
  const roles = new Set(cues.map(c=>c.role))
  const audio = (film?.audio || []).filter(item=>!roles.has(item.scoreRole))
  if (audio.length+cues.length>30) throw new Error('音频超过 30 段，请减少音效或精简音轨')
  // Retain the first track for legacy clips with no explicit track ID.
  const audioTracks = film?.audioTracks?.length || audio.length ? [...filmTracks(film,'audio')] : []
  for (const role of ['music','effects']) {
    if (roles.has(role) && !audioTracks.some(t=>t.scoreRole===role)) {
      audioTracks.push({id:randomUUID(), name:role==='music'?'配乐':'音效', volume:1, muted:false, scoreRole:role})
    }
  }
  return { ...film, audio, audioTracks, revision:randomUUID() }
}

async function scoreFilm(deps) {
  const { film, directory, episode, store, update, signal, isClosing } = deps
  function check() {
    signal.throwIfAborted()
    if (isClosing()) throw new Error('配乐已中断')
  }
  update({ progress:2, message:'读取剪辑' })
  const timeline = await captionTimeline(deps,film)
  const { captions = 'none' } = deps
  const recognized = captions === 'none' ? null : new Map()
  const info = await evidence(deps,timeline,recognized)
  check()
  const cues = await planSoundtrack(deps,info)
  const prepared = recognized && await prepareCaptions({
    ...deps, align:captions === 'align', update:({message})=>update({progress:70,message}),
  },timeline,recognized)
  const next = scoreDraft(prepared?.next || film,cues)
  const pending = []
  try {
    for (const [index,cue] of cues.entries()) {
      check()
      update({ progress:72+Math.floor(25*index/cues.length), message:'合成「'+cue.name+'」' })
      const {wav,volume,duration} = await renderSound(cue,info,signal)
      const name = randomUUID()+'.wav'
      const file = path.join(directory,'media',name)
      const media = { id:randomUUID(), url:'/media/'+name, name, mime_type:'audio/wav', size:wav.length }
      const filename = cue.name+'.wav'
      const asset = { ...media, id:randomUUID(), asset_id:media.id, episode_id:episode.id,
        kind:'audio', name:filename, filename, duration }
      const handle = await fs.open(file,'wx',0o600)
      pending.push({media,asset,file})
      try { await handle.writeFile(wav) } finally { await handle.close() }
      const track = next.audioTracks.find(t=>t.scoreRole===cue.role)
      next.audio.push({ id:randomUUID(), mediaId:asset.id, trackId:track.id, scoreRole:cue.role,
        offset:cue.start, start:0, end:duration, volume, muted:false, fadeIn:0, fadeOut:0 })
    }
    check()
    saveTimeline(deps,film,next,prepared ? '助手配乐和字幕前' : '助手配乐前',()=>{
      for (const {media,asset} of pending) {
        store.put('media',media)
        store.put('film-asset',asset,episode.id)
      }
    })
  } catch (error) {
    await Promise.allSettled(pending.map(({file})=>fs.unlink(file)))
    throw error
  }
  const music = cues.filter(c=>c.role==='music').length
  const effects = cues.length-music
  const subtitleCount = prepared?.subtitleCount
  const unmatchedCount = prepared?.unmatchedCount
  const captionResult = captions === 'align' ? '对齐 '+subtitleCount+' 条字幕'
    : subtitleCount ? '添加 '+subtitleCount+' 条字幕' : '已有字幕覆盖对白'
  const summary = [music && music+' 段配乐', effects && effects+' 处音效', prepared && captionResult,
    unmatchedCount && unmatchedCount+' 条未匹配'].filter(Boolean).join(' · ')
  return { summary, cues, music, effects, subtitleCount, unmatchedCount, revision:next.revision }
}

module.exports = { scoreFilm, scoreDraft }
