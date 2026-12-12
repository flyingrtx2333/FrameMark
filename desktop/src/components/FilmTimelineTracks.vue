<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { planFilmTimelineMove, useFilmTimelineSelection } from '@/composables/useFilmTimelineSelection.js'
import FilmTimelineMarkers from './FilmTimelineMarkers.vue'
import WorkbenchIcon from './WorkbenchIcon.vue'
import { filmSnapPoints, snapFilmDelta } from '@/utils/filmSnapping.js'
import { reorderFilmClipSlots, retainFilmTransitions, timelineRows } from '@/utils/filmTimeline.js'
import { filmTracks, trackFor, mixedAudio, visibleCaptions } from '../../desktop/film-tracks.mjs'

const props = defineProps({
  episodeId: String,
  currentClipId: String,
  film: Object,
  output: Object,
  duration: Number,
  clips: { type: Array, default: () => [] },
  movable: Boolean,
  editDuration: Number,
  position: Number,
  seekRevision: Number,
  editPosition: Number,
  playing: Boolean,
  muted: Boolean,
  editable: Boolean,
  trimming: Boolean,
  save: { type: Function, required: true },
  removeItems: { type: Function, required: true },
})
const emit = defineEmits(['seek', 'select-clip'])
const scrollContainer = ref(null), uploadInput = ref(null), loadingAudio = ref(false)
const audioAssets = ref([]), inheritedSubtitles = ref([]), editor = ref(null), error = ref('')
const players = new Map()
const audio = computed(() => props.film?.audio || [])
const subtitles = computed(() => props.film?.subtitles ?? inheritedSubtitles.value)
const subtitleFollowSpeed = computed(() => props.film?.subtitleFollowSpeed !== false)
const playbackAudio = computed(() => mixedAudio(props.film))
const visibleSubtitles = computed(() => visibleCaptions(props.film, subtitles.value))
const activeCaptions = computed(() => visibleSubtitles.value.filter(cue => props.position >= cue.start && props.position < cue.end))
const layerEnd = computed(() => Math.max(0, ...audio.value.map(item => item.offset + item.end - item.start), ...subtitles.value.map(item => item.end)))
const trackExtent = computed(() => Math.max(props.duration, layerEnd.value))
const fitDuration = computed(() => Math.min(900, Math.max(props.editDuration, layerEnd.value)))
const assetById = computed(() => new Map(audioAssets.value.map(asset => [asset.id, asset])))
const audioName = item => assetById.value.get(item.mediaId)?.name || '音频'
const roundTime = time => Math.round(time * 1000) / 1000
const currentEditTime = () => roundTime(Math.max(0, Math.min(props.editPosition, fitDuration.value - .05)))

const zoom = ref(100)
const pixelsPerSecond = computed(() => 14 * zoom.value / 100)
const snapping = ref(true), snapGuide = ref(null), markerEditor = ref(null)
const markerOffset = computed(() => props.editPosition - props.position)
const markers = computed(() => (props.film?.markers || []).map(marker => ({ ...marker, time: marker.time - markerOffset.value }))
  .filter(marker => marker.time >= 0))
const snapPoints = computed(() => filmSnapPoints({ clips: props.clips, audio: audio.value, subtitles: subtitles.value,
  markers: markers.value, position: props.position, duration: props.duration }))
