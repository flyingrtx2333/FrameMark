// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { filmBypassKey, isFilmClipIncluded } from '../../../desktop/film-shot-participation.mjs'
import { blackFilmMedia, filmMediaKey, filmShotMedia, filmShotPlaceholder } from '@/utils/filmMedia.js'
import { filmClipAt } from '@/utils/filmPlayback.js'
import { formatVideoEditSecond } from '@/composables/studio/useVideoHistoryAndEdit.js'
import { filmPostClipIds, filmClipDuration, isMissingShotFilmClip, storyboardFilmClips } from '@/utils/filmTimeline.js'
import { useFilmSourceDurations } from '@/composables/useFilmSourceDurations.js'
import { useFilmProxy } from '@/composables/useFilmProxy.js'
import { computed, ref, shallowRef, watch } from 'vue'
import { storyApi } from '@/api/story.js'

/** @param {Pick<T.Modules, 'session' | 'status'>} deps */
export function useFilmSession({ session, status }) {
  const { episode, activeJob, segments, wb, activeStep, sceneFilter, filteredSegments, selectedShotId } = session
  const { bypassedFilmShots, videoHasPlayableOutput, completedFilmVideoSegments, completedVideoSegments,
    timelinePreview } = status

  const pollingExportJobId = ref('')
  const subtitleBurning = ref(false)
  const subtitleBurnError = ref('')

  const exportConfirmation = ref(null)
  const rifeComparison = ref(null)
  const lastRifeComparison = computed(() => {
    const id = exportConfirmation.value?.focus?.id
    return id && episode.value?.jobs?.findLast(job => job.status === 'DONE' && job.result_json?.comparison?.clipId === id)?.result_json
  })
  const exportScreen = ref(null)
  const productionPreview = ref(null)
  const productionPreviewRequestId = ref(0)
  const coverDesigner = ref(null)
  const coverDesignerVideo = ref(null)
  const pollingCoverJobId = ref('')

  const latestExport = computed(() => episode.value?.latest_export || null)
  /** @param {T.Job} job */
  const isSavedExport = (job) => !job?.payload_json?.export_range && job?.status === 'DONE' && Boolean(job.result_json?.output_url)
  const savedExport = computed(() => isSavedExport(latestExport.value)
    ? latestExport.value
    : episode.value?.jobs?.findLast(job => job.job_type === 'VIDEO_EXPORT' && isSavedExport(job)))
  const completedExport = computed(() => savedExport.value?.result_json || null)
  const canAddFilmSubtitles = computed(() => {
    const film = completedExport.value
    return !!film?.subtitle_url && ['audio', 'edited'].includes(film.subtitle_source)
      && film.burned_subtitle_url !== film.subtitle_url
  })
  const addFilmSubtitlesLabel = computed(() => {
    if (subtitleBurning.value) {
      const task = activeJob.value
      return (task?.payload_json?.subtitleSourceId && ['PENDING', 'RUNNING'].includes(task.status) && task.message) || '正在添加字幕…'
    }
    return completedExport.value?.burned_subtitle_url ? '更新字幕' : '添加字幕'
  })
  const completedExportMatchesCurrentVideos = computed(() => {
    if (!completedExport.value) return false
    if ((savedExport.value.payload_json?.film_bypass_key || '') !== filmBypassKey(segments.value)) return false
    const exported = savedExport.value.payload_json?.videos
    const production = savedExport.value.production_shots?.filter(row => !bypassedFilmShots.value.has(row.id))
    if (production?.length) {
      const ids = new Set(production.map(row => row.id))
      const shots = segments.value.filter(shot => ids.has(shot.id))
      return shots.length === production.length && shots.every((shot,index) =>
        shot.id === production[index].id && shot.video?.id === production[index].accepted && videoHasPlayableOutput(shot.video))
    }
    const current = completedFilmVideoSegments.value
    if (!Array.isArray(exported)) return current.length === 0
    return exported.length === current.length && exported.every((item, index) => item.video_id === current[index].video.id)
  })
  const filmTrim = ref(null)
  /** @type {T.Ports['film']['quickFilmLook']} */
  const quickFilmLook = ref(false)
  const filmFocusMonitor = ref(null)
  const previewExport = computed(() => {
    if (filmTrim.value || quickFilmLook.value || exportConfirmation.value?.film) return null
    if (missingFilmClipIds.value.size) return null
    if (baseFilmClips.value.length !== (wb.data.film?.clips?.length ?? completedVideoSegments.value.length)) return null
    const payload = savedExport.value?.payload_json
    const revision = wb.data.film?.revision
    const exportedRevision = payload?.film_revision
    if ((revision || exportedRevision) && revision !== exportedRevision) return null
    if (!exportedRevision && !payload?.production && wb.data.film?.clips?.length && inlineFilmEnabled.value) return null
    return completedExportMatchesCurrentVideos.value ? completedExport.value : null
  })
  const filmExportInfo = computed(() => {
    const output = previewExport.value
    return output ? `${output.burned_subtitle_url ? '带字幕成片' : '合并成片'} · ${formatVideoEditSecond(output.duration_seconds)} 秒 · ${output.width} × ${output.height}` : ''
  })
  const filmPlayer = ref(null)
  const filmTrack = ref(null)
  const filmPlayhead = ref(0)
  const filmExportTime = ref(0)
  const filmSelectedClipId = ref('')
  const filmSourceTime = ref(0)
  const filmPlayback = ref({ playing: false, muted: false })
  const filmSeekRevision = ref(0)
  const filmSound = ref(null)
  const filmScrubbing = ref(false)
  const filmScrubTime = ref(null)
  const quickFilmSpeed = ref(false)
  const quickFilmCutId = ref('')
  const quickFilmSaving = ref(false)
  const quickFilmBackup = ref('')
  const quickFilmError = ref('')
  const { sourceDuration: filmSegmentDuration, recordDuration: recordFilmSourceDuration, hasSourceDuration: hasFilmSourceDuration, dimensions: filmDimensions } = useFilmSourceDurations(
    () => activeStep.value === 'film' ? completedVideoSegments.value.map(segment => segment.video.output_url) : [],
    () => episode.value?.id,
  )
  const filmInsert = ref(null)
  const filmAssets = ref([])
  const referencedFilms = ref([])
  const filmLibraryLoading = ref(false)
  const filmLibraryError = ref('')
  const shotMedia = computed(() => filmShotMedia(segments.value, wb.shotLabel, filmSegmentDuration, timelinePreview))
  const filmSources = computed(() => new Map([blackFilmMedia, ...shotMedia.value, ...filmAssets.value, ...referencedFilms.value]
    .map(item => [item.id, item])))
  watch([() => episode.value?.id, activeStep, () => wb.filmEditor && !exportConfirmation.value,
    () => wb.data.film?.clips?.some(clip => clip.exportId)], async ([id, step, editing, needsExports], previous, cleanup) => {
    if (step !== 'film') filmInsert.value = null
    if (previous?.[0] !== id) {
      filmAssets.value = []
      referencedFilms.value = []
      filmInsert.value = null
    }
    if (!id || step !== 'film' || editing) return
    let current = true
    cleanup(() => { current = false })
    filmLibraryLoading.value = true
    filmLibraryError.value = ''
    try {
      const [assets, exports] = await Promise.all([storyApi.workbenchFilmAssets(id), needsExports && storyApi.workbenchFilmExports(id)])
      if (!current) return
      filmAssets.value = (assets.items || []).filter(item => ['video','image'].includes(item.kind)).reverse()
      referencedFilms.value = exports?.items || []
    } catch (reason) {
      if (current) filmLibraryError.value = reason.message
    } finally {
      if (current) filmLibraryLoading.value = false
    }
  }, { immediate: true })
  const baseFilmClips = computed(() => {
    /** @type {T.Clip[]} */
    const clips = storyboardFilmClips(segments.value, wb.data.film, filmSegmentDuration)
    return clips.map((clip, index) => ({ ...clip, id: clip.id || `${clip.segmentId}-${index}` }))
  })
  const filmShotIds = computed(() => new Set(segments.value.map(shot => shot.id)))
  /** @param {T.Clip} clip */
  function missingFilmSource(clip) {
    if (clip.mediaId || clip.exportId) return !wb.filmEditor && !filmLibraryLoading.value && !filmLibraryError.value && !filmSources.value.has(filmMediaKey(clip))
    if (clip.kind === 'image') return !segments.value.some(shot => shot.id === clip.segmentId && shot.frame_url)
    return isMissingShotFilmClip(clip, filmShotIds.value)
  }
  const missingFilmClipIds = computed(() => new Set(baseFilmClips.value.filter(missingFilmSource).map(clip => clip.id)))
  const activeFilmDraftClips = computed(() => baseFilmClips.value.filter(clip => isFilmClipIncluded(clip, bypassedFilmShots.value)))
  const inlineFilmClips = computed(() => {
    const byId = new Map(segments.value.map(segment => [segment.id, segment]))
    return activeFilmDraftClips.value.map(clip => {
      const segment = byId.get(clip.segmentId)
      const source = filmSources.value.get(filmMediaKey(clip))
      const videoUrl = source?.kind === 'video' ? source.url : ''
      const limit = videoUrl ? Number(source.duration || clip.end) : 900
      const end = !clip.planned && videoUrl ? Math.min(clip.end, limit) : clip.end
      const range = filmTrim.value?.id === clip.id ? filmTrim.value.range : null
      return { ...clip, end, ...range, segment, source, videoUrl, limit }
    }).filter(clip => clip.end > clip.start)
  })
  const gradeChoices = computed(() => inlineFilmClips.value.map(c => ({
    id:c.id, url:c.source?.url, kind:c.source?.kind, name:c.source?.name, start:c.start, end:c.end, look:c.look,
  })))
  const inlineFilmEnabled = computed(() => inlineFilmClips.value.length > 0
    && inlineFilmClips.value.length === activeFilmDraftClips.value.length)

  const filmExportClips = computed(() => {
    const output = previewExport.value
    if (!output) return []
    if (output.timeline?.length) {
      const byId = new Map(segments.value.map(segment => [segment.id, segment]))
      return output.timeline.map((clip, index) => ({
        segment: byId.get(clip.segment_id),
        label: clip.label || `片段 ${index + 1}`,
        duration: Number(clip.duration_seconds),
      }))
    }
    // Earlier exports only saved the total. Reuse shot boundaries when the durations agree.
    const clips = completedFilmVideoSegments.value.map(segment => ({ segment, duration: filmSegmentDuration(segment) }))
    const total = clips.reduce((sum, clip) => sum + clip.duration, 0)
    const duration = Number(output.duration_seconds)
    return clips.length && Math.abs(duration - total) <= 0.05 ? clips : [{ label: '合并成片', duration }]
  })
  const filmTimeline = computed(() => {
    let duration = 0
    const inline = !inlineFilmEnabled.value ? [] : sceneFilter.value && !wb.data.film?.clips && !previewExport.value && !exportConfirmation.value
      ? inlineFilmClips.value.filter(clip => filteredSegments.value.some(segment => segment.id === clip.segmentId))
      : inlineFilmClips.value
    const source = inlineFilmEnabled.value || (wb.data.film?.clips && !activeFilmDraftClips.value.length)
      ? inline.map(clip => ({ ...clip, trimStart: clip.start, duration: filmClipDuration(clip) }))
      : previewExport.value ? filmExportClips.value
        : filteredSegments.value.filter(segment => !bypassedFilmShots.value.has(segment.id) && videoHasPlayableOutput(segment.video))
          .map(segment => ({ id: segment.id, segment, duration: filmSegmentDuration(segment) }))
    const ends = exportConfirmation.value?.clipEnds
    const clips = source.map((clip, index) => {
      const start = duration
      duration = ends?.length === source.length ? ends[index] : start + clip.duration
      return { ...clip, id: clip.id || `export-${index}`, index, start, duration:ends ? duration-start : clip.duration }
    })
    return { clips, duration }
  })
  const visibleFilmClips = computed(() => {
    if (!sceneFilter.value) return filmTimeline.value.clips
    const visibleIds = new Set(filteredSegments.value.map(segment => segment.id))
    return filmTimeline.value.clips.filter(clip => !clip.segment || visibleIds.has(clip.segment.id))
  })
  const postClipIds = computed(() => filmPostClipIds(filmTimeline.value.clips))
  const currentFilmClip = computed(() => {
    const { clips } = filmTimeline.value
    if (previewExport.value) return filmClipAt(clips, filmExportTime.value + .000001)
    return clips.find(clip => clip.id === filmSelectedClipId.value)
      || visibleFilmClips.value.find(clip => clip.segment?.id === selectedShotId.value)
      || visibleFilmClips.value[0] || clips[0]
  })
  const currentFilmClipHasPost = computed(() => postClipIds.value.has(currentFilmClip.value?.id))
  const filmShotVideoId = computed(() => {
    const clip = currentFilmClip.value
    if (!clip?.videoUrl || clip.mediaId || clip.exportId || clip.videoUrl !== clip.segment?.video?.output_url) return ''
    return clip.segment.video.id
  })
  const rifeTask = shallowRef(null)
  const startingRife = ref(false)
  const rifeBusy = computed(() => startingRife.value || !!rifeTask.value)
  const shotRifeProgress = computed(() => {
    const task = rifeTask.value
    return task && task.current_video_id === filmShotVideoId.value ? task.clip_progress : undefined
  })

  const currentFilmPlaceholder = computed(() => {
    const clip = currentFilmClip.value
    return filmShotPlaceholder(clip, clip?.segment, wb.shotLabel)
  })
  const nextPreviewClip = computed(() => filmTimeline.value.clips[(currentFilmClip.value?.index ?? -1) + 1])
  const {enabled:proxyEnabled, selected:proxySource, upcoming:proxyNext, status:proxyStatus, fallback:proxyFallback} =
    useFilmProxy(currentFilmClip, nextPreviewClip,
      () => activeStep.value === 'film' && inlineFilmEnabled.value && !previewExport.value && !exportConfirmation.value && !wb.filmEditor,
      () => filmPlayback.value.playing, () => episode.value?.id)
  const nextFilmVideo = computed(() => {
    if (previewExport.value) return null
    const next = nextPreviewClip.value
    return next ? {
      src: proxyNext.value || next.videoUrl || '', start: next.trimStart || 0, speed: next.speed || 1,
    } : null
  })
  const filmCuts = computed(() => {
    if (!inlineFilmEnabled.value) return []
    const clips = filmTimeline.value.clips
    const nextId = new Map(inlineFilmClips.value.slice(0, -1).map((clip, index) => [clip.id, inlineFilmClips.value[index + 1].id]))
    const effects = wb.data.film?.transitions || []
    return clips.slice(0, -1).flatMap((left, index) => {
      const right = clips[index + 1]
      if (nextId.get(left.id) !== right.id) return []
      const effect = effects.find(saved => saved.fromClipId === left.id && saved.toClipId === right.id) || null
      const half = effect ? Math.min(effect.duration, left.duration, right.duration) / 2 : 0
      return [{ left, right, time: right.start, effect, half }]
    })
  })

  const coverPosters = computed(() => episode.value?.cover_posters || [])
  const latestCoverPoster = computed(() => coverPosters.value[0] || null)
  const exportRunning = computed(() => ['PENDING', 'RUNNING'].includes(latestExport.value?.status))

  return {
    subtitleBurnError, filmCuts, visibleFilmClips, inlineFilmClips, inlineFilmEnabled, baseFilmClips,
    filmSources, filmTimeline, currentFilmClip, missingFilmClipIds, missingFilmSource,
    previewExport, exportConfirmation, rifeComparison, filmPlayer, filmTrack, filmSound,
    filmSelectedClipId, filmTrim, filmInsert, filmPlayhead, filmExportTime, filmSourceTime,
    filmPlayback, filmSeekRevision, filmScrubbing, filmScrubTime, quickFilmLook, quickFilmSpeed,
    quickFilmCutId, quickFilmSaving, quickFilmBackup, quickFilmError, filmShotVideoId, rifeTask,
    startingRife, rifeBusy, filmLibraryLoading, filmLibraryError, pollingExportJobId,
    subtitleBurning, canAddFilmSubtitles, exportRunning, savedExport, latestExport,
    completedExport, completedExportMatchesCurrentVideos, productionPreview,
    productionPreviewRequestId, coverDesigner, coverDesignerVideo, pollingCoverJobId,
    latestCoverPoster, filmDimensions, filmExportInfo, addFilmSubtitlesLabel, exportScreen,
    proxySource, proxyFallback, nextFilmVideo, currentFilmPlaceholder, recordFilmSourceDuration,
    activeFilmDraftClips, proxyEnabled, proxyStatus, currentFilmClipHasPost, gradeChoices,
    filmFocusMonitor, shotRifeProgress, postClipIds, hasFilmSourceDuration, shotMedia, filmAssets,
    lastRifeComparison,
  }
}
