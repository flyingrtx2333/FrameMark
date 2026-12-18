<script setup>
import { computed, useId } from 'vue'
import { captionFonts } from '../../desktop/film-captions.mjs'
const id=useId()
const emit = defineEmits(['move'])

const props = defineProps({
  cues: { type: Array, default: () => [] },
  area: Object,
  position: Number,
  editing: String,
})
const style = computed(() => {
  const { left, top, width, height } = props.area || {}
  if (!width || !height) return null
  return {
    left: `${left || 0}px`, top: `${top || 0}px`,
    width: `${width}px`, height: `${height}px`,
    fontSize: `${Math.min(width * .054, height * .031)}px`,
    '--caption-bottom': width < height ? '12%' : '8%',
  }
})
const lines = cue => cue.text.split('\n')
const isTranslation = (line, index) => index > 0 && !/\p{Script=Han}/u.test(line)
const glyphs = computed(()=>props.cues.map(cue=>{
  const r=cue.layout
  if(!r) return []
  const age=props.editing && cue.trackId===props.editing ? Infinity : props.position-cue.start
  const left=props.editing && cue.trackId===props.editing ? Infinity : cue.end-props.position
  return r.chars.map(({char,dx,dy},i)=>{
    const reveal=r.fade ? Math.max(0,Math.min(1,(age-i*r.delay)/r.fade)) : 1
    return {char,x:r.x+dx,y:r.y+dy,opacity:r.fade?Math.min(reveal,left/r.fade):1,reveal}
  })
}))
function startDrag(event,layout) {
  const target=event.currentTarget
  const rect=target.ownerSVGElement.getBoundingClientRect()
  const x=event.clientX, y=event.clientY
  target.setPointerCapture(event.pointerId)
  target.onpointermove=e=>{
    const px=(layout.x-(layout.inset || 0))/layout.width+(e.clientX-x)/rect.width
    const py=layout.y/layout.height+(e.clientY-y)/rect.height
    emit('move',{ x:Math.min(100,Math.max(0,Math.round(px*100))), y:Math.min(100,Math.max(0,Math.round(py*100))) })
  }
  target.onlostpointercapture=()=>{target.onpointermove=null}
}
</script>

<template>
  <div v-if="style && cues.length" class="film-preview-captions" :style="style">
    <svg v-if="cues[0].layout" class="film-caption-layer" :viewBox="'0 0 '+cues[0].layout.width+' '+cues[0].layout.height">
      <g v-for="({layout:r,id:key,trackId},k) in cues" :key="key" :fill="r.style.color"
        :font-family="captionFonts[r.style.font].slice(1).join(',')" :font-size="r.size" :font-weight="r.style.bold?700:400"
        text-anchor="middle" dominant-baseline="central" paint-order="stroke" stroke="#06090bca" stroke-linejoin="round"
        :stroke-width="2*r.style.outline" :fill-opacity="r.style.opacity"
        :style="{filter:r.style.shadow?'drop-shadow('+(r.style.shadowBlur?0:r.style.shadow)+'px '+r.style.shadow+'px '+r.style.shadowBlur+'px #000c)':''}">
        <g v-for="(g,i) in glyphs[k]" :key="i" :opacity="g.opacity">
          <clipPath v-if="r.style.animation==='write'" :id="id+'-'+k+'-'+i">
            <rect :x="g.x-r.size*.65" :y="g.y-r.size*.65" :width="r.size*1.3" :height="r.size*1.3*g.reveal" />
          </clipPath>
          <text :x="g.x" :y="g.y" :clip-path="r.style.animation==='write'?'url(#'+id+'-'+k+'-'+i+')':undefined">{{ g.char }}</text>
        </g>
        <rect v-if="editing && trackId===editing" class="film-caption-handle" :x="r.x-r.w/2-6" :y="r.y-r.h/2-6"
          :width="r.w+12" :height="r.h+12" rx="6" @pointerdown.stop.prevent="startDrag($event,r)" @click.stop />
      </g>
    </svg>
    <div v-else class="film-preview-caption-stack">
      <div v-for="cue in cues" :key="cue.id">
        <span v-for="(line, index) in lines(cue)" :key="index" :class="{ 'is-translation': isTranslation(line, index) }">{{ line }}</span>
      </div>
    </div>
  </div>
</template>
