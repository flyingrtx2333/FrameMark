<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import VoiceSpeaker from '@/components/VoiceSpeaker.vue'
import VoiceParagraphs from '@/components/VoiceParagraphs.vue'
import { paragraphs, splitScript } from '../../shared/contracts/voice.mjs'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import Icon from '@/components/WorkbenchIcon.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import { clearStorySession } from '@/api/story.js'
import { voiceApi } from '@/api/voice.js'
import { jobPending, waitForJob } from '@/api/jobs.js'
import { aiSettingsRevision } from '@/composables/aiSettings.js'
import { onBattery, previewHidden } from '@/composables/previewVisibility.js'

const router = useRouter()
const speakers = ref([])
const blank = () => ({ speakerId:'xiaoy',blockSpeakers:{},title:'',script:'',blockIds:[crypto.randomUUID()],style:'calm',speed:1,pause:0.65,direction:'' })
const draft = ref(blank())
const items = ref([])
const query = ref('')
const editor = ref()
const title = ref()
const audio = ref()
const selected = ref(null)
const clips = ref({})
const fullText = ref(false)
const playhead = ref(0)
const playing = ref(false)
const spokenCount = computed(()=>paragraphs(draft.value.script).filter(text=>splitScript(text).length).length)
const ready = computed(()=>Object.keys(clips.value).length)
const complete = computed(()=>spokenCount.value && ready.value===spokenCount.value)
const stageLabel = computed(()=>{
  const job = task.value
  if (job.stage!=='rendering') return job.message
  const index = draft.value.blockIds.indexOf(job.activeBlock)
  return index<0 ? '生成中' : '正在生成第 '+(index+1)+' 段'
})
const meter = computed(()=>{
  const job = task.value
  const total = Math.min(32,job.total || 1)
  const count = Math.floor((job.completed || 0)*total/(job.total || 1))
  return Array.from({length:total},(_,index)=>index<count?'done':index===count?'live':'')
})
const versions = ref([])
const track = ref(null)
const task = ref(null)
const pending = computed(()=>Boolean(task.value && jobPending(task.value)))
const busy = ref(false)
const dirty = ref(false)
const saving = ref(false)
const removing = ref(false)
const error = ref('')
const labels = {PREVIEW:'已试听',DRAFT:'草稿',PENDING:'等待中',RUNNING:'生成中',FAILED:'生成失败',CANCELLED:'已取消',DONE:'已生成'}
const filtered = computed(()=>items.value.filter(row=>(row.title || '未命名音声').toLowerCase().includes(query.value.trim().toLowerCase())))
const time = seconds => {
  const whole = Math.round(seconds)
  return [Math.floor(whole/3600) || null,Math.floor(whole/60)%60,whole%60]
    .filter(n=>n!==null).map(n=>String(n).padStart(2,'0')).join(':')
}
const estimate = computed(()=>{
  const paragraphs = splitScript(draft.value.script).map(part=>part.text)
  const chars = paragraphs.join('').replace(/\s/g,'').length
  return time(chars / (4.3*draft.value.speed) + Math.max(0,paragraphs.length-1)*draft.value.pause)
})
const stamp = value => new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
const lastKey = 'framemark.lastVoiceWork'
let timer, savingTask, observer, alive = true
// A running work stays visible in the sidebar after switching drafts.
watch(()=>!previewHidden.value && items.value.filter(row=>row.id!==draft.value.id && jobPending(row)).map(row=>row.id).join(','),
  (ids,_,cleanup)=>{
    if (!ids) return
    let stopped = false, pollTimer
    async function poll() {
      try {
        const {items:latest} = await voiceApi.list()
        if (stopped) return
        for (const row of items.value) {
          if (row.id===draft.value.id || !jobPending(row)) continue
          const next = latest.find(item=>item.id===row.id)
          if (next) row.status = next.status
        }
      } catch { /* Retry while a background work is pending. */ }
      finally { if (!stopped) pollTimer = setTimeout(poll, onBattery.value ? 8000 : 4000) }
    }
    cleanup(()=>{ stopped = true; clearTimeout(pollTimer) })
    pollTimer = setTimeout(poll, onBattery.value ? 8000 : 4000)
  })

