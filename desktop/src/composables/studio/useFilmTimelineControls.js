// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { computed, nextTick, ref, watch } from 'vue'
import { defaultFilmFps } from '../../../desktop/film-target.mjs'
import { filmMediaKey } from '@/utils/filmMedia.js'
import { filmClipClock, filmClipAt } from '@/utils/filmPlayback.js'
import { filmClipTrim } from '@/utils/filmClipTrim.js'
import { filmTransitionFrame, filmDissolveLayer, syncFilmWhipSound } from '@/utils/filmTimeline.js'
import { useFilmClipMutations } from './useFilmClipMutations.js'

/** @param {T.FilmTimelineControlsDeps} deps */
export function useFilmTimelineControls({
  project,
  episode,
  segments,
  activeStep,
  sceneFilter,
  wb,
  notice,
  filmCuts,
  visibleFilmClips,
  inlineFilmClips,
  inlineFilmEnabled,
  baseFilmClips,
  bypassedFilmShots,
  filmSources,
  filmTimeline,
  currentFilmClip,
  missingFilmClipIds,
  missingFilmSource,
  previewExport,
  exportConfirmation,
  rifeComparison,
  filmPlayer,
  filmTrack,
  filmSound,
  filmSelectedClipId,
  filmTrim,
  filmInsert,
  filmPlayhead,
  filmExportTime,
  filmSourceTime,
  filmPlayback,
  filmSeekRevision,
  filmScrubbing,
  filmScrubTime,
  quickFilmLook,
  quickFilmSpeed,
  quickFilmCutId,
  quickFilmSaving,
  quickFilmBackup,
  quickFilmError,
  scrollToSegment,
  openWorkbenchStep,
  scrollToRequestedShot,
}) {
  let resumeAfterScrub = false

  const visibleFilmCuts = computed(() => {
    const ids = new Set(visibleFilmClips.value.map(clip => clip.id))
    return filmCuts.value.filter(cut => ids.has(cut.left.id) && ids.has(cut.right.id))
  })
  const quickFilmCut = computed(() => filmCuts.value.find(cut => cut.left.id === quickFilmCutId.value))
  const activeFilmCut = computed(() => !previewExport.value && filmCuts.value.find(cut =>
    cut.effect && cut.half >= 0.05 && Math.abs(cut.time - filmPlayheadOffset.value) < cut.half))
  const lookPreview = ref(null)
  const displayLook = computed(() => lookPreview.value || currentFilmClip.value?.look)

  /** @param {string} panel */
  async function toggleFilmLookPanel(panel) {
    const time = filmPlayheadOffset.value
    const wasExport = Boolean(previewExport.value)
    const playing = filmPlayer.value?.playing
    quickFilmLook.value = quickFilmLook.value === panel ? false : panel
    quickFilmSpeed.value = false
    quickFilmCutId.value = ''
    lookPreview.value = null
    if (wasExport !== Boolean(previewExport.value)) {
      await nextTick()
      await seekFilmPreview(time, playing)
    }
  }

  const filmDissolve = computed(() => {
    if (previewExport.value) return null
    const cut = filmCuts.value.find(cut => cut.effect?.type === 'dissolve' && Math.abs(cut.time - filmPlayheadOffset.value) < cut.half + 0.5)
    return filmDissolveLayer(cut, filmPlayheadOffset.value, /** @param {T.Clip} clip */ clip => clip.source)
  })

  /** @param {T.Payload} look */
  async function editInlineFilmLook(look) {
    const id = currentFilmClip.value?.id
    if (!id) return
    await saveQuickFilm(draft => {
      const clip = draft.clips.find(item => item.id === id)
      if (clip) clip.look = look
    })
    lookPreview.value = null
  }

  async function toggleInlineFilmMirror() {
    const clip = currentFilmClip.value
    if (!clip?.videoUrl || filmTrim.value) return
    const exported = Boolean(previewExport.value)
    const time = filmPlayheadOffset.value
    const playing = filmPlayer.value?.playing
    if (await saveQuickFilm(draft => {
      const target = draft.clips.find(item => item.id === clip.id)
      if (target) target.mirrorX = target.mirrorX !== true
    }) && exported) await seekFilmPreview(time, playing)
  }

  const filmMotion = computed(() => filmTransitionFrame(activeFilmCut.value, filmPlayheadOffset.value))

  function syncFilmSound() {
    syncFilmWhipSound(filmSound.value, activeFilmCut.value, filmPlayheadOffset.value,
      activeStep.value === 'film' && filmPlayback.value.playing && !filmPlayback.value.muted)
  }

  watch(activeStep, step => { if (step !== 'film') filmPlayback.value = { playing: false, muted: false } })

  const filmPlayheadOffset = computed(() => {
    if (filmScrubTime.value !== null) return filmScrubTime.value
    if (previewExport.value) return Math.min(filmExportTime.value, filmTimeline.value.duration)
    const clip = currentFilmClip.value
    return clip ? clip.start + Math.min(filmPlayhead.value, clip.duration) : 0
  })

  watch([activeFilmCut, filmPlayheadOffset, filmPlayback, activeStep], syncFilmSound)

  const editClock = computed(() => filmClipClock(inlineFilmClips.value))
  const filmTrackEditDuration = computed(() => inlineFilmEnabled.value ? editClock.value.duration : filmTimeline.value.duration)
  const filmTrackEditPosition = computed(() => {
    const current = currentFilmClip.value
    if (!current || previewExport.value || !sceneFilter.value || wb.data.film?.clips) return filmPlayheadOffset.value
    const start = editClock.value.offsets.get(current.id) ?? editClock.value.duration
    return start + (filmPlayheadOffset.value - current.start)
  })
  const filmActiveCaptions = computed(() => filmTrack.value?.activeCaptions || [])

  /** @param {T.Clip} clip */
  function filmClipTitle(clip) {
    if (missingFilmClipIds.value.has(clip.id)) return '素材缺失'
    if (clip.source) return clip.source.name
    return clip.segment ? `镜头 ${wb.shotLabel(clip.segment)}` : clip.label || '素材缺失'
  }

  /** @param {T.Clip} clip */
  function selectFilmClip(clip) {
    filmPlayer.value?.pause()
    quickFilmCutId.value = ''
    void seekFilmPreview(clip.start)
  }

  /** @param {KeyboardEvent & {target: Element}} event */
  function filmKeyboard(event) {
    if (activeStep.value !== 'film' || wb.filmEditor || exportConfirmation.value || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (!event.target.closest('.episode-production-timeline, .workbench-film-preview, .episode-export-result')
      || event.target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return
    if (event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        if (filmPlayer.value?.playing) filmPlayer.value.pause()
        else void filmPlayer.value?.play()
      }
    } else if (['ArrowLeft', 'ArrowRight'].includes(event.key) && !event.target.closest('[data-film-trim], .film-timeline-ruler')) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) void filmTrack.value?.selectAdjacent(event.key === 'ArrowLeft' ? -1 : 1)
    }
  }

  /** @param {T.Clip} clip */
  function startFilmTrim(clip) {
    const sourceTime = previewExport.value
      ? (clip.trimStart || 0) + Math.max(0, filmExportTime.value - clip.start) * (clip.speed || 1)
      : filmSourceTime.value
    filmPlayer.value?.pause()
    quickFilmCutId.value = ''
    filmSelectedClipId.value = clip.id
    filmTrim.value = {
      id: clip.id,
      sourceUrl: clip.source.url,
      sourceTime,
      initialStart: clip.trimStart || 0,
      initialEnd: clip.end,
      range: { start: clip.trimStart || 0, end: clip.end },
    }
  }

  /** @param {{id: string, start: number, end: number, edge: string}} range */
  async function previewFilmTrim(range) {
    const trim = filmTrim.value
    if (!trim || trim.id !== range.id) return
    trim.range = range
    const previewRange = trim.range
    await nextTick()
    if (filmTrim.value !== trim || trim.range !== previewRange) return
    const clip = currentFilmClip.value
    if (clip?.id !== trim.id) return
    const source = range.edge === 'start' ? range.start
      : Math.max(range.start, range.end - (clip.speed || 1) / (wb.data.film?.fps || defaultFilmFps))
    updateFilmPreview(source)
    filmPlayer.value?.seek(source)
    filmSeekRevision.value++
  }

  /** @param {{cancelled: boolean}} input */
  async function finishFilmTrim({ cancelled }) {
    const trim = filmTrim.value
    if (!trim) return
    const episodeId = episode.value.id
    const clip = filmTimeline.value.clips.find(item => item.id === trim.id)
    let sourceTime = trim.sourceTime
    const changed = trim.range.start !== trim.initialStart || trim.range.end !== trim.initialEnd
    if (!cancelled && changed && clip) {
      const range = filmClipTrim({ ...clip, trimStart: trim.range.start, end: trim.range.end },
        'end', 0, clip.limit, wb.data.film?.fps || defaultFilmFps)
      const saved = await saveQuickFilm(draft => {
        const target = draft.clips.find(item => item.id === trim.id)
        if (!target || filmSources.value.get(filmMediaKey(target))?.url !== trim.sourceUrl) throw new Error('片段素材已变化，请重新裁剪')
        Object.assign(target, { start: range.start, end: range.end, full: false, planned: false })
      })
      if (saved) sourceTime = filmSourceTime.value
    }
    if (episode.value?.id !== episodeId || filmTrim.value !== trim) return
    filmTrim.value = null
    await nextTick()
    const updated = filmTimeline.value.clips.find(item => item.id === trim.id)
    if (updated) {
      const local = (sourceTime - (updated.trimStart || 0)) / (updated.speed || 1)
      await seekFilmPreview(updated.start + Math.max(0, Math.min(local, updated.duration - 0.0001)))
    }
  }

  /** @param {number} value */
  async function seekFilmPreview(value, play = false, continuous = false) {
    const { clips, duration } = filmTimeline.value
    const position = Math.min(duration, Math.max(0, Number(value)))
    const clip = filmClipAt(clips, position)
    if (!clip) return
    if (clip.segment) scrollToSegment(clip.segment)
    filmSelectedClipId.value = clip.id
    if (previewExport.value) {
      filmExportTime.value = position
      filmPlayer.value?.seek(position)
    } else {
      const source = (clip.trimStart || 0) + (position - clip.start) * (clip.speed || 1)
      await nextTick()
      if (activeStep.value !== 'film' || previewExport.value || currentFilmClip.value?.id !== clip.id) return
      updateFilmPreview(source)
      filmPlayer.value?.seek(source)
    }
    if (!continuous) filmSeekRevision.value++
    if (play) void filmPlayer.value?.play()
  }

  function startFilmScrub() {
    filmScrubbing.value = true
    resumeAfterScrub = Boolean(filmPlayer.value?.playing)
    filmPlayer.value?.pause()
  }

  /** @param {number} time */
  function seekFilmRuler(time) {
    if (filmScrubbing.value) filmScrubTime.value = time
    void seekFilmPreview(time, !filmScrubbing.value && Boolean(filmPlayer.value?.playing))
  }

  /** @param {number} time */
  async function finishFilmScrub(time) {
    filmScrubTime.value = time
    await seekFilmPreview(time, resumeAfterScrub && time < filmTimeline.value.duration)
    filmScrubTime.value = null
    filmScrubbing.value = false
    resumeAfterScrub = false
  }

  /** @param {number} sourceTime */
  function updateFilmPreview(sourceTime) {
    const clip = currentFilmClip.value
    filmSourceTime.value = sourceTime
    filmPlayhead.value = clip ? Math.max(0, (sourceTime - (clip.trimStart || 0)) / (clip.speed || 1)) : 0
  }

  function advanceFilmPreview() {
    const next = filmTimeline.value.clips[(currentFilmClip.value?.index ?? -1) + 1]
    if (next) void seekFilmPreview(next.start, true, true)
  }

  watch(() => episode.value?.id, () => {
    exportConfirmation.value = null
    rifeComparison.value = null
    filmTrim.value = null
    quickFilmLook.value = false
    quickFilmCutId.value = ''
    quickFilmSpeed.value = false
    quickFilmError.value = ''
    filmSelectedClipId.value = ''
  })
  watch([() => currentFilmClip.value?.id, () => currentFilmClip.value?.source?.url], () => {
    filmPlayhead.value = 0
    filmSourceTime.value = currentFilmClip.value?.trimStart || 0
    lookPreview.value = null
  })
  watch(sceneFilter, () => {
    filmSelectedClipId.value = ''
    quickFilmCutId.value = ''
  })

  const {
    quickFilmDraft,
    saveQuickFilm,
    openFilmInsert,
    insertFilmClip,
    removeFilmItems,
    setInlineFilmDuration,
    editFilmShot,
    setInlineFilmSpeed,
    selectInlineFilmCut,
    editInlineFilmCut,
    previewInlineFilmCut,
  } = useFilmClipMutations({
    project,
    episode,
    segments,
    sceneFilter,
    wb,
    notice,
    visibleFilmClips,
    inlineFilmClips,
    inlineFilmEnabled,
    baseFilmClips,
    bypassedFilmShots,
    filmSources,
    filmTimeline,
    currentFilmClip,
    missingFilmSource,
    previewExport,
    filmPlayer,
    filmTrack,
    filmTrim,
    filmInsert,
    filmExportTime,
    filmSourceTime,
    filmPlayheadOffset,
    quickFilmLook,
    quickFilmSpeed,
    quickFilmCutId,
    quickFilmCut,
    quickFilmSaving,
    quickFilmBackup,
    quickFilmError,
    filmClipTitle,
    seekFilmPreview,
    openWorkbenchStep,
    scrollToRequestedShot,
  })

  watch(() => previewExport.value?.output_url, () => { filmExportTime.value = 0 })
  watch(filmPlayheadOffset, () => {
    if (filmScrubbing.value || filmTrim.value) return
    const track = filmTrack.value?.scrollContainer
    const playhead = track?.querySelector('.film-timeline-playhead')
    if (!(playhead instanceof HTMLElement)) return
    const position = playhead.offsetLeft
    if (position < track.scrollLeft || position >= track.scrollLeft + track.clientWidth) {
      track.scrollLeft = position - 24
    }
  }, { flush: 'post' })

  return {
    visibleFilmCuts,
    quickFilmCut,
    activeFilmCut,
    lookPreview,
    displayLook,
    toggleFilmLookPanel,
    filmDissolve,
    editInlineFilmLook,
    toggleInlineFilmMirror,
    filmMotion,
    syncFilmSound,
    filmPlayheadOffset,
    editClock,
    filmTrackEditDuration,
    filmTrackEditPosition,
    filmActiveCaptions,
    filmClipTitle,
    selectFilmClip,
    filmKeyboard,
    startFilmTrim,
    previewFilmTrim,
    finishFilmTrim,
    seekFilmPreview,
    startFilmScrub,
    seekFilmRuler,
    finishFilmScrub,
    updateFilmPreview,
    advanceFilmPreview,
    quickFilmDraft,
    saveQuickFilm,
    openFilmInsert,
    insertFilmClip,
    removeFilmItems,
    setInlineFilmDuration,
    editFilmShot,
    setInlineFilmSpeed,
    selectInlineFilmCut,
    editInlineFilmCut,
    previewInlineFilmCut,
  }
}
