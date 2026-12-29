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
const labels = {loaded:'可用',rendering:'生成中'}
const state = computed(()=>model.value.state)
let timer,serial = 0
async function refresh() {
  const id = ++serial
  clearTimeout(timer)
  sending.value = true
  try {
    const result = await voiceApi.modelState()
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
        timer = setTimeout(refresh,props.pending ? 10000 : 30000)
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
    <button class="voice-host" @click="openAiSettings"><Icon name="server" />Flyingrtx</button>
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
    <small v-if="model.queued">排队 {{ model.queued }}</small>
    <button v-if="error" :disabled="sending" @click="refresh">重试</button>
    <small v-if="error" role="alert">{{ error }}</small>
  </div>
</template>
