<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import StorySelect from '@/components/StorySelect.vue'

const props = defineProps({
  modelValue: { type: String, default: '' },
  busy: { type: Boolean, default: false },
  progressMessage: { type: String, default: '' },
  progressValue: { type: Number, default: 0 },
  targetDuration: { type: Number, default: 60 },
  segmentDuration: { type: Number, default: 5 },
  durationDetected: { type: Boolean, default: false },
  submitLabel: { type: String, default: '创作' },
  placeholder: { type: String, default: '输入一段短剧创意' },
  warning: { type: String, default: '' },
  compact: { type: Boolean, default: false },
  scriptImport: Boolean,
  showControls: { type: Boolean, default: false },
  showVideoControls: { type: Boolean, default: true },
  modelName: { type: String, default: '' },
  models: { type: Array, default: () => [] },
  styleName: { type: String, default: '' },
  styleImage: { type: String, default: '' },
  stylePickerOpen: Boolean,
  aspectRatio: { type: String, default: '9:16' },
  durationOptions: { type: Array, default: () => [30, 60, 90] },
  attachments: { type: Array, default: () => [] },
  resources: { type: Array, default: () => [] },
  scriptAttachment: { type: Object, default: null },
  allowScriptImport: { type: Boolean, default: false },
  allowModeActions: { type: Boolean, default: false },
  maxAttachments: { type: Number, default: 4 },
})
const emit = defineEmits([
  'update:modelValue',
  'update:modelName',
  'pick-style',
  'update:aspectRatio',
  'update:targetDuration',
  'update:segmentDuration',
  'files:add',
  'file:remove',
  'script:add',
  'script:remove',
  'resource:add',
  'resource:remove',
  'mode:select',
  'submit',
])
const input = ref(null)
const fileInput = ref(null)
const videoInput = ref(null)
const scriptInput = ref(null)
const resourceMenuWrap = ref(null)
const dragging = ref(false)
const customDuration = ref(false)
const showResourceMenu = ref(false)
const stages = [
  { label: '分析创意', threshold: 0 },
  { label: '剧本与分镜', threshold: 18 },
  { label: '角色设定', threshold: 41 },
  { label: '场景设定', threshold: 66 },
  { label: '整理项目', threshold: 98 },
]
const stageIndex = computed(() => {
  let active = 0
  stages.forEach((stage, index) => {
    if (props.progressValue >= stage.threshold) active = index
  })
  return active
})
const segmentCount = computed(() => {
  const target = Math.max(4, Number(props.targetDuration) || 4)
  const preferred = Math.max(4, Math.min(15, Number(props.segmentDuration) || 8))
  return Math.max(Math.ceil(target / 15), Math.min(Math.floor(target / 4), Math.round(target / preferred)))
})
const modelOptions = computed(() => props.models.map((model) => ({
  value: model.model_name,
  label: model.display_name || model.model_name,
})))
const durationSelectOptions = computed(() => props.durationOptions.map((duration) => ({
  value: Number(duration),
  label: `${duration} 秒`,
})).concat([{ value: '__custom__', label: '自定义' }]))
const segmentDurationOptions = Array.from({ length: 12 }, (_, index) => index + 4).map((duration) => ({
  value: duration,
  label: `建议 ${duration} 秒`,
}))
const isCustomDuration = computed(() => customDuration.value || !props.durationOptions.includes(Number(props.targetDuration)))
watch(() => props.targetDuration, (duration) => {
  if (!props.durationOptions.includes(Number(duration))) customDuration.value = true
})

function onDurationChange(value) {
  if (value === '__custom__') {
    customDuration.value = true
    return
  }
  customDuration.value = false
  emit('update:targetDuration', Number(value))
}

function onCustomDurationInput(event) {
  const value = Number(event.target.value)
  if (Number.isFinite(value)) emit('update:targetDuration', value)
}

function onSegmentDurationChange(value) {
  const duration = Number(value)
  if (!Number.isInteger(duration) || duration < 4 || duration > 15) return
  emit('update:segmentDuration', duration)
}

