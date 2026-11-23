<script setup>
import { ref } from 'vue'
import { storyApi } from '@/api/story.js'
import StorySelect from '@/components/StorySelect.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { openAiSettings } from '@/composables/aiSettings.js'
import { comicPageToShots } from '@/utils/comicPanels.js'

const emit = defineEmits(['busy', 'created'])
const picker = ref(null)
const files = ref([])
const aspectRatio = ref('9:16')
const reading = ref('ltr')
const processing = ref('auto')
const comicMode = ref('full')
const busy = ref(false)
const message = ref('')
const error = ref('')
const needsConfiguration = ref(false)
const filenameOrder = new Intl.Collator('zh-CN', { numeric: true })
let prepared

function selectFiles(values) {
  if (busy.value) return
  const selected = Array.from(values)
  if (!selected.length) return
  error.value = ''
  needsConfiguration.value = false
  if (selected.length > 8 || selected.some(file => !/\.(png|jpe?g|webp)$/i.test(file.name) || !file.size || file.size > 10 * 1024 * 1024)) {
    error.value = '请选择 1–8 张 PNG、JPG 或 WebP，每张 10 MB 以内。'
    return
  }
  files.value = selected.sort((a, b) => filenameOrder.compare(a.name, b.name))
  prepared = undefined
}

function onPickerChange(event) {
  selectFiles(event.target.files)
  event.target.value = ''
}

async function upload(item) {
  if (!item.id) item.id = (await storyApi.uploadMedia(item.file, 'project_reference')).id
  return item.id
}

async function create() {
  if (busy.value || !files.value.length) return
  error.value = ''
  needsConfiguration.value = false
  busy.value = true
  emit('busy', true)
  try {
    message.value = '正在检查本地视频设置'
    const enrich = comicMode.value === 'full'
    const [options, comic] = await Promise.all([storyApi.videoOptions(), enrich ? storyApi.comicOptions() : null])
    if (!options.models.some(model => model.provider_key === 'local-h3')) {
      needsConfiguration.value = true
      throw new Error('请选择本地 ComfyUI 单机或双机模式。')
    }
    if (enrich && (!comic.vision || !comic.edit)) {
      needsConfiguration.value = true
      throw new Error('请配置漫画解析与遮罩修图模型。')
    }
    const key = [comicMode.value, processing.value, reading.value, aspectRatio.value].join('/')
    if (prepared?.key !== key) {
      message.value = '正在读取漫画画格'
      const pages = []
      let shotCount = 0
      for (const file of files.value) {
        const shots = await comicPageToShots(file, { split: processing.value === 'auto', rightToLeft: reading.value === 'rtl' })
        shotCount += shots.length
        if (shotCount > 24) throw new Error('一次最多生成 24 镜，请分批导入或选择「一图一镜」。')
        pages.push({ file, shots: shots.map(file => ({ file })) })
      }
      prepared = { key, pages, requestId: crypto.randomUUID(), shotCount }
    }
    const pages = []
    for (const [index, page] of prepared.pages.entries()) {
      message.value = `正在导入漫画 ${index + 1}/${prepared.pages.length}`
      const assetId = await upload(page)
      const shotAssetIds = []
      for (const shot of page.shots) shotAssetIds.push(await upload(shot))
      pages.push({ assetId, shotAssetIds, name: page.file.name })
    }
    message.value = `正在提交 ${prepared.shotCount} 个镜头`
    const episode = await storyApi.createComicProject({ requestId: prepared.requestId, aspectRatio: aspectRatio.value, pages, enrich })
    emit('created', episode)
  } catch (reason) {
    error.value = reason.message || '漫画导入失败'
  } finally {
    message.value = ''
    busy.value = false
    emit('busy', false)
  }
}
</script>

<template>
  <form class="comic-creation-form" aria-label="漫画转漫剧" @submit.prevent="create">
    <input ref="picker" type="file" accept=".png,.jpg,.jpeg,.webp" multiple hidden @change="onPickerChange" />
    <button class="comic-creation-drop" type="button" :disabled="busy" @click="picker?.click()" @dragover.prevent @drop.prevent="selectFiles($event.dataTransfer.files)">
      <WorkbenchIcon name="image" />
      <strong>{{ files.length ? `已选 ${files.length} 张漫画图` : '选择或拖入漫画图片' }}</strong>
      <small>{{ files.length ? files.map(file => file.name).join('、') : 'PNG / JPG / WebP' }}</small>
    </button>
    <div class="comic-creation-options">
      <StorySelect v-model="comicMode" aria-label="漫画生成模式" :disabled="busy" :options="[{value:'full',label:'剧情解析＋修图'},{value:'quick',label:'快速动画'}]" />
      <StorySelect v-model="processing" aria-label="分格方式" :disabled="busy" :options="[{value:'auto',label:'自动分格'},{value:'page',label:'一图一镜'}]" />
      <StorySelect v-if="processing==='auto'" v-model="reading" aria-label="漫画阅读方向" :disabled="busy" :options="[{value:'ltr',label:'从左到右'},{value:'rtl',label:'从右到左'}]" />
      <StorySelect v-model="aspectRatio" aria-label="漫剧画幅" :disabled="busy" :options="[{value:'9:16',label:'9:16'},{value:'16:9',label:'16:9'},{value:'1:1',label:'1:1'}]" />
      <button class="comic-creation-submit" type="submit" :disabled="busy || !files.length">一键生成漫剧</button>
    </div>
    <p v-if="error" class="quick-message error" role="alert">{{ error }}&nbsp;<button v-if="needsConfiguration" type="button" class="ai-settings-link" @click="openAiSettings">配置 AI 接口</button></p>
    <p v-else-if="message" class="quick-message" role="status">{{ message }}</p>
  </form>
</template>