async function run(action) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await action() }
  catch (reason) { error.value = reason.message }
  finally { busy.value = false }
}

let clipRead = 0
async function refreshClips() {
  const request = ++clipRead
  const work = draft.value
  if (!work.id || dirty.value || saving.value) return
  try {
    const result = await voiceApi.clips(work)
    if (request===clipRead && work===draft.value) clips.value = result.clips
  } catch (reason) {
    if (request===clipRead && work===draft.value) error.value = reason.message
  }
}
function setStyle(style) {
  if (draft.value.style===style) return
  draft.value.style = style
  changed()
}
watch(aiSettingsRevision,refreshClips)
function chooseTake(block,clipId) {
  run(async ()=>{
    await flush()
    await voiceApi.selectTake(draft.value,block,clipId)
    await refreshClips()
    const clip = clips.value[block]
    if (clip && track.value?.block===block) selectTrack({...clip,block,preview:'paragraph',jobId:clip.id})
  })
}
function select(start,end) {
  selected.value = end>start ? {start,end} : null
}
function edit(script,ids) {
  const work = draft.value
  const previous = new Map(paragraphs(work.script).map((text,i)=>[work.blockIds[i],text]))
  const next = paragraphs(script)
  const keys = ids || next.map((_,i)=>work.blockIds[i] || crypto.randomUUID())
  const keep = {}
  next.forEach((text,i)=>{
    const id = keys[i]
    if (previous.get(id)===text && clips.value[id]) keep[id] = clips.value[id]
  })
  clips.value = keep
  if (track.value?.block && !keep[track.value.block]) selectTrack(versions.value[0])
  selected.value = null
  const remaining = new Set(keys)
  for (const id of Object.keys(work.blockSpeakers)) if (!remaining.has(id)) delete work.blockSpeakers[id]
  work.blockIds = keys
  work.script = script
  changed()
}
function setSpeaker(id,block) {
  const work = draft.value
  if (block) {
    if (id) work.blockSpeakers[block] = id
    else delete work.blockSpeakers[block]
  } else {
    if (id===work.speakerId) return
    work.speakerId = id
  }
  changed()
}
function changed() {
  clipRead++
  dirty.value = true
  clearTimeout(timer)
  timer = setTimeout(()=>flush().catch(reason=>{error.value=reason.message}),500)
}

async function saveChanges() {
  saving.value = true
  try {
    error.value = ''
    while (dirty.value) {
      dirty.value = false
      const result = await voiceApi.save(draft.value)
      const {id,revision,title,updated_at} = result
      Object.assign(draft.value,{id,revision})
      localStorage.setItem(lastKey,id)
      const list = items.value
      const row = list.find(item=>item.id===id)
      const status = pending.value ? task.value.status : 'DRAFT'
      items.value = [{...row,id,title,updated_at,status},...list.filter(item=>item.id!==id)]
    }
  } catch (reason) {
    dirty.value = true
    throw reason
  } finally {
    saving.value = false
    savingTask = null
    if (!dirty.value) refreshClips()
  }
}
function flush() {
  clearTimeout(timer)
  if (savingTask) return savingTask
  if (dirty.value) savingTask = saveChanges()
  return savingTask
}

function selectTrack(item, autoplay = false, offset=0) {
  audio.value?.pause()
  track.value = item
  playhead.value = offset
  nextTick(()=>{
    if (!item || !audio.value || track.value?.url!==item.url) return
    audio.value.currentTime = offset
    if (autoplay) audio.value.play().catch(()=>{})
  })
}
function togglePlayback() {
  if (audio.value.paused) audio.value.play().catch(()=>{error.value='音频无法播放'})
  else audio.value.pause()
}
function playClip(clip,index,offset) {
  if (clip.url===track.value?.url && offset===undefined) return togglePlayback()
  const block = draft.value.blockIds[index]
  selectTrack({...clip,block,preview:'paragraph',jobId:clip.id},true,offset)
}
function previewLabel(item) {
  if (item.preview==='paragraph') return '第 '+(draft.value.blockIds.indexOf(item.block)+1)+' 段'
  return item.preview==='sample' ? '声线试听' : '选段试听'
}

function statusFor(job) {
  if (job.status !== 'DONE') return job.status
  if (job.payload_json.revision !== draft.value.revision) return 'DRAFT'
  return job.result_json?.preview ? 'PREVIEW' : 'DONE'
}

