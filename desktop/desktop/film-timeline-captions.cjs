const { randomUUID } = require('node:crypto')
const { planFilm } = require('./film.cjs')
const { storyboardFilmClips } = require('./film-storyboard.mjs')
const { filmTracks, trackFor } = require('./film-tracks.mjs')
const { captionPresets } = require('./film-captions.mjs')
const { defaultFilmFps } = require('./film-target.mjs')
const { filmBypassKey } = require('./film-shot-participation.mjs')
const { saveRevision } = require('./revisions.cjs')

// Use the edit clock, including trims, speed, skipped shots and actual media lengths.
// Post effects and output frame interpolation do not change the edit points.
function captionTimeline({ episode, store, directory, ffmpeg }, film) {
  const clips = storyboardFilmClips(episode.segments, film)
  return planFilm({ episode, store, directory, ffmpeg, film: {
    fps: film?.fps || defaultFilmFps, clips: clips.map(clip => ({ ...clip, transform: undefined })),
  } })
}

function sources(episode) {
  return JSON.stringify(episode.segments.map(s => [
    s.id, s.film_bypassed, s.frame_url, s.video?.id, s.video?.output_url, s.video?.actual_duration_seconds,
    s.video?.duration_seconds, s.duration_seconds,
  ]))
}

function saveTimeline({ episode, store, domain }, film, next, label, registerAssets, savedLabel) {
  return store.transaction(() => {
    const id = episode.id
    const key = 'workbench-' + id
    const current = store.get(key, 'workbench') || { id:key, revision:0, data:{} }
    if (JSON.stringify(current.data.film) !== JSON.stringify(film) || sources(domain.episode(id)) !== sources(episode)) {
      throw new Error('剪辑或采用版本已更新，请重试')
    }
    if (!next) return
    if (next.subtitles?.length > 240) throw new Error('字幕超过时间线的 240 条上限')
    registerAssets?.()
    saveRevision(store, episode, { scope:'film', label })
    store.put('workbench', { ...current, episode_id:id, revision:(current.revision || 0) + 1,
      data:{ ...current.data, film:next } }, id)
    if (savedLabel) saveRevision(store, episode, { scope:'film', label:savedLabel })
  })
}

const saveCaptions = saveTimeline

function shotRanges({ inputs, preview }) {
  const shots = new Map()
  for (const [index, item] of inputs.entries()) {
    const id = item.clip.segmentId
    if (!id) continue
    if (!shots.has(id)) shots.set(id, [])
    const ranges = shots.get(id)
    const start = item.firstFrame / preview.fps
    const end = preview.clipEnds[index]
    if (ranges.at(-1)?.end === start) ranges.at(-1).end = end
    else ranges.push({ start, end })
  }
  return shots
}

// The editor displays the current export's captions until the first timeline cue is saved.
async function inheritedCaptions({ episode, readFilmSubtitles }, film) {
  const saved = episode.jobs?.findLast(job => job.job_type === 'VIDEO_EXPORT' && job.status === 'DONE'
    && job.result_json?.output_url && !job.payload_json?.export_range)
  const output = saved?.result_json
  if (!output?.subtitle_url && !output?.subtitle_cues?.length) return []
  const payload = saved.payload_json || {}
  const takes = episode.segments.filter(s => !s.film_bypassed && s.video?.output_url)
  if ((payload.film_revision || null) !== (film?.revision || null)
    || (payload.film_bypass_key || '') !== filmBypassKey(episode.segments)
    || payload.videos?.length !== takes.length || takes.some((s,i) => payload.videos[i].video_id !== s.video.id)) return []
  if (Array.isArray(output.subtitle_cues)) {
    return output.subtitle_cues.map(c => ({ id:randomUUID(), start:c.start_ms / 1000, end:c.end_ms / 1000, text:c.text }))
  }
  const track = await readFilmSubtitles(episode.id, saved)
  if (track.error) throw new Error(track.error)
  return track.cues.map(c => ({ id:randomUUID(), start:c.startSeconds, end:c.endSeconds, text:c.text }))
}

