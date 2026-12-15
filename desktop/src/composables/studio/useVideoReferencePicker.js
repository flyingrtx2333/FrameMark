// @ts-check
import { drawVideoFrame } from './useFilmstripDragDrop.js'
/** @import * as T from '@/studio/ports' */
import { nextTick, onBeforeUnmount } from 'vue'
import { storyApi } from '../../api/story'

/** @param {number} seconds */
export function videoReferenceTimeLabel(seconds) {
  const value = Math.max(0, Number(seconds || 0))
  const minutes = Math.floor(value / 60)
  const remaining = value - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${remaining.toFixed(1).padStart(4, '0')}`
}

/** @param {T.VideoPicker} picker */
export function normalizeVideoReferenceRange(picker) {
  if (!picker) return
  const duration = Math.max(0, Number(picker.durationSeconds || picker.selectedSource?.duration_seconds || 0))
  let start = Math.max(0, Math.min(Number(picker.startSeconds || 0), Math.max(0, duration - 2)))
  let end = Math.max(start + 2, Math.min(Number(picker.endSeconds || duration || start + 2), duration || start + 15))
  if (end - start > 15) end = start + 15
  if (duration && end > duration) {
    end = duration
    start = Math.max(0, end - Math.min(15, end))
  }
  picker.startSeconds = Number(start.toFixed(2))
  picker.endSeconds = Number(end.toFixed(2))
}

/** @param {T.VideoReferencePickerDeps} deps */
export function useVideoReferencePicker({ session, drafts, pickers, frames, status }) {
  const { project, segments, currentShot, notice, error, wb } = session
  const { segmentSettings, supportsVideoReference, usesCloudVideo, modelForSegment } = drafts
  const { videoReferencePicker, videoReferenceDialog, videoReferencePlayer, videoReferenceFileInput,
    shotImageBusy, shotImageTab, selectedShotImageNumber, shotImages } = pickers
  const { shotImageTarget, saveWorkbenchShotFrame, setShotImageReference, washWorkbenchShotImage } = frames
  let videoReferenceSearchTimer = 0
  onBeforeUnmount(closeVideoReferencePicker)

  function closeVideoReferencePicker() {
    window.clearTimeout(videoReferenceSearchTimer)
    const localUrl = videoReferencePicker.value?.localObjectUrl
    if (localUrl) URL.revokeObjectURL(localUrl)
    videoReferencePicker.value = null
  }

  async function loadShotFrameHistory() {
    const picker = videoReferencePicker.value
    if (!picker?.shotFrame || picker.saving) return
    const request = ++picker.sourceRequestId
    Object.assign(picker, { sourceLoading: true, selectedSource: null, sources: [], frameReady: false, error: '' })
    try {
      const videos = await storyApi.segmentVideoHistory(picker.sourceShotId)
      if (picker !== videoReferencePicker.value || request !== picker.sourceRequestId) return
      const sources = videos.filter(status.videoHasPlayableOutput)
        .sort((a, b) => Number(!!b.is_current) - Number(!!a.is_current) || b.version_no - a.version_no)
        .map(video => ({
          id: video.id, url: video.output_url, source_type: 'VIDEO', thumbnail_url: video.last_frame_url || video.first_frame_url,
          label: `第 ${video.version_no} 版${video.is_current ? ' · 已采用' : ''}`,
          duration_seconds: video.actual_duration_seconds || video.duration_seconds || 0,
          resolution: video.actual_resolution || video.resolution, note: video.version_note,
        }))
      picker.sources = sources
      if (sources.length) await selectVideoReferenceSource(sources[0])
    } catch (requestError) {
      if (request === picker.sourceRequestId) picker.error = requestError.message || '读取历史视频失败'
    } finally {
      if (request === picker.sourceRequestId) picker.sourceLoading = false
    }
  }

  /** @param {T.Shot} segment @param {T.Video} [draggedVideo] */
  async function openVideoReferencePicker(segment, draggedVideo = null, shotFrame = false) {
    if (videoReferencePicker.value?.saving) return
    if (!shotFrame && !draggedVideo && !supportsVideoReference(segmentSettings.value[segment.id])) {
      error.value = '视频参考当前仅支持 MiniMax H3'
      return
    }
    closeVideoReferencePicker()
    const selectedSource = draggedVideo?.source || null
    const durationSeconds = Number(selectedSource?.duration_seconds || 0)
    videoReferencePicker.value = {
      segment, shotFrame, sourceShotId: segment.id,
      dragged: Boolean(draggedVideo),
      mode: shotFrame || draggedVideo ? 'frame' : 'clip',
      timeSeconds: draggedVideo?.time || 0,
      frameReady: false,
      projects: [], projectId: String(project.value?.id || ''), keyword: '',
      sources: [], selectedSource, durationSeconds,
      startSeconds: 0, endSeconds: Math.min(15, durationSeconds),
      loading: !draggedVideo && !shotFrame, saving: false, dragging: false, error: '',
      localObjectUrl: '', previewing: false, sourceLoading: false, sourceRequestId: 0,
    }
    const picker = videoReferencePicker.value
    if (shotFrame) return loadShotFrameHistory()
    if (draggedVideo) {
      await nextTick()
      if (videoReferencePicker.value === picker) videoReferenceDialog.value?.focus()
      return
    }
    try {
      const [projects, sources] = await Promise.all([
        storyApi.projectNavigation(),
        storyApi.referenceVideos(segment.id, { projectId: String(project.value?.id || '') }),
      ])
      if (videoReferencePicker.value !== picker) return
      const settings = segmentSettings.value[segment.id]
      const chosen = sources.find((source) => (
        source.source_type === 'VIDEO' && source.id === settings.videoReferenceSourceVideoId
      )) || sources.find((source) => (
        source.source_type === 'UPLOAD' && source.id === settings.videoReferenceSourceAssetId
      )) || sources.find((source) => source.is_default_previous) || sources[0] || null
      Object.assign(videoReferencePicker.value, {
        projects: Array.isArray(projects) ? projects : [],
        sources,
        selectedSource: chosen,
        durationSeconds: Number(chosen?.duration_seconds || 0),
        startSeconds: 0,
        endSeconds: Math.min(15, Number(chosen?.duration_seconds || 0)),
        loading: false,
      })
      normalizeVideoReferenceRange(videoReferencePicker.value)
      await nextTick()
    } catch (requestError) {
      if (videoReferencePicker.value !== picker) return
      picker.loading = false
      picker.error = requestError.message
    }
  }

  async function loadVideoReferenceSources({ preserveSelection = false } = {}) {
    const picker = videoReferencePicker.value
    if (!picker) return
    const requestId = ++picker.sourceRequestId
    picker.sourceLoading = true
    picker.error = ''
    try {
      const sources = await storyApi.referenceVideos(picker.segment.id, {
        projectId: picker.projectId,
        keyword: picker.keyword,
      })
      if (!videoReferencePicker.value || picker.sourceRequestId !== requestId) return
      const current = preserveSelection ? picker.selectedSource : null
      const selectedSource = (current && sources.find((source) => (
        source.source_type === current.source_type && source.id === current.id
      )))
        || sources.find((source) => source.is_default_previous)
        || sources[0]
        || null
      picker.sources = sources
      if (selectedSource !== picker.selectedSource) {
        picker.selectedSource = selectedSource
        picker.durationSeconds = Number(selectedSource?.duration_seconds || 0)
        picker.startSeconds = 0
        picker.endSeconds = Math.min(15, picker.durationSeconds)
        normalizeVideoReferenceRange(picker)
      }
    } catch (requestError) {
      if (videoReferencePicker.value && picker.sourceRequestId === requestId) picker.error = requestError.message || '读取视频失败'
    } finally {
      if (videoReferencePicker.value && picker.sourceRequestId === requestId) picker.sourceLoading = false
    }
  }

  function onVideoReferenceProjectChange() {
    void loadVideoReferenceSources()
  }

  function queueVideoReferenceSearch() {
    window.clearTimeout(videoReferenceSearchTimer)
    videoReferenceSearchTimer = window.setTimeout(() => {
      void loadVideoReferenceSources({ preserveSelection: true })
    }, 260)
  }

  /** @param {T.VideoPicker['selectedSource']} source */
  async function selectVideoReferenceSource(source) {
    const picker = videoReferencePicker.value
    if (!picker || picker.saving) return
    if (picker.localObjectUrl) URL.revokeObjectURL(picker.localObjectUrl)
    picker.localObjectUrl = ''
    if (picker.shotFrame && picker.selectedSource?.id !== source.id) {
      picker.frameReady = false
      picker.timeSeconds = 0
    }
    picker.selectedSource = source
    picker.durationSeconds = Number(source.duration_seconds || 0)
    picker.startSeconds = 0
    picker.endSeconds = Math.min(15, picker.durationSeconds)
    picker.error = ''
    normalizeVideoReferenceRange(picker)
    await nextTick()
  }

  function chooseVideoReferenceFile() {
    videoReferenceFileInput.value?.click()
  }

  /** @param {File} file */
  function setVideoReferenceFile(file) {
    const picker = videoReferencePicker.value
    if (!picker || picker.dragged || picker.saving || !file) return
    if (file.type !== 'video/mp4') {
      picker.error = '请选择 MP4 视频'
      return
    }
    if (!file.size || file.size > 250 * 1024 * 1024) {
      picker.error = '视频不能为空或超过 250MB'
      return
    }
    if (picker.localObjectUrl) URL.revokeObjectURL(picker.localObjectUrl)
    const localObjectUrl = URL.createObjectURL(file)
    picker.localObjectUrl = localObjectUrl
    picker.selectedSource = {
      id: `local-${Date.now()}`,
      source_type: 'LOCAL',
      url: localObjectUrl,
      label: file.name,
      duration_seconds: 0,
      file,
    }
    picker.durationSeconds = 0
    picker.startSeconds = 0
    picker.endSeconds = 0
    picker.error = ''
    picker.dragging = false
  }

  /** @param {T.InputEvent} event */
  function onVideoReferenceFileChange(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) setVideoReferenceFile(file)
  }

  /** @param {DragEvent} event */
  function dropVideoReferenceFile(event) {
    const picker = videoReferencePicker.value
    if (!picker || picker.shotFrame || picker.dragged || picker.saving) return
    picker.dragging = false
    const file = event.dataTransfer?.files?.[0]
    if (file) setVideoReferenceFile(file)
  }

  /** @param {T.VideoEvent} event */
  function onVideoReferenceMetadata(event) {
    const picker = videoReferencePicker.value
    if (!picker || event.target !== videoReferencePlayer.value) return
    const duration = Number(event.target.duration || picker.selectedSource?.duration_seconds || 0)
    picker.durationSeconds = duration
    if (picker.selectedSource) picker.selectedSource.duration_seconds = duration
    if (!picker.endSeconds) picker.endSeconds = Math.min(15, duration)
    normalizeVideoReferenceRange(picker)
    event.target.currentTime = picker.mode === 'frame'
      ? Math.min(picker.timeSeconds, Math.max(0, duration - 0.001))
      : picker.startSeconds
  }

  /** @param {T.VideoEvent} event */
  function updateVideoReferenceFrame(event) {
    const picker = videoReferencePicker.value
    const player = event.currentTarget
    if (!picker || player !== videoReferencePlayer.value || (!picker.dragged && !picker.shotFrame)) return
    picker.frameReady = !player.seeking && player.readyState >= 2 && Boolean(player.videoWidth)
    if (picker.frameReady) picker.timeSeconds = player.currentTime
  }

  /** @param {T.InputEvent} event */
  function seekVideoReferenceFrame(event) {
    const picker = videoReferencePicker.value
    const player = videoReferencePlayer.value
    if (!picker || !player || player.readyState === 0) return
    picker.timeSeconds = Number(event.target.value)
    player.pause()
    if (player.currentTime !== picker.timeSeconds) {
      picker.frameReady = false
      player.currentTime = picker.timeSeconds
    }
  }

  /** @param {string} mode */
  function setVideoReferenceMode(mode) {
    const picker = videoReferencePicker.value
    videoReferencePlayer.value?.pause()
    picker.previewing = false
    picker.mode = mode
    picker.error = ''
  }

  /** @param {string} boundary @param {T.InputEvent} event */
  function updateVideoReferenceRange(boundary, event) {
    const picker = videoReferencePicker.value
    if (picker.saving) return
    picker.previewing = false
    if (!picker) return
    picker[boundary] = Number(event.target.value || 0)
    normalizeVideoReferenceRange(picker)
    if (videoReferencePlayer.value) {
      videoReferencePlayer.value.pause()
      videoReferencePlayer.value.currentTime = boundary === 'startSeconds'
        ? picker.startSeconds
        : Math.max(picker.startSeconds, picker.endSeconds - 0.04)
    }
  }

  function previewVideoReferenceClip() {
    const picker = videoReferencePicker.value
    const player = videoReferencePlayer.value
    if (!picker || !player || picker.saving) return
    player.currentTime = picker.startSeconds
    picker.previewing = true
    player.play().catch(() => { picker.previewing = false })
  }

  /** @param {T.VideoEvent} event */
  function onVideoReferenceTimeUpdate(event) {
    const picker = videoReferencePicker.value
    if (!picker) return
    updateVideoReferenceFrame(event)
    if (!picker.previewing) return
    if (Number(event.target.currentTime || 0) >= picker.endSeconds) {
      event.target.pause()
      event.target.currentTime = picker.startSeconds
      picker.previewing = false
    }
  }

  async function confirmVideoReferenceFrame() {
    const picker = videoReferencePicker.value
    const player = videoReferencePlayer.value
    if (!picker?.frameReady || picker.saving || shotImageBusy.value || !player || player.seeking) return
    picker.saving = true
    picker.error = ''
    try {
      player.pause()
      const target = shotImageTarget(picker.segment, 'frame')
      const canvas = document.createElement('canvas')
      drawVideoFrame(canvas, player, Infinity)
      const image = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!image) throw new Error('无法读取当前视频画面')
      const media = await storyApi.uploadMedia(
        new File([image], 'video-frame.png', { type: image.type }),
        'segment_custom_reference',
        target.projectId,
      )
      await saveWorkbenchShotFrame(target, media.id)
      if (picker.shotFrame) {
        if (videoReferencePicker.value === picker) closeVideoReferencePicker()
        return
      }
      const segment = segments.value.find((item) => item.id === target.segmentId)
      const settings = segmentSettings.value[target.segmentId]
      const number = segment?.shot_images?.find((img) => img.media_id === media.id)?.number ?? 1
      if (segment && settings && currentShot.value?.id === target.segmentId) {
        shotImageTab.value = 'frame'
        selectedShotImageNumber.value = number
        const supportsExtraImages = usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3'
        if (supportsExtraImages && settings.continuityMode !== 'STRICT_FIRST_FRAME') {
          await setShotImageReference(segment, true, number)
        }
      }
      if (videoReferencePicker.value === picker) closeVideoReferencePicker()
      const addedImage = segment && (shotImages(segment).find((img) => img.media_id === media.id) || { number, url: media.url, media_id: media.id })
      if (addedImage?.url) {
        wb.ask('提示：建议对视频抽帧洗图', '已从分镜视频抽取画面作为分镜图。视频抽帧含有压缩伪影与涂抹感，直接引用可能导致后续视频画质退化。是否立即在后台高清洗图并替换？', () => {
          washWorkbenchShotImage(segment, addedImage, true)
        })
      }
    } catch (requestError) {
      picker.error = requestError.message || '保存分镜图失败'
    } finally {
      picker.saving = false
    }
  }

  async function confirmVideoReferenceClip() {
    const picker = videoReferencePicker.value
    if (!picker || picker.saving || !picker.selectedSource) return
    if (!supportsVideoReference(segmentSettings.value[picker.segment.id])) return
    normalizeVideoReferenceRange(picker)
    if (Math.round((picker.endSeconds - picker.startSeconds) * 100) < 200) {
      picker.error = '参考片段至少需要 2 秒'
      return
    }
    picker.saving = true
    picker.error = ''
    try {
      let sourceVideoId = null
      let sourceAssetId = null
      if (picker.selectedSource.source_type === 'LOCAL') {
        const uploaded = await storyApi.uploadMedia(
          picker.selectedSource.file,
          'segment_video_reference_source',
          project.value.id,
        )
        sourceAssetId = uploaded.id
      } else if (picker.selectedSource.source_type === 'VIDEO') {
        sourceVideoId = picker.selectedSource.id
      } else {
        sourceAssetId = picker.selectedSource.id
      }
      const clip = await storyApi.selectReferenceVideoClip(picker.segment.id, {
        sourceVideoId,
        sourceAssetId,
        startSeconds: Number(picker.startSeconds),
        endSeconds: Number(picker.endSeconds),
      })
      const settings = segmentSettings.value[picker.segment.id]
      if (!settings || videoReferencePicker.value !== picker) return
      const changes = {
        videoReferenceAssetId: clip.id,
        continuityMode: 'REFERENCE',
        useCurrentFrame: settings.continuityMode === 'REFERENCE' && settings.useCurrentFrame,
        firstFrameKey: '', firstFrameUrl: '', lastFrameKey: '', lastFrameUrl: '',
      }
      await storyApi.updateSegmentVideoSettings(picker.segment.id, changes)
      if (videoReferencePicker.value !== picker) return
      Object.assign(settings, changes, {
        videoReferenceUrl: clip.url,
        videoReferenceDuration: Number(clip.duration_seconds || 0),
        videoReferenceLabel: clip.label || '视频参考',
        videoReferenceSourceVideoId: clip.source_video_id || '',
        videoReferenceSourceAssetId: clip.source_asset_id || '',
        useVideoReference: true,
      })
      notice.value = `分镜 ${wb.shotLabel(picker.segment)} 已采用 ${settings.videoReferenceLabel}`
      closeVideoReferencePicker()
    } catch (requestError) {
      picker.error = requestError.message || '保存参考视频失败'
    } finally {
      picker.saving = false
    }
  }

  /** @param {string} segmentId */
  async function clearVideoReference(segmentId) {
    const settings = segmentSettings.value[segmentId]
    if (!settings) return false
    const previous = {
      useVideoReference: settings.useVideoReference,
      videoReferenceAssetId: settings.videoReferenceAssetId,
      videoReferenceUrl: settings.videoReferenceUrl,
      videoReferenceDuration: settings.videoReferenceDuration,
      videoReferenceLabel: settings.videoReferenceLabel,
      videoReferenceSourceVideoId: settings.videoReferenceSourceVideoId,
      videoReferenceSourceAssetId: settings.videoReferenceSourceAssetId,
    }
    settings.useVideoReference = false
    settings.videoReferenceAssetId = ''
    settings.videoReferenceUrl = ''
    settings.videoReferenceDuration = 0
    settings.videoReferenceLabel = ''
    settings.videoReferenceSourceVideoId = ''
    settings.videoReferenceSourceAssetId = ''
    try {
      await storyApi.updateSegmentVideoSettings(segmentId, { videoReferenceAssetId: null })
      return true
    } catch (requestError) {
      Object.assign(settings, previous)
      error.value = requestError.message
      return false
    }
  }

  /** @param {string} segmentId */
  async function clearVideoReferenceAndClose(segmentId) {
    if (await clearVideoReference(segmentId)) closeVideoReferencePicker()
  }

  return {
    closeVideoReferencePicker,
    videoReferenceTimeLabel,
    normalizeVideoReferenceRange: (picker = videoReferencePicker.value) => normalizeVideoReferenceRange(picker),
    openVideoReferencePicker,
    openShotFramePicker: (/** @type {T.Shot} */ segment) => openVideoReferencePicker(segment, null, true),
    loadShotFrameHistory,
    loadVideoReferenceSources,
    onVideoReferenceProjectChange,
    queueVideoReferenceSearch,
    selectVideoReferenceSource,
    chooseVideoReferenceFile,
    setVideoReferenceFile,
    onVideoReferenceFileChange,
    dropVideoReferenceFile,
    onVideoReferenceMetadata,
    updateVideoReferenceFrame,
    seekVideoReferenceFrame,
    setVideoReferenceMode,
    updateVideoReferenceRange,
    previewVideoReferenceClip,
    onVideoReferenceTimeUpdate,
    confirmVideoReferenceFrame,
    confirmVideoReferenceClip,
    clearVideoReference,
    clearVideoReferenceAndClose,
  }
}
