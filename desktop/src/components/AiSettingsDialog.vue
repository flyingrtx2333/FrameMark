<script setup>
import { computed, onMounted, ref } from 'vue'
import { voiceApi } from '@/api/voice.js'
import AiKeyField from '@/components/AiKeyField.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import StorySelect from '@/components/StorySelect.vue'
import H3MachineStatus from '@/components/H3MachineStatus.vue'
import { storyApi } from '@/api/story.js'
import { aiSettingsRevision } from '@/composables/aiSettings.js'
import { videoProviderLogo } from '@/utils/labels.js'

defineEmits(['close'])

const config = ref(null)
const form = ref(null)
const loading = ref(true)
const action = ref('')
const error = ref('')
const notice = ref('')
const confirmTest = ref(false)
const machineStatusRevision = ref(0)
const providerModels = ref(null)
const savedTextOrigin = ref('')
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
]
const imageModelFields = [
  { key:'imageModel', group:'image', label:'图像模型', placeholder:'选择图像模型' },
  { key:'comicEditModel', group:'image', label:'漫画修图模型', placeholder:'默认图像模型' },
]
const originOf = url => URL.canParse(url) ? new URL(url).origin : ''
const textOrigin = computed(() => originOf(config.value?.baseUrl))
const hasSavedTextKey = computed(() => config.value?.hasApiKey && textOrigin.value === savedTextOrigin.value)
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
  savedTextOrigin.value = originOf(saved.baseUrl)
  config.value = { textReasoningEffort: '', imageBackend: 'openai', imageBaseUrl: '', imageHost: '', imagePort: 8194, comfyImageModel: 'juggernautXL_juggXIByRundiffusion.safetensors', minimaxBaseUrl: 'https://api.minimaxi.com', useMinimaxIr: false, ...saved, apiKey: '', imageApiKey: '', videoApiKey: '', compshareApiKey: '', autodlApiKey: '', vgenvApiKey: '', minimaxApiKey: '' }
}

