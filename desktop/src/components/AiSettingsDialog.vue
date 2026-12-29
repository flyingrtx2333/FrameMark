<script setup>
import { computed, onMounted, ref } from 'vue'
import { voiceApi } from '@/api/voice.js'
import AiKeyField from '@/components/AiKeyField.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import StorySelect from '@/components/StorySelect.vue'
import H3MachineStatus from '@/components/H3MachineStatus.vue'
import { storyApi } from '@/api/story.js'
import { useAiSettingsSave } from '@/composables/useAiSettingsSave.js'
import { videoProviderLogo } from '@/utils/labels.js'

const props = defineProps({ embedded: Boolean })
const emit = defineEmits(['close'])

const config = ref(null)
const form = ref(null)
const loading = ref(true)
const action = ref('')
const error = ref('')
const confirmTest = ref(false)
const providerModels = ref(null)
const textDrafts = ref({})
const imageDrafts = ref({})
const { notice, machineStatusRevision, onInput, schedule, flush } = useAiSettingsSave({
  config, form, error, textDrafts, imageDrafts,
})
const customModels = ref({})
const textFeedback = ref(null)
const videoFeedback = ref(null)
const voiceFeedback = ref(null)
const customVoiceHost = ref(false)
const videoBackends = [
  { value:'h3-split', label:'本地 ComfyUI · 双机' },
  { value:'h3-single', label:'本地 ComfyUI · 单机' },
  { value:'compshare', label:'优云智算 · MiniMax H3' },
  { value:'autodl', label:'AutoDL · MiniMax H3' },
  { value:'vgenv', label:'vgenv.com · MiniMax H3 Base' },
  { value:'ark', label:'方舟 API' },
].map(option => ({ ...option, logo: videoProviderLogo(option.value) }))
const manualModel = '__custom_model__'
const textModelFields = [
  { key:'textModel', group:'text', label:'文本模型', placeholder:'选择文本模型' },
  { key:'comicVisionModel', group:'vision', label:'漫画解析模型', placeholder:'默认文本模型' },
  { key:'filmReviewModel', group:'vision', label:'剪辑视听模型', placeholder:'默认文本模型' },
]
const imageModelFields = [
  { key:'imageModel', group:'image', label:'图像模型', placeholder:'选择图像模型' },
  { key:'comicEditModel', group:'image', label:'漫画修图模型', placeholder:'默认图像模型' },
]
const manualBaseUrl = '__custom_base_url__'
const textProviders = [
  { value:'https://api.openai.com/v1', label:'OpenAI', logo:'/provider-logos/openai.svg', menuLabel:'OpenAI · https://api.openai.com/v1' },
  { value:'https://api.deepseek.com', label:'DeepSeek', logo:'/provider-logos/deepseek.svg', menuLabel:'DeepSeek · https://api.deepseek.com' },
  { value:'https://dashscope.aliyuncs.com/compatible-mode/v1', label:'通义千问', logo:'/provider-logos/qwen.svg', menuLabel:'通义千问 · https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { value:'https://open.bigmodel.cn/api/paas/v4', label:'智谱 GLM', logo:'/provider-logos/zhipu.svg', menuLabel:'智谱 GLM · https://open.bigmodel.cn/api/paas/v4' },
  { value:'https://api.moonshot.cn/v1', label:'月之暗面 Kimi', logo:'/provider-logos/kimi.svg', menuLabel:'月之暗面 Kimi · https://api.moonshot.cn/v1' },
  { value:'https://api.siliconflow.cn/v1', label:'硅基流动', logo:'/provider-logos/siliconcloud.svg', menuLabel:'硅基流动 · https://api.siliconflow.cn/v1' },
  { value:'https://ark.cn-beijing.volces.com/api/v3', label:'火山方舟', logo:'/provider-logos/ark.png', menuLabel:'火山方舟 · https://ark.cn-beijing.volces.com/api/v3' },
  { value:'https://openrouter.ai/api/v1', label:'OpenRouter', logo:'/provider-logos/openrouter.svg', menuLabel:'OpenRouter · https://openrouter.ai/api/v1' },
  { value:'https://generativelanguage.googleapis.com/v1beta/openai', label:'Gemini', logo:'/provider-logos/gemini.svg', menuLabel:'Gemini · https://generativelanguage.googleapis.com/v1beta/openai' },
]
const textVendorOptions = [...textProviders, { value: manualBaseUrl, label:'自定义', icon:'link', menuLabel:'自定义接口地址…' }]
const menuTarget = computed(() => props.embedded ? 'body' : '.wb-overlay--ai-settings')
const shellProps = computed(() => props.embedded
  ? { class: 'desktop-ai-embed', 'aria-label': 'AI 接口' }
  : { title: 'AI 接口', kind: 'ai-settings', width: '1040px', busy: Boolean(action) })
const customBaseUrl = ref(false)
const baseUrlVendor = computed(() => {
  const url = config.value?.baseUrl?.trim() || ''
  if (customBaseUrl.value || (url && !textProviders.some(item => item.value === url))) return manualBaseUrl
  return url
})
const rifeDeviceOptions = [
  { value:'local', label:'本机' },
  { value:'remote', label:'远程机器 · Windows SSH' },
]
const imageBackendOptions = [
  { value:'openai', label:'OpenAI / 兼容接口' },
  { value:'comfyui', label:'远程 ComfyUI (SSH)' },
]
const reasoningOptions = [
  { value:'', label:'模型默认' },
  { value:'low', label:'低' },
  { value:'medium', label:'中' },
  { value:'high', label:'高' },
  { value:'xhigh', label:'很高' },
  { value:'max', label:'最高' },
]
const voiceHostOptions = computed(() => {
  const hosts = [...(config.value?.voiceHosts || [])]
  const current = config.value?.voiceHost
  if (current && !hosts.includes(current)) hosts.unshift(current)
  return [...hosts.map(host => ({ value: host, label: host })), { value:'', label:'手动输入…' }]
})
function modelSelectOptions(field) {
  const current = config.value?.[field.key]
  const list = modelOptions.value[field.group] || []
  return [
    { value:'', label: field.placeholder },
    ...(current && !list.includes(current) ? [{ value: current, label: current }] : []),
    ...list.map(id => ({ value: id, label: id })),
    { value: manualModel, label:'手动输入…' },
  ]
}
const originOf = url => URL.canParse(url) ? new URL(url).origin : ''
const textOrigin = computed(() => originOf(config.value?.baseUrl))
const imageOrigin = computed(() => originOf(config.value?.imageBaseUrl || config.value?.baseUrl))
const textMask = computed(() => config.value?.textKeyMasks?.[textOrigin.value] || '')
const imageMask = computed(() => config.value?.imageKeyMasks?.[imageOrigin.value] || '')
const localVideo = computed(() => ['h3-single','h3-split'].includes(config.value?.videoBackend))
const imageModel = /^(gpt-image-|chatgpt-image-)/i
const chatModel = /^(gpt-[456]|chatgpt-|o[134]|ft:)/i
const nonChatModel = /audio|realtime|transcribe|search|codex|tts|embedding|moderation/i
const openAiTextModels = ['gpt-5.4-mini','gpt-5.4','gpt-5-mini']
const openAiImageModels = ['gpt-image-2.6-flare','gpt-image-2.6-sunburst']

const modelOptions = computed(() => {
  const fetched = providerModels.value
  if (textOrigin.value === 'https://api.openai.com') {
    const text = fetched?.filter(id => chatModel.test(id) && !imageModel.test(id) && !nonChatModel.test(id)) ?? openAiTextModels
    return { text, vision:text, image:fetched?.filter(id => imageModel.test(id)) ?? openAiImageModels }
  }
  if (textOrigin.value === 'https://api.deepseek.com') {
    return { text:fetched ?? ['deepseek-flash','deepseek-v4-pro'], vision:['deepseek-flash'], image:[] }
  }
  return { text:fetched ?? [], vision:fetched ?? [], image:fetched ?? [] }
})
let modelRequest = 0

async function load() {
  const saved = await storyApi.aiSettings()
  customVoiceHost.value = Boolean(saved.voiceHost && !saved.voiceHosts?.includes(saved.voiceHost))
  customBaseUrl.value = Boolean(saved.baseUrl && !textProviders.some(item => item.value === saved.baseUrl))
  config.value = { textReasoningEffort: '', imageBackend: 'openai', imageBaseUrl: '', imageHost: '', imagePort: 8194, comfyImageModel: 'juggernautXL_juggXIByRundiffusion.safetensors', minimaxBaseUrl: 'https://api.minimaxi.com', useMinimaxIr: false, ...saved, videoApiKey: '', compshareApiKey: '', autodlApiKey: '', vgenvApiKey: '', minimaxApiKey: '', voiceApiKey: '' }
}

async function loadInitialSettings() {
  loading.value = true
  error.value = ''
  try {
    await load()
    if (textMask.value) refreshModels().catch(() => {})
  } catch (reason) {
    error.value = reason.message
  } finally {
    loading.value = false
  }
}

async function run(type, request) {
  if (action.value) return
  form.value?.focus({ preventScroll: true })
  action.value = type
  try {
    await request()
  } catch (reason) {
    if (type === 'voice-test') voiceFeedback.value = { message:reason.message, error:true }
    else if (type === 'vgenv-test') videoFeedback.value = { message:reason.message, error:true }
    else textFeedback.value = { message:reason.message, error:true }
  } finally {
    action.value = ''
  }
}

function textConnection() {
  const {baseUrl, textModel, textReasoningEffort} = config.value
  return {baseUrl, apiKey: textDrafts.value[textOrigin.value] || '', textModel, textReasoningEffort}
}

function resetModelList() {
  modelRequest++
  providerModels.value = null
  textFeedback.value = null
}

function applyTextVendor(value) {
  if (value === manualBaseUrl) {
    customBaseUrl.value = true
    return
  }
  customBaseUrl.value = false
  if (config.value.baseUrl === value) return
  config.value.baseUrl = value
  config.value.textReasoningEffort = ''
  customModels.value = {}
  resetModelList()
}

function onTextBaseUrlInput() {
  config.value.textReasoningEffort = ''
  resetModelList()
}

function applyVoiceHost(value) {
  config.value.voiceHost = value
  customVoiceHost.value = !value
  voiceFeedback.value = null
}

function selectModel(key, model) {
  customModels.value[key] = model === manualModel
  if (model !== manualModel) {
    if (key === 'textModel' && config.value[key] !== model) config.value.textReasoningEffort = ''
    config.value[key] = model
  }
  textFeedback.value = null
}

async function refreshModels() {
  const request = ++modelRequest
  const {models} = await storyApi.listAiModels(textConnection())
  if (request === modelRequest && models.length) providerModels.value = models
  return models.length
}

function loadModels() {
  return run('models', async () => {
    textFeedback.value = null
    if (!(await refreshModels())) textFeedback.value = { message:'接口没有返回可选模型', error:true }
  })
}

async function finish() {
  if (action.value) return
  const saving = flush(true)
  action.value = 'save'
  try {
    if (await saving) {
      if (props.embedded) {
        if (!notice.value) notice.value = '已保存'
      } else {
        emit('close')
      }
    }
  } finally {
    action.value = ''
  }
}

function test() {
  confirmTest.value = false
  return run('test', async () => {
    textFeedback.value = null
    await storyApi.testTextConnection(textConnection())
    textFeedback.value = { message:'文本接口连接成功', error:false }
  })
}

function testVoice() {
  return run('voice-test', async () => {
    voiceFeedback.value = null
    const {voiceModel} = await voiceApi.probe({voiceApiKey:config.value.voiceApiKey})
    voiceFeedback.value = {message:voiceModel + ' · 小Y 可用'}
  })
}

function testVgenv() {
  return run('vgenv-test', async () => {
    videoFeedback.value = null
    await storyApi.testVgenvConnection(config.value.vgenvApiKey)
    videoFeedback.value = { message:'vgenv 接口连接成功', error:false }
  })
}

onMounted(loadInitialSettings)
</script>

<template>
  <component :is="embedded ? 'section' : WorkbenchOverlay" v-bind="shellProps" @close="finish">
    <StoryLoading v-if="loading" compact message="正在读取接口设置" />
    <form v-else-if="config" ref="form" class="desktop-provider-form desktop-ai-form" tabindex="-1" novalidate
      @input="onInput" @change="schedule" @submit.prevent="finish">
      <fieldset class="desktop-ai-columns" :disabled="Boolean(action)">
        <section aria-labelledby="settings-video-heading">
          <h2 id="settings-video-heading">视频生成</h2>
          <div class="desktop-video-backend">
            <span>默认运行模式</span>
            <StorySelect v-model="config.videoBackend" :options="videoBackends" :disabled="Boolean(action)"
              aria-label="默认运行模式" :menu-target="menuTarget" @change="videoFeedback = null" />
          </div>
          <template v-if="config.videoBackend==='ark'">
            <label>视频接口地址<input v-model="config.videoBaseUrl" type="url" placeholder="https://ark.cn-beijing.volces.com/api/v3" /></label>
            <AiKeyField v-model="config.videoApiKey" kind="video" label="视频 API Key" :saved="config.hasVideoApiKey" :masked="config.maskedKeys?.video" />
            <label>视频模型<input v-model="config.videoModel" placeholder="模型名称或 Endpoint ID" /></label>
          </template>
          <AiKeyField v-else-if="config.videoBackend==='compshare'" v-model="config.compshareApiKey" kind="compshare" label="优云智算 H3 API Key" :saved="config.hasCompshareApiKey" :masked="config.maskedKeys?.compshare" />
          <AiKeyField v-else-if="config.videoBackend==='autodl'" v-model="config.autodlApiKey" kind="autodl" label="AutoDL API Token" :saved="config.hasAutodlApiKey" :masked="config.maskedKeys?.autodl" />
          <template v-else-if="config.videoBackend==='vgenv'">
            <AiKeyField v-model="config.vgenvApiKey" kind="vgenv" label="vgenv 项目 API Key" :saved="config.hasVgenvApiKey" :masked="config.maskedKeys?.vgenv" @update:model-value="videoFeedback = null" />
            <div class="desktop-select-field">
              <span>默认视频档位</span>
              <StorySelect v-model="config.vgenvTier" :options="config.vgenvTiers || []" :disabled="Boolean(action)" aria-label="默认视频档位" :menu-target="menuTarget" />
            </div>
            <div class="desktop-settings-actions">
              <button type="button" :disabled="!config.hasVgenvApiKey && !config.vgenvApiKey.trim()" @click="testVgenv">
                {{ action === 'vgenv-test' ? '正在测试…' : '测试连接' }}
              </button>
            </div>
            <p v-if="videoFeedback" class="desktop-ai-text-feedback" :class="{ 'wb-error':videoFeedback.error }"
              :role="videoFeedback.error ? 'alert' : 'status'">{{ videoFeedback.message }}</p>
          </template>
          <template v-else-if="localVideo">
            <div v-if="config.videoBackend==='h3-split'" class="desktop-settings-columns desktop-machine-fields">
              <label>编码机 SSH 主机<input v-model.trim="config.h3EncodeHost" required /></label>
              <label>编码机端口<input v-model="config.h3EncodePort" type="number" min="1" max="65535" required /></label>
            </div>
            <div class="desktop-settings-columns desktop-machine-fields">
              <label>{{ config.videoBackend==='h3-single'?'SSH 主机':'生成机 SSH 主机' }}<input v-model.trim="config.h3RenderHost" required /></label>
              <label>生成机端口<input v-model="config.h3RenderPort" type="number" min="1" max="65535" required /></label>
            </div>
            <label>ComfyUI 启动脚本<input v-model.trim="config.h3RestartScript" :required="config.videoBackend==='h3-single'" /></label>
          </template>
          <h2 class="desktop-upscale-heading">视频超分</h2>
          <label>单机 SSH 主机<input v-model.trim="config.upscaleHost" placeholder="SSH 主机名" /></label>
          <div class="desktop-select-field">
            <span>超分模型</span>
            <StorySelect v-model="config.upscaleModel" :options="config.upscaleModels || []" :disabled="Boolean(action)" aria-label="超分模型" :menu-target="menuTarget" />
          </div>
          <h2 class="desktop-upscale-heading">视频补帧</h2>
          <div class="desktop-select-field">
            <span>补帧设备</span>
            <StorySelect v-model="config.rifeDevice" :options="rifeDeviceOptions" :disabled="Boolean(action)" aria-label="补帧设备" :menu-target="menuTarget" />
          </div>
          <label v-if="config.rifeDevice === 'remote'">补帧 SSH 主机
            <input v-model.trim="config.rifeHost" required placeholder="SSH 主机名" />
          </label>
        </section>
        <section aria-labelledby="settings-text-image-heading">
          <h2 id="settings-text-image-heading">文本与视觉</h2>
          <div class="desktop-select-field">
            <span>接口地址</span>
            <StorySelect :model-value="baseUrlVendor" :options="textVendorOptions" :disabled="Boolean(action)"
              aria-label="接口地址服务商" placeholder="选择服务商" menu-auto-width :menu-target="menuTarget" @change="applyTextVendor" />
          </div>
          <label v-if="baseUrlVendor === manualBaseUrl">自定义接口地址<input v-model.trim="config.baseUrl" type="url" placeholder="https://你的接口地址/v1" @input="onTextBaseUrlInput" /></label>
          <AiKeyField :key="'text-' + textOrigin" v-model="textDrafts[textOrigin]" kind="text" :base-url="textOrigin"
            :saved="Boolean(textMask)" :masked="textMask" @update:model-value="resetModelList" />
          <div class="desktop-settings-columns desktop-ai-models">
            <div v-for="field in textModelFields" :key="field.key">
              <label>{{ field.label }}
                <StorySelect :model-value="customModels[field.key] ? manualModel : config[field.key] || ''" :options="modelSelectOptions(field)"
                  :disabled="Boolean(action)" :aria-label="field.label" menu-auto-width :menu-target="menuTarget"
                  @change="selectModel(field.key, $event)" />
              </label>
              <input v-if="customModels[field.key]" v-model.trim="config[field.key]"
                :aria-label="field.label + '名称'" placeholder="模型名称"
                @input="field.key === 'textModel' && (config.textReasoningEffort = ''); textFeedback = null" />
            </div>
          </div>
          <div class="desktop-select-field">
            <span>思考程度</span>
            <StorySelect v-model="config.textReasoningEffort" :options="reasoningOptions" :disabled="!config.textModel?.trim() || Boolean(action)"
              aria-label="思考程度" :menu-target="menuTarget" @change="textFeedback = null" />
          </div>
          <div class="desktop-settings-actions desktop-ai-text-actions">
            <button type="button" :disabled="!config.baseUrl?.trim()" @click="loadModels">{{ action === 'models' ? '正在获取…' : '获取模型' }}</button>
            <button type="button" :disabled="!config.baseUrl?.trim() || !config.textModel?.trim()" @click="confirmTest=true">{{ action === 'test' ? '正在测试…' : '测试文本连接' }}</button>
          </div>
          <p v-if="action === 'test'" class="desktop-ai-text-feedback is-pending" role="status">正在测试文本连接，请稍候…</p>
          <p v-else-if="textFeedback" class="desktop-ai-text-feedback" :class="{ 'wb-error':textFeedback.error }"
            :role="textFeedback.error ? 'alert' : 'status'">{{ textFeedback.message }}</p>
          <h2 class="desktop-upscale-heading">音声生成 · Flyingrtx</h2>
          <div class="desktop-ai-key">
            <label for="speech-key">语音 API Key</label>
            <input id="speech-key" v-model.trim="config.voiceApiKey" type="password" autocomplete="new-password"
              :placeholder="config.maskedKeys?.voice || 'api.flyingrtx.com'" @input="voiceFeedback=null" />
          </div>
          <div class="desktop-select-field">
            <span>训练 SSH 主机</span>
            <StorySelect :model-value="customVoiceHost ? '' : config.voiceHost" :options="voiceHostOptions" :disabled="Boolean(action)"
              aria-label="训练 SSH 主机" :menu-target="menuTarget" @change="applyVoiceHost" />
          </div>
          <input v-if="customVoiceHost || !config.voiceHost" v-model.trim="config.voiceHost" aria-label="训练 SSH 主机名"
            placeholder="SSH 主机名" @input="customVoiceHost=true; voiceFeedback=null" />
          <div class="desktop-settings-columns">
            <div class="desktop-select-field">
              <span>音声模型</span>
              <StorySelect v-model="config.voiceModel" :options="config.voiceModels || []" :disabled="Boolean(action)"
                aria-label="音声模型" :menu-target="menuTarget" @change="voiceFeedback = null" />
            </div>
            <div class="desktop-select-field">
              <span>默认声线</span>
              <StorySelect model-value="小Y" :options="['小Y']" disabled aria-label="默认声线" :menu-target="menuTarget" />
            </div>
          </div>
          <div class="desktop-settings-actions desktop-ai-text-actions">
            <button type="button" @click="testVoice">{{ action==='voice-test' ? '正在检测…' : '测试音声连接' }}</button>
          </div>
          <p v-if="voiceFeedback" class="desktop-ai-text-feedback" :class="{ 'wb-error':voiceFeedback.error }"
            :role="voiceFeedback.error ? 'alert' : 'status'">{{ voiceFeedback.message }}</p>
        </section>
        <section aria-labelledby="settings-image-heading">
          <h2 id="settings-image-heading">绘图与图片编辑</h2>
          <div class="desktop-select-field">
            <span>绘图引擎</span>
            <StorySelect v-model="config.imageBackend" :options="imageBackendOptions" :disabled="Boolean(action)"
              aria-label="绘图引擎" :menu-target="menuTarget" />
          </div>
          <template v-if="config.imageBackend === 'comfyui'">
            <div class="desktop-settings-columns desktop-machine-fields">
              <label>SSH 主机<input v-model.trim="config.imageHost" placeholder="SSH 主机名" required /></label>
              <label>ComfyUI 端口<input v-model.number="config.imagePort" type="number" min="1" max="65535" required /></label>
            </div>
            <label>绘图模型 (Checkpoint)<input v-model.trim="config.comfyImageModel" placeholder="juggernautXL_juggXIByRundiffusion.safetensors" /></label>
            <p class="desktop-ai-hint">自动通过 SSH 隧道连接远程 ComfyUI，支持文生图、参考图重绘与遮罩修图。</p>
          </template>
          <template v-else>
            <label>图像接口地址<input v-model.trim="config.imageBaseUrl" type="url" placeholder="留空则沿用文本接口地址" /></label>
            <AiKeyField :key="'image-' + imageOrigin" v-model="imageDrafts[imageOrigin]" kind="image" :base-url="imageOrigin"
              label="图像 API Key（可选）" :saved="Boolean(imageMask)" :masked="imageMask" />
            <div class="desktop-settings-columns desktop-ai-models">
              <div v-for="field in imageModelFields" :key="field.key">
                <label>{{ field.label }}
                  <StorySelect :model-value="customModels[field.key] ? manualModel : config[field.key] || ''" :options="modelSelectOptions(field)"
                    :disabled="Boolean(action)" :aria-label="field.label" menu-auto-width :menu-target="menuTarget"
                    @change="selectModel(field.key, $event)" />
                </label>
                <input v-if="customModels[field.key]" v-model.trim="config[field.key]"
                  :aria-label="field.label + '名称'" placeholder="模型名称" />
              </div>
            </div>
          </template>
          <div class="desktop-upscale-heading">
            <div class="desktop-minimax-section" :class="{ 'is-disabled': !config.useMinimaxIr }">
              <header class="desktop-minimax-header">
                <h2 id="settings-minimax-heading">MiniMax</h2>
                <label class="desktop-minimax-toggle">
                  <input v-model="config.useMinimaxIr" type="checkbox" />
                  <span>{{ config.useMinimaxIr ? '已采用' : '未采用' }}</span>
                </label>
              </header>
              <fieldset class="desktop-minimax-fields" :disabled="!config.useMinimaxIr">
                <label>接口地址<input v-model.trim="config.minimaxBaseUrl" type="url" placeholder="https://api.minimaxi.com" /></label>
                <AiKeyField v-model="config.minimaxApiKey" kind="minimax" label="MiniMax API Key" :saved="config.hasMinimaxApiKey" :masked="config.maskedKeys?.minimax" />
                <p class="desktop-ai-hint">采用后，本地 MiniMax H3 的「优化提示词」将直接调用官方 H3-Context-IR 接口（v2/h3_context_ir）；未采用时使用上方文本模型按原流程优化。</p>
              </fieldset>
            </div>
          </div>
        </section>
      </fieldset>
      <p v-if="error" class="wb-error" role="alert">{{ error }}</p>
      <footer class="desktop-ai-footer">
        <H3MachineStatus v-if="localVideo" :key="machineStatusRevision" />
        <div class="desktop-settings-actions">
          <span v-if="notice" class="studio-local-notice" role="status">{{ notice }}</span>
          <button v-if="error && !embedded" type="button" :disabled="Boolean(action)" @click="emit('close')">放弃更改</button>
          <button class="primary" :disabled="Boolean(action)" type="submit">{{ embedded ? (action === 'save' ? '正在保存…' : '保存') : (error ? '重试' : '完成') }}</button>
        </div>
      </footer>
    </form>
    <div v-else>
      <p class="wb-error" role="alert">{{ error }}</p>
      <div class="desktop-settings-actions"><button type="button" @click="loadInitialSettings">重试</button></div>
    </div>
  </component>
  <WorkbenchOverlay v-if="confirmTest" title="测试文本接口" kind="ai-settings-confirm" @close="confirmTest=false">
    <p>将用当前文本设置发送一条测试请求，可能产生服务商费用。</p>
    <template #footer>
      <button type="button" @click="confirmTest=false">取消</button>
      <button class="primary" type="button" @click="test">确认</button>
    </template>
  </WorkbenchOverlay>
</template>
