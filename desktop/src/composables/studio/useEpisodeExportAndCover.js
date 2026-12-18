// @ts-check
/** @import * as T from '@/studio/ports' */
import { computed, nextTick } from 'vue'
import { storyApi } from '@/api/story.js'
import { waitForJob, requireCompleted } from '@/api/jobs.js'
import { isFilmClipIncluded } from '../../../desktop/film-shot-participation.mjs'
import { copyPlainText, formatStoryboardTable } from '@/utils/clipboard.js'
import { formatVideoEditSecond } from './useVideoHistoryAndEdit.js'

/** @param {number} value */
export function formatExportTimecode(value) {
  const seconds = Math.max(0, Math.round(Number(value) || 0))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

/** @param {T.EpisodeExportAndCoverDeps} deps */
export function useEpisodeExportAndCover({ session, drafts, status, jobs, film, timeline }) {
  const { route, project, episode, segments, filteredSegments, activeStep, activeJob, jobRunning, error, notice, wb, load } = session
  const { bypassedFilmShots, completedVideoSegments } = status
  const { filmLibraryLoading, filmLibraryError, missingFilmSource, quickFilmSaving, quickFilmError, filmTrim,
    filmPlayer, currentFilmClip, exportConfirmation, pollingExportJobId, subtitleBurning,
    subtitleBurnError, canAddFilmSubtitles, exportRunning, savedExport, latestExport,
    completedExport, completedExportMatchesCurrentVideos, previewExport, rifeComparison,
    productionPreview, productionPreviewRequestId, coverDesigner, coverDesignerVideo,
    pollingCoverJobId, latestCoverPoster } = film
  const { quickFilmDraft, saveQuickFilm, filmPlayheadOffset, seekFilmPreview } = timeline
  const { segmentTimeline, storyboardPromptText, exportableStoryboardText, storyboardTextItems } = drafts
  const { refreshEpisodeInPlace } = jobs
  const exportedMediaBaseName = computed(() => {
    const projectTitle = String(project.value?.title || '').trim()
    const episodeTitle = String(episode.value?.title || (episode.value?.episode_no ? `第${episode.value.episode_no}集` : '')).trim()
    const parts = []
    if (projectTitle) parts.push(projectTitle)
    if (episodeTitle && episodeTitle !== projectTitle) parts.push(episodeTitle)
    else if (episode.value?.episode_no) parts.push(`第${episode.value.episode_no}集`)
    const clean = parts.join('-').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120)
    return clean || '导出视频'
  })

  /** @param {T.FilmOutput} output */
  function exportedFilmDownloadUrl(output, label = '') {
    const url = output.output_url
    if (!url) return ''
    const separator = url.includes('?') ? '&' : '?'
    const range = output.export_range
    const rate = label === '原剪辑' ? '-原剪辑-' + output.comparison.before_fps + 'FPS'
      : output.interpolation ? '-RIFE-' + output.fps + 'FPS' + label : ''
    const suffix = rate + (range ? `-选段-${range.start.toFixed(3)}-${range.end.toFixed(3)}` : '') + (output.burned_subtitle_url ? '-带字幕.mp4' : '.mp4')
    return `${url}${separator}filename=${encodeURIComponent(`${exportedMediaBaseName.value}${suffix}`)}`
  }

  /** @param {T.Clip[]} [clips] */
  function canExportFilmClips(clips = []) {
    const included = clips.filter(clip => isFilmClipIncluded(clip, bypassedFilmShots.value))
    if (clips.length && !included.length) {
      error.value = '没有参与剪辑的片段'
      return false
    }
    if (!wb.filmEditor && included.some(clip => clip.mediaId || clip.exportId) && (filmLibraryLoading.value || filmLibraryError.value)) {
      error.value = filmLibraryError.value || '正在读取片段素材'
      return false
    }
    const hasMissingSource = included.some(missingFilmSource)
    if (hasMissingSource) error.value = '请先清理缺失片段再导出。'
    return !hasMissingSource
  }

  /** @param {T.FilmOutput} [output] */
  function openExportConfirmation(output = null) {
    if (output) return showExportPreview(null, output)
    if (!canExportFilmClips(wb.data.film?.clips)) return
    showExportPreview(quickFilmDraft())
  }

  /** @param {T.Payload} film @param {T.FilmOutput} [output] */
  async function showExportPreview(film, output = null) {
    if (exportConfirmation.value || quickFilmSaving.value || filmTrim.value) return
    filmPlayer.value?.pause()
    const position = filmPlayheadOffset.value
    const clip = currentFilmClip.value
    const focus = clip && { id: clip.id, label: clip.segment ? '镜头 ' + wb.shotLabel(clip.segment) : '当前片段' }
    const segmentById = new Map(segments.value.map(segment => [segment.id, segment]))
    /** @type {Record<string, string>} */
    const clipLabels = {}
    const seenShotCounts = new Map()
    const clips = Array.isArray(film?.clips) ? film.clips : []
    for (const item of clips) {
      if (!item?.id) continue
      const segment = item.segmentId ? segmentById.get(item.segmentId) : null
      if (segment) {
        const base = `分镜 ${wb.shotLabel(segment)}`
        const count = (seenShotCounts.get(base) || 0) + 1
        seenShotCounts.set(base, count)
        clipLabels[item.id] = count > 1 ? `${base} (${count})` : base
      } else {
        clipLabels[item.id] = item.label || item.title || (item.kind === 'color' ? '纯黑画面' : '插入片段')
      }
    }
    exportConfirmation.value = { episodeId: episode.value.id, film, output, position, focus, clipLabels, busy: false, error: '' }
    if (!film) return
    await nextTick()
    await seekFilmPreview(0)
  }

  async function closeExportPreview() {
    const state = exportConfirmation.value
    if (!state || state.busy) return
    filmPlayer.value?.pause()
    exportConfirmation.value = null
    if (state.film) {
      await nextTick()
      if (episode.value?.id === state.episodeId) await seekFilmPreview(state.position)
    }
  }

  async function copyEpisodeStoryboard() {
    const shots = filteredSegments.value
    if (!shots.length) return
    const text = formatStoryboardTable(shots.map(segment => ({
      number: wb.shotLabel(segment),
      duration: formatVideoEditSecond(segmentTimeline.value[segment.id].durationSeconds),
      prompt: storyboardPromptText(segment),
      framing: segment.framing,
      dialogue: segment.dialogue,
    })))
    error.value = ''
    notice.value = ''
    try {
      await copyPlainText(text)
      notice.value = `已复制 ${shots.length} 个镜头`
    } catch {
      error.value = '无法复制到剪贴板，请重试'
    }
  }

  function exportStoryboardText() {
    if (!exportableStoryboardText.value) {
      error.value = '当前没有可导出的分镜文本'
      return
    }
    const safeProjectTitle = String(project.value.title || '短剧项目')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .trim()
      .slice(0, 80) || '短剧项目'
    const blob = new Blob([`\ufeff${exportableStoryboardText.value}`], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${safeProjectTitle}-分镜文本.txt`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    notice.value = `已导出 ${storyboardTextItems.value.length} 段分镜文本`
  }

  /** @param {T.Job} job */
  async function pollExportJob(job, { autoDownload = false } = {}) {
    if (!job?.id || pollingExportJobId.value === job.id) return
    const episodeId = job.episode_id || episode.value?.id
    const burnJob = Boolean(job.payload_json?.subtitleSourceId)
    if (burnJob) subtitleBurning.value = true
    pollingExportJobId.value = job.id
    activeJob.value = job
    try {
      const active = () => String(route.params.episodeId) === episodeId && pollingExportJobId.value === job.id
      const current = await waitForJob(job, {
        signal:session.signal, interval:1500, active, onUpdate(next) { activeJob.value = next },
      })
      if (!current) return
      requireCompleted(current, burnJob ? '添加字幕失败' : '视频合并失败')
      if (!burnJob) notice.value = current.message || '视频合并完成'
      await load()
      if (!active() || session.signal.aborted) return
      activeStep.value = 'film'
      if (burnJob && !previewExport.value) productionPreview.value = { status: 'READY' }
      if (!burnJob && current.result_json?.comparison && !exportConfirmation.value) {
        filmPlayer.value?.pause()
        rifeComparison.value = /** @type {T.FilmOutput} */ (current.result_json)
      } else if (autoDownload && !burnJob && current.result_json?.output_url) {
        window.open(exportedFilmDownloadUrl(/** @type {T.FilmOutput} */ (current.result_json)), '_blank', 'noopener')
      }
    } catch (requestError) {
      if (String(route.params.episodeId) === episodeId) {
        if (burnJob) subtitleBurnError.value = requestError.message
        else error.value = requestError.message
      }
    } finally {
      if (pollingExportJobId.value === job.id) {
        pollingExportJobId.value = ''
        if (burnJob) subtitleBurning.value = false
      }
    }
  }

  async function selectExportRange() {
    await closeExportPreview()
    openExportConfirmation()
  }

  /** @param {string} kind */
  function saveRifeComparison(kind) {
    const result = rifeComparison.value
    const url = kind === 'before' ? result.comparison.before_url : kind === 'both' ? result.comparison.output_url : result.output_url
    const label = kind === 'before' ? '原剪辑' : kind === 'both' ? '对比' : ''
    window.open(exportedFilmDownloadUrl({ ...result, output_url: url }, label), '_blank', 'noopener')
  }

  /** @param {T.FilmOutput} result */
  async function reviewRifeComparison(result) {
    await closeExportPreview()
    rifeComparison.value = result
  }

  /** @param {import('../../../shared/types/workbench').FilmRequest['exportRange']} exportRange
   * @param {import('../../../shared/types/workbench').ExportOptions} [interpolation] */
  async function confirmVideoExport(exportRange, interpolation = {}) {
    const state = exportConfirmation.value
    if (!state || state.busy || state.episodeId !== episode.value?.id) return
    if (state.output) {
      window.open(exportedFilmDownloadUrl(state.output), '_blank', 'noopener')
      return closeExportPreview()
    }
    state.busy = true
    state.error = ''
    filmPlayer.value?.pause()
    try {
      if (!exportRange && (wb.data.film?.revision !== state.film.revision || !state.film.revision)) {
        const saved = await saveQuickFilm(draft => Object.assign(draft, state.film))
        if (!saved) throw new Error(quickFilmError.value || '剪辑未保存')
      }
      if (exportConfirmation.value !== state) return
      const job = await storyApi.createVideoExport(state.episodeId, {
        ...state.film, ...interpolation, ...(exportRange ? { exportRange } : {}),
      })
      if (exportConfirmation.value !== state) return
      state.busy = false
      await closeExportPreview()
      wb.filmEditor = false
      await pollExportJob(job, { autoDownload: true })
    } catch (requestError) {
      state.error = requestError.message
      state.busy = false
    }
  }

  async function addFilmSubtitles() {
    if (!canAddFilmSubtitles.value || subtitleBurning.value || exportRunning.value || jobRunning.value) return
    const episodeId = episode.value.id
    subtitleBurnError.value = ''
    subtitleBurning.value = true
    try {
      const job = await storyApi.addFilmSubtitles(episodeId, savedExport.value.id)
      if (String(route.params.episodeId) === episodeId) await pollExportJob(job)
    } catch (requestError) {
      if (String(route.params.episodeId) === episodeId) subtitleBurnError.value = requestError.message || '添加字幕失败'
    } finally {
      subtitleBurning.value = false
    }
  }

  function openCoverDesigner() {
    if (!completedExport.value?.output_url) {
      error.value = '请先合并生成成片'
      return
    }
    const duration = Number(completedExport.value.duration_seconds || 0)
    const latestTime = Number(latestCoverPoster.value?.frame_time_seconds ?? NaN)
    const defaultTime = Number.isFinite(latestTime)
      ? latestTime
      : Math.min(Math.max(duration * 0.32, 0), Math.max(0, duration - 0.05))
    coverDesigner.value = {
      title: latestCoverPoster.value?.title || project.value.title || episode.value?.title || '短剧封面',
      timeSeconds: defaultTime,
      durationSeconds: duration,
      generating: false,
      message: '',
      error: '',
      result: latestCoverPoster.value,
    }
    productionPreview.value = null
    nextTick(() => {
      if (!coverDesignerVideo.value) return
      coverDesignerVideo.value.currentTime = defaultTime
      coverDesignerVideo.value.pause()
    })
  }

  function closeCoverDesigner() {
    if (coverDesigner.value?.generating) return
    coverDesigner.value = null
  }

  /** @param {T.VideoEvent} event */
  function onCoverVideoLoaded(event) {
    if (!coverDesigner.value) return
    const duration = Number(event.currentTarget.duration || coverDesigner.value.durationSeconds || 0)
    coverDesigner.value.durationSeconds = duration
    coverDesigner.value.timeSeconds = Math.min(
      Math.max(0, Number(coverDesigner.value.timeSeconds || 0)),
      Math.max(0, duration - 0.05),
    )
    event.currentTarget.currentTime = coverDesigner.value.timeSeconds
    event.currentTarget.pause()
  }

  /** @param {T.InputEvent} event */
  function updateCoverFrame(event) {
    if (!coverDesigner.value) return
    const nextTime = Number(event.target.value || 0)
    coverDesigner.value.timeSeconds = nextTime
    if (coverDesignerVideo.value) {
      coverDesignerVideo.value.pause()
      coverDesignerVideo.value.currentTime = nextTime
    }
  }

  function useCurrentCoverFrame() {
    if (!coverDesigner.value || !coverDesignerVideo.value) return
    coverDesignerVideo.value.pause()
    coverDesigner.value.timeSeconds = Number(coverDesignerVideo.value.currentTime || 0)
    notice.value = `已选择 ${coverDesigner.value.timeSeconds.toFixed(2)} 秒画面`
  }

  /** @param {T.VideoEvent} event */
  function onCoverVideoTimeUpdate(event) {
    if (!coverDesigner.value || coverDesigner.value.generating) return
    coverDesigner.value.timeSeconds = Number(event.currentTarget.currentTime || 0)
  }

  /** @param {T.Job} job */
  async function pollCoverJob(job) {
    if (!job?.id || pollingCoverJobId.value === job.id) return
    pollingCoverJobId.value = job.id
    const target = job.episode_id || episode.value?.id
    const active = () => pollingCoverJobId.value === job.id && route.params.episodeId === target
    if (coverDesigner.value) coverDesigner.value.generating = true
    try {
      const currentJob = await waitForJob(job, {
        signal:session.signal, interval:1500, active,
        onUpdate(next) { if (coverDesigner.value) coverDesigner.value.message = next.message || '正在生成封面' },
      })
      if (!currentJob) return
      requireCompleted(currentJob,'封面生成失败')
      const result = currentJob.result_json || null
      await refreshEpisodeInPlace()
      if (!active() || session.signal.aborted) return
      if (coverDesigner.value) {
        coverDesigner.value.result = result || latestCoverPoster.value
        coverDesigner.value.message = ''
        coverDesigner.value.error = ''
      }
      notice.value = currentJob.message || '封面已生成'
    } catch (requestError) {
      if (coverDesigner.value) coverDesigner.value.error = requestError.message || '封面生成失败'
      else error.value = requestError.message || '封面生成失败'
    } finally {
      if (active() && coverDesigner.value) coverDesigner.value.generating = false
      if (pollingCoverJobId.value === job.id) pollingCoverJobId.value = ''
    }
  }

  async function generateEpisodeCover() {
    if (!coverDesigner.value || coverDesigner.value.generating) return
    const title = coverDesigner.value.title.trim()
    if (!title) {
      coverDesigner.value.error = '请填写封面标题'
      return
    }
    coverDesigner.value.error = ''
    coverDesigner.value.generating = true
    try {
      const video = coverDesignerVideo.value
      if (!video?.videoWidth) throw new Error('请等待封面画面加载')
      const canvas = document.createElement('canvas')
      canvas.width = Math.min(1280, video.videoWidth)
      canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth)
      const context = canvas.getContext('2d')
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      const fontSize = Math.round(canvas.width * 0.055)
      context.font = `700 ${fontSize}px system-ui`
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillStyle = 'rgba(0,0,0,.6)'
      context.fillRect(0, canvas.height - fontSize * 2, canvas.width, fontSize * 2)
      context.fillStyle = 'white'
      context.fillText(title, canvas.width / 2, canvas.height - fontSize, canvas.width * 0.9)
      const job = await storyApi.generateEpisodeCover(episode.value.id, {
        imageData: canvas.toDataURL('image/png'),
        title,
        frameTimeSeconds: Number(coverDesigner.value.timeSeconds || 0),
      })
      await pollCoverJob(job)
    } catch (requestError) {
      coverDesigner.value.error = requestError.message || '封面生成失败'
      coverDesigner.value.generating = false
    }
  }

  async function openProductionPreview() {
    const target = episode.value?.id
    const requestId = productionPreviewRequestId.value + 1
    productionPreviewRequestId.value = requestId
    if (!completedVideoSegments.value.length) {
      productionPreview.value = { status: 'EMPTY' }
      return
    }
    productionPreview.value = { status: 'PREPARING' }
    try {
      if (!completedExportMatchesCurrentVideos.value) {
        const job = exportRunning.value && latestExport.value?.id
          ? latestExport.value
          : await storyApi.createVideoExport(episode.value.id)
        const exportJob = await waitForJob(job,{
          signal:session.signal, interval:1500,
          active:() => productionPreviewRequestId.value === requestId && route.params.episodeId === target,
        })
        if (!exportJob) return
        requireCompleted(exportJob,'自动合成预览失败')
        await load()
      }
      if (productionPreviewRequestId.value !== requestId) return
      if (!completedExport.value) throw new Error('合成完成后未获取到成片')
      productionPreview.value = { status: 'READY' }
    } catch (requestError) {
      if (productionPreviewRequestId.value !== requestId) return
      productionPreview.value = { status: 'FAILED', error: requestError.message || '自动合成预览失败' }
    }
  }

  function closeProductionPreview() {
    productionPreviewRequestId.value += 1
    productionPreview.value = null
  }

  return {
    exportedMediaBaseName,
    exportedFilmDownloadUrl,
    canExportFilmClips,
    openExportConfirmation,
    showExportPreview,
    closeExportPreview,
    copyEpisodeStoryboard,
    exportStoryboardText,
    pollExportJob,
    selectExportRange,
    saveRifeComparison,
    reviewRifeComparison,
    confirmVideoExport,
    addFilmSubtitles,
    openCoverDesigner,
    closeCoverDesigner,
    onCoverVideoLoaded,
    updateCoverFrame,
    useCurrentCoverFrame,
    onCoverVideoTimeUpdate,
    pollCoverJob,
    generateEpisodeCover,
    openProductionPreview,
    closeProductionPreview,
  }
}