async function addSceneTitle(deps, { segmentId, text }) {
  const film = deps.store.get('workbench-' + deps.episode.id, 'workbench')?.data?.film
  const plan = await captionTimeline(deps, film)
  const ranges = shotRanges(plan).get(segmentId)
  if (!ranges) throw new Error('该镜头未参与当前剪辑')
  const tracks = filmTracks(film, 'subtitle')
  const existing = film?.subtitles ?? await inheritedCaptions(deps, film)
  const titles = existing.filter(cue => trackFor(tracks, cue).role === 'location')
  const epsilon = .5 / plan.preview.fps
  const added = ranges.filter(({ start, end }) => {
    const same = titles.find(cue => cue.text === text && cue.start <= start + epsilon && cue.end >= end - epsilon)
    if (same && trackFor(tracks, same).hidden) throw new Error('已有相同题字，请显示场景题字轨')
    return !same
  })
  let next
  if (added.length) {
    const available = tracks.find(track => track.role === 'location' && !track.hidden &&
      !titles.some(cue => trackFor(tracks, cue) === track && added.some(r => cue.start < r.end - epsilon && cue.end > r.start + epsilon)))
    const track = available || { id:randomUUID(), name:'场景题字', role:'location',
      style:{ ...captionPresets.location.style, font:'sans', size:54, spacing:2.5, color:'#ffffff', outline:2.2, y:85 } }
    const cues = added.map(range => ({ ...range, id:randomUUID(), trackId:track.id, text }))
    next = { ...film, subtitleTracks:available ? tracks : [...tracks, track],
      subtitles:[...existing, ...cues], revision:randomUUID() }
  }
  saveCaptions(deps, film, next, '添加场景题字前')
  return { subtitleCount:added.length, titleRanges:ranges }
}

// One cue can span several shots. Keep only its intersections with each shot,
// allowing for the editor's centisecond rounding at a frame boundary.
async function sceneTitleIndex(deps, film) {
  const index = new Map()
  const tracks = filmTracks(film, 'subtitle')
  const titles = (film?.subtitles || []).filter(cue => trackFor(tracks, cue).role === 'location')
  if (!titles.length) return index
  const plan = await captionTimeline(deps, film)
  const epsilon = .5 / plan.preview.fps
  for (const [segmentId, ranges] of shotRanges(plan)) {
    const rows = []
    for (const range of ranges) {
      for (const cue of titles) {
        if (cue.end <= range.start + epsilon || cue.start >= range.end - epsilon) continue
        const start = cue.start >= range.start - epsilon ? cue.start : range.start
        const end = cue.end <= range.end + epsilon ? cue.end : range.end
        if (start < end) rows.push({ cue, text:cue.text, start, end })
      }
    }
    if (rows.length) index.set(segmentId, rows)
  }
  return index
}

function patchTitleCues(film, rows, replacement) {
  const tracks = filmTracks(film, 'subtitle')
  const flips = new Map()
  const subtitles = film.subtitles.flatMap(cue => {
    const edits = rows.filter(row => row.cue === cue)
    if (!edits.length) return [cue]
    const parts = []
    let cursor = cue.start
    for (const { start, end } of edits) {
      if (start > cursor) parts.push({ ...cue, start:cursor, end:start })
      if (replacement != null) parts.push({ ...cue, start, end, text:replacement })
      cursor = end
    }
    if (cursor < cue.end) parts.push({ ...cue, start:cursor })
    for (const part of parts.slice(1)) part.id = randomUUID()
    const track = trackFor(tracks, cue)
    if (track.flipCues?.[cue.id] != null) {
      if (!flips.has(track)) flips.set(track, { ...track.flipCues })
      const map = flips.get(track)
      delete map[cue.id]
      for (const part of parts) map[part.id] = track.flipCues[cue.id]
    }
    return parts
  })
  const subtitleTracks = tracks.map(t => flips.has(t) ? { ...t, flipCues:flips.get(t) } : t)
  return { ...film, subtitles, subtitleTracks, revision:randomUUID() }
}

async function editSceneTitle(deps, action) {
  const film = deps.store.get('workbench-' + deps.episode.id, 'workbench')?.data?.film
  const index = await sceneTitleIndex(deps, film)
  const rows = (index.get(action.segmentId) || []).filter(row => row.text === action.original)
  const titleRanges = rows.map(({ start, end }) => ({ start, end }))
  if (!rows.length || JSON.stringify(titleRanges) !== JSON.stringify(action.titleRanges)) {
    throw new Error('题字或剪辑已变更，请重新指定')
  }
  const deleting = action.tool === 'delete_scene_title'
  const next = !deleting && action.text === action.original ? null
    : patchTitleCues(film, rows, deleting ? null : action.text)
  saveCaptions(deps, film, next, deleting ? '删除场景题字前' : '修改场景题字前')
  return { subtitleCount:next ? rows.length : 0, titleRanges }
}

module.exports = { captionTimeline, saveTimeline, saveCaptions, addSceneTitle, sceneTitleIndex, editSceneTitle }
