// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { nextTick } from 'vue'
import { isFilmClipIncluded } from '../../../desktop/film-shot-participation.mjs'
import { filmTargetEdge, defaultFilmFps } from '../../../desktop/film-target.mjs'
import { filmMediaKey } from '@/utils/filmMedia.js'
import {
  retainFilmTransitions,
  filmClipDuration,
  filmSpeed,
  retimeFilmSubtitles,
} from '@/utils/filmTimeline.js'

/** @param {T.FilmClipMutationsDeps} deps */
export function useFilmClipMutations({ playback, session, status, film }) {
  const { project, episode, segments, sceneFilter, wb, notice, openWorkbenchStep, scrollToRequestedShot } = session
  const { visibleFilmClips, inlineFilmClips, inlineFilmEnabled, baseFilmClips, filmSources, filmTimeline,
    currentFilmClip, missingFilmSource, previewExport, filmPlayer, filmTrack, filmTrim, filmInsert,
    filmExportTime, filmSourceTime, quickFilmLook, quickFilmSpeed, quickFilmCutId, quickFilmSaving,
    quickFilmBackup, quickFilmError } = film
  const { bypassedFilmShots } = status
  const { filmPlayheadOffset, quickFilmCut, filmClipTitle, seekFilmPreview } = playback
  function quickFilmDraft(metadataOnly = false) {
    const draft = JSON.parse(JSON.stringify(wb.data.film || {}))
    if (!metadataOnly) {
      draft.clips = baseFilmClips.value.map(clip => ({ ...clip }))
      draft.storyboardIds = segments.value.map(segment => segment.id)
      draft.ratio ||= project.value.aspect_ratio
      draft.fps ??= defaultFilmFps
      draft.targetShortEdge = filmTargetEdge(draft.targetShortEdge)
      draft.transitions ||= []
      draft.revision = crypto.randomUUID()
    }
    return draft
  }

  /** @param {(draft: T.FilmDraft) => void} change */
  async function saveQuickFilm(change, { metadataOnly = false, backupLabel = '' } = {}) {
    if (quickFilmSaving.value || !wb.ready) return false
    const id = episode.value.id
    quickFilmSaving.value = true
    quickFilmError.value = ''
    try {
      if (backupLabel || quickFilmBackup.value !== id) {
        await wb.saveRevision('film', backupLabel || '剪辑前自动备份')
        if (episode.value?.id !== id) return false
        quickFilmBackup.value = id
      }
      const draft = quickFilmDraft(metadataOnly)
      await change(draft)
      if (episode.value?.id !== id) return false
      await wb.persist({ ...wb.data, film: draft }, { filmOnly: true })
      return episode.value?.id === id
    } catch (reason) {
      if (episode.value?.id === id) {
        quickFilmError.value = reason.message
        await wb.loadDocument()
      }
      return false
    } finally {
      quickFilmSaving.value = false
    }
  }

  function openFilmInsert() {
    filmPlayer.value?.pause()
    const clip = currentFilmClip.value
    filmInsert.value = { id: clip?.id, anchor: clip ? filmClipTitle(clip) : '' }
  }

  /** @param {T.Clip} clip @param {string} placement */
  async function insertFilmClip(clip, placement) {
    const anchorId = filmInsert.value?.id
    if (!filmSources.value.has(filmMediaKey(clip))) throw new Error('请重新选择素材')
    const saved = await saveQuickFilm(draft => {
      let index = draft.clips.length
      if (placement === 'start') index = 0
      if (placement === 'before' || placement === 'after') {
        index = draft.clips.findIndex(item => item.id === anchorId)
        if (index < 0) throw new Error('时间轴已变化，请重新选择位置')
        if (placement === 'after') index++
      }
      draft.clips.splice(index, 0, clip)
      const order = draft.clips.filter(item => isFilmClipIncluded(item, bypassedFilmShots.value)).map(item => item.id)
      draft.transitions = retainFilmTransitions(draft.transitions, draft.clips, order)
    }, { backupLabel: '添加片段前' })
    if (!saved) throw new Error(quickFilmError.value || '片段未保存')
    filmInsert.value = null
    quickFilmCutId.value = ''
    quickFilmLook.value = quickFilmSpeed.value = false
    sceneFilter.value = ''
    await nextTick()
    const inserted = filmTimeline.value.clips.find(item => item.id === clip.id)
    if (inserted) await filmTrack.value?.selectVideo(inserted)
  }

  /** @param {{video?: string[], audio?: string[], subtitle?: string[]}} input */
  async function removeFilmItems({ video = [], audio = [], subtitle = [] }, missingOnly = false) {
    if (filmTrim.value || quickFilmSaving.value || !wb.ready || (video.length && !missingOnly && !inlineFilmEnabled.value)) return false
    const requested = new Set(video)
    if (!requested.size && !audio.length && !subtitle.length) return false
    const current = currentFilmClip.value
    const localTime = current ? filmPlayheadOffset.value - current.start : 0
    const visible = visibleFilmClips.value
    const index = visible.findIndex(clip => clip.id === current?.id)
    const neighbors = [...visible.slice(index + 1), ...visible.slice(0, Math.max(0, index)).reverse()]
    filmPlayer.value?.pause()
    /** @type {Set<string>} */
    let removed
    const saved = await saveQuickFilm(async draft => {
      removed = new Set(draft.clips.filter(clip => requested.has(clip.id)
        && (!missingOnly || missingFilmSource(clip))).map(clip => clip.id))
      draft.clips = draft.clips.filter(clip => !removed.has(clip.id))
      draft.transitions = draft.transitions.filter(effect => !removed.has(effect.fromClipId) && !removed.has(effect.toClipId))
      if (audio.length) draft.audio = (draft.audio || []).filter(item => !audio.includes(item.id))
      if (subtitle.length) {
        const cues = draft.subtitles ?? await filmTrack.value?.readSubtitles() ?? []
        draft.subtitles = cues.filter(item => !subtitle.includes(item.id))
      }
    }, { backupLabel: missingOnly ? '清理缺失片段前' : '删除时间轴片段前' })
    if (!saved) return false
    quickFilmCutId.value = ''
    notice.value = missingOnly ? `已移除 ${removed.size} 个缺失片段` : '已删除所选片段'
    const stayOnClip = current && !removed.has(current.id)
    const targetId = stayOnClip ? current.id : neighbors.find(clip => !removed.has(clip.id))?.id
    const target = visibleFilmClips.value.find(clip => clip.id === targetId) || visibleFilmClips.value[0]
    if (target) await seekFilmPreview(target.start + (stayOnClip && target.id === current.id ? localTime : 0))
    return true
  }

  /** @param {number} value @param {HTMLInputElement} input */
  async function setInlineFilmDuration(value, input) {
    const clip = currentFilmClip.value
    if (!clip) return
    const seconds = Math.max(0.04, Math.min(900, Number(value) || clip.duration))
    input.value = String(seconds)
    const playing = filmPlayer.value?.playing
    if (await saveQuickFilm(draft => {
      const target = draft.clips.find(item => item.id === clip.id)
      target.end = target.start + seconds * (target.speed || 1)
      target.planned = true
      target.full = false
    })) {
      const updated = filmTimeline.value.clips.find(item => item.id === clip.id)
      if (updated) await seekFilmPreview(updated.start, playing)
    }
  }

  function editFilmShot() {
    const shot = currentFilmClip.value?.segment
    if (!shot) return
    openWorkbenchStep('shots')
    scrollToRequestedShot(shot.id)
  }

  /** @param {number} value @param {HTMLInputElement} [input] */
  async function setInlineFilmSpeed(value, input) {
    const clip = currentFilmClip.value
    if (!clip) return
    const previous = clip.speed || 1
    const speed = filmSpeed(value, previous)
    if (input) input.value = String(speed)
    if (speed === previous) return
    const playing = filmPlayer.value?.playing
    const rawTime = previewExport.value
      ? (clip.trimStart || 0) + Math.max(0, filmExportTime.value - clip.start) * previous
      : filmSourceTime.value
    const index = inlineFilmClips.value.findIndex(item => item.id === clip.id)
    if (index < 0) return
    const source = inlineFilmClips.value[index]
    // A filtered scene can display an abbreviated timeline. Subtitle times use the full cut.
    const offset = inlineFilmClips.value.slice(0, index).reduce((time, item) => time + filmClipDuration(item), 0)
    const newDuration = filmClipDuration({ ...source, speed })
    if (await saveQuickFilm(async draft => {
      const cues = draft.subtitles ?? await filmTrack.value?.readSubtitles()
      const retimed = retimeFilmSubtitles(cues, offset, filmClipDuration(source), newDuration, draft.subtitleFollowSpeed !== false)
      if (retimed !== undefined) draft.subtitles = retimed
      draft.clips.find(item => item.id === clip.id).speed = speed
    })) {
      const updated = filmTimeline.value.clips.find(item => item.id === clip.id)
      if (!updated) return
      const time = Math.max(0, (rawTime - (updated.trimStart || 0)) / speed)
      void seekFilmPreview(updated.start + Math.min(time, updated.duration - 0.0001), playing)
    }
  }

  /** @param {T.Cut} cut */
  function selectInlineFilmCut(cut) {
    filmTrack.value?.clearSelection()
    quickFilmSpeed.value = false
    quickFilmLook.value = false
    quickFilmCutId.value = cut.left.id
  }

  /** @param {T.Payload} changes */
  async function editInlineFilmCut(changes) {
    const cut = quickFilmCut.value
    if (!cut) return
    const effect = cut.effect || { fromClipId: cut.left.id, toClipId: cut.right.id, direction: 'left', duration: 0.4 }
    if (await saveQuickFilm(draft => {
      draft.transitions = draft.transitions.filter(item => item.fromClipId !== effect.fromClipId || item.toClipId !== effect.toClipId)
      if (changes) draft.transitions.push({ ...effect, ...changes })
    })) {
      if (!changes) quickFilmCutId.value = ''
      else if (!cut.effect) previewInlineFilmCut(false)
    }
  }

  function previewInlineFilmCut(play = true) {
    const cut = quickFilmCut.value
    if (cut?.effect) void seekFilmPreview(Math.max(cut.left.start, cut.time - cut.effect.duration / 2 - 0.3), play)
  }

  return {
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
