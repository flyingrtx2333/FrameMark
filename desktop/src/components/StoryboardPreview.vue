<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { previewHidden } from '@/composables/previewVisibility.js'
import { storyApi } from '@/api/story.js'
import { useDialogFocus } from '@/composables/useDialogFocus.js'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'

const props = defineProps({
  episode: { type: Object, required: true },
  wb: { type: Object, required: true },
})
const emit = defineEmits(['close', 'edit-shot'])
const dialog = ref(null)
const audio = ref(null)
const position = ref(0)
const playing = ref(false)
const saving = ref(false)
const exporting = ref(false)
const subtitles = ref(true)
const issue = ref('')
const exported = ref(null)
const failedImages = ref(new Set())
const settings = computed(() => props.wb.data.storyboardPreview || {})
const shots = computed(() => {
  let start = 0
  return props.episode.segments.map(shot => {
    const duration = Math.round(Math.max(0.25, Number(shot.duration_seconds) || 5) * 24) / 24
    const edit = settings.value.shots?.[shot.id] || {}
    const image = shot.frame_url || props.wb.data.images?.[`storyboard:${shot.id}`]?.url || ''
    const cut = Math.min(duration - 0.125, Math.max(0.125, Math.round((edit.cut ?? duration / 2) * 24) / 24))
    const item = { ...edit, id: shot.id, label: props.wb.shotLabel(shot), start, duration, cut, image, dialogue: shot.dialogue }
    start += duration
    return item
  })
})
const pictureEnd = computed(() => shots.value.reduce((total, shot) => total + shot.duration, 0))
const duration = computed(() => pictureEnd.value + (settings.value.whiteout ? 0.5 : 0))
const whiteout = computed(() => settings.value.whiteout && position.value >= pictureEnd.value)
const current = computed(() => shots.value.findLast(shot => position.value >= shot.start))
const shotTime = computed(() => position.value - (current.value?.start ?? 0))
const image = computed(() => {
  const shot = current.value
  if (!shot) return ''
  return shot.insert?.url && shotTime.value >= shot.cut ? shot.insert.url : shot.image
})
const displayImage = computed(() => failedImages.value.has(image.value) ? '' : image.value)
const missing = computed(() => shots.value.filter(shot => !shot.image || failedImages.value.has(shot.image)).length)
const aspect = computed(() => props.episode.project.aspect_ratio || '16:9')
const keydown = useDialogFocus(dialog, { close: () => emit('close') })
let animation = 0
let startedAt = 0
let source = ''
let closed = false
let pollTimer
let resumePoll

function syncAudio(force = false) {
  const player = audio.value
  if (!player) return
  const url = whiteout.value ? '' : current.value?.audio?.url || ''
  if (!url || !playing.value) { player.pause(); return }
  if (url !== source) { source = url; player.src = url; force = true }
  if (player.readyState < 1 || shotTime.value >= player.duration) { player.pause(); return }
  if (force || Math.abs(player.currentTime - shotTime.value) > 0.25) player.currentTime = shotTime.value
  if (player.paused) player.play().catch(() => {})
}

function pause() {
  playing.value = false
  cancelAnimationFrame(animation)
  audio.value?.pause()
}
watch(previewHidden, hidden => { if (hidden) pause() }, { flush: 'sync' })

function seek(value) {
  position.value = Math.min(duration.value, Math.max(0, value))
  startedAt = performance.now() - position.value * 1000
  syncAudio(true)
}

function tick(now) {
  position.value = Math.min(duration.value, (now - startedAt) / 1000)
  if (position.value >= duration.value) { pause(); return }
  syncAudio()
  animation = requestAnimationFrame(tick)
}

function togglePlayback() {
  if (previewHidden.value) return
  if (playing.value) { pause(); return }
  if (position.value >= duration.value) seek(0)
  startedAt = performance.now() - position.value * 1000
  playing.value = true
  syncAudio(true)
  animation = requestAnimationFrame(tick)
}

async function updateSettings(changes, shotId) {
  if (saving.value) return
  pause()
  issue.value = ''
  saving.value = true
  const previous = props.wb.data
  try {
    if (typeof changes === 'function') changes = await changes()
    if (closed) return
    const latest = props.wb.data
    const preview = latest.storyboardPreview || {}
    const storyboardPreview = shotId
      ? { ...preview, shots: { ...preview.shots, [shotId]: { ...preview.shots?.[shotId], ...changes } } }
      : { ...preview, ...changes }
    await props.wb.persist({ ...latest, storyboardPreview })
    seek(position.value)
    exported.value = null
  } catch (error) {
    if (props.wb.data.storyboardPreview !== previous.storyboardPreview) await props.wb.loadDocument()
    issue.value = error.message || '预演设置保存失败'
  } finally { saving.value = false }
}

function attach(event, kind) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file || !current.value) return
  updateSettings(async () => {
    const uploaded = await storyApi.uploadMedia(file, `storyboard_preview_${kind}`, props.episode.project.id)
    return { [kind]: { url: uploaded.url, name: file.name } }
  }, current.value.id)
}

