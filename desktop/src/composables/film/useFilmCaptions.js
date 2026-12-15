import { computed } from 'vue'
import { layoutCaptions } from '../../../desktop/film-captions.mjs'
import { filmTracks, trackFor } from '../../../desktop/film-tracks.mjs'
import { timelineRows, filmClipDuration as duration } from '@/utils/filmTimeline.js'

export function useFilmCaptions(
  { selected, selectedKind, position },
  { clips, audio, subtitles, ratio, source, trackSettings, checkpoint, changed, seekTimeline, syncPlayback },
) {
  const shownCues = computed(() =>
    layoutCaptions({ ...trackSettings.value, ratio: ratio.value }, subtitles.value || []),
  )

  const subtitleLanes = computed(() => filmTracks(trackSettings.value, 'subtitle'))

  const currentCaptionTrack = computed(() => {
    const cue = selectedKind.value === 'subtitle' && subtitles.value?.find((c) => c.id === selected.value)
    return cue && trackFor(subtitleLanes.value, cue)
  })

  const captionClips = computed(() => {
    let start = 0
    return clips.value.map((c) => {
      const info = source(c)
      const item = {
        ...c,
        start,
        trimStart: c.start,
        duration: duration(c),
        videoUrl: info?.kind === 'video' ? info.url : null,
      }
      start += item.duration
      return item
    })
  })

  function styleCaptionTrack(patch) {
    if (!currentCaptionTrack.value) return
    checkpoint()
    trackSettings.value.subtitleTracks = subtitleLanes.value.map((t) =>
      t.id === currentCaptionTrack.value.id ? { ...t, ...patch } : t,
    )
    changed()
  }

  const activeSubtitles = computed(() =>
    shownCues.value.filter((cue) => position.value >= cue.start && position.value < cue.end),
  )

  const rows = computed(() => timelineRows(trackSettings.value, audio.value, subtitles.value || []))

  const audioTracks = computed(() => filmTracks(trackSettings.value, 'audio'))

  function toggleLane(row) {
    checkpoint()
    const list = filmTracks(trackSettings.value, row.kind)
    const key = row.kind === 'audio' ? 'muted' : 'hidden'
    trackSettings.value[row.kind + 'Tracks'] = list.map((item) =>
      item.id === row.id ? { ...item, [key]: !item[key] } : item,
    )
    syncPlayback()
    changed()
  }

  function selectLaneItem(kind, bar) {
    seekTimeline(bar.start)
    selected.value = bar.item.id
    selectedKind.value = kind
  }

  return {
    subtitleLanes,
    currentCaptionTrack,
    captionClips,
    styleCaptionTrack,
    activeSubtitles,
    rows,
    audioTracks,
    toggleLane,
    selectLaneItem,
  }
}
