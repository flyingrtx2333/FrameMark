<script setup>
import { computed, nextTick, ref, toRef, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { creativeAgentOpen, submitCreativeAgentTask, quickPromptDraft } from '@/composables/creativeAgent.js'
import { useHomeAttachments } from './useHomeAttachments.js'
import QuickConversation from './QuickConversation.vue'
import VgenvCombat from '@/components/VgenvCombat.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StorySelect from '@/components/StorySelect.vue'
import { videoModelOption, videoResolutionOptions, formatSeconds } from '@/utils/labels.js'
import AutodlVideoInputs from '@/components/AutodlVideoInputs.vue'
import { aiSettingsRevision } from '@/composables/aiSettings.js'

const props = defineProps({ active:Boolean })
const emit = defineEmits(['close'])
const active = toRef(props,'active')
const quickGenerating = defineModel('busy', { type:Boolean, default:false })
const quickInput = ref(null)
const quickPrompt = ref('')
const quickOptions = ref({ models: [] })
const quickOptionsLoading = ref(false)
const quickError = ref('')
const quickModelName = ref('')
const quickResolution = ref('768p')
const quickDuration = ref(5)
const quickAspectRatio = ref('9:16')
const quickAdvancedOpen = ref(false)
const quickAutoOptimizePrompt = ref(false)
const quickPolishing = ref(false)
const quickPromptOptimizationAudit = ref({ id: '', prompt: '' })
const quickAudioUrls = ref([])
const quickSeed = ref(null)
const quickAutodlEditor = ref('')
const quickImageInput = ref(null)
const quickVideoInput = ref(null)
const quickResourceMenuOpen = ref(false)
const quickDragging = ref(false)

const { attachments:quickAttachments, counts:quickAttachmentCounts, add, remove:removeQuickAttachment,
  clear:clearQuickAttachments } = useHomeAttachments(quickError)
const quickVideoActive = ref(false)

const quickModels = computed(() => quickOptions.value.models || [])
const selectedQuickModel = computed(() => quickModels.value.find((item) => item.model_name === quickModelName.value) || null)
const quickLocalH3 = computed(() => selectedQuickModel.value?.provider_key === 'local-h3')
const quickVgenvSettings = ref({ deoil: true, combatEnhancement: false, motionSpeed: 3 })
const quickVgenv = computed(() => selectedQuickModel.value?.provider_key === 'vgenv')
const quickVideoReferenceLimit = computed(() => ['local-h3', 'vgenv'].includes(selectedQuickModel.value?.provider_key) ? 1 : 3)
const quickModelSelectOptions = computed(() => quickModels.value.map(videoModelOption))
const quickResolutionOptions = computed(() => videoResolutionOptions(selectedQuickModel.value))
const quickDurationOptions = computed(() => {
  const durations = selectedQuickModel.value?.duration_seconds || quickOptions.value.duration_seconds || [5]
  return [...new Set((Array.isArray(durations) ? durations : [durations]).map(Number))]
    .filter((duration) => Number.isInteger(duration) && duration >= (selectedQuickModel.value?.provider_key === 'autodl' ? 1 : quickLocalH3.value ? 3 : 4) && duration <= 15)
    .sort((left, right) => left - right)
    .map((duration) => ({ value: duration, label: `${formatSeconds(duration)}秒` }))
})
const canGenerateQuickVideo = computed(() => (
  quickPrompt.value.trim().length >= 2
  && quickModelName.value && quickResolution.value && quickDuration.value
  && !quickGenerating.value
  && !quickVideoActive.value
))
let quickModeLoaded = false
watch(aiSettingsRevision, () => {
  quickModeLoaded = false
  if (active.value) void loadQuickMode()
})

watch(quickModelName, () => syncQuickModelSettings())

watch(active, visible => {
  if (visible) void loadQuickMode()
  else quickError.value = ''
}, { immediate:true })

function syncQuickModelSettings() {
  const model = selectedQuickModel.value
  if (!model) return
  if (model.aspect_ratios?.length && !model.aspect_ratios.includes(quickAspectRatio.value)) quickAspectRatio.value = model.aspect_ratios[0]
  const resolutions = model.resolutions || []
  if (!resolutions.includes(quickResolution.value)) {
    quickResolution.value = model.default_resolution || quickOptions.value.default_resolution || resolutions[0] || ''
  }
  const durations = quickDurationOptions.value.map((item) => item.value)
  if (!durations.includes(Number(quickDuration.value))) {
    const preferred = Number(model.default_duration_seconds || quickOptions.value.duration_seconds || 5)
    quickDuration.value = durations.includes(preferred) ? preferred : (durations[0] || 5)
  }
}

function applyQuickOptions(payload) {
  const previousDefault = quickOptions.value.default_model
  quickOptions.value = payload || { models: [] }
  const models = quickOptions.value.models || []
  const preferred = models.find(model => model.model_name === quickOptions.value.default_model)
  if (preferred?.provider_key === 'vgenv' && quickModelName.value === previousDefault) {
    quickModelName.value = preferred.model_name
  } else if (!models.some((model) => model.model_name === quickModelName.value)) {
    const autodlModel = models.find((model) => model.provider_key === 'autodl')
    quickModelName.value = (preferred?.provider_key === 'vgenv' ? preferred.model_name : autodlModel?.model_name)
      || preferred?.model_name || models[0]?.model_name || ''
  }
  syncQuickModelSettings()
}

function toggleQuickAdvanced() {
  quickAdvancedOpen.value = !quickAdvancedOpen.value
  if (quickAdvancedOpen.value) quickResourceMenuOpen.value = false
}

async function prepareQuickReferences(attachments) {
  const referenceAssetIds = []
  const referenceQuickVideoIds = []
  for (const attachment of attachments) {
    if (attachment.sourceQuickVideoId) {
      referenceQuickVideoIds.push(attachment.sourceQuickVideoId)
      continue
    }
    attachment.assetId ||= (await storyApi.uploadMedia(attachment.file,
      attachment.mediaType === 'video' ? 'segment_video_reference_source' : 'quick_video_reference')).id
    referenceAssetIds.push(attachment.assetId)
  }
  return { referenceAssetIds, referenceQuickVideoIds }
}

function quickPromptOptions() {
  return {
    modelName: quickModelName.value,
    aspectRatio: quickAspectRatio.value,
    durationSeconds: Number(quickDuration.value),
    referenceImageCount: quickAttachmentCounts.value.image,
    referenceVideoCount: quickAttachmentCounts.value.video,
  }
}

async function polishQuickPrompt() {
  const text = quickPrompt.value.trim()
  if (text.length < 2 || quickPolishing.value || quickGenerating.value) return
  quickPolishing.value = true
  quickError.value = ''
  const options = quickPromptOptions()
  const attachments = [...quickAttachments.value]
  try {
    await submitCreativeAgentTask('polish_prompt', text, async () => ({ ...options, ...await prepareQuickReferences(attachments) }))
  } catch (reason) {
    quickError.value = reason.message
  } finally {
    quickPolishing.value = false
  }
}

watch([quickPromptDraft, active], ([draft, visible]) => {
  if (!draft || !visible) return
  quickPrompt.value = draft.prompt
  quickPromptOptimizationAudit.value = { id: draft.auditId || '', prompt: draft.prompt }
  quickPromptDraft.value = null
  void nextTick(() => quickInput.value?.focus())
}, { immediate: true })

function toggleQuickResourceMenu() {
  quickResourceMenuOpen.value = !quickResourceMenuOpen.value
  if (quickResourceMenuOpen.value) quickAdvancedOpen.value = false
}

async function loadQuickMode() {
  if (quickOptionsLoading.value || quickModeLoaded) return
  const revision = aiSettingsRevision.value
  quickOptionsLoading.value = true
  quickError.value = ''
  try {
    const optionsPayload = await storyApi.videoOptions()
    if (revision === aiSettingsRevision.value) {
      applyQuickOptions(optionsPayload)
      quickModeLoaded = true
    }
  } catch (requestError) {
    quickError.value = requestError.message
  } finally {
    quickOptionsLoading.value = false
  }
  if (revision !== aiSettingsRevision.value && active.value) return loadQuickMode()
}

async function generateQuickVideo() {
  if (!canGenerateQuickVideo.value) return
  quickGenerating.value = true
  quickError.value = ''
  const text = quickPrompt.value.trim()
  const submittedAutoOptimizePrompt = quickAutoOptimizePrompt.value && !quickLocalH3.value && !quickVgenv.value
  const submittedOptimizationAuditId = quickPromptOptimizationAudit.value.prompt === text
    ? quickPromptOptimizationAudit.value.id : ''
  const attachments = [...quickAttachments.value]
  try {
    const autodlWorkflowId = quickAudioUrls.value.length
      ? 'minimax_h3_image_audio_to_video_v2_15s'
      : (quickAttachmentCounts.value.image
          ? (Number(quickDuration.value) > 10 ? 'minimax_h3_lightx2v_v5_15s' : 'minimax_h3_lightx2v_v5')
          : 'minimax_h3_lightx2v_no_pic')
    const payload = {
      ...quickPromptOptions(),
      autoOptimizePrompt: submittedAutoOptimizePrompt,
      ...(submittedOptimizationAuditId ? { promptOptimizationAuditId: submittedOptimizationAuditId } : {}),
      resolution: quickResolution.value,
      ...(quickVgenv.value && quickVgenvSettings.value),
      generateAudio: selectedQuickModel.value?.supports_audio !== false,
      ...(selectedQuickModel.value?.provider_key === 'autodl' ? {
        workflowId: autodlWorkflowId,
        referenceAudioUrls: quickAudioUrls.value,
        seed: autodlWorkflowId === 'minimax_h3_lightx2v_no_pic' ? null : quickSeed.value,
      } : {}),
    }

    await submitCreativeAgentTask('quick_video', text, async () => ({ ...payload, ...await prepareQuickReferences(attachments) }))
    quickPrompt.value = ''
    quickPromptOptimizationAudit.value = { id: '', prompt: '' }
    quickAdvancedOpen.value = false
    quickAudioUrls.value = []
    quickSeed.value = null
    clearQuickAttachments()
    emit('close')
  } catch (reason) {
    quickError.value = reason.message
  } finally {
    quickGenerating.value = false
  }
}

function openQuickAutodlInput(kind) {
  if (quickVideoActive.value || quickGenerating.value || selectedQuickModel.value?.provider_key !== 'autodl') return
  quickAutodlEditor.value = kind
  quickResourceMenuOpen.value = false
}

function openQuickFilePicker(mediaType) {
  quickResourceMenuOpen.value = false
  if (quickVideoActive.value || quickGenerating.value) return
  if (mediaType === 'video' && selectedQuickModel.value?.supports_video_reference === false) {
    quickError.value = '当前 AutoDL 工作流不支持参考视频，请添加图片或参考音频'
    return
  }
  if (mediaType === 'video') quickVideoInput.value?.click()
  else quickImageInput.value?.click()
}

function addQuickFiles(files) {
  if (quickVideoActive.value || quickGenerating.value) return
  add(files, selectedQuickModel.value?.supports_video_reference === false ? 0 : quickVideoReferenceLimit.value)
}

function onQuickFileChange(event) {
  addQuickFiles(event.target.files)
  event.target.value = ''
}

function onQuickDrop(event) {
  quickDragging.value = false
  addQuickFiles(event.dataTransfer?.files)
}

function referenceQuickVideoTail(video) {
  if (quickVideoActive.value || quickGenerating.value) return
  const videoId = String(video?.id || '').trim()
  const tailUrl = String(video?.last_frame_url || '').trim()
  if (!videoId || !tailUrl) {
    quickError.value = '该视频暂无可用尾帧'
    return
  }
  if (quickAttachments.value.some((attachment) => attachment.sourceQuickVideoId === videoId)) {
    quickError.value = ''
    quickInput.value?.focus()
    return
  }
  if (quickAttachments.value.length >= 12 || quickAttachmentCounts.value.image >= 9) {
    quickError.value = quickAttachmentCounts.value.image >= 9 ? '参考图片最多 9 张' : '参考素材合计最多 12 个'
    return
  }
  quickAttachments.value.push({
    id: `quick-tail-${videoId}`,
    file: null,
    name: '视频尾帧',
    sizeLabel: '来自上一条视频',
    previewUrl: tailUrl,
    mediaType: 'image',
    assetId: '',
    sourceQuickVideoId: videoId,
  })
  quickError.value = ''
  nextTick(() => quickInput.value?.focus())
}
</script>

<template>
  <div v-show="active" class="creation-inline-quick">
    <QuickConversation :active="active" :busy="quickGenerating" @reference="referenceQuickVideoTail"
      @running="quickVideoActive = $event" @error="quickError = $event" />
    <Teleport v-if="active" defer to="#agent-home-intake" :disabled="!creativeAgentOpen">
      <section v-show="creativeAgentOpen" class="agent-home-intake-card" aria-label="快速生成">
        <header><strong>快速生成</strong><button type="button" :disabled="quickGenerating" aria-label="收起快速生成设置" @click="emit('close')"><WorkbenchIcon name="close" /></button></header>
        <form
          class="story-quick-composer"
          :class="{ dragging: quickDragging }"
          @dragenter.prevent="quickDragging = true"
          @dragover.prevent="quickDragging = true"
          @dragleave.self.prevent="quickDragging = false"
          @drop.prevent="onQuickDrop"
          @submit.prevent="generateQuickVideo"
        >
          <div class="story-quick-composer__input">
            <textarea
              ref="quickInput"
              v-model="quickPrompt"
              maxlength="5000"
              :disabled="quickGenerating"
              placeholder="发消息描述你想生成的视频……"
              @keydown.ctrl.enter="generateQuickVideo"
              @keydown.meta.enter="generateQuickVideo"
            ></textarea>
          </div>
          <div v-if="quickAttachments.length" class="story-quick-attachments" aria-label="已添加参考素材">
            <article v-for="(attachment, index) in quickAttachments" :key="attachment.id">
              <img v-if="attachment.mediaType === 'image'" :src="attachment.previewUrl" :alt="attachment.name" />
              <video v-else :src="attachment.previewUrl" muted playsinline preload="metadata"></video>
              <div><small>{{ attachment.mediaType === 'video' ? `视频 ${index + 1}` : `图片 ${index + 1}` }}</small><strong>{{ attachment.name }}</strong><span>{{ attachment.sizeLabel }}</span></div>
              <button type="button" :aria-label="`移除 ${attachment.name}`" :disabled="quickGenerating || quickVideoActive" @click="removeQuickAttachment(index)"><StoryCloseIcon /></button>
            </article>
          </div>
          <AutodlVideoInputs v-if="selectedQuickModel?.provider_key === 'autodl'" v-model:audio-urls="quickAudioUrls" v-model:seed="quickSeed" v-model:editor="quickAutodlEditor" :disabled="quickGenerating || quickVideoActive" />
          <Transition name="quick-advanced">
            <div v-if="quickAdvancedOpen" class="story-quick-advanced" aria-label="高级设置">
              <label class="story-quick-advanced__model">
                <span>视频模型</span>
                <StorySelect v-model="quickModelName" aria-label="视频模型" :disabled="quickOptionsLoading || quickGenerating" :menu-min-width="260" :options="quickModelSelectOptions" placeholder="模型" />
              </label>
              <label>
                <span>分辨率</span>
                <StorySelect v-model="quickResolution" aria-label="视频分辨率" :disabled="quickOptionsLoading || quickGenerating" :menu-min-width="quickVgenv ? 168 : 120" :options="quickResolutionOptions" placeholder="画质" />
              </label>
              <label>
                <span>画面方向</span>
                <div class="story-quick-aspect" aria-label="画面方向">
                  <button type="button" :class="{ active: quickAspectRatio === '9:16' }" :disabled="quickGenerating" @click="quickAspectRatio = '9:16'">竖屏</button>
                  <button type="button" :class="{ active: quickAspectRatio === '16:9' }" :disabled="quickGenerating || (selectedQuickModel?.aspect_ratios && !selectedQuickModel.aspect_ratios.includes('16:9'))" @click="quickAspectRatio = '16:9'">横屏</button>
                </div>
              </label>
              <div class="story-quick-advanced__optimize" v-if="quickVgenv">
                <span>提示词</span>
                <strong>vgenv 自动优化</strong>
              </div>
              <label v-else class="story-quick-advanced__optimize">
                <span>提示词</span>
                <button v-if="!quickLocalH3" type="button" role="switch" :aria-checked="quickAutoOptimizePrompt" :class="{ active: quickAutoOptimizePrompt }" :disabled="quickGenerating" @click="quickAutoOptimizePrompt = !quickAutoOptimizePrompt">
                  <i></i><b>{{ quickAutoOptimizePrompt ? '自动优化' : '使用原文' }}</b>
                </button>
              </label>
              <button class="story-quick-advanced__polish" type="button" :disabled="quickGenerating || quickPolishing || quickPrompt.trim().length < 2" @click="polishQuickPrompt">
                {{ quickPolishing ? '优化中…' : '手动优化' }}
              </button>
              <button class="story-quick-advanced__professional" type="button" :disabled="quickGenerating" @click="emit('close')">前往短剧创作</button>
              <button class="story-quick-advanced__close" type="button" aria-label="收起高级设置" @click="quickAdvancedOpen = false"><StoryCloseIcon /></button>
              <VgenvCombat v-if="quickVgenv" :settings="quickVgenvSettings" :tier="selectedQuickModel.model_tier" :resolution="quickResolution"
                :disabled="quickGenerating" @change="Object.assign(quickVgenvSettings, $event)" />
            </div>
          </Transition>
          <footer>
            <div class="story-quick-controls">
              <input ref="quickImageInput" class="creative-file-input" type="file" accept="image/jpeg,image/png,image/webp" multiple @change="onQuickFileChange" />
              <input ref="quickVideoInput" class="creative-file-input" type="file" accept="video/mp4" multiple @change="onQuickFileChange" />
              <div class="story-quick-resource-menu-wrap">
                <button class="story-quick-resource-trigger" type="button" :class="{ active: quickResourceMenuOpen }" :disabled="quickGenerating || quickVideoActive" title="添加参考素材" aria-label="添加参考素材" :aria-expanded="quickResourceMenuOpen" @click="toggleQuickResourceMenu">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                </button>
                <div v-if="quickResourceMenuOpen" class="story-quick-resource-menu" role="menu">
                  <button type="button" :disabled="quickAttachmentCounts.image >= 9" @click="openQuickFilePicker('image')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM7 15l3-3 2 2 2-2 3 3M8 9h.01" /></svg><span>上传图片</span></button>
                  <button type="button" :disabled="quickAttachmentCounts.video >= quickVideoReferenceLimit || selectedQuickModel?.supports_video_reference === false" @click="openQuickFilePicker('video')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h12v12H4zM16 10l4-2v8l-4-2z" /></svg><span>上传视频</span></button>
                  <template v-if="selectedQuickModel?.provider_key === 'autodl'">
                    <button type="button" role="menuitem" @click="openQuickAutodlInput('audio')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l11-2v13M9 8l11-2" /><ellipse cx="6" cy="18" rx="3" ry="2" /><ellipse cx="17" cy="16" rx="3" ry="2" /></svg><span>添加参考音频</span></button>
                    <button type="button" role="menuitem" @click="openQuickAutodlInput('seed')"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 8h.01M16 16h.01M12 12h.01" /></svg><span>设置随机种子</span></button>
                  </template>
                </div>
              </div>
              <span class="story-quick-duration-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
              </span>
              <StorySelect v-model="quickDuration" class="story-quick-duration" aria-label="视频时长" :disabled="quickOptionsLoading || quickGenerating" :menu-min-width="112" :options="quickDurationOptions" placeholder="时长" />
              <button class="story-quick-advanced-trigger" type="button" :class="{ active: quickAdvancedOpen }" :aria-expanded="quickAdvancedOpen" @click="toggleQuickAdvanced">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6" /></svg>
                <span>高级设置</span>
              </button>
            </div>
            <button class="story-quick-submit" type="submit" :disabled="!canGenerateQuickVideo">
              <i v-if="quickGenerating"></i>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 14-7-4 14-3-5-7-2Z" /></svg>
              <span>{{ quickGenerating ? '提交中…' : '生成' }}</span>
            </button>
          </footer>
        </form>
      <p v-if="quickError" class="quick-message error" role="alert">{{ quickError }}</p>
      </section>
    </Teleport>


  </div>
</template>
