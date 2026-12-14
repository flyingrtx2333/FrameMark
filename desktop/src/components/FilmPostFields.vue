<script setup>
import {computed, ref, onBeforeUnmount} from 'vue'
import FilmGradeFields from './FilmGradeFields.vue'
import {postControls,postPresets,readPost,activePost,focusAt,maxFocusPoints} from '../../desktop/film-post.mjs'

const props=defineProps({clip:Object,choices:Array,look:Object,disabled:Boolean,sourceTime:Number,clipStart:Number,clipEnd:Number,speed:Number,monitor:Object})
const emit=defineEmits(['change','preview','pause','seek'])
const pending=ref(null)
const mode=ref('基础'), busy=ref(false)
const modes=computed(()=>['基础','匹配','分区','色轮','曲线','胶片',...(props.clip?.kind==='video'?['去闪']:[])])
function updateGrade(grade,save) {
  const next={...value.value,grade}
  if (save) return change(next)
  pending.value=next
  emit('preview',{...props.look,post:next})
}
const picking=ref(false)
const comparing=ref(false)
const value=computed(()=>pending.value || readPost(props.look?.post || {}))
const time=computed(()=>Math.max(props.clipStart,Math.min(props.clipEnd,props.sourceTime || 0)))
const point=computed(()=>focusAt(value.value.points,time.value))
const keys=computed(()=>value.value.points.filter(p=>p.t>=props.clipStart && p.t<=props.clipEnd))
const current=computed(()=>keys.value.find(p=>Math.abs(p.t-time.value)<.02))
function change(post) {
  picking.value=false
  pending.value=null
  emit('change',{...props.look,post})
}
function adjust(event,key,save) {
  const next={...value.value,[key]:event.target.valueAsNumber/100}
  if (save) return change(next)
  pending.value=next
  emit('preview',{...props.look,post:next})
}
function compare(on) {
  if (on===comparing.value) return
  comparing.value=on
  emit('preview',on ? {...props.look,post:null} : null)
}
onBeforeUnmount(()=>{ if (comparing.value || pending.value) emit('preview',null) })
function pick(event) {
  if (props.disabled) return
  const {left,top,width,height}=event.currentTarget.getBoundingClientRect()
  const next={t:current.value?.t ?? time.value,x:(event.clientX-left)/width,y:(event.clientY-top)/height}
  const post=value.value
  change({...post,blur:post.blur || post.shade ? post.blur : .28,
    points:[...post.points.filter(p=>p!==current.value),next].sort((a,b)=>a.t-b.t)})
}
function seek(t) {
  emit('pause')
  emit('seek',(t-props.clipStart)/(props.speed || 1))
}
</script>

<template>
  <section class="film-post" aria-label="片段后期" @keydown.esc="picking=false">
    <div class="film-post-actions">
      <button v-for="tab in modes" :key="tab" type="button" :disabled="busy || disabled" :aria-pressed="mode===tab"
        @click="mode=tab; picking=false">{{ tab }}</button>
      <button v-for="preset in mode==='基础' ? postPresets : []" :key="preset.id" type="button" :disabled="disabled"
        :aria-pressed="postControls.every(([key])=>value[key]===readPost(preset.values)[key])"
        @click="change({...preset.values,grade:value.grade,points:value.points})">{{ preset.label }}</button>
      <button type="button" :disabled="disabled || !activePost(value)" :aria-pressed="comparing"
        @pointerdown.prevent="$event.currentTarget.setPointerCapture($event.pointerId); compare(true)"
        @lostpointercapture="compare(false)" @keydown.space.prevent.stop="compare(true)" @keyup.space.prevent.stop="compare(false)" @blur="compare(false)">按住对比</button>
      <button type="button" :disabled="disabled || busy || !look?.post" @click="change(null)">重置后期</button>
    </div>
    <span v-if="(value.grade?.track && value.grade.track.source!==clip?.url) || (value.grade?.light && value.grade.light.source!==clip?.url)" class="wb-error">素材已更换，请重新跟踪或分析去闪</span>
    <FilmGradeFields v-if="mode!=='基础'" :value="value.grade" :mode="mode" :clip="clip" :choices="choices" :disabled="disabled"
      @edit="updateGrade" @pause="emit('pause')" @busy="busy=$event" />
    <template v-else>
    <div class="film-post-sliders">
      <template v-for="[key,label,min] in postControls" :key="key">
        <label v-if="key!=='radius' || value.blur || value.shade || value.protect">{{ label }}
          <input type="range" :min="min*100" max="100" :value="Math.round(value[key]*100)" :disabled="disabled"
            @input="adjust($event,key,false)" @change="adjust($event,key,true)" />
          <output>{{ Math.round(value[key]*100) }}</output>
        </label>
      </template>
    </div>
    <div class="film-post-actions">
      <button type="button" :aria-pressed="picking" :disabled="disabled || !monitor || (!current && value.points.length>=maxFocusPoints)"
        @click="emit('pause'); picking=!picking">{{ picking ? '取消取焦' : '画面取焦' }}</button>
      <button v-if="current" type="button" :disabled="disabled" @click="change({...value,points:value.points.filter(p=>p!==current)})">删除焦点</button>
      <nav v-if="keys.length" aria-label="焦点关键帧">
        <button v-for="p in keys" type="button" :key="p.t" :aria-pressed="p===current" @click="seek(p.t)">{{ ((p.t-clipStart)/(speed || 1)).toFixed(2) }}s</button>
      </nav>
    </div>
    </template>
    <Teleport v-if="monitor && picking" :to="monitor">
      <button type="button" aria-label="选择画面焦点" class="film-post-pick" @click.stop="pick" @keydown.esc.stop="picking=false">
        <i :style="{left:point.x*100+'%',top:point.y*100+'%'}"></i>
      </button>
    </Teleport>
  </section>
</template>
