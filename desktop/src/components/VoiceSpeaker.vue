<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { aiSettingsRevision, openAiSettings } from '@/composables/aiSettings.js'
import { voiceApi } from '@/api/voice.js'
import Icon from './WorkbenchIcon.vue'

const props = defineProps({busy:Boolean,pending:Boolean,speakers:Array,speakerId:String})
defineEmits(['sample','speaker'])
const model = ref({})
const sending = ref(false)
const error = ref('')
const labels = {
  unloaded:'未加载',connecting:'连接中',waiting:'等待显卡',loading:'加载中',
  loaded:'已加载',rendering:'已加载 · 生成中',releasing:'释放中',video:'视频占用',failed:'加载失败',
}
const state = computed(()=>model.value.state)
const action = computed(()=>{
  if (model.value.preloading) return '取消预加载'
  if (state.value==='loaded') return '释放'
  if (state.value==='unloaded') return '预加载'
  if (state.value==='failed') return '重试'
  return ''
})
const remaining = computed(()=>{
  const seconds = model.value.idleSeconds
  return seconds==null ? '' : Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')
})

let timer,serial = 0
async function refresh(command) {
  const id = ++serial
  clearTimeout(timer)
  sending.value = Boolean(command)
  try {
    const result = command ? await voiceApi.controlModel(model.value,command) : await voiceApi.modelState()
    if (id!==serial) return
    model.value = result
    error.value = result.error || ''
  } catch (reason) {
    if (id!==serial) return
    error.value = reason.message
    model.value = {}
  } finally {
    if (id===serial) {
      sending.value = false
      if (!document.hidden) {
        const slow = !props.pending && (!state.value || ['unloaded','failed'].includes(state.value))
        timer = setTimeout(()=>refresh(),slow ? 5000 : 1000)
      }
    }
  }
}
function update() {
  if (!document.hidden) refresh()
  else clearTimeout(timer)
}
watch([aiSettingsRevision,()=>props.pending],update)
onMounted(()=>{
  document.addEventListener('visibilitychange',update)
  update()
})
onBeforeUnmount(()=>{
  serial++
  clearTimeout(timer)
  document.removeEventListener('visibilitychange',update)
})
</script>

<template>
  <header><h2>配音设置</h2>
    <button class="voice-host" @click="openAiSettings"><Icon name="server" />{{ model.voiceHost || 'AI 接口' }}</button>
  </header>
  <div class="voice-speaker">
    <RouterLink to="/speakers" aria-label="声线库" title="声线库"><Icon name="library" />声线库</RouterLink>
    <div>
      <select :value="speakerId" :disabled="busy || pending" aria-label="默认声线" @change="$emit('speaker',$event.target.value)">
        <option v-for="speaker in speakers" :key="speaker.id" :value="speaker.id">{{ [speaker.name,speaker.version].filter(Boolean).join(' · ') }}</option>
      </select>
      <small>{{ model.voiceModel }}</small>
    </div>
    <button :disabled="busy || pending" @click="$emit('sample')"><Icon name="volume" />试听</button>
  </div>
  <div class="voice-model" :data-state="state">
    <span role="status" aria-label="模型状态">{{ labels[state] || (error ? '状态不可用' : '查询中') }}</span>
    <small v-if="remaining" title="空闲自动释放倒计时">{{ remaining }} 后释放</small>
    <button v-if="action" :disabled="sending || (pending && state==='loaded')"
      @click="refresh(model.preloading || state==='loaded' ? 'unload' : 'preload')">{{ action }}</button>
    <small v-if="error" role="alert">{{ error }}</small>
  </div>
</template>
