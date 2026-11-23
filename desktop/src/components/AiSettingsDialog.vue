<script setup>
import { onMounted, ref } from 'vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import H3MachineStatus from '@/components/H3MachineStatus.vue'
import { storyApi } from '@/api/story.js'
import { aiSettingsRevision } from '@/composables/aiSettings.js'

defineEmits(['close'])

const config = ref(null)
const form = ref(null)
const loading = ref(true)
const action = ref('')
const error = ref('')
const notice = ref('')
const confirmTest = ref(false)
const machineStatusRevision = ref(0)

async function load() {
  config.value = { ...await storyApi.aiSettings(), apiKey: '', videoApiKey: '' }
}

async function loadInitialSettings() {
  loading.value = true
  error.value = ''
  try {
    await load()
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
    error.value = reason.message
  } finally {
    action.value = ''
  }
}

function save() {
  return run('save', async () => {
    await storyApi.saveAiSettings(config.value)
    config.value.apiKey = ''
    config.value.videoApiKey = ''
    aiSettingsRevision.value++
    machineStatusRevision.value++
    await load()
    notice.value = '接口设置已保存'
  })
}

function test() {
  confirmTest.value = false
  return run('test', async () => {
    await storyApi.testTextConnection()
    notice.value = '文本接口连接成功'
  })
}

onMounted(loadInitialSettings)
</script>

<template>
  <WorkbenchOverlay title="AI 接口" kind="ai-settings" width="800px" :busy="Boolean(action)" @close="$emit('close')">
    <StoryLoading v-if="loading" compact message="正在读取接口设置" />
    <form v-else-if="config" ref="form" class="desktop-provider-form desktop-ai-form" tabindex="-1" @submit.prevent="save">
      <fieldset class="desktop-ai-columns" :disabled="Boolean(action)">
        <section aria-labelledby="settings-video-heading">
          <h2 id="settings-video-heading">视频生成</h2>
          <label>运行模式
            <select v-model="config.videoBackend">
              <option value="h3-split">本地 ComfyUI · 双机</option>
              <option value="h3-single">本地 ComfyUI · 单机</option>
              <option value="ark">方舟 API</option>
            </select>
          </label>
          <template v-if="config.videoBackend==='ark'">
            <label>视频接口地址<input v-model="config.videoBaseUrl" type="url" placeholder="https://ark.cn-beijing.volces.com/api/v3" /></label>
            <label>视频 API Key<input v-model="config.videoApiKey" type="password" autocomplete="new-password" :placeholder="config.hasVideoApiKey?'已加密保存；留空保持原密钥':'填写方舟接口密钥'" /></label>
            <label>视频模型<input v-model="config.videoModel" placeholder="模型名称或 Endpoint ID" /></label>
          </template>
          <template v-else>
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
        </section>
        <section aria-labelledby="settings-text-image-heading">
          <h2 id="settings-text-image-heading">文本与图像</h2>
          <label>接口地址<input v-model="config.baseUrl" type="url" placeholder="https://你的接口地址/v1" /></label>
          <label>API Key<input v-model="config.apiKey" type="password" autocomplete="new-password" :placeholder="config.hasApiKey?'已加密保存；留空保持原密钥':'填写接口密钥'" /></label>
          <div class="desktop-settings-columns">
            <label>文本模型<input v-model="config.textModel" placeholder="模型名称" /></label>
            <label>图像模型<input v-model="config.imageModel" placeholder="模型名称" /></label>
          </div>
          <div class="desktop-settings-columns">
            <label>漫画解析模型<input v-model.trim="config.comicVisionModel" placeholder="支持读图，默认文本模型" /></label>
            <label>漫画修图模型<input v-model.trim="config.comicEditModel" placeholder="支持遮罩，默认图像模型" /></label>
          </div>
        </section>
      </fieldset>
      <p v-if="error" class="wb-error" role="alert">{{ error }}</p>
      <p v-else-if="notice" class="studio-local-notice" role="status">{{ notice }}</p>
      <footer class="desktop-ai-footer">
        <H3MachineStatus :key="machineStatusRevision" />
        <div class="desktop-settings-actions">
          <button type="button" :disabled="Boolean(action) || !config.textModel" @click="confirmTest=true">{{ action === 'test' ? '正在测试…' : '测试文本连接' }}</button>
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
    <p>将向已保存的文本接口发送一条测试请求，可能产生服务商费用。</p>
    <template #footer>
      <button type="button" @click="confirmTest=false">取消</button>
      <button class="primary" type="button" @click="test">确认</button>
    </template>
  </WorkbenchOverlay>
</template>
