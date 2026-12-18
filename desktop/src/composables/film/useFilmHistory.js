import { defaultFilmFps, filmTargetEdge } from '../../../desktop/film-target.mjs'
import { ref } from 'vue'
import { retainFilmTransitions } from '@/utils/filmTimeline.js'

export function useFilmHistory(
  { selected, selectedKind, activeClipId, position },
  {
    allClips,
    text,
    texts,
    audio,
    transitions,
    markers, adjustment,
    subtitleFollowSpeed,
    subtitles,
    targetShortEdge,
    ratio,
    fps,
    background,
    cover,
    trackSettings,
  },
  { props, copy, clips, error, saving, total, definitions, seekTimeline },
) {
  const undoStack = ref([]),
    redoStack = ref([])

  let timer,
    writeQueue = Promise.resolve(),
    pendingWrites = 0,
    revisionSaved = false

  // Keep the local timeline tied to its original server revision until a successful save or explicit reload.
  let filmBase = JSON.stringify(props.wb.data.film)

  const filmConflict = ref(false)

  function checkFilmBase() {
    if (filmBase === JSON.stringify(props.wb.data.film)) return
    filmConflict.value = true
    throw new Error('剪辑已在其他窗口更新，自动保存已暂停')
  }

  function loadLatestFilm() {
    clearTimeout(timer)
    checkpoint()
    filmBase = JSON.stringify(props.wb.data.film)
    setDocument(props.wb.data.film || {})
    filmConflict.value = false
    revisionSaved = false
    error.value = ''
  }

  function snapshot() {
    return copy({
      ...trackSettings.value,
      subtitleFollowSpeed: subtitleFollowSpeed.value,
      markers: markers.value,
      ...(adjustment?.value?{adjustment:adjustment.value}:{}),
      storyboardIds: props.episode.segments.map((item) => item.id),
      clips: allClips.value,
      text: text.value,
      texts: texts.value,
      audio: audio.value,
      transitions: transitions.value,
      ratio: ratio.value,
      targetShortEdge: targetShortEdge.value,
      fps: fps.value,
      background: background.value,
      cover: cover.value,
      ...(subtitles.value === undefined ? {} : { subtitles: subtitles.value }),
    })
  }

  function historySnapshot() {
    return {
      document: snapshot(),
      selection: { id: selected.value, kind: selectedKind.value, clip: activeClipId.value, time: position.value },
    }
  }

  function restoreHistory(value) {
    setDocument(value.document)
    selected.value = value.selection.id
    selectedKind.value = value.selection.kind
    activeClipId.value = value.selection.clip
    seekTimeline(value.selection.time)
  }

  function checkpoint() {
    const value = JSON.stringify(historySnapshot())
    if (undoStack.value.at(-1) !== value) {
      undoStack.value.push(value)
      if (undoStack.value.length > 40) undoStack.value.shift()
    }
    redoStack.value = []
  }

  function setDocument(value) {
    trackSettings.value = copy(definitions(value))
    subtitleFollowSpeed.value = value.subtitleFollowSpeed !== false
    markers.value = copy(value.markers || [])
    if(adjustment)adjustment.value=copy(value.adjustment||null)
    allClips.value = copy(value.clips || [])
    text.value = value.text || ''
    texts.value = copy(value.texts || [])
    audio.value = copy(value.audio || [])
    transitions.value = copy(value.transitions || [])
    subtitles.value = value.subtitles?.map((cue) => ({ ...cue }))
    ratio.value = value.ratio || props.episode.project.aspect_ratio
    targetShortEdge.value = filmTargetEdge(value.targetShortEdge)
    fps.value = value.fps || defaultFilmFps
    background.value = value.background || '#000000'
    cover.value = value.cover || 0
    selectedKind.value = 'clip'
    selected.value = clips.value[0]?.id || ''
    activeClipId.value = selected.value
    seekTimeline(Math.min(position.value, total.value))
  }

  function undo() {
    if (!undoStack.value.length) return
    redoStack.value.push(JSON.stringify(historySnapshot()))
    restoreHistory(JSON.parse(undoStack.value.pop()))
    changed()
  }

  function redo() {
    if (!redoStack.value.length) return
    undoStack.value.push(JSON.stringify(historySnapshot()))
    restoreHistory(JSON.parse(redoStack.value.pop()))
    changed()
  }

  async function save() {
    pendingWrites++
    saving.value = true
    const value = snapshot(),
      projectRatio = props.episode.project.aspect_ratio
    const operation = writeQueue
      .catch(() => {})
      .then(async () => {
        if (!props.wb.ready && props.wb.syncError) await props.wb.loadDocument()
        checkFilmBase()
        const stored = props.wb.data.film
        let metadataOnly = false
        if (stored?.clips) {
          const saved = {
            ...definitions(stored),
            subtitleFollowSpeed: stored.subtitleFollowSpeed !== false,
            markers: stored.markers || [],
            storyboardIds: stored.storyboardIds,
            clips: stored.clips,
            text: stored.text || '',
            texts: stored.texts || [],
            audio: stored.audio || [],
            transitions: stored.transitions || [],
            ratio: stored.ratio || projectRatio,
            targetShortEdge: filmTargetEdge(stored.targetShortEdge),
            fps: stored.fps || defaultFilmFps,
            background: stored.background || '#000000',
            cover: stored.cover || 0,
            ...(stored.subtitles === undefined ? {} : { subtitles: stored.subtitles }),
          }
          if (JSON.stringify(saved) === JSON.stringify(value)) return
          metadataOnly =
            JSON.stringify({ ...saved, subtitleFollowSpeed: value.subtitleFollowSpeed }) === JSON.stringify(value)
        }
        if (!revisionSaved) {
          await props.wb.saveRevision('film', '剪辑前自动备份')
          revisionSaved = true
        }
        if (projectRatio !== props.episode.project.aspect_ratio) {
          value.ratio = ratio.value
          metadataOnly = false
        }
        const film = { ...value, revision: metadataOnly ? stored.revision : crypto.randomUUID() }
        checkFilmBase()
        await props.wb.persist({ ...props.wb.data, film }, { filmOnly: true })
        filmBase = JSON.stringify(film)
      })
    writeQueue = operation
    try {
      await operation
      error.value = ''
    } catch (reason) {
      if (props.wb.ready && filmBase !== JSON.stringify(props.wb.data.film)) filmConflict.value = true
      error.value = reason.message
    } finally {
      pendingWrites--
      saving.value = pendingWrites > 0
    }
  }

  function cancelSave() {
    clearTimeout(timer)
  }

  function flushSave() {
    cancelSave()
    return save()
  }

  function changed() {
    if (transitions.value.length)
      transitions.value = retainFilmTransitions(
        transitions.value,
        allClips.value,
        clips.value.map((clip) => clip.id),
      )
    clearTimeout(timer)
    timer = setTimeout(save, 500)
  }

  return {
    filmConflict,
    loadLatestFilm,
    checkpoint,
    undo,
    redo,
    save,
    changed,
    undoStack,
    redoStack,
    cancelSave,
    flushSave,
  }
}
