<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { captionFonts, captionPresets, captionStyle } from '../../desktop/film-captions.mjs'
import { captionFaceSides } from '../utils/filmAnalysis.js'

const props = defineProps({ track: Object, cues: Array, clips: Array, ratio: String })
const emit = defineEmits(['change','busy'])
const style = computed(() => captionStyle(props.track.style))
const progress = ref(null)
const error = ref('')
let controller
const ranges = [
  ['size','字号',18,120], ['spacing','字距',0,48], ['outline','描边',0,10], ['shadow','阴影',0,12],
  ['x','水平 %',0,100], ['y','垂直 %',0,100],
]
function change(patch) {
  const moved = ['x','y','vertical'].some(k=>k in patch)
  emit('change',{ style:captionStyle({...style.value,...patch}), ...(moved ? {flipCues:null} : {}) })
}
async function scan() {
  if (controller) return controller.abort()
  controller=new AbortController()
  error.value=''
  progress.value=0
  emit('busy',true)
  try {
    const flipCues=await captionFaceSides(props.clips,props.cues,style.value,props.ratio,controller.signal,p=>{progress.value=p})
    emit('change',{flipCues})
  } catch (reason) {
    if (!controller.signal.aborted) error.value=reason.message
  } finally {
    progress.value=null
    controller=null
    emit('busy',false)
  }
}
onBeforeUnmount(()=>controller?.abort())
</script>

<template>
  <div class="film-caption-controls">
    <fieldset :disabled="progress!=null">
      <select aria-label="字幕预设" value="" @change="change(captionPresets[$event.target.value].style);$event.target.value=''">
        <option disabled value="">套用预设</option>
        <option v-for="(preset,key) in captionPresets" :key="key" :value="key">{{ preset.name }}</option>
      </select>
      <select aria-label="字幕字体" :value="style.font" @change="change({font:$event.target.value})">
        <option v-for="(face,key) in captionFonts" :key="key" :value="key">{{ face[0] }}</option>
      </select>
      <select aria-label="排版" :value="style.vertical?'v':'h'" @change="change({vertical:$event.target.value==='v'})">
        <option value="h">横排</option><option value="v">竖排</option>
      </select>
      <select aria-label="字幕动效" :value="style.animation" @change="change({animation:$event.target.value})">
        <option value="none">无动效</option><option value="fade">淡入淡出</option>
        <option value="letters">逐字浮现</option><option value="write">逐字书写</option>
      </select>
      <input type="color" aria-label="字色" :value="style.color" @input="change({color:$event.target.value})" />
      <label><input type="checkbox" :checked="style.bold" @change="change({bold:$event.target.checked})" />粗体</label>
      <label v-for="[key,label,min,max] in ranges" :key="key">{{ label }}
        <input type="number" :min="min" :max="max" step="any" :value="style[key]" @change="change({[key]:$event.target.valueAsNumber})" />
      </label>
    </fieldset>
    <template v-if="style.vertical && cues.length">
      <button type="button" @click="scan">{{ progress!=null ? '停止 '+progress+'%' : track.flipCues ? '重新避让' : '智能避脸' }}</button>
      <button v-if="track.flipCues && progress==null" type="button" @click="emit('change',{flipCues:null})">取消避让</button>
    </template>
    <span v-if="error" role="alert">{{ error }}</span>
  </div>
</template>
