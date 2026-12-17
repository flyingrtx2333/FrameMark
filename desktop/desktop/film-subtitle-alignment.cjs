const { filmTracks, trackFor } = require('./film-tracks.mjs')
const { content } = require('./film-speech-cues.cjs')

// Old drafts have just one unnamed track. Prefer explicit dialogue tracks if present.
function dialogueRows(film) {
  const tracks = filmTracks(film, 'subtitle')
  const dialogue = tracks.some(t => !t.hidden && t.role === 'dialogue')
  return (film?.subtitles || []).filter(cue => {
    const track = trackFor(tracks, cue)
    return !track.hidden && (dialogue ? track.role === 'dialogue' : !track.role) && content(cue.text || '')
  })
}

const letters = text => [...content(text).toLowerCase()]

function speechFrames(words, { firstFrame, speed, length }, fps) {
  const limit = firstFrame + Math.round(length * fps)
  return words.flatMap(({ text, time }) => {
    const frame = firstFrame + Math.round(time * fps / speed)
    return frame >= limit ? [] : letters(text).map(char => ({ char, frame, limit }))
  })
}

// A trim only translates the surviving material. Compute its exact displacement
// from the last backup with unchanged cues. Verify it against speech before use.
function trimOffsets(film, previous, { inputs, preview: { fps } }) {
  const offsets = new Map()
  if (previous?.clips?.length !== inputs.length || previous.fps !== film.fps) return offsets
  const old = new Map(previous.subtitles?.map(cue => [cue.id, cue]))
  const spans = []
  let first = 0
  for (const [i, item] of inputs.entries()) {
    const before = previous.clips[i]
    const { clip, speed, start, effectiveEnd, firstFrame } = item
    if (!before.id || ['id','segmentId','mediaId','exportId','kind'].some(key => before[key] !== clip[key])
      || (before.speed || 1) !== speed) return new Map()
    const oldStart = before.start || 0
    const oldLength = Math.round((before.end - oldStart) * fps / speed)
    const delta = firstFrame - first + Math.round((oldStart - start) * fps / speed)
    if (delta && item.probe.hasAudio && !clip.muted && (clip.volume ?? 1) > 0) {
      const from = Math.max(first, firstFrame - delta)
      const to = Math.min(first + oldLength, firstFrame + Math.round((effectiveEnd - start) * fps / speed) - delta)
      const last = spans.at(-1)
      if (last?.delta === delta && last.to === from) last.to = to
      else spans.push({ from, to, delta })
    }
    first += oldLength
  }
  for (const cue of film.subtitles) {
    const prior = old.get(cue.id)
    if (!prior || prior.text !== cue.text || prior.start !== cue.start || prior.end !== cue.end) continue
    const span = spans.find(s => Math.round(cue.start * fps) >= s.from && Math.round(cue.end * fps) <= s.to)
    if (span) offsets.set(cue, span)
  }
  return offsets
}

// Look across shot boundaries. Allow a few recognition substitutions in long
// lines, but do not infer missing text or rewrite a manually corrected word.
function matchLine(chars, speech, expected, fps) {
  const n = chars.length
  const tolerance = Math.floor(n / 4)
  let best, runnerUp = Infinity
  for (let i = 0; i <= speech.length - n; i++) {
    const start = speech[i].frame
    const distance = Math.abs(start - expected)
    if (n < 3 && distance > fps * .4) continue
    let errors = 0
    for (let j = 0; j < n; j++) {
      if (j && speech[i+j].frame - speech[i+j-1].frame > fps) { errors = Infinity; break }
      if (speech[i+j].char !== chars[j] && ++errors > tolerance) break
    }
    if (errors > tolerance) continue
    const score = errors * fps + distance
    if (!best || score < best.score) {
      runnerUp = best?.score ?? Infinity
      const last = speech[i+n-1]
      const end = Math.min(last.limit, speech[i+n]?.frame ?? Infinity, last.frame + Math.round(.3 * fps))
      best = { start, end, score, distance }
    } else runnerUp = Math.min(runnerUp, score)
  }
  if (best && runnerUp - best.score > fps * .1 && best.end > best.start) return best
}

function alignSubtitles(film, plan, speech, previous) {
  const { fps, duration } = plan.preview
  const limit = Math.round(duration * fps)
  const offsets = trimOffsets(film, previous, plan)
  const verified = new Set()
  const rows = dialogueRows(film).map(cue => {
    const start = Math.round(cue.start * fps), end = Math.round(cue.end * fps)
    const span = offsets.get(cue)
    const chars = letters(cue.text)
    const hit = matchLine(chars, speech, start + (span?.delta || 0), fps)
    if (span && chars.length >= 4 && hit?.distance <= .13 * fps) verified.add(span)
    return { cue, start, end, span, hit }
  })
  const proposals = new Map()
  for (const { cue, start, end, span, hit } of rows) {
    const offset = verified.has(span) ? span.delta : 0
    if (!hit && !offset) continue
    // Keep the editor's lead and tail within recognizer precision. This also
    // avoids accumulating rounding errors when the same task runs twice.
    const from = hit && Math.abs(hit.start - start - offset) > .13 * fps ? hit.start : start + offset
    const to = hit && Math.abs(hit.end - end - offset) > .23 * fps ? hit.end : end + offset
    if (from < 0 || to <= from || from >= limit) continue
    proposals.set(cue, from === start && to === end && cue.end <= duration ? cue
      : { ...cue, start:from / fps, end:Math.min(limit, to) / fps })
  }

  // Conflicting matches, including two repeated lines mapped to one utterance,
  // must not move past one another or collide with a line that stayed in place.
  const tracks = filmTracks(film, 'subtitle')
  for (const track of tracks) {
    const lane = film.subtitles.filter(c => trackFor(tracks, c) === track).sort((a,b) => a.start-b.start)
    for (let i = 1; i < lane.length; i++) {
      const a = lane[i-1], b = lane[i]
      if ((proposals.get(a) || a).end <= (proposals.get(b) || b).start) continue
      const removed = proposals.delete(a)
      if (proposals.delete(b) || removed) i = Math.max(0, i-2)
    }
  }
  const changed = new Map([...proposals].filter(([a,b]) => a.start !== b.start || a.end !== b.end))
  return {
    subtitles:film.subtitles.map(cue => changed.get(cue) || cue),
    subtitleCount:changed.size, unmatchedCount:rows.length - proposals.size,
  }
}

module.exports = { dialogueRows, speechFrames, alignSubtitles }
