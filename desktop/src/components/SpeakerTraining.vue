<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { voiceApi } from '@/api/voice.js'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
import Icon from './WorkbenchIcon.vue'

const props = defineProps({item:{type:Object,required:true}})
const emit = defineEmits(['changed','close'])
const detail = ref()
const tab = ref('versions')
const text = ref('我把窗户打开了，你听，外面有小鸟在唱歌。')
const style = ref('calm')
const history = ref(false)
const music = ref(false)
const steps = ref(88)
const file = ref()
const busy = ref('')
const error = ref('')
const playing = ref('')
const generating = ref('')
const phase = ref('')
const task = computed(()=>detail.value?.task)
const stages = {submitting:'提交中',waiting:'等待显卡',queued:'排队中',loading:'加载模型',
  training:'正在训练',video:'等待视频任务',paused:'已暂停',cancelled:'已取消',failed:'训练失败',done:'已完成'}
const active = computed(()=>task.value && !['done','cancelled','failed'].includes(task.value.state))
const rows = computed(()=>detail.value?.materials || [])
const selected = computed(()=>rows.value.filter(row=>row.enabled))
const groups = computed(()=>{
  const result = new Map()
  for (const row of rows.value) {
    const key = row.batch+'-'+row.person
    if (!result.has(key)) result.set(key,{key,filename:row.filename,person:row.person,clips:[]})
    result.get(key).clips.push(row)
  }
  return [...result.values()].reverse()
})
const audio = new Audio()
const cache = new Map()
const lifetime = new AbortController()
let request, timer, revision = 0
function stop() {
  request?.abort()
  audio.pause()
  playing.value = ''
  generating.value = ''
}
audio.onended = stop
watch([tab,text,style],stop)
function clearCache() {
  for (const url of cache.values()) URL.revokeObjectURL(url)
  cache.clear()
}
watch([text,style],clearCache)

async function play(item) {
  const same = playing.value===item.id
  stop()
  if (same) return
  playing.value = item.id
  error.value = ''
  const controller = request = new AbortController()
  try {
    if (!item.url && !cache.has(item.id)) {
      phase.value = '准备中'
      generating.value = item.id
      const {wav} = await voiceApi.lab(props.item.id,'preview',{
        version:item.id,text:text.value,style:style.value,
      },controller.signal)
      if (controller.signal.aborted) return
      const bytes = Uint8Array.from(atob(wav),c=>c.charCodeAt(0))
      cache.set(item.id,URL.createObjectURL(new Blob([bytes],{type:'audio/wav'})))
      generating.value = ''
    }
    audio.src = item.url || cache.get(item.id)
    await audio.play()
  } catch (e) {
    if (!controller.signal.aborted) {
      stop()
      error.value = e.message
    }
  }
}

async function update(action='',data,label='保存中') {
  if (busy.value) return
  const current = ++revision
  error.value = ''
  busy.value = label
  try {
    detail.value = await voiceApi.lab(props.item.id,action,data,lifetime.signal)
    if (!action) history.value = detail.value.history && !rows.value.length
    if (action==='use') emit('changed')
    return true
  } catch (e) {
    error.value = e.message
    return false
  } finally {
    if (revision===current) busy.value = ''
  }
}
async function poll() {
  if (generating.value) {
    const source = request
    const model = await voiceApi.modelState().catch(()=>null)
    if (model && request===source) phase.value = {
      video:'等待视频任务',waiting:'等待显卡',connecting:'连接中',loading:'加载模型',
    }[model.state] || '生成中'
  }
  if (!active.value || busy.value) return
  const current = ++revision
  try {
    const result = await voiceApi.lab(props.item.id,'',undefined,lifetime.signal)
    if (current!==revision) return
    detail.value = result
    if (result.task?.state==='done') tab.value = 'versions'
  } catch (e) { if (current===revision) error.value = e.message }
}
function selectSource(value) {
  history.value = value
  steps.value = value ? 88 : Math.max(20,Math.min(300,selected.value.length))
}
async function upload(files) {
  if (!file.value || busy.value || active.value || !files.length) return
  stop()
  const batch = Array.from(files)
  file.value.value = ''
  for (const [i,source] of batch.entries()) {
    const form = new FormData()
    form.append('file',source)
    if (!await update(music.value?'importMusic':'import',form,'分析人声 '+(i+1)+' / '+batch.length)) break
  }
}
async function edit(clips,changes={}) {
  const rows = clips.map(({id,enabled,text})=>({id,enabled,text,...changes}))
  if (!await update('materials',{rows})) {
    const message = error.value
    await update()
    error.value = message
  }
}
function start() {
  stop()
  update('start',{history:history.value,steps:steps.value},'提交中')
}
onMounted(async ()=>{
  timer = setInterval(poll,4000)
  await update()
  if (!history.value) selectSource(false)
})
onBeforeUnmount(()=>{
  clearInterval(timer)
  stop()
  clearCache()
  lifetime.abort()
})
</script>

