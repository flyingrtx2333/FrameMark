// @ts-check
import { onBeforeUnmount } from 'vue'
/** @import * as T from '@/studio/ports' */
import { storyApi } from '@/api/story.js'
import { draggedFilmstripPreview, filmstripReferenceMime as filmstripMime } from '@/composables/creativeAgent.js'

const filmstripShotMime = 'application/x-framemark-filmstrip-shot'
const shotImageMime = 'application/x-framemark-shot-image'

/** @param {HTMLCanvasElement} canvas @param {HTMLVideoElement} media @param {number} [maxSize] */
export function drawVideoFrame(canvas, media, maxSize = 960) {
  const scale = Math.min(1, maxSize / Math.max(media.videoWidth, media.videoHeight))
  const width = Math.round(media.videoWidth * scale)
  const height = Math.round(media.videoHeight * scale)
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  canvas.getContext('2d').drawImage(media, 0, 0, width, height)
}

/** @param {number} value */
export function formatVideoTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

/** @param {T.FilmstripDragDropDeps} deps */
export function useFilmstripDragDrop({ attachments, session, drafts, status, jobs, pickers, inputs, frames }) {
  const { route, episode, segments, currentShot, selectedShotId, error, notice, wb } = session
  const { segmentSettings, modelForSegment, supportsFrameInputs, usesCloudVideo } = drafts
  const { shotStrip, canSortFilmstrip, shotImageTab, selectedShotImage, shotImageBusy, filmstripDrag,
    filmstripDropIndex, savingFilmstripOrder, draggingShotImage, addingFilmstripFrame,
    savingShotImageReference, shotImages, syncLegacyPreviousFrameFields } = pickers
  const { failedShotPosters, shotVideoProcessing, timelinePreview, videoHasPlayableOutput } = status
  const { videoReferenceCount } = inputs
  const { shotImageTarget, saveWorkbenchShotFrame, setShotImageReference } = frames
  const { applyEpisodePayloadInPlace } = jobs
  const { openVideoReferencePicker, dropCustomReferenceOnShot } = attachments
  const filmstripCanvases = new Map()
  let filmstripDragX = 0
  let filmstripScrollFrame = 0
  onBeforeUnmount(clearFilmstripDrop)

  /** @param {Event & {currentTarget: HTMLImageElement}} event */
  function onShotPosterError(event) {
    failedShotPosters.value.add(event.currentTarget.getAttribute('src'))
  }

  /** @param {string} segmentId @param {HTMLCanvasElement} canvas */
  function setFilmstripCanvas(segmentId, canvas) {
    if (canvas) filmstripCanvases.set(segmentId, canvas)
    else filmstripCanvases.delete(segmentId)
  }

  /** @param {T.Shot} segment @param {HTMLVideoElement} media @param {number} time */
  function drawFilmstripFrame(segment, media, time) {
    const canvas = filmstripCanvases.get(segment.id)
    if (!canvas || !media.videoWidth || !media.videoHeight) return
    drawVideoFrame(canvas, media)
    canvas.dataset.time = String(time)
    canvas.hidden = false
  }

  /** @param {T.Shot} segment */
  function filmstripImageUrl(segment) {
    if (shotVideoProcessing(segment)) return ''
    const url = timelinePreview(segment)
    return /^\/(media\/|api\/story\/videos\/)/.test(url) ? url : ''
  }

  /** @param {T.Shot} segment */
  function filmstripVideo(segment) {
    return !shotVideoProcessing(segment) && videoHasPlayableOutput(segment.video) ? segment.video : null
  }

  /** @param {T.Shot} segment @param {T.FilmDragEvent} event */
  function startFilmstripDrag(segment, event) {
    const video = filmstripVideo(segment)
    const url = filmstripImageUrl(segment)
    const order = canSortFilmstrip.value ? segments.value.map(shot => shot.id) : null
    if (!event.dataTransfer || (!video && !url && !order)) {
      event.preventDefault()
      return
    }
    const canvas = filmstripCanvases.get(segment.id)
    const reference = video || url ? {
      video,
      url,
      sourceLabel: wb.shotLabel(segment),
      sourceSegmentId: segment.id,
      sourceSegmentIndex: segment.segment_index,
      sourceVideoId: segment.video?.id || '',
      timeSeconds: video ? Number(canvas?.dataset.time || 0) : null,
    } : null
    filmstripDrag.value = { id: segment.id, order, reference }
    draggedFilmstripPreview.value = reference ? {
      id: segment.id,
      url,
      label: `镜头 ${reference.sourceLabel}`,
      canvas: canvas && !canvas.hidden ? canvas : null,
    } : null
    if (order) event.dataTransfer.setData(filmstripShotMime, segment.id)
    if (reference) event.dataTransfer.setData(filmstripMime, segment.id)
    event.dataTransfer.effectAllowed = order && reference ? 'copyMove' : order ? 'move' : 'copy'
  }

  function finishFilmstripDrag() {
    filmstripDrag.value = null
    draggedFilmstripPreview.value = null
    clearFilmstripDrop()
  }

  /** @param {WheelEvent & {target: Node}} event */
  function scrollFilmstrip(event) {
    const track = shotStrip.value
    if (!track || event.ctrlKey || event.metaKey || (event.deltaX && track.contains(event.target))) return
    const before = track.scrollLeft
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? track.clientWidth
      : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
    track.scrollLeft += (event.deltaX || event.deltaY) * unit
    if (track.scrollLeft !== before) event.preventDefault()
  }

  /** @param {HTMLElement} track @param {number} x */
  function filmstripInsertionIndex(track, x) {
    const cards = Array.from(track.querySelectorAll('.wb-filmstrip-card'))
    const firstAfter = cards.findIndex(card => {
      const rect = card.getBoundingClientRect()
      return x < rect.left + rect.width / 2
    })
    const index = firstAfter < 0 ? cards.length : firstAfter
    const source = segments.value.findIndex(shot => shot.id === filmstripDrag.value?.id)
    return source < 0 || index === source || index === source + 1 ? -1 : index
  }

  function scrollFilmstripDrag() {
    filmstripScrollFrame = 0
    const track = shotStrip.value
    if (!track || !filmstripDrag.value?.order) return
    const { left, right } = track.getBoundingClientRect()
    const edge = 32
    const step = Math.max(0, edge - (right - filmstripDragX)) - Math.max(0, edge - (filmstripDragX - left))
    const before = track.scrollLeft
    track.scrollLeft += step / 3
    if (track.scrollLeft === before) return
    filmstripDropIndex.value = filmstripInsertionIndex(track, filmstripDragX)
    filmstripScrollFrame = requestAnimationFrame(scrollFilmstripDrag)
  }

  /** @param {T.FilmDragEvent} event */
  function allowFilmstripDrop(event) {
    if (!filmstripDrag.value?.order || !event.dataTransfer?.types.includes(filmstripShotMime)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    filmstripDragX = event.clientX
    filmstripDropIndex.value = filmstripInsertionIndex(event.currentTarget, filmstripDragX)
    if (!filmstripScrollFrame) filmstripScrollFrame = requestAnimationFrame(scrollFilmstripDrag)
  }

  function clearFilmstripDrop() {
    filmstripDropIndex.value = -1
    cancelAnimationFrame(filmstripScrollFrame)
    filmstripScrollFrame = 0
  }

  /** @param {T.FilmDragEvent} event */
  function leaveFilmstrip(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) clearFilmstripDrop()
  }

  /** @param {T.FilmDragEvent} event */
  async function dropFilmstripShot(event) {
    const drag = filmstripDrag.value
    if (!drag?.order || !event.dataTransfer?.types.includes(filmstripShotMime)) return
    event.preventDefault()
    const index = filmstripInsertionIndex(event.currentTarget, event.clientX)
    finishFilmstripDrag()
    if (index < 0 || !canSortFilmstrip.value) return
    const before = segments.value[index]
    const anchorId = (before || segments.value.at(-1))?.id
    const reordered = drag.order.filter(id => id !== drag.id)
    const anchorIndex = reordered.indexOf(anchorId)
    if (anchorIndex < 0) return
    reordered.splice(before ? anchorIndex : anchorIndex + 1, 0, drag.id)
    const episodeId = episode.value.id
    const sameEpisode = () => route.params.episodeId === episodeId && episode.value?.id === episodeId
    savingFilmstripOrder.value = true
    error.value = ''
    notice.value = ''
    try {
      const payload = await storyApi.reorderSegments(episodeId, reordered, drag.order)
      if (!sameEpisode()) return
      selectedShotId.value = currentShot.value?.id || ''
      applyEpisodePayloadInPlace(payload)
      notice.value = '分镜顺序已保存'
    } catch (reason) {
      if (!sameEpisode()) return
      error.value = reason.message || '分镜顺序保存失败'
      if (reason.status === 409) {
        const latest = await storyApi.episode(episodeId).catch(/** @returns {null} */ () => null)
        if (sameEpisode()) applyEpisodePayloadInPlace(latest)
      }
    } finally {
      savingFilmstripOrder.value = false
    }
  }

  /** @param {T.FilmDragEvent} event */
  function startShotImageDrag(event) {
    if (shotImageTab.value !== 'frame' || !selectedShotImage.value?.url || shotImageBusy.value || !event.dataTransfer) {
      event.preventDefault()
      return
    }
    event.dataTransfer.setData(shotImageMime, `${currentShot.value.id}:${selectedShotImage.value.number}`)
    event.dataTransfer.effectAllowed = 'copy'
    draggingShotImage.value = true
  }

  /** @param {T.Shot} segment */
  function acceptsFilmstripReference(segment) {
    const reference = filmstripDrag.value?.reference
    if (!reference || !segmentSettings.value[segment.id]) return false
    return reference.video ? !shotImageBusy.value : modelForSegment(segment.id)?.provider_key === 'local-h3'
  }

  /** @param {T.Shot} segment @param {T.FilmDragEvent} event */
  function allowPromptReferenceDrop(segment, event) {
    if (event.dataTransfer?.types.includes(filmstripMime)) {
      event.preventDefault()
      event.dataTransfer.dropEffect = acceptsFilmstripReference(segment) ? 'copy' : 'none'
      return
    }
    if (event.dataTransfer?.types.some(type => ['Files', shotImageMime, 'text/uri-list', 'text/html'].includes(type))) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      return
    }
  }

  /** @param {T.Shot} segment @param {T.FilmDragEvent} event */
  async function dropPromptReference(segment, event) {
    if (event.dataTransfer?.types.includes(filmstripMime)) {
      event.preventDefault()
      const reference = acceptsFilmstripReference(segment) ? filmstripDrag.value.reference : null
      finishFilmstripDrag()
      if (!reference) return
      const { video, url, sourceLabel, ...source } = reference
      if (video) {
        await openVideoReferencePicker(segment, {
          source: {
            id: video.id,
            source_type: 'VIDEO',
            url: video.output_url,
            duration_seconds: video.duration_seconds,
            label: `镜头 ${sourceLabel}`,
          },
          time: source.timeSeconds,
        })
      } else {
        await addFilmstripImageReference(segment, url, source)
      }
      return
    }
    if (event.dataTransfer?.types.includes(shotImageMime)) {
      event.preventDefault()
      draggingShotImage.value = false
      const [segmentId, number = '1'] = event.dataTransfer.getData(shotImageMime).split(':')
      if (segmentId === segment.id) await setShotImageReference(segment, true, Number(number))
      return
    }
    if (event.dataTransfer?.files.length || (event.dataTransfer?.types.includes('text/html') && !event.dataTransfer.types.includes('text/uri-list'))) {
      event.preventDefault()
      await dropCustomReferenceOnShot(segment, event)
      return
    }
    if (event.dataTransfer?.types.includes('text/uri-list')) {
      event.preventDefault()
      const address = event.dataTransfer.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#'))
      if (!address || !URL.canParse(address)) return
      const url = new URL(address)
      if (url.origin !== window.location.origin || !/^\/media\/[a-f0-9-]+\.(png|jpe?g|webp)$/i.test(url.pathname)) {
        await dropCustomReferenceOnShot(segment, event)
        return
      }
      const shotImage = shotImages(segment).find(image => image.url === url.pathname)
      if (shotImage) {
        await setShotImageReference(segment, true, shotImage.number)
        return
      }
      await addDroppedMediaShotImage(segment, url.pathname)
      return
    }
  }

  /** @param {T.Shot} segment @param {string} mediaUrl */
  async function addDroppedMediaShotImage(segment, mediaUrl) {
    if (savingShotImageReference.value) return
    error.value = ''
    try {
      await saveWorkbenchShotFrame(shotImageTarget(segment, 'frame'), null, null, mediaUrl)
      const added = shotImages(segment).find(image => image.url === mediaUrl)
      if (!added || shotImageBusy.value) return
      const settings = segmentSettings.value[segment.id]
      const canReference = added.number === 1
        ? !(supportsFrameInputs(settings) && settings?.continuityMode === 'STRICT_FIRST_FRAME' && settings?.firstFrameUrl && settings.firstFrameKey !== 'current' && settings.lastFrameKey !== 'current')
        : (usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3')
          && settings?.continuityMode !== 'STRICT_FIRST_FRAME'
      if (canReference && videoReferenceCount(segment, settings) < 9) {
        await setShotImageReference(segment, true, added.number)
        notice.value = added.number === 1 ? '已添加并引用分镜图' : `已添加并引用分镜图 ${added.number}`
      }
    } catch (reason) {
      error.value = reason.message || '添加分镜图失败'
    }
  }

  /** @param {T.Shot} segment @param {string} url @param {T.Payload} source */
  async function addFilmstripImageReference(segment, url, source) {
    const settings = segmentSettings.value[segment.id]
    if (addingFilmstripFrame.value) return
    if (videoReferenceCount(segment) >= 9) {
      error.value = '参考图已满 9 张'
      return
    }
    const selected = settings.previousFrames || []
    if (selected.some(item => item.sourceSegmentId === source.sourceSegmentId && item.sourceVideoId === source.sourceVideoId
      && item.timeSeconds === source.timeSeconds)) {
      notice.value = '已添加这张画面'
      return
    }
    addingFilmstripFrame.value = segment.id
    error.value = ''
    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error('无法读取分镜画面')
      const image = await response.blob()
      const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[image.type]
      if (!extension) throw new Error('无法将此分镜画面用作参考图')
      const file = new File([image], `shot-${source.sourceSegmentIndex}.${extension}`, { type: image.type })
      const uploaded = await storyApi.uploadMedia(file, 'segment_custom_reference', segment.project_id)
      const previousFrames = [...(settings.previousFrames || []), { ...source, id: uploaded.id, url: uploaded.url }]
      await storyApi.updateSegmentVideoSettings(segment.id, {
        previousFrames,
        previousFrameAssetIds: previousFrames.map(item => item.id),
        usePreviousTail: false,
        continuityMode: 'REFERENCE',
      })
      settings.previousFrames = previousFrames
      settings.usePreviousTail = false
      settings.continuityMode = 'REFERENCE'
      syncLegacyPreviousFrameFields(settings)
      notice.value = `已添加分镜 ${source.sourceSegmentIndex} 的参考画面`
    } catch (requestError) {
      error.value = requestError.message || '添加分镜参考图失败'
    } finally {
      addingFilmstripFrame.value = ''
    }
  }

  return {
    onShotPosterError,
    setFilmstripCanvas,
    drawFilmstripFrame,
    filmstripImageUrl,
    filmstripVideo,
    startFilmstripDrag,
    finishFilmstripDrag,
    scrollFilmstrip,
    allowFilmstripDrop,
    clearFilmstripDrop,
    leaveFilmstrip,
    dropFilmstripShot,
    startShotImageDrag,
    acceptsFilmstripReference,
    allowPromptReferenceDrop,
    dropPromptReference,
    addDroppedMediaShotImage,
    addFilmstripImageReference,
  }
}
