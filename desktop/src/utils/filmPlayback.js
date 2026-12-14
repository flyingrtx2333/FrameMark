import { filmClipDuration } from './filmTimeline.js'

// Source in/out points stay on the clip. These are positions on the edited timeline.
export function filmClipClock(clips) {
  const offsets = new Map()
  let duration = 0
  const entries = clips.map(clip => {
    offsets.set(clip.id, duration)
    const entry = { start: duration, clip }
    duration += filmClipDuration(clip)
    return entry
  })
  return { offsets, entries, duration }
}

export function filmClipAt(entries, time) {
  let left = 0, right = entries.length
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (entries[middle].start <= time) left = middle + 1
    else right = middle
  }
  return entries[left - 1]
}

export function syncFilmAudio(players, tracks, position, playing, force = false) {
  for (const track of tracks) {
    const media = players.get(track.id)
    if (!media || media.readyState < 1) continue
    const elapsed = position - track.offset
    if (!playing || track.muted || elapsed < 0 || elapsed >= track.end - track.start) {
      if (!media.paused) media.pause()
      continue
    }
    const time = track.start + elapsed
    const inGain = track.fadeIn ? Math.min(1, elapsed / track.fadeIn) : 1
    const outGain = track.fadeOut ? Math.min(1, (track.end - time) / track.fadeOut) : 1
    const volume = Math.max(0, Math.min(1, (track.volume ?? 1) * inGain * outGain))
    if (Math.abs(media.volume - volume) > .000001) media.volume = volume
    const drift = time - media.currentTime
    let rate = 1
    // Preserve continuous sound while the video clock settles across a cut.
    if (force || media.paused || Math.abs(drift) > .75) {
      if (Math.abs(drift) > .001) media.currentTime = time
    } else if (Math.abs(drift) > .04) {
      rate += Math.max(-.04, Math.min(.04, drift * .15))
    }
    if (!media.preservesPitch) media.preservesPitch = true
    if (Math.abs(media.playbackRate - rate) > .002) media.playbackRate = rate
    if (media.paused) media.play().catch(() => {})
  }
}
