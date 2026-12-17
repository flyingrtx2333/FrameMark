import { previewHidden } from '@/composables/previewVisibility.js'
import { filmClipAt, syncFilmAudio } from '@/utils/filmPlayback.js'
import { syncFilmWhipSound } from '@/utils/filmTimeline.js'

export function useFilmPlayback(
  { selected, selectedKind, activeClipId, position },
  { clips, fps, total, clock, selectedClip, offsetOf, clipTime, activeCut },
  { videoPlayers, transitionAudio, audioPlayers, playing, videoDurations, playbackAudio },
  { error },
) {
  let animation,
    previousTime = 0

  function seekTimeline(value, force = true) {
    position.value = Math.max(0, Math.min(total.value, Number(value) || 0))
    const clip = filmClipAt(clock.value.entries, position.value)?.clip
    if (clip) {
      activeClipId.value = clip.id
      if (selectedKind.value === 'clip') selected.value = clip.id
    }
    syncPlayback(force)
  }

  function seek(event) {
    const clip = selectedClip.value
    if (clip) seekTimeline(offsetOf(clip) + (Number(event.target.value) - clip.start) / (clip.speed || 1))
  }

  function applyAudio() {
    syncPlayback()
  }

  function syncPlayback(force = false) {
    const clip = selectedClip.value
    const video = videoPlayers.get(clip?.id)
    for (const element of videoPlayers.values()) {
      if (element !== video && !element.paused) element.pause()
    }
    syncTransitionSound(force)
    if (clip && video?.readyState >= 1) {
      const speed = clip.speed || 1
      const target = Math.min(video.duration, clip.end - 0.01, clip.start + clipTime.value * speed)
      if (force || Math.abs(video.currentTime - target) > 0.25) video.currentTime = Math.max(0, target)
      const volume = clip.muted ? 0 : (clip.volume ?? 1)
      if (video.volume !== volume) video.volume = volume
      if (!video.preservesPitch) video.preservesPitch = true
      if (video.playbackRate !== speed) video.playbackRate = speed
      if (!playing.value) {
        if (!video.paused) video.pause()
      } else if (video.paused) {
        video.play().catch((reason) => {
          if (reason.name === 'AbortError') return
          error.value = reason.message
          pausePlayback()
        })
      }
    }
    syncFilmAudio(audioPlayers, playbackAudio.value, position.value, playing.value, force)
  }

  function syncTransitionSound(force) {
    syncFilmWhipSound(transitionAudio.value, activeCut.value, position.value, playing.value, force)
  }

  function loaded(clip, element) {
    if (Number.isFinite(element.duration) && element.duration > 0) {
      videoDurations.value[clip.id] = element.duration
      if (clip.end > element.duration) clip.end = element.duration
    }
    if (clip.id === selectedClip.value?.id) syncPlayback(true)
    else element.currentTime = clip.start
  }

  function tick(now) {
    if (!playing.value) return
    if (previousTime) seekTimeline(position.value + (now - previousTime) / 1000, false)
    previousTime = now
    if (position.value >= total.value) {
      playing.value = false
      syncPlayback()
      previousTime = 0
      return
    }
    animation = requestAnimationFrame(tick)
  }

  function pausePlayback(force = false) {
    playing.value = false
    cancelAnimationFrame(animation)
    previousTime = 0
    syncPlayback(force)
  }

  function play() {
    if (playing.value) return pausePlayback(true)
    if (!clips.value.length || previewHidden.value) return
    if (position.value >= total.value) seekTimeline(0)
    playing.value = true
    previousTime = 0
    animation = requestAnimationFrame(tick)
    syncPlayback(true)
  }

  function editTime(event) {
    const pieces = event.target.value.split(':').map(Number)
    if (
      pieces.length !== 4 ||
      pieces.some((value) => !Number.isInteger(value) || value < 0) ||
      pieces[1] >= 60 ||
      pieces[2] >= 60 ||
      pieces[3] >= fps.value
    ) {
      error.value = '时间格式为 时:分:秒:帧'
      return
    }
    seekTimeline(pieces[0] * 3600 + pieces[1] * 60 + pieces[2] + pieces[3] / fps.value)
  }

  return {
    seekTimeline,
    seek,
    applyAudio,
    syncPlayback,
    syncTransitionSound,
    loaded,
    pausePlayback,
    play,
    editTime,
  }
}