function observe(initial) {
  observer?.abort()
  const controller = observer = new AbortController()
  const id = draft.value.id
  const active = items.value.find(item=>item.id===id)
  if (active && initial) active.status = statusFor(initial)
  if (initial?.completed && (initial.id!==task.value?.id || initial.completed!==task.value.completed)) refreshClips()
  task.value = initial
  if (!initial || !jobPending(initial)) return
  waitForJob(initial,{signal:controller.signal,onUpdate:job=>{
    if (job.completed!==task.value?.completed && job.completed) refreshClips()
    task.value = job
    const row = items.value.find(item=>item.id===id)
    if (row) row.status = statusFor(job)
  }}).then(async job=>{
    if (!job || controller.signal.aborted) return
    await refreshClips()
    if (job.status !== 'DONE' || controller.signal.aborted) return
    const result = await voiceApi.read(id)
    if (controller.signal.aborted) return
    versions.value = result.versions
    const output = job.result_json
    if (output.block && clips.value[output.block]?.url!==output.url) return
    if (playing.value && (output.block || (!output.preview && track.value?.block))) return
    selectTrack(output.preview ? output : versions.value.find(v=>v.jobId===job.id),Boolean(output.preview))
  }).catch(reason=>{ if (!controller.signal.aborted) error.value=reason.message })
}

async function open(id) {
  await flush()
  const result = id ? await voiceApi.read(id) : null
  observer?.abort()
  clipRead++
  clips.value = {}
  draft.value = result?.work || blank()
  draft.value.speakerId ||= 'xiaoy'
  draft.value.blockSpeakers ||= {}
  draft.value.blockIds ||= paragraphs(draft.value.script).map((_,i)=>'line-'+i)
  if (id) localStorage.setItem(lastKey,id)
  selected.value = null
  versions.value = result?.versions || []
  const latest = result?.task?.result_json
  selectTrack(latest?.preview && !latest.block ? latest : versions.value[0])
  await refreshClips()
  observe(result?.task)
  if (editor.value) editor.value.scrollTop = 0
  else document.querySelector('.voice-paragraphs')?.scrollTo(0,0)
}

async function create() {
  await open(null)
  query.value = ''
  changed()
  await flush()
  await nextTick()
  title.value?.focus()
}
async function remove() {
  removing.value = false
  await flush()
  const work = draft.value
  await voiceApi.remove(work)
  items.value = items.value.filter(item=>item.id!==work.id)
  await open(items.value[0]?.id)
}
function selection() {
  select(editor.value.selectionStart,editor.value.selectionEnd)
}
function generate(preview='',options={}) {
  run(async ()=>{
    if (!draft.value.id) changed()
    await flush()
    const job = await voiceApi.generate(draft.value,{preview,...options})
    observe(job)
  })
}
// Serialize only the short HTTP submissions. Synthesis runs in the local job.
const submitting = ref([])
function enqueue(block,redo) {
  if (busy.value && !submitting.value.length) return
  if (submitting.value.some(entry=>entry.block===block)) return
  submitting.value.push({block,redo})
  if (submitting.value.length>1) return
  run(async ()=>{
    try {
      if (!draft.value.id) changed()
      await flush()
      while (submitting.value.length) {
        const job = await voiceApi.generate(draft.value,{preview:'paragraph',...submitting.value[0]})
        if (alive) observe(job)
        submitting.value.shift()
      }
    } finally { submitting.value = [] }
  })
}
function dequeue(block) {
  run(async ()=>observe(await voiceApi.dequeue(draft.value,task.value.id,block)))
}
function retry() {
  if (task.value.queue?.length) {
    for (const {block,redo} of task.value.queue) {
      if (draft.value.blockIds.includes(block)) enqueue(block,redo)
    }
    return
  }
  const {preview,start,end,revision,block,redo} = task.value.payload_json
  if (preview==='paragraph' && !draft.value.blockIds.includes(block)) {
    error.value = '该段已删除'
    return
  }
  if (preview==='selection' && (revision!==draft.value.revision || dirty.value)) {
    error.value = '剧本已修改，请重新选段'
    return
  }
  generate(preview,{start,end,block,redo})
}
async function cancel() {
  observe(await voiceApi.cancel(draft.value.id,task.value.id))
}

