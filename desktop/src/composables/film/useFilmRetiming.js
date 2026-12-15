import { filmClipDuration as duration, filmSpeed, retimeFilmSubtitles } from '@/utils/filmTimeline.js'

export function useFilmRetiming(
  { fps, total, selectedClip, offsetOf, clipTime },
  {
    props,
    subtitleFollowSpeed,
    subtitles,
    error,
    position,
    snapping,
    speedInput,
    retiming,
    source,
    checkpoint,
    changed,
    seekTimeline,
    syncPlayback,
  },
) {
  function focusClipSpeed() {
    speedInput.value?.focus()
    speedInput.value?.select()
  }

  async function setClipSpeed(value) {
    const clip = selectedClip.value
    if (!clip || retiming.value) return
    const previous = clip.speed || 1
    const speed = filmSpeed(value, previous)
    if (speedInput.value) speedInput.value.value = speed
    if (speed === previous) return
    if (subtitles.value === undefined && props.readSubtitles) {
      retiming.value = true
      try {
        const inherited = await props.readSubtitles()
        if (selectedClip.value !== clip) return
        subtitles.value = inherited?.map((cue) => ({ ...cue }))
      } catch (reason) {
        error.value = reason.message
        if (speedInput.value) speedInput.value.value = previous
        return
      } finally {
        retiming.value = false
      }
    }
    const sourceTime = clipTime.value * previous
    const offset = offsetOf(clip)
    const oldDuration = duration(clip)
    checkpoint()
    clip.speed = speed
    subtitles.value = retimeFilmSubtitles(
      subtitles.value,
      offset,
      oldDuration,
      duration(clip),
      subtitleFollowSpeed.value,
    )
    const localTime = Math.min(sourceTime / speed, duration(clip) - 0.0001)
    seekTimeline(offset + localTime)
    changed()
  }

  function normalizeClip() {
    const clip = selectedClip.value
    if (!clip) return
    const limit =
        clip.planned || clip.kind === 'image' || clip.kind === 'color'
          ? 900
          : Number(source(clip)?.duration || 900),
      frame = (clip.speed || 1) / fps.value,
      step = snapping.value ? frame : 0.001
    clip.start = Math.max(0, Math.min(limit - frame, Math.round((Number(clip.start) || 0) / step) * step))
    clip.end = Math.max(clip.start + frame, Math.min(limit, Math.round((Number(clip.end) || limit) / step) * step))
    if (clip.end < limit - frame / 2) clip.full = false
    position.value = Math.min(position.value, total.value)
    syncPlayback(true)
    changed()
  }

  return { focusClipSpeed, setClipSpeed, normalizeClip }
}