async function exportPreview() {
  pause()
  issue.value = ''
  exporting.value = true
  try {
    let task = await storyApi.exportStoryboardPreview(props.episode.id, { subtitles: subtitles.value })
    while (!closed && ['PENDING', 'RUNNING'].includes(task.status)) {
      await new Promise(resolve => { resumePoll = resolve; pollTimer = setTimeout(resolve, 700) })
      if (!closed) task = await storyApi.job(task.id)
    }
    if (closed) return
    if (task.status !== 'DONE') throw new Error(task.error_message || '预演导出失败')
    exported.value = task.result_json
  } catch (error) { issue.value = error.message }
  finally { exporting.value = false }
}

onBeforeUnmount(() => {
  closed = true
  pause()
  clearTimeout(pollTimer)
  resumePoll?.()
})
</script>

<template>
  <Teleport to="body">
    <div class="image-preview-layer">
      <div class="image-preview-backdrop" aria-hidden="true"></div>
      <section ref="dialog" class="storyboard-preview" role="dialog" aria-modal="true" aria-labelledby="storyboard-preview-title" tabindex="-1" @keydown="keydown">
        <header>
          <strong id="storyboard-preview-title">分镜预演</strong>
          <span>{{ shots.length }} 镜 · {{ duration.toFixed(1) }} 秒<span v-if="missing"> · {{ missing }} 镜缺图</span></span>
          <button type="button" aria-label="关闭分镜预演" @click="emit('close')"><StoryCloseIcon /></button>
        </header>
        <div class="storyboard-preview__stage">
          <div class="storyboard-preview__screen" :class="{ 'is-white': whiteout }" :style="{ '--preview-ratio': aspect.replace(':', '/') }">
            <template v-if="!whiteout">
              <img v-if="displayImage" :key="displayImage" :src="displayImage" alt="" @error="failedImages.add($event.target.getAttribute('src'))" />
              <span v-else class="storyboard-preview__missing">镜头 {{ current?.label }} · 缺图</span>
              <div v-if="subtitles && current?.dialogue" class="storyboard-preview__caption">{{ current.dialogue }}</div>
            </template>
          </div>
          <audio ref="audio" preload="metadata" @loadedmetadata="syncAudio(true)"></audio>
        </div>
        <div class="storyboard-preview__controls">
          <button type="button" autofocus @click="togglePlayback">{{ playing ? '暂停' : '播放' }}</button>
          <input type="range" aria-label="预演进度" min="0" :max="duration" step="0.01" :value="position" @input="seek(Number($event.target.value))" />
          <span>{{ position.toFixed(1) }} / {{ duration.toFixed(1) }} 秒</span>
        </div>
        <nav class="storyboard-preview__shots" aria-label="预演镜头">
          <button v-for="shot in shots" :key="shot.id" type="button" :aria-pressed="!whiteout && current?.id === shot.id" @click="seek(shot.start)">
            <img v-if="shot.image && !failedImages.has(shot.image)" :src="shot.image" alt="" @error="failedImages.add(shot.image)" />
            <span>{{ shot.label }} · {{ Number(shot.duration.toFixed(2)) }} 秒</span>
          </button>
          <button v-if="settings.whiteout" class="storyboard-preview__white-chip" type="button" :aria-pressed="whiteout" @click="seek(pictureEnd)">白场 · 0.5 秒</button>
        </nav>
        <footer>
          <div v-if="current && !whiteout" class="storyboard-preview__shot-tools">
            <button type="button" @click="emit('edit-shot', current.id)">编辑分镜</button>
            <button type="button" :disabled="saving || exporting" @click="$refs.insertInput.click()">{{ current.insert ? '换补帧' : '加补帧' }}</button>
            <input ref="insertInput" type="file" hidden accept="image/png,image/jpeg,image/webp" @change="attach($event, 'insert')" />
            <label v-if="current.insert">起点 <input :key="current.id" type="number" aria-label="补帧起点（秒）" :disabled="saving || exporting" min="0.125" :max="current.duration - 0.125" step="any" :value="current.cut" @change="updateSettings({ cut: Math.min(current.duration - 0.125, Math.max(0.125, Number($event.target.value))) }, current.id)" /> 秒</label>
            <button v-if="current.insert" type="button" :disabled="saving || exporting" @click="updateSettings({ insert: null }, current.id)">移除补帧</button>
            <button type="button" :disabled="saving || exporting" @click="$refs.audioInput.click()">{{ current.audio ? '换音轨' : '加音轨' }}</button>
            <input ref="audioInput" type="file" hidden accept="audio/mpeg,audio/wav,.mp3,.wav" @change="attach($event, 'audio')" />
            <button v-if="current.audio" type="button" :title="current.audio.name" :disabled="saving || exporting" @click="updateSettings({ audio: null }, current.id)">移除音轨</button>
          </div>
          <div class="storyboard-preview__export">
            <label><input v-model="subtitles" :disabled="exporting" type="checkbox" @change="exported = null" />对白字幕</label>
            <label><input type="checkbox" :checked="Boolean(settings.whiteout)" :disabled="saving || exporting" @change="updateSettings({ whiteout: $event.target.checked })" />结尾白场</label>
            <button class="primary" type="button" :disabled="saving || exporting" @click="exportPreview">{{ exporting ? '导出中…' : '导出 MP4' }}</button>
            <a v-if="exported?.output_url" :href="exported.output_url" download="分镜预演.mp4">下载 MP4</a>
            <a v-if="exported?.subtitle_url" :href="exported.subtitle_url" download="分镜预演.srt">下载字幕</a>
          </div>
          <p v-if="issue" role="alert">{{ issue }}</p>
        </footer>
      </section>
    </div>
  </Teleport>
</template>
