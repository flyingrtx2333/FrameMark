<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { voiceApi } from '@/api/voice.js'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
import Icon from './WorkbenchIcon.vue'

const props = defineProps({mode:String,item:Object})
const emit = defineEmits(['close','saved'])
const name = ref(props.item?.name || '')
const description = ref('')
const error = ref('')
const working = ref('')
const removing = ref(false)
const playing = ref(false)
const buffer = shallowRef(null)
const start = ref(0)
const duration = ref(0)
const file = ref()
const fileName = ref('')
const title = {import:'克隆声线',design:'设计声线',rename:'编辑声线'}[props.mode]
const maxDuration = computed(()=>Math.min(15,(buffer.value?.duration || 0)-start.value))
const saving = computed(()=>working.value==='保存中' || working.value==='删除中')
const controller = new AbortController()
const rate = 48000
let context, source, timer
function stop() {
  source?.stop()
  source = null
  playing.value = false
}
function preview() {
  if (playing.value) return stop()
  context ||= new AudioContext()
  source = context.createBufferSource()
  source.buffer = buffer.value
  source.connect(context.destination)
  source.onended = event=>{ if (source===event.target) playing.value = false }
  source.start(0,start.value,duration.value)
  playing.value = true
}
watch([start,duration],stop)
watch(description,()=>{ stop(); buffer.value = null })
async function decode(bytes) {
  const audio = await new OfflineAudioContext(1,1,rate).decodeAudioData(bytes)
    .catch(()=>{ throw Error('无法读取音轨，请换用 WAV、MP3 或带声音的 MP4') })
  if (audio.duration<3) throw Error('录音不足 3 秒，请重试')
  buffer.value = audio
  start.value = 0
  duration.value = Math.min(15,audio.duration)
}
async function run(label,work) {
  error.value = ''
  working.value = label
  stop()
  try { await work() }
  catch (reason) { error.value = reason.message }
  finally { working.value = '' }
}
function read(event) {
  const selected = (event.dataTransfer || event.target).files[0]
  if (!event.dataTransfer) event.target.value = ''
  if (working.value) return
  if (!selected) return
  run('读取中',async ()=>{
    if (selected.size>100*1024*1024) throw Error('请选择 100 MB 以内的音频或视频')
    await decode(await selected.arrayBuffer())
    if (!name.value || name.value===fileName.value) name.value = selected.name.replace(/\.[^.]+$/,'').slice(0,40)
    fileName.value = name.value
  })
}
function design() {
  run('生成中',async ()=>{
    const {signal} = controller
    const update = async ()=>{
      try {
        const {state} = await voiceApi.modelState()
        if (signal.aborted || !timer) return
        working.value = {video:'等待视频任务',waiting:'等待显卡',connecting:'连接中',loading:'加载模型中'}[state] || '生成中'
      } catch { /* The sample request reports errors. */ }
    }
    timer = setInterval(update,1500)
    try {
      const {wav} = await voiceApi.speakerSample({description:description.value},signal)
      await decode(Uint8Array.from(atob(wav),c=>c.charCodeAt(0)).buffer)
      if (!signal.aborted) preview()
    } finally {
      clearInterval(timer)
      timer = null
    }
  })
}
// Transfer only the chosen mono clip. Original video/audio stays on this Mac.
async function pcmClip() {
  const length = Math.round(duration.value*rate)
  const offline = new OfflineAudioContext(1,length,rate)
  const input = offline.createBufferSource()
  input.buffer = buffer.value
  input.connect(offline.destination)
  input.start(0,start.value)
  const samples = (await offline.startRendering()).getChannelData(0)
  const bytes = new Uint8Array(3*length)
  for (let i=0;i<length;i++) {
    const n = Math.round(Math.max(-1,Math.min(1,samples[i]))*8388607)
    bytes[3*i] = n
    bytes[3*i+1] = n>>8
    bytes[3*i+2] = n>>16
  }
  let binary = ''
  for (let i=0;i<bytes.length;i+=16384) binary += String.fromCharCode(...bytes.subarray(i,i+16384))
  return btoa(binary)
}
function save() {
  run(removing.value?'删除中':'保存中',async ()=>{
    if (removing.value) await voiceApi.removeSpeaker(props.item.id)
    else if (props.item) await voiceApi.renameSpeaker(props.item.id,name.value)
    else return emit('saved',await voiceApi.addSpeaker({name:name.value,description:description.value,pcm:await pcmClip()}))
    emit('saved')
  })
}
onBeforeUnmount(()=>{
  clearInterval(timer)
  controller.abort()
  stop()
  context?.close()
})
</script>

<template>
  <WorkbenchOverlay :title="title" width="460px" :busy="saving" @close="emit('close')">
    <div class="speaker-editor" @dragover.prevent @drop.prevent="mode==='import' && read($event)">
      <p v-if="removing">删除声线「{{ item.name }}」和参考录音？</p>
      <template v-else>
        <label>名称<input v-model="name" autofocus maxlength="40" placeholder="声线名称" :disabled="saving" /></label>
        <template v-if="mode==='design'">
          <label>声音描述<input v-model="description" maxlength="120" :disabled="!!working" placeholder="低沉温暖的男声，像深夜电台主持人" /></label>
          <button :disabled="!!working || !description.trim()" @click="design">
            <Icon name="sparkles" />{{ working || (buffer?'重新设计':'生成样音') }}
          </button>
        </template>
        <template v-if="mode==='import'">
          <input ref="file" type="file" hidden accept="audio/*,video/*" @change="read" />
          <button :disabled="!!working" @click="file.click()">
            <Icon name="import" />{{ working || (buffer?'更换文件':'拖入或选择音频、视频') }}
          </button>
          <small v-if="!buffer">3 至 15 秒，单人清晰干声</small>
        </template>
        <div v-if="buffer" class="speaker-trim">
          <label v-if="buffer.duration>3.1">起点
            <input v-model.number="start" aria-label="起点" type="range" min="0" :max="buffer.duration-3" step="0.1"
              @input="duration=Math.min(duration,buffer.duration-Number($event.target.value))" />
            <output>{{ start.toFixed(1) }} 秒</output>
          </label>
          <label>时长<input v-model.number="duration" aria-label="时长" type="range" min="3" :max="maxDuration" step="0.1" />
            <output>{{ duration.toFixed(1) }} 秒</output>
          </label>
          <button :disabled="!!working" @click="preview"><Icon :name="playing?'pause':'play'" />{{ playing?'停止':'试听片段' }}</button>
        </div>
      </template>
      <p v-if="error" role="alert" class="wb-error">{{ error }}</p>
    </div>
    <template #footer>
      <button v-if="item && !removing" :disabled="saving" @click="removing=true"><Icon name="trash" />删除</button>
      <span />
      <button :disabled="saving" @click="emit('close')">取消</button>
      <button class="primary" :disabled="!!working || (!removing && (!name.trim() || (!item && !buffer)))" @click="save">
        {{ removing?'确认删除':mode==='import'?'克隆并试听':'保存' }}
      </button>
    </template>
  </WorkbenchOverlay>
</template>
