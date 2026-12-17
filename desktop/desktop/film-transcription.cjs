const { randomUUID } = require('node:crypto')
const { captionTimeline, saveCaptions } = require('./film-timeline-captions.cjs')
const { filmTracks, trackFor } = require('./film-tracks.mjs')
const { captionStyle, captionArea } = require('./film-captions.mjs')
const { openRecognizer, recognizeClip } = require('./film-speech.cjs')
const { captionGroups, proofread } = require('./film-speech-cues.cjs')
const { dialogueRows, speechFrames, alignSubtitles } = require('./film-subtitle-alignment.cjs')

function uncovered(film, cues) {
  const tracks = filmTracks(film, 'subtitle')
  const existing = film?.subtitles || []
  const protectedCues = existing.filter(cue => trackFor(tracks, cue).role !== 'location')
  return cues.filter(cue => !protectedCues.some(other => other.start < cue.end && other.end > cue.start))
}

function dialogueLane(film = {}) {
  const tracks = filmTracks(film, 'subtitle')
  const existing = film.subtitles || []
  const available = tracks.find(t => !t.hidden && t.role === 'dialogue')
    || tracks.find(t => !t.hidden && !t.role && !existing.some(cue => trackFor(tracks, cue) === t))
  const track = available || { id: randomUUID(), name: '原声字幕' }
  const dialogue = { ...track, role: 'dialogue', hidden: false,
    name: film.subtitleTracks?.length ? track.name : '原声字幕',
    style: track.style || captionStyle({ size: 60, outline: 4, y: 84 }) }
  return { tracks, existing, available, dialogue }
}

function addCaptions(film, added) {
  const { tracks, existing, available, dialogue } = dialogueLane(film)
  const subtitleTracks = available ? tracks.map(t => t === available ? dialogue : t) : [...tracks, dialogue]
  const subtitles = [...existing, ...added.map(cue => ({ ...cue, id: randomUUID(), trackId: dialogue.id }))]
  return { ...film, subtitleTracks, subtitles, subtitleFollowSpeed: film.subtitleFollowSpeed !== false, revision: randomUUID() }
}

function previousCut(store, episode, film) {
  for (const row of store.revisionList(episode.id, 'film').slice(-8).reverse()) {
    const saved = store.get(row.id, 'revision')?.workbench?.data?.film
    if (saved?.clips && saved.revision !== film.revision) return saved
  }
}

async function transcribeTimeline(deps) {
  const { film, update, align } = deps
  update({ progress: 3, message: '读取剪辑原声' })
  const plan = await captionTimeline(deps, film)
  const { next, ...result } = await prepareCaptions(deps, plan)
  if (next) update({ progress: 98, message: '写入字幕轨' })
  saveCaptions(deps, film, next, align ? '原声对齐字幕前' : '原声加字幕前')
  return result
}

async function prepareCaptions({ episode, film, store, ffmpeg, ai, update, signal, isClosing, align }, plan, recognized) {
  const ensureActive = () => {
    signal.throwIfAborted()
    if (isClosing()) throw new Error('识别已中断')
  }
  if (align && !dialogueRows(film).length) throw new Error('当前剪辑没有可对齐的对白字幕')
  const { fps } = plan.preview
  const audible = plan.inputs.filter(({ clip, probe }) => probe.hasAudio && !clip.muted && (clip.volume ?? 1) > 0)
  if (!audible.length) throw new Error('当前剪辑没有可识别的原声，请检查片段和静音设置')
  const recognizer = recognized ? null : await openRecognizer()
  const groups = []
  const speech = []
  const { width, height } = captionArea(film?.ratio || episode.project.aspect_ratio)
  const style = captionStyle(dialogueLane(film).dialogue.style)
  const availableWidth = Math.floor((style.vertical ? height * .72 : width * .88) / (style.size + style.spacing))
  let detected = 0
  for (const [index, item] of audible.entries()) {
    ensureActive()
    if (!recognized) update({ progress: 5 + Math.floor(index / audible.length * 75), message: `识别原声 ${index + 1}/${audible.length}` })
    const words = recognized ? recognized.get(item) || [] : await recognizeClip(recognizer, ffmpeg, item, signal)
    if (align) {
      speech.push(...speechFrames(words, item, fps))
      continue
    }
    for (const group of captionGroups(words, item, fps, availableWidth)) {
      detected += group.cues.length
      if (!uncovered(film, group.cues).length) continue
      group.dialogue = !item.asset && !item.clip.exportId ? item.segment?.dialogue : ''
      groups.push(group)
    }
  }
  ensureActive()
  if (align) {
    if (!speech.length) throw new Error('原声中未识别到对白')
    update({ progress: 90, message: '逐条对齐字幕' })
    const { subtitles, subtitleCount, unmatchedCount } = alignSubtitles(film, plan, speech, previousCut(store, episode, film))
    const next = subtitleCount ? { ...film, subtitles, revision:randomUUID() } : null
    return { next, subtitleCount, unmatchedCount }
  }
  if (!detected) throw new Error('原声中未识别到对白')
  if (!groups.length) return { subtitleCount: 0 }
  update({ progress: 82, message: '校对字幕' })
  await proofread(groups, ai, signal)
  ensureActive()
  const cues = uncovered(film, groups.flatMap(group => group.cues))
  const subtitleCount = cues.length
  return { next:subtitleCount ? addCaptions(film || {}, cues) : null, subtitleCount }
}

module.exports = { transcribeTimeline, prepareCaptions, uncovered, addCaptions }
