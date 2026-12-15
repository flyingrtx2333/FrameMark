<script setup>
import { computed, defineAsyncComponent, nextTick, ref, toRef, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { creativeAgentOpen, submitCreativeAgentTask } from '@/composables/creativeAgent.js'
import { useHomeAttachments } from './useHomeAttachments.js'
import { useCreativeResources } from './useCreativeResources.js'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import HomeDurationPicker from '@/components/HomeDurationPicker.vue'
import ProjectIdeaComposer from '@/components/ProjectIdeaComposer.vue'
import StorySelect from '@/components/StorySelect.vue'
import { detectTargetDuration } from '@/utils/creation.js'

const HomeResourcePicker = defineAsyncComponent(() => import('./HomeResourcePicker.vue'))
const ComicCreationPanel = defineAsyncComponent(() => import('@/components/ComicCreationPanel.vue'))
const QuickGenerator = defineAsyncComponent(() => import('./QuickGenerator.vue'))
const StylePickerDialog = defineAsyncComponent(() => import('@/components/StylePickerDialog.vue'))

const props = defineProps({ active:Boolean, authenticated:Boolean, projects:Array, entry:String,
  versions:Array, defaultStyleId:String, profile:Object })
const emit = defineEmits(['login','select'])
const error = defineModel('error', { type:String, default:'' })
const isAuthenticated = toRef(props,'authenticated')
const creationEntry = toRef(props,'entry')
const styleVersions = toRef(props,'versions')
const defaultStyleId = toRef(props,'defaultStyleId')
const quickGenerating = ref(false)
const quickMounted = ref(false)
const showQuick = computed(() => props.active && creationEntry.value === 'quick' && isAuthenticated.value)
watch(showQuick, visible => { if (visible) quickMounted.value = true }, { immediate:true })
const openAuth = () => emit('login')
const selectCreationEntry = entry => emit('select',entry)
const { attachments:creativeAttachments, add:addCreativeFiles, remove:removeCreativeFile,
  clear:clearCreativeAttachments } = useHomeAttachments(error)
const creatingFromIdea = ref(false)
const creatingComic = ref(false)
const creativeInput = ref(null)
const creativeIdea = ref('')
const importedScript = ref('')
const scriptFilename = ref('')
const scriptAttachment = computed(() => importedScript.value.trim().length >= 2 ? { name: scriptFilename.value || '已导入剧本', chars: importedScript.value.trim().length } : null)
const entryPlaceholder = '写下你的故事创意或分镜想法，也可点击左下角 ＋ 添加图片、视频或剧本…'
const scriptModels = [
  { model_name: 'doubao-seed-character-260628', display_name: '豆包 Seed Character' },
]
const creativeModelName = ref(scriptModels[0].model_name)
const creativeStyleOverride = ref(null)

const pickerMounted = ref(false)
const resourcePickerType = ref('')
const { creativeSourceProject, creativeCharacters, creativeScenes, creativeResources,
  removeCreativeResource, clearCreativeResources, creationContext } = useCreativeResources()
watch(creativeSourceProject, project => {
  if (project?.detail?.active_style_version_id) creativeStyleOverride.value = null
})

function openResourcePicker(type) {
  if (!isAuthenticated.value) return openAuth()
  error.value = ''
  pickerMounted.value = true
  resourcePickerType.value = type
}

const creativeStyleId = computed(() => creativeStyleOverride.value
  ?? (creativeSourceProject.value?.detail?.active_style_version_id || defaultStyleId.value))
const choosingStyle = ref(false)
const creativeAspectRatio = ref('16:9')
const creativeDuration = ref(60)
const creativeSegmentDuration = ref(8)
const inspirationPrompts = [
  '未来城市中的赛博朋克冒险',
  '盗墓探险队的地下世界',
  '机甲驾驶员对抗外星入侵',
  '古代权谋斗争与家族纷争',
].map((prompt) => ({ label: prompt, prompt }))
const canStartCreation = computed(() => (creativeIdea.value.trim().length >= 2 || importedScript.value.trim().length >= 2) && !creatingFromIdea.value)
const detectedCreativeDuration = computed(() => detectTargetDuration(creativeIdea.value))
function styleVersion(id) {
  return styleVersions.value.find((version) => version.id === id) || null
}
function styleName(id) {
  if (!id && styleVersions.value.length) return '不使用风格'
  return styleVersion(id)?.styleName || '选择风格'
}
function styleImage(id) {
  return id ? styleVersion(id)?.reference_url || '' : ''
}

watch(detectedCreativeDuration, (duration) => {
  if (duration) creativeDuration.value = duration
})

function clearAttachedScript() {
  importedScript.value = ''
  scriptFilename.value = ''
}
async function handleHomeFiles(files) {
  const list = Array.from(files || [])
  if (!list.length) return
  const scriptFile = list.find(file => /\.(txt|md)$/i.test(file.name))
  const mediaFiles = list.filter(file => !/\.(txt|md)$/i.test(file.name))
  if (scriptFile) await readScriptFiles([scriptFile])
  if (mediaFiles.length) addCreativeFiles(mediaFiles)
}
async function readScriptFiles(files) {
  const file = Array.from(files || [])[0]
  if (!file) return
  error.value = ''
  if (!/\.(txt|md)$/i.test(file.name)) { error.value = '请选择 TXT 或 MD 剧本；其他文档可复制正文后粘贴。'; return }
  if (file.size > 1024 * 1024) { error.value = '剧本文件不能超过 1 MB'; return }
  try {
    const text = await file.text()
    if (text.length > 100000) { error.value = '剧本不能超过 100000 字'; return }
    importedScript.value = text
    scriptFilename.value = file.name
  } catch { error.value = '无法读取剧本文件，请重新选择。' }
}
async function startHomeCreation() {
  const script = importedScript.value.trim()
  const idea = creativeIdea.value.trim()
  if (creatingFromIdea.value || (script.length < 2 && !canStartCreation.value)) return
  if (!isAuthenticated.value) { openAuth('login', '/'); return }
  const imported = script.length >= 2
  const attachments = [...creativeAttachments.value]
  const options = {
    title: imported ? scriptFilename.value.split('.').slice(0, -1).join('.').trim().slice(0, 120) || '新建短剧' : '新建短剧',
    summary: imported ? idea : '',
    ...creationContext(idea, imported),
    aspectRatio: creativeAspectRatio.value,
    targetDurationSeconds: creativeDuration.value,
    segmentDurationSeconds: creativeSegmentDuration.value,
    styleVersionId: creativeStyleId.value || null,
  }
  creatingFromIdea.value = true
  error.value = ''
  try {
    await submitCreativeAgentTask(imported ? 'import_script' : 'create_story', imported ? script : idea, async () => {
      const referenceAssetIds = []
      const videoReferenceAssetIds = []
      for (const attachment of attachments) {
        attachment.assetId ||= (await storyApi.uploadMedia(attachment.file,
          attachment.mediaType === 'video' ? 'segment_video_reference_source' : 'project_reference')).id
        const ids = attachment.mediaType === 'video' ? videoReferenceAssetIds : referenceAssetIds
        ids.push(attachment.assetId)
      }
      return { ...options, referenceAssetIds, videoReferenceAssetIds }
    })
    clearAttachedScript()
    clearCreativeAttachments()
    clearCreativeResources()
    creativeIdea.value = ''
  } catch (reason) {
    error.value = reason.message
  } finally {
    creatingFromIdea.value = false
  }
}


async function useInspiration(prompt) {
  creativeIdea.value = prompt
  await nextTick()
  creativeInput.value?.focus()
}
</script>

<template>
  <section v-show="active" class="story-home-hero">
      <header class="creation-ai-heading">
        <h1>今天想创作什么短剧？</h1>
      </header>
      <div class="creation-slate" :class="{ 'is-submode': creationEntry === 'comic' || showQuick }">
        <div v-if="creationEntry === 'comic' || showQuick" class="creation-submode-bar">
          <span>{{ creationEntry === 'comic' ? '漫画转漫剧' : '快速生成' }}</span>
          <button type="button" :disabled="creatingComic || quickGenerating" @click="selectCreationEntry('idea')">返回 AI 对话</button>
        </div>

      <Teleport v-if="active && creationEntry === 'comic'" defer to="#agent-home-intake" :disabled="!creativeAgentOpen">
        <section v-show="creativeAgentOpen" class="agent-home-intake-card" aria-label="漫画转漫剧">
          <header><strong>漫画转漫剧</strong><button type="button" :disabled="creatingComic" aria-label="收起漫画设置" @click="selectCreationEntry('idea')"><WorkbenchIcon name="close" /></button></header>
          <ComicCreationPanel @busy="creatingComic = $event" @submitted="selectCreationEntry('idea')" />
        </section>
      </Teleport>
      <div v-show="creationEntry === 'idea'" class="story-home-creator">
        <ProjectIdeaComposer
          ref="creativeInput"
          v-model="creativeIdea"
          :busy="creatingFromIdea"
          :target-duration="creativeDuration"
          :segment-duration="creativeSegmentDuration"
          :duration-detected="Boolean(detectedCreativeDuration)"
          show-controls
          :show-video-controls="false"
          :model-name="creativeModelName"
          :models="scriptModels"
          :style-name="styleName(creativeStyleId)"
          :style-image="styleImage(creativeStyleId)"
          :style-picker-open="choosingStyle"
          allow-script-import
          allow-mode-actions
          :script-attachment="scriptAttachment"
          :aspect-ratio="creativeAspectRatio"
          :attachments="creativeAttachments"
          :resources="creativeResources"
          :max-attachments="12"
          :submit-label="scriptAttachment ? '导入剧本' : '开始创作'"
          :placeholder="entryPlaceholder"
          @update:model-name="creativeModelName = $event"
          @pick-style="choosingStyle = true"
          @update:aspect-ratio="creativeAspectRatio = $event"
          @update:segment-duration="creativeSegmentDuration = $event"
          @files:add="handleHomeFiles"
          @file:remove="removeCreativeFile"
          @script:add="readScriptFiles"
          @script:remove="clearAttachedScript"
          @resource:add="openResourcePicker"
          @resource:remove="removeCreativeResource"
          @mode:select="selectCreationEntry"
          @submit="startHomeCreation"
        >
          <template #submit-icon><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m0 0-6 6m6-6 6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg></template>
          <template #footer-tools>
            <div class="creation-home-specs">
              <StorySelect v-model="creativeAspectRatio" aria-label="首页画幅" :options="[{value:'16:9',label:'16:9'},{value:'9:16',label:'9:16'}]" />
              <HomeDurationPicker v-model="creativeDuration" :disabled="creatingFromIdea" />
            </div>
          </template>
        </ProjectIdeaComposer>
        <p v-if="error" class="quick-message error" role="alert">{{ error }}</p>
      </div>
      <QuickGenerator v-if="quickMounted" v-model:busy="quickGenerating" :active="showQuick"
        @close="selectCreationEntry('idea')" />
      </div>
    <div v-if="creationEntry === 'idea'" class="story-home-inspirations">
      <span>灵感示例</span>
      <button v-for="item in inspirationPrompts" :key="item.label" type="button" :title="item.prompt" @click="useInspiration(item.prompt)">{{ item.label }}</button>
    </div>
  </section>

  <Teleport v-if="active" defer to=".story-home-page">
    <HomeResourcePicker v-if="pickerMounted" v-model:type="resourcePickerType" :projects="projects"
      v-model:source="creativeSourceProject" v-model:characters="creativeCharacters" v-model:scenes="creativeScenes"
      @error="error = $event" />
    <StylePickerDialog v-if="choosingStyle" :versions="versions" :selected-id="creativeStyleId"
      :profile="profile" @select="creativeStyleOverride = $event; choosingStyle = false" @close="choosingStyle = false" />
  </Teleport>
</template>