function selectFiles(files) {
  const incoming = Array.from(files || [])
  if (incoming.length) emit('files:add', incoming)
}

function onFileChange(event) {
  selectFiles(event.target.files)
  event.target.value = ''
}

function onDrop(event) {
  dragging.value = false
  selectFiles(event.dataTransfer?.files)
}

const canSubmit = computed(() => !props.busy && (props.modelValue.trim().length >= 2 || Number(props.scriptAttachment?.chars || 0) >= 2))

function submitIfReady() {
  if (canSubmit.value) emit('submit')
}

function onScriptFileChange(event) {
  const incoming = Array.from(event.target.files || [])
  if (incoming.length) emit('script:add', incoming)
  event.target.value = ''
}

function selectResource(type) {
  showResourceMenu.value = false
  if (type === 'image') {
    fileInput.value?.click()
    return
  }
  if (type === 'video') {
    videoInput.value?.click()
    return
  }
  if (type === 'script') {
    scriptInput.value?.click()
    return
  }
  if (type === 'comic' || type === 'quick') {
    emit('mode:select', type)
    return
  }
  emit('resource:add', type)
}

function onDocumentPointerDown(event) {
  if (!showResourceMenu.value) return
  if (!resourceMenuWrap.value?.contains(event.target)) showResourceMenu.value = false
}

function onDocumentKeyDown(event) {
  if (event.key === 'Escape' && showResourceMenu.value) showResourceMenu.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeyDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeyDown)
})

function focus() {
  input.value?.focus()
}

function scrollIntoView(options) {
  input.value?.scrollIntoView(options)
}

defineExpose({ focus, scrollIntoView })
</script>