function snapTime(time, bypass = false) {
  const result = snapFilmDelta(time, [0], snapping.value && !bypass ? snapPoints.value.filter(point => point.kind !== 'playhead') : [],
    pixelsPerSecond.value, 0, props.duration, props.film?.fps || 30)
  snapGuide.value = result.target
  return result.delta
}
function selectMarker(marker) {
  clearSelection()
  markerEditor.value = { ...marker }
  editor.value = null
  emit('seek', marker.time)
}
async function saveMarker(marker, remove = false) {
  if (!props.editable || props.trimming) return
  const value = { ...marker, label: marker.label.trim() || '标记', time: marker.time + markerOffset.value }
  if (!Number.isFinite(marker.time) || marker.time < 0 || marker.time > props.duration) {
    error.value = '标记时间超出时间轴'; return
  }
  error.value = ''
  if (await props.save(film => {
    const remaining = (film.markers || []).filter(item => item.id !== value.id)
    film.markers = (remove ? remaining : [...remaining, value]).sort((left, right) => left.time - right.time)
  }, { metadataOnly: true })) {
    markerEditor.value = null
  }
}
async function addMarker() {
  const time = Math.max(0, Math.min(props.duration, Math.round(props.position * (props.film?.fps || 30)) / (props.film?.fps || 30)))
  const existing = markers.value.find(marker => Math.abs(marker.time - time) < .5 / (props.film?.fps || 30))
  if (existing) { selectMarker(existing); return }
  await saveMarker({ id: crypto.randomUUID(), time, label: `标记 ${(props.film?.markers?.length || 0) + 1}` })
}
function timelineKey(event) {
  if (event.target.closest('input, textarea, select, [contenteditable="true"]') || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
  if (['Backspace', 'Delete'].includes(event.key) && !event.shiftKey && canDeleteSelection.value) {
    event.preventDefault(); event.stopPropagation(); void deleteSelection(); return
  }
  if (event.key.toLowerCase() === 'm' && props.editable && !props.trimming) { event.preventDefault(); void addMarker() }
}

async function setZoom(value) {
  const track = scrollContainer.value
  const origin = parseFloat(getComputedStyle(track).getPropertyValue('--timeline-origin'))
  const playhead = origin + props.position * pixelsPerSecond.value - track.scrollLeft
  const anchor = playhead >= 0 && playhead <= track.clientWidth ? playhead : track.clientWidth / 2
  const time = (track.scrollLeft + anchor - origin) / pixelsPerSecond.value
  zoom.value = value
  await nextTick()
  track.scrollLeft = origin + time * pixelsPerSecond.value - anchor
}

const { selection, boxMode, marquee, dragPlan, isSelected, start, finish, click } = useFilmTimelineSelection({
  track: scrollContainer,
  canMove: () => props.editable && props.movable && !props.trimming,
  planMove: (selection, pixels, bypass) => planFilmTimelineMove({
    clips: props.clips, audio: audio.value, subtitles: subtitles.value, selection,
    delta: pixels / pixelsPerSecond.value, duration: fitDuration.value, fps: props.film?.fps || 30,
    snapPoints: snapping.value && !bypass ? snapPoints.value.filter(point => !selection.has(`${point.kind}:${point.id}`)) : [],
    pixelsPerSecond: pixelsPerSecond.value,
  }),
  drop: moveSelection,
})

const selectedItems = computed(() => ({
  video: props.clips.filter(item => isSelected('video', item.id)).map(item => item.id),
  audio: audio.value.filter(item => isSelected('audio', item.id)).map(item => item.id),
  subtitle: subtitles.value.filter(item => isSelected('subtitle', item.id)).map(item => item.id),
}))
const selectionKind = computed(() => {
  const kinds = Object.keys(selectedItems.value).filter(kind => selectedItems.value[kind].length)
  return kinds.length > 1 ? 'mixed' : kinds[0] || ''
})
const deleteLabel = computed(() => ({ video: '删除片段', audio: '删除音频', subtitle: '删除字幕' })[selectionKind.value] || '删除所选')
const canDeleteSelection = computed(() => Boolean(selectionKind.value && props.editable && !props.trimming && !dragPlan.value && !marquee.value))
function clearSelection() {
  trackEditor.value = null
  selection.value = new Set()
  editor.value = null
  markerEditor.value = null
}
async function deleteSelection() {
  if (canDeleteSelection.value && await props.removeItems(selectedItems.value)) clearSelection()
}
watch(selection, () => {
  if (editor.value && !editor.value.adding && (selection.value.size !== 1 || !isSelected(editor.value.kind, editor.value.item.id))) editor.value = null
  if (selection.value.size) markerEditor.value = null
})

const videoShifts = computed(() => {
  const order = dragPlan.value?.order
  if (!order) return new Map()
  const byId = new Map(props.clips.map(clip => [clip.id, clip]))
  let offset = 0
  return new Map(order.map(id => {
    const clip = byId.get(id)
    const shift = offset - clip.start
    offset += clip.duration
    return [id, `${shift * pixelsPerSecond.value}px`]
  }))
})

async function moveSelection({ delta, order, audio: chosenAudio, subtitles: chosenSubtitles }) {
  if (!props.editable || !props.movable) return
  const subtitleSource = subtitles.value
  const audioIds = new Set(chosenAudio.map(item => item.id))
  const subtitleIds = new Set(chosenSubtitles.map(item => item.id))
  if (await props.save(film => {
    if (order) {
      film.clips = reorderFilmClipSlots(film.clips, order)
      film.transitions = retainFilmTransitions(film.transitions, film.clips, order)
    }
    if (audioIds.size) {
      film.audio = film.audio.map(item => audioIds.has(item.id) ? { ...item, offset: roundTime(item.offset + delta) } : item)
    }
    if (subtitleIds.size) {
      film.subtitles = (film.subtitles ?? subtitleSource).map(item => subtitleIds.has(item.id)
        ? { ...item, start: roundTime(item.start + delta), end: roundTime(item.end + delta) }
        : item)
    }
  })) editor.value = null
}


function parseSubRip(source) {
  const seconds = value => {
    const parts = value.trim().split(' ')[0].replace(',', '.').split(':').map(Number)
    return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : NaN
  }
  return source.replaceAll('\r\n', '\n').trim().split(/\n\s*\n/).flatMap((block, index) => {
    const lines = block.split('\n')
    const time = lines.findIndex(line => line.includes('-->'))
    if (time < 0) return []
    const [start, end] = lines[time].split('-->').map(seconds)
    const text = lines.slice(time + 1).join('\n').trim()
    return Number.isFinite(start) && end > start && text ? [{ id: `srt-${index}`, start, end, text }] : []
  })
}

let subtitleLoad
watch([() => props.episodeId, () => props.output, () => props.film?.subtitles], ([id, output, draft], _, cleanup) => {
  subtitleLoad = undefined
  inheritedSubtitles.value = []
  if (!id || draft != null || !output) return
  if (Array.isArray(output.subtitle_cues)) {
    inheritedSubtitles.value = output.subtitle_cues.map((cue, index) => ({
      id: `srt-${index}`, start: cue.start_ms / 1000, end: cue.end_ms / 1000, text: cue.text,
    }))
    return
  }
  if (!output.subtitle_url) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  subtitleLoad = (async () => {
    try {
      const response = await fetch(output.subtitle_url, { signal: controller.signal })
      if (!response.ok) throw new Error('无法读取成片字幕')
      const cues = parseSubRip(await response.text())
      if (!controller.signal.aborted) inheritedSubtitles.value = cues
    } catch {
      if (!controller.signal.aborted) {
        error.value = '无法读取成片字幕'
        return error.value
      }
    }
  })()
}, { immediate: true })

async function readSubtitles() {
  const failure = await subtitleLoad
  if (failure) throw new Error(failure)
  return props.film?.subtitles ?? (inheritedSubtitles.value.length ? inheritedSubtitles.value : undefined)
}

watch([() => props.episodeId, () => audio.value.map(item => item.mediaId).join(' ')], async ([id, mediaIds], [previousId] = [], cleanup) => {
  if (id !== previousId) audioAssets.value = []
  if (!id || !mediaIds || audio.value.every(item => assetById.value.has(item.mediaId))) return
  let current = true
  cleanup(() => { current = false })
  try {
    const result = await storyApi.workbenchFilmAssets(id)
    if (current) audioAssets.value = (result.items || []).filter(asset => asset.kind === 'audio')
  } catch (reason) {
    if (current) error.value = reason.message
  }
}, { immediate: true })

const trackEditor = ref(null)
const uploadTrack = ref('')
const trackList = kind => filmTracks(props.film, kind)
const tracks = computed(() => timelineRows(props.film, audio.value, subtitles.value))

async function addTrack(kind) {
  clearSelection()
  const list = trackList(kind)
  const label = kind === 'audio' ? '音轨' : '字幕轨'
  let number = list.length + 1
  while (list.some(track => track.name === label + ' ' + number)) number++
  const track = { id: crypto.randomUUID(), name: label + ' ' + number }
  if (await props.save(film => { film[kind + 'Tracks'] = [...list, track] })) {
    await nextTick()
    scrollContainer.value?.querySelector('[data-track-id="' + track.id + '"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}
function editTrack(track) {
  clearSelection()
  trackEditor.value = { kind: track.kind, id: track.id, name: track.name, volume: track.volume ?? 1 }
}
async function updateTrack(track, patch) {
  const { kind, id } = track
  const list = trackList(kind)
  if (!patch && (list.length === 1 || tracks.value.find(row => row.id === id && row.kind === kind)?.layout.bars.length)) return
  const updated = patch ? list.map(row => row.id === id ? { ...row, ...patch } : row) : list.filter(row => row.id !== id)
  if (await props.save(film => { film[kind + 'Tracks'] = updated })) clearSelection()
}
function saveTrack() {
  const { name, kind, volume } = trackEditor.value
  if (name.trim()) return updateTrack(trackEditor.value, { name: name.trim(), ...(kind === 'audio' ? { volume } : {}) })
}
function addItem(track) {
  if (track.kind === 'subtitle') return addSubtitle(track.id)
  uploadTrack.value = track.id
  uploadInput.value.click()
}

async function toggleSubtitleFollowSpeed() {
  if (!props.editable || props.trimming) return
  const enabled = !subtitleFollowSpeed.value
  await props.save(film => { film.subtitleFollowSpeed = enabled }, { metadataOnly: true })
}

function selectItem(kind, item, time) {
  selection.value = new Set([`${kind}:${item.id}`])
  markerEditor.value = null
  error.value = ''
  trackEditor.value = null
  if (props.editable) editor.value = { kind, item: { ...item, trackId: trackFor(trackList(kind), item).id }, adding: false }
  emit('seek', time)
}
function addSubtitle(trackId) {
  clearSelection()
  if (subtitles.value.length >= 240) { error.value = '字幕最多 240 条'; return }
  const start = currentEditTime()
  editor.value = { kind: 'subtitle', adding: true, item: { trackId, id: crypto.randomUUID(), start, end: roundTime(Math.min(fitDuration.value, start + 2.5)), text: '' } }
  error.value = ''
}
async function uploadAudio(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (audio.value.length >= 30) { error.value = '音轨最多 30 段'; return }
  loadingAudio.value = true
  error.value = ''
  const owner = props.episodeId, trackId = uploadTrack.value, offset = currentEditTime()
  try {
    const asset = await storyApi.uploadWorkbenchFilmAsset(owner, file, 'audio')
    if (props.episodeId !== owner) return
    const duration = Math.min(Number(asset.duration || asset.duration_seconds) || 0, 900 - offset)
    if (duration < .01) throw new Error('音频太短，或时间线没有剩余空间')
    const item = { trackId, id: crypto.randomUUID(), mediaId: asset.id, offset, start: 0, end: Math.floor(duration * 1000) / 1000, volume: 1, muted: false, fadeIn: 0, fadeOut: 0 }
    audioAssets.value = [...audioAssets.value, asset]
    if (await props.save(film => { film.audio = [...(film.audio || []), item] })) selectItem('audio', item, offset)
  } catch (reason) {
    if (props.episodeId === owner) error.value = reason.message
  } finally {
    loadingAudio.value = false
  }
}
async function saveEditor() {
  if (!editor.value || !props.editable) return
  const { kind, item } = editor.value
  const isAudio = kind === 'audio'
  const cues = subtitles.value.map(cue => ({ ...cue }))
  const value = { ...item }
  if (isAudio) {
    const maximum = Number(assetById.value.get(value.mediaId)?.duration || audio.value.find(item => item.id === value.id)?.end)
    if (![value.offset, value.start, value.end, value.volume].every(Number.isFinite) ||
        value.offset < 0 || value.offset >= fitDuration.value || value.start < 0 || value.start >= value.end ||
        value.end > maximum + .001 || value.volume < 0 || value.volume > 1) {
      error.value = '请检查音频位置、裁剪时间和音量'
      return
    }
    value.offset = roundTime(value.offset)
    value.start = roundTime(value.start)
    value.end = roundTime(value.end)
    if (value.end <= value.start) { error.value = '音频片段太短'; return }
  } else {
    value.text = value.text.trim()
    if (!value.text || !Number.isFinite(value.start) || !Number.isFinite(value.end) ||
        value.start < 0 || value.end > fitDuration.value + .001 || value.end - value.start < .01) {
      error.value = '请输入字幕，并检查起止时间'
      return
    }
    value.start = roundTime(value.start)
    value.end = roundTime(value.end)
  }
  error.value = ''
  if (await props.save(film => {
    const key = isAudio ? 'audio' : 'subtitles'
    const list = (isAudio ? film.audio || [] : cues).filter(item => item.id !== value.id)
    film[key] = [...list, value]
  })) {
    editor.value = null
    emit('seek', isAudio ? value.offset : value.start)
  }
}
function syncAudio(force = false) {
  for (const track of playbackAudio.value) {
    const media = players.get(track.id)
    if (!media || media.readyState < 1) continue
    const elapsed = props.position - track.offset
    if (props.output || !props.playing || props.muted || track.muted || elapsed < 0 || elapsed >= track.end - track.start) {
      media.pause()
      continue
    }
    const time = track.start + elapsed
    const inGain = track.fadeIn ? Math.min(1, elapsed / track.fadeIn) : 1
    const outGain = track.fadeOut ? Math.min(1, (track.end - time) / track.fadeOut) : 1
    media.volume = Math.max(0, Math.min(1, (track.volume ?? 1) * inGain * outGain))
    const drift = time - media.currentTime
    let rate = 1
    // Preserve continuous sound while the video clock settles across a cut.
    if (force || media.paused || Math.abs(drift) > .75) {
      if (Math.abs(drift) > .001) media.currentTime = time
    } else if (Math.abs(drift) > .04) {
      rate += Math.max(-.04, Math.min(.04, drift * .15))
    }
    media.preservesPitch = true
    if (Math.abs(media.playbackRate - rate) > .002) media.playbackRate = rate
    if (media.paused) media.play().catch(() => {})
  }
}
watch([playbackAudio, () => props.position, () => props.playing, () => props.muted, () => props.output, () => props.seekRevision],
  (values, previous) => syncAudio(values[5] !== previous[5]))
onBeforeUnmount(() => { for (const player of players.values()) player.pause() })
async function selectAdjacent(direction) {
  if (props.trimming || dragPlan.value || marquee.value) return
  const focused = document.activeElement?.closest('[data-film-kind][data-film-id]')
  const key = focused && scrollContainer.value?.contains(focused)
    ? `${focused.dataset.filmKind}:${focused.dataset.filmId}` : [...selection.value].at(-1)
  const kind = key?.split(':')[0] || 'video'
  const id = kind === 'video' ? props.currentClipId : key?.slice(kind.length + 1)
  const lane = tracks.value.find(row => row.kind === kind && row.layout.bars.some(bar => bar.item.id === id))
  const items = lane ? lane.layout.bars.map(bar => bar.item) : props.clips
  const index = items.findIndex(item => item.id === id)
  const item = items[Math.max(0, Math.min(items.length - 1, index + direction))]
  if (!item) return
  return focusItem(kind, item)
}
async function focusItem(kind, item) {
  selection.value = new Set([`${kind}:${item.id}`])
  if (kind === 'video') { editor.value = null; markerEditor.value = null; emit('select-clip', item) }
  else selectItem(kind, item, kind === 'audio' ? item.offset : item.start)
  await nextTick()
  const element = [...(scrollContainer.value?.querySelectorAll('[data-film-kind][data-film-id]') || [])]
    .find(node => node.dataset.filmKind === kind && node.dataset.filmId === item.id)
  element?.focus({ preventScroll: true })
  element?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

defineExpose({ scrollContainer, activeCaptions, readSubtitles, selectAdjacent, selectVideo: item => focusItem('video', item), selectionKind, deleteLabel, canDeleteSelection, deleteSelection, clearSelection })
</script>

<template>
  <form v-if="trackEditor" class="film-track-editor film-inline-fields" @submit.prevent="saveTrack">
    <label>轨道名称 <input v-model="trackEditor.name" type="text" required maxlength="32" /></label>
    <label v-if="trackEditor.kind === 'audio'">整轨音量 <input v-model.number="trackEditor.volume" type="range" min="0" max="1" step=".01" /> {{ Math.round(trackEditor.volume * 100) }}%</label>
    <button type="submit" :disabled="!editable || !trackEditor.name.trim()">保存</button>
    <button v-if="trackList(trackEditor.kind).length > 1 && !tracks.find(row => row.kind === trackEditor.kind && row.id === trackEditor.id)?.layout.bars.length"
      type="button" :disabled="!editable" @click="updateTrack(trackEditor, null)">删除空轨</button>
    <button type="button" @click="trackEditor = null">取消</button>
  </form>
  <form v-if="editor" class="film-track-editor film-inline-fields" @submit.prevent="saveEditor()">
    <strong>{{ editor.kind === 'audio' ? audioName(editor.item) : '字幕片段' }}</strong>
    <label v-if="trackList(editor.kind).length > 1">轨道
      <select v-model="editor.item.trackId"><option v-for="row in trackList(editor.kind)" :key="row.id" :value="row.id">{{ row.name }}</option></select>
    </label>
    <template v-if="editor.kind === 'audio'">
      <label>位置（秒）<input v-model.number="editor.item.offset" type="number" min="0" :max="fitDuration" step=".001" required /></label>
      <label>音频起点（秒）<input v-model.number="editor.item.start" type="number" min="0" step=".001" required /></label>
      <label>音频终点（秒）<input v-model.number="editor.item.end" type="number" min=".001" step=".001" required /></label>
      <label>音量 <input v-model.number="editor.item.volume" type="range" min="0" max="1" step=".01" /> {{ Math.round(editor.item.volume * 100) }}%</label>
      <label><input v-model="editor.item.muted" type="checkbox" /> 静音</label>
    </template>
    <template v-else>
      <label class="film-track-caption-input">字幕 <textarea v-model="editor.item.text" rows="2" maxlength="500" required /></label>
      <label>开始（秒）<input v-model.number="editor.item.start" type="number" min="0" :max="fitDuration" step=".001" required /></label>
      <label>结束（秒）<input v-model.number="editor.item.end" type="number" min=".01" :max="fitDuration" step=".001" required /></label>
    </template>
    <button type="submit" :disabled="!editable">保存</button>
    <button v-if="!editor.adding" type="button" :disabled="!editable" @click="deleteSelection">移除</button>
    <button type="button" @click="editor = null; error = ''">取消</button>
  </form>
  <p v-if="error" class="wb-error film-track-error" role="alert">{{ error }}</p>
  <form v-if="markerEditor" class="film-track-editor film-inline-fields" @submit.prevent="saveMarker(markerEditor)">
    <label>标记 <input v-model="markerEditor.label" type="text" maxlength="80" aria-label="标记名称" /></label>
    <label>位置（秒）<input :value="roundTime(markerEditor.time)" @input="markerEditor.time = $event.target.valueAsNumber" type="number" min="0" :max="duration" step=".001" required /></label>
    <button type="submit" :disabled="!editable || trimming">保存</button>
    <button type="button" :disabled="!editable || trimming" @click="saveMarker(markerEditor, true)">删除标记</button>
    <button type="button" @click="markerEditor = null">取消</button>
  </form>
  <div class="film-timeline-tools" @keydown="timelineKey">
    <button type="button" :aria-pressed="boxMode" @click="boxMode = !boxMode">框选</button>
    <button type="button" :disabled="!editable || trimming" aria-label="添加标记" title="添加标记 (M)" @click="addMarker"><WorkbenchIcon name="plus" />标记</button>
    <button type="button" :disabled="!editable || trimming" aria-label="添加音轨" @click="addTrack('audio')"><WorkbenchIcon name="plus" />音轨</button>
    <button type="button" :disabled="!editable || trimming" aria-label="添加字幕轨" @click="addTrack('subtitle')"><WorkbenchIcon name="plus" />字幕轨</button>
    <button type="button" :aria-pressed="snapping" title="吸附，按住 Alt 临时关闭" @click="snapping = !snapping; snapGuide = null">吸附</button>
    <button class="film-subtitle-follow" type="button" role="switch" :aria-checked="subtitleFollowSpeed"
      :disabled="!editable || trimming" @click="toggleSubtitleFollowSpeed">
      <WorkbenchIcon :name="subtitleFollowSpeed ? 'link' : 'unlink'" />字幕跟随变速
    </button>
    <label>缩放
      <input :value="zoom" :disabled="Boolean(marquee || dragPlan || trimming)" type="range" min="50" max="400" step="10" aria-label="时间轴缩放"
        @input="setZoom($event.target.valueAsNumber)" />
      <output>{{ zoom }}%</output>
    </label>
  </div>
  <div ref="scrollContainer" class="episode-production-track has-film-tracks" :class="{ 'film-box-mode': boxMode }"
    :style="{ '--timeline-second': `${pixelsPerSecond}px`, '--film-drag-x': `${(dragPlan?.delta || 0) * pixelsPerSecond}px` }"
    tabindex="0" aria-label="剪辑时间轴" @keydown="timelineKey"
    @pointerdown="start" @lostpointercapture="finish" @click.capture="click" @dragstart.prevent>
    <FilmTimelineMarkers :markers="markers" :duration="duration" :pixels-per-second="pixelsPerSecond" :fps="film?.fps || 30"
      :track="scrollContainer" :snap-points="snapPoints" :snapping="snapping" :disabled="!editable || trimming" :selected="markerEditor?.id"
      @select="selectMarker" @change="saveMarker" @snap="snapGuide = $event" />
    <slot :is-selected="isSelected" :pixels-per-second="pixelsPerSecond" :video-shifts="videoShifts"
      :snapping="snapping" :snap-points="snapPoints" :snap-time="snapTime" :track-extent="trackExtent" :set-snap-guide="value => snapGuide = value" />
    <i v-if="(dragPlan?.snapTarget ?? snapGuide) != null" class="film-snap-guide"
      :style="{ '--timeline-offset': dragPlan?.snapTarget ?? snapGuide }" aria-hidden="true"></i>
    <div class="film-detail-tracks" :style="{ '--timeline-length': Math.max(120, Math.ceil(trackExtent / 10) * 10) }">
      <div v-for="track in tracks" :key="track.kind + track.id" :data-track-id="track.id" class="film-detail-track" :class="`film-detail-track--${track.kind}`"
        :style="{ '--track-rows': track.layout.rows }" :aria-label="track.name" role="group">
        <div class="film-track-label">
          <button class="film-track-title" type="button" :title="track.name + ' · 轨道设置'" :disabled="!editable || trimming" @click="editTrack(track)">{{ track.name }}</button>
          <button type="button" :disabled="!editable || trimming" :aria-pressed="!!track.disabled"
            :title="track.kind === 'audio' ? (track.disabled ? '取消静音' : '静音') : (track.disabled ? '显示字幕' : '隐藏字幕')"
            :aria-label="track.name + (track.kind === 'audio' ? '静音' : '隐藏')" @click="updateTrack(track, track.kind === 'audio' ? { muted: !track.muted } : { hidden: !track.hidden })">
            <WorkbenchIcon :name="track.kind === 'audio' ? (track.disabled ? 'mute' : 'volume') : (track.disabled ? 'eyeOff' : 'eye')" />
          </button>
          <button type="button" :aria-label="track.name + ' ' + track.add" :title="track.add" :disabled="!editable || trimming || loadingAudio"
            @click="addItem(track)"><WorkbenchIcon name="plus" /></button>
        </div>
        <button v-for="bar in track.layout.bars" :key="bar.item.id" type="button" class="film-layer-bar"
          :data-film-kind="track.kind" :data-film-id="bar.item.id" :data-film-selected="isSelected(track.kind, bar.item.id)"
          :style="{ '--layer-start': bar.start, '--layer-length': bar.length, '--layer-row': bar.row }"
          :class="{ 'is-muted': track.disabled || bar.item.muted, 'is-short': bar.length * pixelsPerSecond < 60, 'is-subtitle-linked': track.kind === 'subtitle' && subtitleFollowSpeed }" :aria-pressed="isSelected(track.kind, bar.item.id)"
          :title="track.kind === 'audio' ? audioName(bar.item) : `${bar.item.text} · ${subtitleFollowSpeed ? '跟随片段变速' : '独立计时'}`"
          @click="selectItem(track.kind, bar.item, bar.start)"><WorkbenchIcon v-if="track.kind === 'subtitle' && bar.length * pixelsPerSecond > 76"
            :name="subtitleFollowSpeed ? 'link' : 'unlink'" />{{ track.kind === 'audio' ? audioName(bar.item) : bar.item.text }}</button>
      </div>
    </div>
    <div v-if="marquee" class="film-timeline-marquee" :style="marquee" aria-hidden="true"></div>
  </div>
  <input ref="uploadInput" type="file" hidden accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg,.opus" @change="uploadAudio" />
  <audio v-for="item in audio" :key="item.id" :ref="element => element ? players.set(item.id, element) : players.delete(item.id)"
    :src="assetById.get(item.mediaId)?.url" preload="auto" @loadedmetadata="syncAudio()"></audio>
</template>
