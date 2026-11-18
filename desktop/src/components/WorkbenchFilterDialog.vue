<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
import { applyImageFilter, filterCatalog, filterDefaults, filters, parseFilterPreset } from '@/utils/imageFilters.js'
const props=defineProps({image:{type:Object,required:true},initial:{type:String,default:'brightness'},busy:Boolean})
const emit=defineEmits(['close','apply'])
const category=ref(Object.keys(filterCatalog).find(key=>filterCatalog[key].some(item=>item[0]===props.initial))||'调整')
const selected=ref(props.initial),parameters=ref(filterDefaults(props.initial)),preview=ref(true),compare=ref(false),before=ref(false)
const canvas=ref(null),importInput=ref(null),error=ref(''),presetName=ref(''),naming=ref(false),presets=ref([])
const histogram=ref('')
const current=computed(()=>filters.find(item=>item.id===selected.value)||{id:selected.value,name:presetName.value||'导入预设',parameters:[]})
const list=computed(()=>category.value==='预设'?presets.value:filterCatalog[category.value].map(([id,name])=>({id,name})))
let original
let curveKey=''
function curvePoint(event){if(event.type==='pointerdown'){event.currentTarget.setPointerCapture(event.pointerId);const rect=event.currentTarget.getBoundingClientRect(),x=(event.clientX-rect.left)/rect.width*255;curveKey=x<96?'shadows':x<160?'midtones':'highlights'}if(!curveKey)return;const rect=event.currentTarget.getBoundingClientRect();parameters.value[curveKey]=Math.max(0,Math.min(255,Math.round(255-(event.clientY-rect.top)/rect.height*255)))}
function endCurve(){curveKey=''}
function choose(item){selected.value=item.id;parameters.value={...filterDefaults(item.id),...item.parameters};presetName.value=item.name;error.value=''}
function render(){
  if(!original||!canvas.value)return
  try{
    error.value=''
    const context=canvas.value.getContext('2d'),result=preview.value&&!before.value?applyImageFilter(original,selected.value,parameters.value):original
    context.putImageData(new ImageData(new Uint8ClampedArray(result.data),result.width,result.height),0,0)
    if(compare.value&&preview.value&&!before.value)context.putImageData(new ImageData(original.data.slice(),original.width,original.height),0,0,0,0,Math.floor(original.width/2),original.height)
  }catch(reason){error.value=reason.message}
}
function storePreset(){
  if(!presetName.value.trim())return
  try{const next=[{id:selected.value,name:presetName.value.trim(),parameters:JSON.parse(JSON.stringify(parameters.value))},...presets.value].slice(0,50);localStorage.setItem('story_image_filter_presets',JSON.stringify(next));presets.value=next;naming.value=false;category.value='预设'}catch(reason){error.value=`预设未保存：${reason.message}`}
}
async function importPreset(event){
  const file=event.target.files[0];if(!file)return
  try{if(file.size>12*1024*1024)throw new Error('预设文件不能超过 12 MB');const preset=parseFilterPreset(file.name,await file.arrayBuffer());choose(preset);presets.value.unshift(preset);category.value='预设'}catch(reason){error.value=reason.message}finally{event.target.value=''}
}
function exportPreset(){const blob=new Blob([JSON.stringify({id:selected.value,name:current.value.name,parameters:parameters.value},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`${presetName.value||current.value.name}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
watch([selected,parameters,preview,compare,before],render,{deep:true})
onMounted(async()=>{
  try{const saved=JSON.parse(localStorage.getItem('story_image_filter_presets')||'[]');if(Array.isArray(saved))presets.value=saved.filter(item=>item&&typeof item.id==='string'&&item.parameters&&typeof item.name==='string').slice(0,50)}catch{presets.value=[]}
  await nextTick()
  const source=document.createElement('canvas');source.width=props.image.width;source.height=props.image.height;source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(props.image.data),props.image.width,props.image.height),0,0)
  const scale=Math.min(1,460/source.width,260/source.height);canvas.value.width=Math.max(1,Math.round(source.width*scale));canvas.value.height=Math.max(1,Math.round(source.height*scale))
  canvas.value.getContext('2d').drawImage(source,0,0,canvas.value.width,canvas.value.height);original=canvas.value.getContext('2d').getImageData(0,0,canvas.value.width,canvas.value.height);const bins=new Array(256).fill(0);for(let i=0;i<original.data.length;i+=4)if(original.data[i+3])bins[Math.round(original.data[i]*.2126+original.data[i+1]*.7152+original.data[i+2]*.0722)]++;const max=Math.max(1,...bins);histogram.value=bins.map((value,index)=>`${index},${255-value/max*220}`).join(' ');render()
})
</script>
<template>
<WorkbenchOverlay title="滤镜库" width="900px" :busy="busy" @close="emit('close')"><div class="wb-filter-dialog"><nav aria-label="滤镜类别"><button v-for="name in [...Object.keys(filterCatalog),'预设']" :key="name" type="button" :class="{active:category===name}" @click="category=name">{{ name }}</button><input ref="importInput" type="file" accept=".cube,.acv,.json" hidden @change="importPreset" /><button type="button" @click="importInput.click()">⇧ 导入 .cube / .acv / .json</button><button type="button" @click="exportPreset">⇩ 导出预设</button></nav><nav aria-label="滤镜列表"><button v-for="(item,index) in list" :key="`${item.id}:${index}`" :class="{active:selected===item.id && (category!=='预设'||presetName===item.name)}" type="button" @click="choose(item)">{{ item.name }}</button><span v-if="!list.length">暂无预设</span></nav><section><div class="wb-filter-preview"><canvas ref="canvas" aria-label="调整预览"></canvas><i v-if="compare && preview && !before"></i></div><label><input v-model="preview" type="checkbox" />预览调整（关闭查看原图）</label><button type="button" @pointerdown="before=true" @pointerup="before=false" @pointerleave="before=false" @keydown.space.prevent="before=true" @keyup.space="before=false">按住查看调整前</button><label><input v-model="compare" type="checkbox" />左右对比</label><h3>{{ current.name }}</h3><svg v-if="selected==='curves'||selected==='levels'" class="wb-filter-curves" viewBox="0 0 255 255" aria-label="色调曲线" @pointerdown="selected==='curves' && curvePoint($event)" @pointermove="selected==='curves' && $event.buttons && curvePoint($event)" @pointerup="endCurve" @pointercancel="endCurve"><polyline :points="`0,255 ${histogram} 255,255`" fill="currentColor" opacity=".2" /><path d="M64 0v255M128 0v255M192 0v255M0 64h255M0 128h255M0 192h255" stroke="currentColor" opacity=".15" /><polyline v-if="selected==='curves'" :points="`0,255 64,${255-parameters.shadows} 128,${255-parameters.midtones} 192,${255-parameters.highlights} 255,0`" fill="none" stroke="currentColor" stroke-width="2" /><circle v-for="[key,x] in selected==='curves'?[['shadows',64],['midtones',128],['highlights',192]]:[]" :key="key" :cx="x" :cy="255-parameters[key]" r="4" fill="currentColor" /></svg><div class="wb-filter-parameters"><label v-for="item in current.parameters" :key="item.key"><span>{{ item.label }}</span><input v-model.number="parameters[item.key]" type="range" :min="item.min" :max="item.max" :step="item.step" /><input v-model.number="parameters[item.key]" type="number" :aria-label="item.label" :min="item.min" :max="item.max" :step="item.step" /></label></div><div v-if="naming" class="wb-filter-preset-name"><input v-model="presetName" aria-label="预设名称" maxlength="100" @keydown.enter="storePreset" /><button type="button" @click="storePreset">保存</button></div><p v-if="error" class="wb-error" role="alert">{{ error }}</p><footer><button type="button" @click="naming=!naming">♧ 保存预设</button><button type="button" @click="emit('close')">取消</button><button class="primary" type="button" :disabled="busy||!!error" @click="emit('apply',{id:selected,parameters})">{{ busy?'正在应用…':'应用' }}</button></footer></section></div></WorkbenchOverlay>
</template>
