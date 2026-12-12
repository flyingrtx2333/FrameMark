<script setup>
import { computed, ref } from 'vue'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
import WorkbenchIcon from './WorkbenchIcon.vue'
import { blackFilmMedia, createFilmClip } from '@/utils/filmMedia.js'
import { storyApi } from '@/api/story.js'

const props = defineProps({
  episodeId: String, anchor: String, shots: Array, assets: Array, insert: Function,
  loading: Boolean, error: String,
})
const emit = defineEmits(['close', 'upload'])
const tabs = { shots: '分镜视频', images: '图片', black: '纯黑', local: '已导入' }
const tab = ref('shots')
const input = ref(null)
const busy = ref(false)
const error = ref('')
const placement = ref(props.anchor ? 'after' : 'end')
const selectedId = ref('')
const seconds = ref(3)
const query = ref('')
const items = computed(() => {
  const list = tab.value === 'local' ? props.assets
    : tab.value === 'images' ? [...props.shots, ...props.assets].filter(item => item.kind === 'image')
    : props.shots.filter(item => item.kind === 'video')
  const text = query.value.trim().toLowerCase()
  return list.filter(item => !text || item.name.toLowerCase().includes(text))
})
const selected = computed(() => tab.value === 'black' ? blackFilmMedia : items.value.find(item => item.id === selectedId.value))
function switchTab(value) {
  tab.value = value
  query.value = selectedId.value = error.value = ''
  seconds.value = value === 'black' ? blackFilmMedia.duration : 3
}
async function upload(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  busy.value = true
  error.value = ''
  try {
    const asset = await storyApi.uploadWorkbenchFilmAsset(props.episodeId, file, 'visual')
    emit('upload', asset)
    switchTab('local')
    selectedId.value = asset.id
  } catch (reason) { error.value = reason.message }
  finally { busy.value = false }
}
async function submit() {
  const item = selected.value
  if (!item || busy.value) return
  busy.value = true
  error.value = ''
  try {
    let duration = seconds.value
    if (item.kind === 'video') {
      duration = item.duration || (await storyApi.videoInfo(item.url)).duration
      if (!(duration > 0)) throw new Error('无法读取视频时长')
    }
    await props.insert(createFilmClip(item, duration), placement.value)
  } catch (reason) { error.value = reason.message }
  finally { busy.value = false }
}
</script>

<template>
  <WorkbenchOverlay title="添加片段" width="740px" :busy="busy" @close="emit('close')">
    <form id="film-insert" @submit.prevent="submit">
      <nav class="picker-tabs">
        <button v-for="(label, key) in tabs" :key="key" type="button" :aria-pressed="tab === key" :disabled="busy" @click="switchTab(key)">{{ label }}</button>
        <button type="button" :disabled="busy || loading" @click="input.click()"><WorkbenchIcon name="upload" />本地上传</button>
        <input ref="input" hidden type="file" accept=".mp4,.webm,.jpg,.jpeg,.png,.webp" @change="upload" />
      </nav>
      <div v-if="tab === 'black'" class="black-preview"></div>
      <template v-else>
        <input v-model="query" type="search" placeholder="搜索镜头号或文件名" aria-label="搜索片段" :disabled="busy" />
        <div class="picker-grid" :key="tab">
          <button v-for="item in items" :key="item.id" type="button" :title="item.name" :disabled="busy"
            :aria-pressed="item.id === selectedId" @click="selectedId = item.id">
            <img v-if="item.kind === 'image' || item.poster" :src="item.poster || item.url" loading="lazy" alt="" />
            <video v-else :src="item.url" preload="metadata" muted playsinline></video>
            <span>{{ item.name }}</span>
            <small v-if="item.kind === 'video' && item.duration">{{ Number(Number(item.duration).toFixed(2)) }} 秒</small>
          </button>
          <p v-if="!items.length">{{ loading ? '加载中…' : '暂无可用素材' }}</p>
        </div>
      </template>
      <p v-if="error || props.error" role="alert" class="wb-error">{{ error || props.error }}</p>
      <div class="options">
        <label>位置
          <select v-model="placement" :disabled="busy">
            <option v-if="anchor" value="before">{{ anchor }} 前</option>
            <option v-if="anchor" value="after">{{ anchor }} 后</option>
            <option value="start">片头</option>
            <option value="end">片尾</option>
          </select>
        </label>
        <label v-if="selected && selected.kind !== 'video'">时长
          <input v-model.number="seconds" type="number" min="0.04" max="900" step="0.01" required :disabled="busy" /> 秒
        </label>
      </div>
    </form>
    <template #footer>
      <button type="button" :disabled="busy" @click="emit('close')">取消</button>
      <button type="submit" form="film-insert" class="primary" :disabled="busy || !selected">{{ busy ? '处理中…' : '插入片段' }}</button>
    </template>
  </WorkbenchOverlay>
</template>
