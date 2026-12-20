<script setup>
import { computed, nextTick, ref } from 'vue'
import { paragraphs, splitScript } from '../../shared/contracts/voice.mjs'
import Icon from './WorkbenchIcon.vue'

const props = defineProps({
  work:Object, speakers:Array, clips:Object, task:Object, submitting:Array, pending:Boolean, busy:Boolean, track:Object, playing:Boolean, playhead:Number,
})
const emit = defineEmits(['edit','generate','dequeue','play','select','take','speaker'])
const tone = clip=>clip.style==='soft'?'轻声':'平静'
const speakerNames = computed(()=>new Map(props.speakers.map(s=>[s.id,s.name])))
const voice = clip=>[speakerNames.value.get(clip.speakerId) || clip.speakerName || '小Y',clip.voiceVersion].filter(Boolean).join(' · ')
const takeLabel = clip=>[voice(clip),tone(clip),clip.speed!==1 && clip.speed+'×',clip.direction].filter(Boolean).join(' · ')
const liveLabel = computed(()=>({rendering:'生成中',video:'等待视频任务',waiting:'等待显卡'})[props.task?.stage] || '准备中')
const container = ref()
const locked = computed(()=>props.busy || (props.pending && !props.task.payload_json?.preview))
const queue = computed(()=>new Map((props.pending && props.task.queue || []).map((entry,i)=>[entry.block,i])))
const canGenerate = computed(()=>(!props.busy || props.submitting.length>0) && (!props.pending || !!props.task.queue))
const rows = computed(()=>paragraphs(props.work.script).map((text,index)=>{
  const id = props.work.blockIds[index]
  const clip = props.clips[id]
  const current = Boolean(clip && clip.url===props.track?.url)
  const position = queue.value.get(id)
  const batch = props.pending && !props.task.payload_json.preview && !clip
  const active = position===0 || (batch && props.task.activeBlock===id && props.task.stage!=='mixing')
  const speak = splitScript(text).length>0
  const waiting = position>0 || (batch && !active && speak)
  const sending = props.submitting.some(entry=>entry.block===id)
  return {id,text,clip,current,speak,active,waiting,position,sending}
}))
const dragging = ref(-1)
const target = ref(-1)
function beginMove(event,index) {
  if (locked.value || event.button!==0) return
  event.preventDefault()
  event.currentTarget.setPointerCapture(event.pointerId)
  dragging.value = index
}
function hoverMove(event) {
  if (dragging.value<0) return
  const list = container.value
  const bounds = list.getBoundingClientRect()
  if (event.clientY<bounds.top+18) list.scrollTop-=20
  if (event.clientY>bounds.bottom-18) list.scrollTop+=20
  const hovered = document.elementFromPoint(event.clientX,event.clientY)?.closest('.voice-line')
  target.value = hovered && list.contains(hovered) ? Number(hovered.dataset.index) : -1
}
function finishMove(event) {
  hoverMove(event)
  move(dragging.value,target.value)
  dragging.value = target.value = -1
}
function focusRow(index,position=0) {
  nextTick(()=>{
    const input = container.value?.querySelectorAll('textarea')[index]
    input?.focus()
    input?.setSelectionRange(position,position)
  })
}
function commit(next) {
  emit('edit',next.map(row=>row.text).join('\n\n'),next.map(row=>row.id))
}
function edit(index,value) {
  const next = [...rows.value]
  const pieces = paragraphs(value)
  next.splice(index,1,...pieces.map((text,i)=>({id:i===0 ? rows.value[index].id : crypto.randomUUID(),text})))
  commit(next)
  if (pieces.length>1) focusRow(index+pieces.length-1,pieces.at(-1).length)
}
function insert(index) {
  const next = [...rows.value]
  next.splice(index,0,{id:crypto.randomUUID(),text:''})
  commit(next)
  focusRow(index)
}
function remove(index) {
  const next = [...rows.value]
  next.splice(index,1)
  if (!next.length) next.push({id:crypto.randomUUID(),text:''})
  commit(next)
  focusRow(Math.min(index,next.length-1))
}
function keyboard(event,index) {
  if (event.isComposing || event.keyCode===229 || locked.value || event.target.readOnly) return
  const {value,selectionStart:start,selectionEnd:end} = event.target
  const next = [...rows.value]
  if (event.key==='Enter' && !event.shiftKey) {
    event.preventDefault()
    const id = next[index].id
    const fresh = crypto.randomUUID()
    next.splice(index,1,{id:start ? id : fresh,text:value.slice(0,start)},{id:start ? fresh : id,text:value.slice(end)})
    commit(next)
    focusRow(index+1)
  } else if (event.key==='Backspace' && !start && !end && index>0) {
    event.preventDefault()
    const prev = next[index-1]
    if (prev.active || prev.waiting) return
    next.splice(index-1,2,{id:prev.id,text:prev.text+value})
    commit(next)
    focusRow(index-1,prev.text.length)
  } else if (event.key==='ArrowUp' && !start && !end && index>0) {
    event.preventDefault()
    focusRow(index-1,next[index-1].text.length)
  } else if (event.key==='ArrowDown' && start===value.length && index<next.length-1) {
    event.preventDefault()
    focusRow(index+1)
  }
}
function move(from,to) {
  if (locked.value || from<0 || from===to || to<0 || to>=rows.value.length) return
  const next = [...rows.value]
  next.splice(to,0,...next.splice(from,1))
  commit(next)
}
function selection(event,index) {
  const offset = rows.value.slice(0,index).reduce((total,row)=>total+row.text.length+2,0)
  emit('select',offset+event.target.selectionStart,offset+event.target.selectionEnd)
}
function seek(row,index,event) {
  const box = event.currentTarget.getBoundingClientRect()
  const ratio = event.detail ? (event.clientX-box.left)/box.width : 0
  emit('play',row.clip,index,Math.max(0,Math.min(1,ratio))*row.clip.duration)
}
</script>

