<script setup>
import {computed,onBeforeUnmount,ref,watch} from 'vue'
import {gradeControls,zoneControls,readGrade,identityCurve,interpolate,stocks} from '../../desktop/film-grade.mjs'
import {matchShot,trackPeople,analyzeLight} from '@/utils/filmAnalysis.js'

const props=defineProps({mode:String,value:Object,clip:Object,choices:Array,disabled:Boolean})
const emit=defineEmits(['edit','pause','busy'])
const g=computed(()=>props.value || readGrade({}))
const zone=ref('person'), channel=ref(0), reference=ref(''), job=ref(''), progress=ref(0), error=ref('')
const disabled=computed(()=>props.disabled || !!job.value)
const candidates=computed(()=>(props.choices || []).filter(c=>c.id!==props.clip?.id && c.url))
const target=computed(()=>candidates.value.find(c=>c.id===reference.value))
const curve=computed(()=>g.value.curves[channel.value])
const graph=computed(()=>Array.from({length:129},(_,i)=>i*2+','+(128-128*interpolate(curve.value,i/128))).join(' '))
const colors=['currentColor','#e46560','#31b37a','#5197fa']
function edit(values,save=true) {
  emit('edit',{...g.value,...values},save)
}
function slider(event,key,save,group) {
  const v=event.target.valueAsNumber/100
  edit(group?{[group]:{...g.value[group],[key]:v}}:{[key]:v},save)
}
let controller
function cancel(){controller?.abort()}
watch(()=>[props.clip?.url,props.clip?.start,props.clip?.end].join('|'),()=>{cancel(); error.value=''})
onBeforeUnmount(cancel)
async function run(kind) {
  if(disabled.value || !props.clip?.url) return
  const token=new AbortController()
  controller=token
  error.value=''
  progress.value=0
  job.value=kind
  emit('pause')
  emit('busy',true)
  const show=p=>{progress.value=p}
  try {
    const result=kind==='匹配' ? await matchShot(props.clip,target.value,token.signal,show)
      : kind==='去闪' ? await analyzeLight(props.clip,token.signal,show)
        : await trackPeople(props.clip,token.signal,show)
    if(!token.signal.aborted) edit(result)
  } catch(e) {
    if(!token.signal.aborted) error.value=e.message
  } finally {
    controller=null
    job.value=''
    emit('busy',false)
  }
}

function wheel(index,values,save) {
  const wheels=g.value.wheels.map((w,i)=>i===index ? values : w)
  edit({wheels},save)
}
function adjustWheel(index,event,save) {
  const rect=event.currentTarget.getBoundingClientRect()
  const x=(event.clientX-rect.left)*2/rect.width-1, y=1-(event.clientY-rect.top)*2/rect.height
  const scale=Math.max(1,Math.hypot(x,y))
  wheel(index,[x/scale,y/scale,g.value.wheels[index][2]],save)
}
function keyWheel(index,event) {
  const [x,y,l]=g.value.wheels[index]
  const delta={ArrowLeft:[-.04,0],ArrowRight:[.04,0],ArrowDown:[0,-.04],ArrowUp:[0,.04]}[event.key]
  if(!delta) return
  event.preventDefault()
  const a=x+delta[0], b=y+delta[1], scale=Math.max(1,Math.hypot(a,b))
  wheel(index,[a/scale,b/scale,l],true)
}
function setLevel(index,event,save) {
  wheel(index,[...g.value.wheels[index].slice(0,2),event.target.valueAsNumber/100],save)
}
function setCurve(row,save) {
  edit({curves:g.value.curves.map((r,c)=>c===channel.value?row:r)},save)
}
let controlIndex=0
function draw(event,save) {
  const r=event.currentTarget.getBoundingClientRect()
  if(event.type==='pointerdown') controlIndex=Math.max(0,Math.min(8,Math.round((event.clientX-r.left)*8/r.width)))
  const row=curve.value.slice()
  row[controlIndex]=Math.max(0,Math.min(1,1-(event.clientY-r.top)/r.height))
  setCurve(row,save)
}
function drag(event,handler) {
  if(disabled.value || !event.isPrimary || event.button>0) return
  if(event.type==='pointerdown') {
    event.currentTarget.setPointerCapture(event.pointerId)
    emit('pause')
  }
  if(event.currentTarget.hasPointerCapture(event.pointerId)) handler(event,event.type==='pointerup' || event.type==='pointercancel')
}
</script>

