<script setup>
import { computed, ref, watch } from 'vue'
import { rifeRates } from '../../desktop/film-target.mjs'
import { probeFilmSource } from '@/composables/useFilmSourceInfo.js'
import { aiSettingsRevision } from '@/composables/aiSettings.js'
import { storyApi } from '@/api/story.js'
import StorySelect from './StorySelect.vue'

const props = defineProps({ clips: Array, task: Object, disabled: Boolean })
const emit = defineEmits(['interpolate'])
const device = ref('')
const sources = ref([])
const probing = ref(false)

watch(aiSettingsRevision, async (_, __, cleanup) => {
  let current = true
  cleanup(() => { current = false })
  const config = await storyApi.aiSettings().catch(() => null)
  if (current) device.value = config ? (config.rifeDevice === 'remote' ? config.rifeHost : '本机') : ''
}, { immediate:true })

// Multiple cuts of a shot follow the same adopted source. Never count local
// inserts, excluded shots, stills or the same video twice.
const visible = computed(() => {
  const videos = new Map()
  for (const clip of props.clips) {
    const video = clip.segment?.video
    if (!clip.videoUrl || clip.mediaId || clip.exportId || clip.videoUrl !== video?.output_url) continue
    videos.set(video.id,{segmentId:clip.segmentId,videoId:video.id,url:clip.videoUrl,name:clip.source.name})
  }
  return [...videos.values()]
})
watch(() => JSON.stringify(visible.value.map(item => [item.videoId,item.url])), async (_, __, cleanup) => {
  let current = true
  cleanup(() => { current = false })
  probing.value = true
  const known = new Map(sources.value.map(item => [item.videoId,item]))
  const items = await Promise.all(visible.value.map(async item => {
    const previous = known.get(item.videoId)
    if (previous?.url === item.url && previous.fps) return { ...item, fps:previous.fps }
    const info = await probeFilmSource(item.url).catch(() => null)
    return { ...item, fps:info?.fps }
  }))
  if (current) {
    sources.value = items
    probing.value = false
  }
}, {immediate:true})

const options = computed(() => rifeRates.map(value => {
  const targets = sources.value.filter(item => !item.fps || item.fps < value)
  return { value, targets, disabled:!targets.length,
    label:`${value} FPS · ${targets.length} 镜` + (device.value ? ' · '+device.value : '') }
}))
const hint = computed(() => {
  if (probing.value) return '正在读取源帧率'
  const items = options.value.at(-1).targets
  if (!items.length) return '没有需要补帧的分镜'
  return ['补帧并采用，保留原版',...items.map(item => item.name+' · '+(item.fps ? item.fps+' FPS' : '待读取'))].join('\n')
})
function submit(fps) {
  const targets = options.value.find(option => option.value === fps)?.targets
  if (!targets?.length || props.disabled || probing.value) return
  emit('interpolate',targets.map(({segmentId,videoId}) => ({segmentId,videoId})),fps)
}
</script>

<template>
  <button v-if="task" type="button" disabled :title="task.message">
    补帧中 {{ task.completed_count || 0 }}/{{ task.payload_json.targets.length }} · {{ task.progress || 0 }}%
  </button>
  <StorySelect v-else class="film-batch-rife" aria-label="批量补帧" :options="options" :menu-min-width="225" :title="hint"
    :disabled="disabled || probing || options.every(option => option.disabled)" @change="submit">
    <template #trigger><span>批量补帧</span><i aria-hidden="true"></i></template>
  </StorySelect>
</template>