function logout() {
  clearStorySession()
  router.replace({name:'home'})
}
function beforeClose(event) {
  if (dirty.value || saving.value) {
    event.preventDefault()
    event.returnValue = true
    flush()?.catch(reason=>{error.value=reason.message})
  }
}
onMounted(()=>{
  window.addEventListener('beforeunload',beforeClose)
  run(async ()=>{
    const wanted = router.currentRoute.value.query.speaker
    const [works,library] = await Promise.all([voiceApi.list(),voiceApi.speakers()])
    items.value = works.items
    speakers.value = library.items
    const last = items.value.find(item=>item.id===localStorage.getItem(lastKey))
    if (alive) await open(last?.id || items.value[0]?.id)
    if (alive && wanted && speakers.value.some(s=>s.id===wanted)) {
      await router.replace({name:'voice'})
      if (pending.value) error.value = '请等当前生成结束后再切换声线'
      else setSpeaker(wanted)
    }
  })
})
onBeforeRouteLeave(async ()=>{
  try { await flush() }
  catch (reason) { error.value = reason.message; return false }
})
onBeforeUnmount(()=>{
  alive = false
  observer?.abort()
  clearTimeout(timer)
  window.removeEventListener('beforeunload',beforeClose)
})
</script>

<template>
  <main class="voice-page app-chrome-page">
    <StoryAppChrome @logout="logout" />
    <aside class="voice-list" aria-label="音声作品">
      <header><h2>音声作品</h2>
        <button :disabled="busy" @click="run(create)"><Icon name="plus" />新建</button>
      </header>
      <input v-model="query" type="search" aria-label="搜索音声" placeholder="搜索音声" />
      <nav>
        <button v-for="row in filtered" :key="row.id" :class="{current:row.id===draft.id}"
          :disabled="busy" @click="run(()=>open(row.id))">
          <Icon name="audio" />
          <span><strong>{{ row.id===draft.id ? draft.title || '未命名音声' : row.title || '未命名音声' }}</strong>
            <small>{{ stamp(row.updated_at) }} · {{ labels[row.status] || '草稿' }}</small>
          </span>
        </button>
        <small v-if="!filtered.length">{{ query ? '没有匹配的音声' : '暂无音声' }}</small>
      </nav>
    </aside>
    <section class="voice-editor" aria-label="音声剧本">
      <header>
        <input ref="title" v-model="draft.title" :disabled="busy" aria-label="作品标题" maxlength="80" placeholder="未命名音声" @input="changed" />
        <button class="voice-view-mode" :disabled="busy" @click="fullText=!fullText; selected=null"><Icon :name="fullText?'batch':'file'" />{{ fullText?'分段':'全文' }}</button>
        <small role="status">{{ dirty || saving ? '待保存' : draft.id ? '已保存' : '' }}</small>
        <button v-if="draft.id" :disabled="pending || busy" title="删除作品" aria-label="删除作品" @click="removing=true"><Icon name="trash" /></button>
      </header>
      <textarea v-if="fullText" ref="editor" :value="draft.script" aria-label="剧本" placeholder="在这里写入或粘贴剧本…" :readonly="busy || pending"
        spellcheck="false" @input="edit($event.target.value)" @select="selection" @keyup="selection" @mouseup="selection" />
      <VoiceParagraphs v-else :speakers="speakers" @speaker="setSpeaker" :work="draft" :clips="clips" :pending="pending" :busy="busy" :task="task"
        :track="track" :playing="playing" :playhead="playhead" @edit="edit" @play="playClip" @select="select"
        :submitting="submitting" @generate="enqueue" @dequeue="dequeue" @take="chooseTake" />
      <footer>
        <small :class="{over:draft.script.length>50000}">{{ draft.script.length.toLocaleString() }} / 50,000 字</small>
        <small>预计 {{ estimate }}</small>
        <button :disabled="busy || pending || !selected" @mousedown.prevent
          @click="generate('selection',selected)"><Icon name="play" />选段试听</button>
      </footer>
    </section>
    <aside class="voice-params" aria-label="配音设置">
      <VoiceSpeaker :speakers="speakers" :speaker-id="draft.speakerId" @speaker="setSpeaker" :busy="busy" :pending="pending" @sample="generate('sample')" />
      <div class="voice-modes" role="group" aria-label="语气">
        <button v-for="(label,style) in {calm:'平静',soft:'轻声'}" :key="style" :aria-pressed="draft.style===style"
          :disabled="busy || pending" @click="setStyle(style)">{{ label }}</button>
      </div>
      <label>语速 <output>{{ draft.speed.toFixed(2) }}×</output>
        <input v-model.number="draft.speed" :disabled="busy || pending" type="range" min="0.75" max="1.2" step="0.01" @input="changed" />
      </label>
      <label>段间停顿 <output>{{ draft.pause.toFixed(2) }} 秒</output>
        <input v-model.number="draft.pause" :disabled="busy || pending" type="range" min="0" max="2" step="0.05" @input="changed" />
      </label>
      <label>语气要求
        <textarea v-model="draft.direction" :disabled="busy || pending" rows="3" placeholder="选填" maxlength="120" @input="changed" />
      </label>
      <div class="voice-submit">
        <p v-if="error" role="alert">{{ error }}</p>
        <template v-if="pending">
          <div class="voice-status" role="status"><strong>{{ stageLabel }}</strong>
            <small v-if="task.total">{{ task.completed }} / {{ task.total }} 段</small>
          </div>
          <div class="voice-meter" aria-hidden="true"><i v-for="(state,i) in meter" :key="i" :class="state" /></div>
          <button :disabled="busy" @click="run(cancel)">{{ task.queue?.length>1 ? '取消全部' : '取消生成' }}</button>
        </template>
        <template v-else>
          <div v-if="['FAILED','CANCELLED'].includes(task?.status)" class="voice-retry">
            <small>{{ task.error_message || task.message }}</small>
            <button :disabled="busy" @click="retry">重试</button>
          </div>
          <div v-if="spokenCount" class="voice-status"><small>已生成</small><small>{{ ready }} / {{ spokenCount }} 段</small></div>
          <button class="primary" :disabled="busy || !spokenCount || draft.script.length>50000" @click="generate()">
            <Icon name="audio" />{{ complete?'合成整篇':'生成并合成' }}
          </button>
        </template>
      </div>
    </aside>
    <footer class="voice-player">
      <Icon name="history" />
      <select v-if="track" :value="track.jobId" aria-label="成品版本" @change="selectTrack(versions.find(v=>v.jobId===$event.target.value))">
        <option v-if="track.preview" :value="track.jobId">{{ previewLabel(track) }}</option>
        <option v-for="(v,i) in versions" :key="v.id" :value="v.jobId">版本 {{ versions.length-i }} · {{ stamp(v.created_at) }}</option>
      </select>
      <small v-else>暂无成品</small>
      <audio ref="audio" :src="track?.url" preload="metadata" @timeupdate="playhead=audio.currentTime" @play="playing=true"
        @pause="playing=false" @error="track && (error='音频无法播放，请检查本机文件')" />
      <button class="voice-main-play" :aria-label="playing?'暂停':'播放'" :disabled="!track" @click="togglePlayback">
        <Icon :name="playing?'pause':'play'" />
      </button>
      <small>{{ time(playhead) }}</small>
      <input type="range" min="0" :max="track?.duration || 1" step="0.01" :value="playhead"
        :disabled="!track" aria-label="播放位置" :style="{'--elapsed':100*playhead/(track?.duration || 1)+'%'}"
        @input="audio.currentTime=Number($event.target.value)" />
      <small>{{ time(track?.duration || 0) }}</small>
      <a v-if="track" :href="track.url+'?filename='+encodeURIComponent((draft.title || '未命名音声')+(track.preview?' - '+previewLabel(track):'')+'.wav')" download>
        <Icon name="download" />导出 WAV
      </a>
    </footer>
    <WorkbenchOverlay v-if="removing" title="删除音声作品" @close="removing=false">
      <p>删除《{{ draft.title || '未命名音声' }}》和全部成品版本？</p>
      <template #footer>
        <button @click="removing=false">取消</button>
        <button class="danger" @click="run(remove)">删除</button>
      </template>
    </WorkbenchOverlay>
  </main>
</template>