<template>
  <div v-if="mode==='匹配'" class="film-post-actions film-grade-select">
    <select v-model="reference" aria-label="参考镜头" :disabled="disabled">
      <option value="" disabled>参考镜头</option>
      <option v-for="c in candidates" :key="c.id" :value="c.id">{{ c.name }}</option>
    </select>
    <button type="button" :disabled="!target || disabled" @click="run('匹配')">匹配影调</button>
    <template v-if="g.match">
      <span>{{ g.match.name }}</span>
      <button type="button" :disabled="disabled" @click="edit({match:null})">移除匹配</button>
    </template>
  </div>
  <div v-if="mode==='匹配' && g.match" class="film-post-sliders">
    <label>匹配强度<input type="range" min="0" max="100" :value="Math.round(g.strength*100)" :disabled="disabled"
      @input="slider($event,'strength',false)" @change="slider($event,'strength',true)" /><output>{{ Math.round(g.strength*100) }}</output></label>
  </div>
  <template v-if="mode==='色轮'">
    <div class="film-post-sliders">
      <label v-for="[key,label] in gradeControls" :key="key">{{ label }}<input type="range" min="-100" max="100" :value="Math.round(g[key]*100)" :disabled="disabled"
        @input="slider($event,key,false)" @change="slider($event,key,true)" /><output>{{ Math.round(g[key]*100) }}</output></label>
    </div>
    <div class="film-grade-wheels">
      <div v-for="(label,i) in ['暗部','中间调','高光']" :key="label">
        <button type="button" class="film-wheel" :aria-label="label+'色轮'" :disabled="disabled"
          @pointerdown="drag($event,adjustWheel.bind(null,i))" @pointermove="drag($event,adjustWheel.bind(null,i))"
          @pointerup="drag($event,adjustWheel.bind(null,i))" @pointercancel="drag($event,adjustWheel.bind(null,i))"
          @keydown="keyWheel(i,$event)" @dblclick="wheel(i,[0,0,0],true)">
          <i :style="{left:(1+g.wheels[i][0])*50+'%',top:(1-g.wheels[i][1])*50+'%'}"></i>
        </button>
        <span>{{ label }}</span>
        <input type="range" :aria-label="label+'亮度'" min="-100" max="100" :value="Math.round(g.wheels[i][2]*100)" :disabled="disabled"
          @input="setLevel(i,$event,false)" @change="setLevel(i,$event,true)" />
      </div>
    </div>
    <div class="film-post-actions"><button type="button" :disabled="disabled" @click="edit({wheels:readGrade({}).wheels,exposure:0,shadows:0,highlights:0,saturation:0})">重置色轮</button></div>
  </template>
  <template v-if="mode==='曲线'">
    <div class="film-post-actions">
      <button v-for="(name,i) in ['RGB','红','绿','蓝']" :key="i" type="button" :aria-pressed="channel===i" @click="channel=i">{{ name }}</button>
      <button type="button" :disabled="disabled" @click="setCurve(identityCurve,true)">重置通道</button>
    </div>
    <svg class="film-grade-curve" aria-label="色调曲线" viewBox="0 0 256 128" :style="{color:colors[channel]}"
      @pointerdown="drag($event,draw)" @pointermove="drag($event,draw)" @pointerup="drag($event,draw)" @pointercancel="drag($event,draw)">
      <path d="M0 128L256 0 M64 0V128 M128 0V128 M192 0V128 M0 32H256 M0 64H256 M0 96H256" stroke="currentColor" opacity=".18" />
      <polyline :points="graph" fill="none" stroke="currentColor" stroke-width="1.75" />
      <circle v-for="(v,i) in curve" :key="i" :cx="32*i" :cy="128-128*v" r="3.5" fill="currentColor"/>
    </svg>
  </template>
  <template v-if="mode==='分区'">
    <div class="film-post-actions">
      <button type="button" :disabled="disabled" @click="run('跟踪')">{{ g.track ? '重新跟踪':'跟踪人物' }}</button>
      <template v-if="g.track">
        <button type="button" :aria-pressed="zone==='person'" @click="zone='person'">人物</button>
        <button type="button" :aria-pressed="zone==='background'" @click="zone='background'">背景</button>
        <button type="button" :disabled="disabled" @click="edit({track:null,skin:0,person:{},background:{}})">移除跟踪</button>
      </template>
    </div>
    <div v-if="g.track" class="film-post-sliders">
      <label v-for="[key,label] in zoneControls" :key="zone+key">{{ label }}<input type="range" min="-100" max="100" :value="Math.round(g[zone][key]*100)" :disabled="disabled"
        @input="slider($event,key,false,zone)" @change="slider($event,key,true,zone)" /><output>{{ Math.round(g[zone][key]*100) }}</output></label>
      <label>肤色保护<input type="range" min="0" max="100" :value="Math.round(g.skin*100)" :disabled="disabled"
        @input="slider($event,'skin',false)" @change="slider($event,'skin',true)" /><output>{{ Math.round(g.skin*100) }}</output></label>
    </div>
  </template>
  <template v-if="mode==='胶片'">
    <div class="film-post-actions film-grade-select">
      <select aria-label="胶片规格" :value="g.stock" :disabled="disabled" @change="edit({stock:Number($event.target.value)})">
        <option v-for="(stock,i) in stocks" :key="stock" :value="i">{{ stock }}</option>
      </select>
    </div>
    <div class="film-post-sliders">
      <label v-for="[key,label] in [['texture','胶片颗粒'],['halation','胶片光晕']]" :key="key">{{ label }}
        <input type="range" min="0" max="100" :value="Math.round(g[key]*100)" :disabled="disabled"
          @input="slider($event,key,false)" @change="slider($event,key,true)" /><output>{{ Math.round(g[key]*100) }}</output>
      </label>
    </div>
  </template>
  <template v-if="mode==='去闪'">
    <div class="film-post-actions">
      <button type="button" :disabled="disabled" @click="run('去闪')">{{ g.light ? '重新分析':'分析闪烁' }}</button>
      <button v-if="g.light" type="button" :disabled="disabled" @click="edit({light:null})">移除去闪</button>
    </div>
    <div v-if="g.light" class="film-post-sliders">
      <label>去闪强度<input type="range" min="0" max="100" :disabled="disabled" :value="Math.round(g.flicker*100)"
        @input="slider($event,'flicker',false)" @change="slider($event,'flicker',true)" /><output>{{ Math.round(g.flicker*100) }}</output></label>
    </div>
  </template>
  <div v-if="job" class="film-post-actions" role="status">
    <span>{{ job }}中 {{ progress }}%</span><button type="button" @click="cancel">取消</button>
  </div>
  <span v-if="error" class="wb-error" role="alert">{{ error }}</span>
</template>
