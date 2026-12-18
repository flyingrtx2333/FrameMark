<script setup>
import {computed,ref,watch} from 'vue'
import {readAdjustment,layerDefaults,layerControls} from '../../desktop/film-adjustment.mjs'
const props=defineProps({value:Object,disabled:Boolean})
const emit=defineEmits(['preview','change'])
const draft=ref(null)
watch(()=>props.value,()=>{draft.value=null})
const current=computed(()=>draft.value||readAdjustment(props.value))
function apply(change,commit=true){
  const next={...current.value,...change}
  draft.value=next
  emit('preview',next)
  if(commit)emit('change',next)
}
</script>
<template>
  <details class="film-adjustment">
    <summary>全局调整图层 <small v-if="current">{{ current.enabled ? current.stock+' · '+current.opacity+'%' : '已停用' }}</small></summary>
    <fieldset :disabled="disabled">
      <button v-if="!current" type="button" @click="apply(layerDefaults)">添加图层</button>
      <template v-else>
        <label><input type="checkbox" :checked="current.enabled" @change="apply({enabled:$event.target.checked})" />启用</label>
        <label>胶片规格<select :value="current.stock" @change="apply({stock:$event.target.value})">
          <option v-for="s in ['16mm','35mm','65mm']" :key="s">{{ s }}</option>
        </select></label>
        <label v-for="[k,title,min,max,step] in layerControls" :key="k">
          {{ title }}
          <input type="range" :aria-label="title" :min="min" :max="max" :step="step||1" :value="current[k]"
            @input="apply({[k]:$event.target.valueAsNumber},false)" @change="apply({[k]:$event.target.valueAsNumber})" />
          <output>{{ current[k] }}{{ k==='opacity'||k==='flicker'?'%':'' }}</output>
        </label>
        <label><input type="checkbox" :checked="current.replace" @change="apply({replace:$event.target.checked})" />替代片段饱和度和颗粒</label>
        <label v-if="current.clipIds">{{ current.clipIds.length }} 个片段<button type="button" @click="apply({clipIds:undefined})">扩至全片</button></label>
        <button type="button" @click="draft=null;emit('preview',null);emit('change',null)">移除图层</button>
      </template>
    </fieldset>
  </details>
</template>