<template>
  <form
    class="creative-start-composer"
    :class="{ compact, 'with-controls': showControls, 'is-script-import': scriptImport, dragging }"
    @dragenter.prevent="dragging = true"
    @dragover.prevent="dragging = true"
    @dragleave.self.prevent="dragging = false"
    @drop.prevent="onDrop"
    @submit.prevent="emit('submit')"
  >
    <slot name="input-before"></slot>
    <div class="creative-start-body" :class="{ 'has-generation-preview': $slots['generation-preview'] }">
      <div class="creative-start-input">
        <textarea
          ref="input"
          :value="modelValue"
          :disabled="busy"
          maxlength="20000"
          :placeholder="placeholder"
          @input="emit('update:modelValue', $event.target.value)"
          @keydown.meta.enter.prevent="submitIfReady"
          @keydown.ctrl.enter.prevent="submitIfReady"
        ></textarea>
        <span class="creative-start-count">{{ modelValue.length }} / 20000</span>
      </div>
      <slot name="generation-preview"></slot>
    </div>
    <div v-if="showControls && (attachments.length || scriptAttachment)" class="creative-attachments" aria-label="已添加参考素材">
      <article v-if="scriptAttachment" class="creative-script-attachment">
        <span aria-hidden="true">剧</span>
        <div><strong>{{ scriptAttachment.name }}</strong><small>剧本 · {{ scriptAttachment.chars }} 字</small></div>
        <button type="button" :aria-label="`移除 ${scriptAttachment.name}`" @click="emit('script:remove')"><StoryCloseIcon /></button>
      </article>
      <article v-for="(attachment, index) in attachments" :key="attachment.id || `${attachment.name}-${index}`">
        <video v-if="attachment.mediaType === 'video' && attachment.previewUrl" :src="attachment.previewUrl" muted playsinline preload="metadata"></video>
        <img v-else-if="attachment.previewUrl" :src="attachment.previewUrl" :alt="attachment.name" />
        <span v-else aria-hidden="true">图</span>
        <div><strong>{{ attachment.name }}</strong><small>{{ attachment.mediaType === 'video' ? '视频' : '图片' }} · {{ attachment.sizeLabel }}</small></div>
        <button type="button" :aria-label="`移除 ${attachment.name}`" @click="emit('file:remove', index)"><StoryCloseIcon /></button>
      </article>
    </div>
    <div v-if="showControls && resources.length" class="creative-context-resources" aria-label="已添加创作素材">
      <article v-for="resource in resources" :key="resource.key">
        <img v-if="resource.image" :src="resource.image" :alt="resource.label" />
        <span v-else class="creative-context-resources__fallback" aria-hidden="true">{{ resource.typeLabel?.slice(0, 1) || '素' }}</span>
        <div><small>{{ resource.typeLabel }}</small><strong>{{ resource.label }}</strong><em v-if="resource.meta">{{ resource.meta }}</em></div>
        <button type="button" :aria-label="`移除 ${resource.label}`" @click="emit('resource:remove', resource.key)"><StoryCloseIcon /></button>
      </article>
    </div>
    <p v-if="warning" class="creative-start-warning">{{ warning }}</p>
    <div v-if="busy" class="creative-generation-progress" role="status" aria-live="polite">
      <header><small>{{ progressMessage || '正在创作' }}</small><strong>{{ Math.round(progressValue) }}%</strong></header>
      <div role="progressbar" aria-label="创作进度" :aria-valuenow="Math.round(progressValue)"><i :style="{ width: `${progressValue}%` }"></i></div>
      <ol>
        <li v-for="(stage, index) in stages" :key="stage.label" :class="{ active: index === stageIndex, done: index < stageIndex }"><i></i><span>{{ stage.label }}</span></li>
      </ol>
    </div>
    <footer>
      <template v-if="showControls">
        <div class="creative-control-row">
          <input ref="fileInput" class="creative-file-input" type="file" accept="image/jpeg,image/png,image/webp" multiple @change="onFileChange" />
          <input ref="videoInput" class="creative-file-input" type="file" accept="video/mp4" multiple @change="onFileChange" />
          <input ref="scriptInput" class="creative-file-input" type="file" accept=".txt,.md,text/plain,text/markdown" @change="onScriptFileChange" />
          <div ref="resourceMenuWrap" class="creative-resource-menu-wrap">
            <button class="creative-resource-trigger" type="button" :class="{ active: showResourceMenu }" :disabled="busy" title="添加创作素材与模式" aria-label="添加创作素材与模式" :aria-expanded="showResourceMenu" @click="showResourceMenu = !showResourceMenu">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            </button>
            <div v-if="showResourceMenu" class="creative-resource-menu" role="menu">
              <button type="button" role="menuitem" :disabled="attachments.length >= maxAttachments" @click="selectResource('image')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM7 15l3-3 2 2 2-2 3 3M8 9h.01" /></svg><span>添加图片</span></button>
              <button type="button" role="menuitem" :disabled="attachments.length >= maxAttachments" @click="selectResource('video')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h12v12H4zM16 10l4-2v8l-4-2z" /></svg><span>添加视频</span></button>
              <button v-if="allowScriptImport" type="button" role="menuitem" @click="selectResource('script')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h4" /></svg><span>导入剧本</span></button>
              <i class="creative-resource-divider" role="separator"></i>
              <button type="button" role="menuitem" @click="selectResource('project')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h6l2 2h8v10H4z" /></svg><span>沿用项目</span></button>
              <button type="button" role="menuitem" @click="selectResource('character')"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3" /><path d="M6 20c.4-4 2.4-6 6-6s5.6 2 6 6" /></svg><span>添加角色</span></button>
              <button type="button" role="menuitem" @click="selectResource('scene')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18l5-6 3 3 3-4 5 7M4 5h16v14H4z" /></svg><span>添加场景</span></button>
              <template v-if="allowModeActions">
                <i class="creative-resource-divider" role="separator"></i>
                <button type="button" role="menuitem" @click="selectResource('comic')"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1" /><rect x="13" y="4" width="7" height="10" rx="1" /><rect x="4" y="13" width="7" height="7" rx="1" /><rect x="13" y="16" width="7" height="4" rx="1" /></svg><span>漫画转漫剧</span></button>
                <button type="button" role="menuitem" @click="selectResource('quick')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m13 3-8 11h6l-1 7 9-12h-6z" /></svg><span>快速生成</span></button>
              </template>
            </div>
          </div>
          <label class="creative-control-select model-control">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 7 4v10l-7 4-7-4V7l7-4Zm0 0v8m7-4-7 4-7-4m7 4v10" /></svg>
            <StorySelect :model-value="modelName" aria-label="选择编剧模型" :options="modelOptions" @update:model-value="emit('update:modelName', $event)" />
          </label>
          <button v-if="styleName" class="creative-style-card-trigger" :class="{ 'has-image': Boolean(styleImage) }" type="button" :title="`画面风格：${styleName}`" :aria-label="`选择画面风格（当前：${styleName}）`" aria-haspopup="dialog" :aria-expanded="stylePickerOpen" :disabled="busy" @click="emit('pick-style')">
            <img v-if="styleImage" :src="styleImage" alt="" />
            <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19c3.5 0 5-1.5 5-5 0-2 1.2-3.8 3-5.5L18.5 3 21 5.5 15.5 11c-1.7 1.8-3.5 3-5.5 3M5 19c-1.7 0-3-1.3-3-3s1.3-3 3-3 3 1.3 3 3-1.3 3-3 3Z" /></svg>
            <span>{{ styleName }}</span>
          </button>
          <label v-if="showVideoControls" class="creative-control-select duration-control">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M12 7v5l3 2" /></svg>
            <StorySelect :model-value="isCustomDuration ? '__custom__' : targetDuration" aria-label="选择项目时长" :options="durationSelectOptions" @update:model-value="onDurationChange" />
          </label>
          <label v-if="showVideoControls" class="creative-control-select segment-control">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h9M4 17h16M16 10v4m-2-2h4" /></svg>
            <StorySelect :model-value="segmentDuration" aria-label="选择每段分镜时长" :options="segmentDurationOptions" @update:model-value="onSegmentDurationChange" />
          </label>
          <label v-if="showVideoControls && isCustomDuration" class="creative-custom-duration"><input :value="targetDuration" :disabled="busy" type="number" min="4" max="600" step="1" aria-label="自定义项目时长（秒）" @input="onCustomDurationInput" /><span>秒</span></label>
          <div v-if="showVideoControls" class="creative-aspect-control" aria-label="选择画幅">
            <button type="button" :class="{ active: aspectRatio === '9:16' }" title="竖屏 9:16" aria-label="竖屏 9:16" @click="emit('update:aspectRatio', '9:16')">
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7.5" y="3" width="9" height="18" rx="1.5" /></svg><span>竖屏</span>
            </button>
            <button type="button" :class="{ active: aspectRatio === '16:9' }" title="横屏 16:9" aria-label="横屏 16:9" @click="emit('update:aspectRatio', '16:9')">
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7.5" width="18" height="9" rx="1.5" /></svg><span>横屏</span>
            </button>
          </div>
        </div>
        <slot name="footer-tools"></slot>
      </template>
      <div v-else class="creative-start-spec"><strong>{{ targetDuration }} 秒</strong><span>预计 {{ segmentCount }} 个分镜</span><i>{{ durationDetected ? '已识别时长' : '每段自动 4–15 秒' }}</i></div>
      <button class="primary" type="submit" :disabled="!canSubmit">
        <slot name="submit-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 1.35 4.15L17.5 8.5l-4.15 1.35L12 14l-1.35-4.15L6.5 8.5l4.15-1.35L12 3Zm6 10 .8 2.2L21 16l-2.2.8L18 19l-.8-2.2L15 16l2.2-.8L18 13Z" /></svg></slot>
        <span>{{ busy ? `创作中 ${Math.round(progressValue)}%` : submitLabel }}</span>
      </button>
    </footer>
  </form>

</template>