async function loadInitialSettings() {
  loading.value = true
  error.value = ''
  try {
    await load()
    if (hasSavedTextKey.value) refreshModels().catch(() => {})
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
  error.value = ''
  notice.value = ''
  try {
    await request()
  } catch (reason) {
    if (type === 'save') error.value = reason.message
    else if (type === 'voice-test') voiceFeedback.value = { message:reason.message, error:true }
    else if (type === 'vgenv-test') videoFeedback.value = { message:reason.message, error:true }
    else textFeedback.value = { message:reason.message, error:true }
  } finally {
    action.value = ''
  }
}

function textConnection() {
  const {baseUrl, apiKey, textModel, textReasoningEffort} = config.value
  return {baseUrl, apiKey, textModel, textReasoningEffort}
}

function resetModelList() {
  modelRequest++
  providerModels.value = null
  textFeedback.value = null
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

function save() {
  return run('save', async () => {
    await storyApi.saveAiSettings(config.value)
    config.value.apiKey = ''
    config.value.imageApiKey = ''
    config.value.videoApiKey = ''
    config.value.compshareApiKey = ''
    config.value.autodlApiKey = ''
    config.value.vgenvApiKey = ''
    config.value.minimaxApiKey = ''
    aiSettingsRevision.value++
    machineStatusRevision.value++
    await load()
    notice.value = '接口设置已保存'
  })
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
    const {voiceHost, voiceModel} = config.value
    const {gpu} = await voiceApi.probe({voiceHost, voiceModel})
    voiceFeedback.value = {message:gpu + ' · 小Y 可用'}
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
  <WorkbenchOverlay title="AI 接口" kind="ai-settings" width="1040px" :busy="Boolean(action)" @close="$emit('close')">
    <StoryLoading v-if="loading" compact message="正在读取接口设置" />
    <form v-else-if="config" ref="form" class="desktop-provider-form desktop-ai-form" tabindex="-1" @submit.prevent="save">
      <fieldset class="desktop-ai-columns" :disabled="Boolean(action)">
        <section aria-labelledby="settings-video-heading">
          <h2 id="settings-video-heading">视频生成</h2>
          <div class="desktop-video-backend">
            <span>默认运行模式</span>
            <StorySelect v-model="config.videoBackend" :options="videoBackends" :disabled="Boolean(action)"
              aria-label="默认运行模式" menu-target=".wb-overlay--ai-settings" @change="videoFeedback = null" />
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
            <label>默认视频档位
              <select v-model="config.vgenvTier">
                <option v-for="tier in config.vgenvTiers" :key="tier.value" :value="tier.value">{{ tier.label }}</option>
              </select>
            </label>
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
          <label>超分模型
            <select v-model="config.upscaleModel" :disabled="Boolean(action)">
              <option v-for="model in config.upscaleModels" :key="model" :value="model">{{ model }}</option>
            </select>
          </label>
          <h2 class="desktop-upscale-heading">视频补帧</h2>
          <label>补帧设备
            <select v-model="config.rifeDevice" :disabled="Boolean(action)">
              <option value="local">本机</option>
              <option value="remote">远程机器 · Windows SSH</option>
            </select>
          </label>
          <label v-if="config.rifeDevice === 'remote'">补帧 SSH 主机
            <input v-model.trim="config.rifeHost" required placeholder="SSH 主机名" />
          </label>
        </section>
        <section aria-labelledby="settings-text-image-heading">
          <h2 id="settings-text-image-heading">文本与视觉</h2>
          <label>接口地址<input v-model="config.baseUrl" type="url" placeholder="https://你的接口地址/v1" @input="config.textReasoningEffort = ''; resetModelList()" /></label>
          <AiKeyField v-model="config.apiKey" kind="text" :saved="hasSavedTextKey" :masked="hasSavedTextKey ? config.maskedKeys?.text : ''" @update:model-value="resetModelList" />
          <div class="desktop-settings-columns desktop-ai-models">
            <div v-for="field in textModelFields" :key="field.key">
              <label>{{ field.label }}
                <select :value="customModels[field.key] ? manualModel : config[field.key] || ''"
                  @change="selectModel(field.key, $event.target.value)">
                  <option value="">{{ field.placeholder }}</option>
                  <option v-if="config[field.key] && !modelOptions[field.group].includes(config[field.key])" :value="config[field.key]">{{ config[field.key] }}</option>
                  <option v-for="id in modelOptions[field.group]" :key="id" :value="id">{{ id }}</option>
                  <option :value="manualModel">手动输入…</option>
                </select>
              </label>
              <input v-if="customModels[field.key]" v-model.trim="config[field.key]"
                :aria-label="field.label + '名称'" placeholder="模型名称"
                @input="field.key === 'textModel' && (config.textReasoningEffort = ''); textFeedback = null" />
            </div>
          </div>
          <label>思考程度
            <select v-model="config.textReasoningEffort" :disabled="!config.textModel?.trim()" @change="textFeedback = null">
              <option value="">模型默认</option>
              <option value="low">低</option>
              <option value="medium">中</option>
              <option value="high">高</option>
              <option value="xhigh">很高</option>
              <option value="max">最高</option>
            </select>
          </label>
          <div class="desktop-settings-actions desktop-ai-text-actions">
            <button type="button" :disabled="!config.baseUrl?.trim()" @click="loadModels">{{ action === 'models' ? '正在获取…' : '获取模型' }}</button>
            <button type="button" :disabled="!config.baseUrl?.trim() || !config.textModel?.trim()" @click="confirmTest=true">{{ action === 'test' ? '正在测试…' : '测试文本连接' }}</button>
          </div>
          <p v-if="textFeedback" class="desktop-ai-text-feedback" :class="{ 'wb-error':textFeedback.error }"
            :role="textFeedback.error ? 'alert' : 'status'">{{ textFeedback.message }}</p>
          <h2 class="desktop-upscale-heading">音声生成</h2>
          <label>远程 SSH 主机
            <select :value="customVoiceHost ? '' : config.voiceHost" @change="config.voiceHost=$event.target.value; customVoiceHost=!config.voiceHost; voiceFeedback=null">
              <option v-for="host in config.voiceHosts" :key="host" :value="host">{{ host }}</option>
              <option value="">手动输入…</option>
            </select>
          </label>
          <input v-if="customVoiceHost || !config.voiceHost" v-model.trim="config.voiceHost" aria-label="音声 SSH 主机名"
            placeholder="SSH 主机名" @input="customVoiceHost=true; voiceFeedback=null" />
          <div class="desktop-settings-columns">
            <label>音声模型
              <select v-model="config.voiceModel" @change="voiceFeedback=null">
                <option v-for="model in config.voiceModels" :key="model" :value="model">{{ model }}</option>
              </select>
            </label>
            <label>默认声线<select disabled><option>小Y</option></select></label>
          </div>
          <div class="desktop-settings-actions desktop-ai-text-actions">
            <button type="button" :disabled="!config.voiceHost" @click="testVoice">{{ action==='voice-test' ? '正在检测…' : '测试音声连接' }}</button>
          </div>
          <p v-if="voiceFeedback" class="desktop-ai-text-feedback" :class="{ 'wb-error':voiceFeedback.error }"
            :role="voiceFeedback.error ? 'alert' : 'status'">{{ voiceFeedback.message }}</p>
        </section>
        <section aria-labelledby="settings-image-heading">
          <h2 id="settings-image-heading">绘图与图片编辑</h2>
          <label>绘图引擎
            <select v-model="config.imageBackend">
              <option value="openai">OpenAI / 兼容接口</option>
              <option value="comfyui">远程 ComfyUI (SSH)</option>
            </select>
          </label>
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
            <AiKeyField v-model="config.imageApiKey" kind="image" label="图像 API Key（可选）" :saved="config.hasImageApiKey" :masked="config.maskedKeys?.image" />
            <div class="desktop-settings-columns desktop-ai-models">
              <div v-for="field in imageModelFields" :key="field.key">
                <label>{{ field.label }}
                  <select :value="customModels[field.key] ? manualModel : config[field.key] || ''"
                    @change="selectModel(field.key, $event.target.value)">
                    <option value="">{{ field.placeholder }}</option>
                    <option v-if="config[field.key] && !modelOptions[field.group].includes(config[field.key])" :value="config[field.key]">{{ config[field.key] }}</option>
                    <option v-for="id in modelOptions[field.group]" :key="id" :value="id">{{ id }}</option>
                    <option :value="manualModel">手动输入…</option>
                  </select>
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
      <p v-else-if="notice" class="studio-local-notice" role="status">{{ notice }}</p>
      <footer class="desktop-ai-footer">
        <H3MachineStatus v-if="localVideo" :key="machineStatusRevision" />
        <div class="desktop-settings-actions">
          <button class="primary" :disabled="Boolean(action)" type="submit">{{ action === 'save' ? '正在保存…' : '保存接口设置' }}</button>
        </div>
      </footer>
    </form>
    <div v-else>
      <p class="wb-error" role="alert">{{ error }}</p>
      <div class="desktop-settings-actions"><button type="button" @click="loadInitialSettings">重试</button></div>
    </div>
  </WorkbenchOverlay>
  <WorkbenchOverlay v-if="confirmTest" title="测试文本接口" kind="ai-settings-confirm" @close="confirmTest=false">
    <p>将用当前文本设置发送一条测试请求，可能产生服务商费用。</p>
    <template #footer>
      <button type="button" @click="confirmTest=false">取消</button>
      <button class="primary" type="button" @click="test">确认</button>
    </template>
  </WorkbenchOverlay>
</template>