<template>
  <WorkbenchOverlay :title="item.name+' · 训练与版本'" width="680px" @close="emit('close')">
    <section class="speaker-lab" @dragover.prevent @drop.prevent="tab==='train' && !history && upload($event.dataTransfer.files)">
      <header>
        <nav class="voice-modes">
          <button :aria-pressed="tab==='versions'" @click="tab='versions'">版本试听</button>
          <button :aria-pressed="tab==='train'" @click="tab='train'">专属训练</button>
        </nav>
        <small v-if="detail">{{ detail.voiceHost }} · {{ detail.voiceModel }}</small>
      </header>
      <p v-if="error" role="alert" class="wb-error">{{ error }}</p>
      <div v-if="task && (active || (tab==='train' && task.state!=='done'))" class="lab-status" aria-live="polite">
        <div>
          <strong>{{ task.label }}</strong>
          <small>{{ task.offline?'等待重连':stages[task.state] }} · {{ task.step }} / {{ task.total }} 步 · {{ task.voiceHost }}</small>
          <div class="lab-meter"><i :style="{width:(100*task.step/task.total)+'%'}" /></div>
        </div>
        <template v-if="active">
          <button :disabled="!!busy || task.offline || task.state==='submitting'" @click="update(task.state==='paused'?'resume':'pause',{taskId:task.id})">
            {{ task.state==='paused'?'继续':'暂停' }}
          </button>
          <button :disabled="!!busy || task.offline" @click="update('cancel',{taskId:task.id})">取消训练</button>
        </template>
        <span v-if="task.error" class="wb-error">{{ task.error }}</span>
      </div>
      <template v-if="detail && tab==='versions'">
        <div class="lab-script">
          <textarea v-model="text" aria-label="试听台词" maxlength="120" rows="2" placeholder="试听台词" />
          <div>
            <button :aria-pressed="style==='calm'" @click="style='calm'">平静</button>
            <button :aria-pressed="style==='soft'" @click="style='soft'">轻声</button>
            <small>{{ text.length }} / 120</small>
          </div>
        </div>
        <div class="lab-versions">
          <div v-for="version in detail.versions" :key="version.id" :class="{chosen:detail.selected===version.id}">
            <button class="lab-play" :aria-label="(playing===version.id?'停止':'试听')+version.label" :aria-pressed="playing===version.id"
              :disabled="!text.trim() || (active && task.state!=='paused' && !cache.has(version.id))" @click="play(version)">
              <Icon :name="playing===version.id?'pause':'play'" />
            </button>
            <strong>{{ version.label }}</strong>
            <small v-if="generating===version.id" role="status">{{ phase }}</small>
            <small v-else-if="playing===version.id">播放中</small>
            <small v-else-if="version.created_at">{{ new Date(version.created_at).toLocaleDateString('zh-CN') }}</small>
            <span v-if="detail.selected===version.id">使用中</span>
            <button v-else :disabled="!!busy" @click="update('use',{version:version.id})">{{ version.id==='base'?'恢复原版':'采用' }}</button>
          </div>
        </div>
      </template>
      <template v-else-if="detail && !active">
        <div class="lab-options">
          <template v-if="detail.history">
            <button :aria-pressed="history" @click="selectSource(true)">小Y 原素材 · 88 段</button>
            <button :aria-pressed="!history" @click="selectSource(false)">我的素材</button>
          </template>
          <label v-if="!history"><input v-model="music" type="checkbox" />分离背景音乐</label>
        </div>
        <template v-if="!history">
          <input ref="file" type="file" hidden multiple accept="audio/*,video/*" @change="upload($event.target.files)" />
          <button class="lab-drop" :disabled="!!busy" @click="file.click()">
            <Icon name="import" />{{ busy || '拖入或选择音频、视频' }}
          </button>
          <div v-if="groups.length" class="lab-materials">
            <section v-for="group in groups" :key="group.key">
              <header>
                <strong>人物 {{ group.person+1 }}</strong>
                <small :title="group.filename">{{ group.filename }} · {{ group.clips.length }} 段</small>
                <button :disabled="!!busy" @click="edit(group.clips,{enabled:!group.clips.every(c=>c.enabled)})">
                  {{ group.clips.every(c=>c.enabled)?'取消全选':'选择此人' }}
                </button>
              </header>
              <div v-for="clip in group.clips" :key="clip.id" class="lab-clip">
                <input type="checkbox" :checked="clip.enabled" :disabled="!!busy" aria-label="加入训练" @change="edit([clip],{enabled:!clip.enabled})" />
                <button class="lab-play" :aria-pressed="playing===clip.id" aria-label="试听片段" @click="play(clip)"><Icon :name="playing===clip.id?'pause':'play'" /></button>
                <input type="text" :value="clip.text" :disabled="!!busy" maxlength="200" aria-label="片段台词" placeholder="填写台词" @change="edit([clip],{text:$event.target.value})" />
                <small>{{ clip.duration.toFixed(1) }} 秒</small>
                <button aria-label="删除片段" :disabled="!!busy" @click="edit([clip],{remove:true})"><Icon name="trash" /></button>
              </div>
            </section>
          </div>
        </template>
        <footer>
          <small>{{ history?'训练 88 段 · 验证 12 段':'已选 '+selected.length+' 段 · '+(selected.length<3?'至少 3 段':'留 1 段验证') }}</small>
          <label>步数<input v-model.number="steps" aria-label="训练步数" type="number" min="5" max="1000" /></label>
          <button class="primary" :disabled="!!busy || (!history && selected.length<3)" @click="start">开始训练</button>
        </footer>
      </template>
    </section>
  </WorkbenchOverlay>
</template>