<template>
  <div ref="container" class="voice-paragraphs">
    <article v-for="(row,i) in rows" :key="row.id" class="voice-line"
      v-memo="[i,rows.length,work.blockSpeakers[row.id],work.speakerId,speakers,row.id,row.text,row.clip,row.current,row.active,row.waiting,row.position,row.sending,canGenerate,locked,pending,busy,dragging,target,task?.stage,row.current && playhead,row.current && playing]"
      :data-index="i" :class="{active:row.active,current:row.current && playing,dragging:dragging===i,
        'insert-after':target===i && dragging<i,'insert-before':target===i && dragging>i}">
      <div class="voice-line-index" title="拖动排序" @pointerdown="beginMove($event,i)" @pointermove="hoverMove"
        @pointerup="finishMove" @lostpointercapture="dragging=target=-1">
        {{ String(i+1).padStart(2,'0') }}
      </div>
      <div class="voice-line-body">
        <textarea :value="row.text" rows="1" spellcheck="false" :aria-label="'第 '+(i+1)+' 段'" :readonly="locked || row.active || row.waiting"
          placeholder="写入或粘贴剧本…" @keydown="keyboard($event,i)" @input="!$event.isComposing && edit(i,$event.target.value)"
          @compositionend="edit(i,$event.target.value)" @select="selection($event,i)" @mouseup="selection($event,i)" @keyup="selection($event,i)" />
        <div class="voice-line-tools">
          <template v-if="row.clip">
            <button class="voice-line-play" :aria-label="(row.current && playing?'暂停':'播放')+'第 '+(i+1)+' 段'" @click="emit('play',row.clip,i)">
              <Icon :name="row.current && playing?'pause':'play'" />
            </button>
            <button class="voice-wave" :aria-label="'定位第 '+(i+1)+' 段'" @click="seek(row,i,$event)">
              <svg viewBox="0 0 216 32" preserveAspectRatio="none" aria-hidden="true">
                <rect v-for="(peak,n) in row.clip.peaks" :key="n" :x="n*3" :y="15-peak*.14"
                  width="2" :height="2+peak*.28" rx="1" :class="{heard:row.current && n/72<playhead/row.clip.duration}" />
              </svg>
            </button>
            <small>{{ row.clip.duration.toFixed(1) }}s</small>
            <select v-if="row.clip.takes?.length>1" :aria-label="'第 '+(i+1)+' 段录音'" :title="takeLabel(row.clip)"
              :value="row.clip.id" :disabled="busy || pending" @change="emit('take',row.id,$event.target.value)">
              <option v-for="take in row.clip.takes" :key="take.id" :value="take.id">{{ takeLabel(take) }}</option>
            </select>
            <small v-else :title="takeLabel(row.clip)">{{ voice(row.clip) }} · {{ tone(row.clip) }}</small>
          </template>
          <span v-if="row.active" class="voice-line-live" role="status"><i /><i /><i /><i />{{ liveLabel }}</span>
          <button v-else-if="row.position>0" class="voice-line-queued" :disabled="busy" title="移出队列"
            :aria-label="'第 '+(i+1)+' 段，排队第 '+row.position+' 位，移出队列'" @click="emit('dequeue',row.id)">
            排队中 · {{ row.position }} <Icon name="close" />
          </button>
          <small v-else-if="row.waiting">等待中</small>
          <small v-else-if="row.sending">提交中</small>
          <button v-else-if="row.speak" class="voice-line-generate" :disabled="!canGenerate"
            @click="emit('generate',row.id,!!row.clip)">
            <Icon :name="row.clip?'reset':'audio'" />{{ row.clip?'重录':'生成' }}
          </button>
          <small v-else-if="row.text.trim()">不朗读</small>
          <select v-if="speakers.length>1 && row.speak && !row.waiting && !row.active" :value="work.blockSpeakers[row.id] || ''"
            :aria-label="'第 '+(i+1)+' 段声线'" :disabled="locked || row.sending" @change="emit('speaker',$event.target.value,row.id)">
            <option value="">默认 · {{ speakerNames.get(work.speakerId) }}</option>
            <option v-for="s in speakers" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
          <div v-if="!locked && !row.active && !row.waiting" class="voice-line-actions">
            <button title="上移" :disabled="busy || i===0" @click="move(i,i-1)"><Icon name="arrowUp" /></button>
            <button title="下移" :disabled="busy || i===rows.length-1" @click="move(i,i+1)"><Icon name="arrowDown" /></button>
            <button title="插入段落" :disabled="busy" @click="insert(i+1)"><Icon name="plus" /></button>
            <button title="删除段落" :disabled="busy" @click="remove(i)"><Icon name="trash" /></button>
          </div>
        </div>
      </div>
    </article>
    <button class="voice-add-line" :disabled="locked" @click="insert(rows.length)"><Icon name="plus" />添加段落</button>
  </div>
</template>
