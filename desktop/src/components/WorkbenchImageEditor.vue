<script setup>
import { useImageComposite } from '@/composables/image/useImageComposite.js'
import { useImageSelection } from '@/composables/image/useImageSelection.js'
import { useImageLayers } from '@/composables/image/useImageLayers.js'
import { useImageRegions } from '@/composables/image/useImageRegions.js'
import { useImageFiles } from '@/composables/image/useImageFiles.js'
import { useImageDrawing } from '@/composables/image/useImageDrawing.js'

import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
import WorkbenchFilterDialog from './WorkbenchFilterDialog.vue'
import { filters } from '@/utils/imageFilters.js'
const props = defineProps({ source: { type: Object, required: true }, busy: Boolean, fetchImage: Function, removeBackground: Function })
const emit = defineEmits(['close', 'save', 'ai'])
const canvas = ref(null), fileInput = ref(null), viewport = ref(null), fileMode=ref('import')
const layers = ref([]), activeId = ref(''), tool = ref('move'), menu = ref(''), error = ref('')
const width = ref(1536), height = ref(1024), zoom = ref(.6), foreground = ref('#ff6b35'), brushSize = ref(12)
const brightness = ref(100), contrast = ref(100), saturation = ref(100), blur = ref(0)
const text = ref('文字'), fontSize = ref(48), selection = ref(null), pan = ref({ x: 0, y: 0 })
const history = ref([]), future = ref([]), localUrls = []
const filterDialog = ref(null), editing = ref(false), documentDialog = ref(null), documentName = ref(props.source.name || '未命名')
const background=ref('#ffffff'), transparentGrid=ref(true), clipboard=ref(null), selectedLayerIds=ref([]), lastSelection=ref(null)
const toolMenu=ref(''), selectionMode=ref('rectangle'), shapeMode=ref('rectangle'), tolerance=ref(30), brushMode=ref('brush'), cloneOrigin=ref(null)
const sizeForm=ref({width:1536,height:1024,anchor:'center',format:'image/png',quality:.92})
const toolPopup=ref({x:0,y:0})
let frame = 0
const activeLayer = computed(() => layers.value.find(layer => layer.id === activeId.value))
const surface = { canvas, layers, activeId, activeLayer, width, height, error, editing, selection, selectedLayerIds, lastSelection }
const layerActions = { checkpoint, createLayer, draw }
const paintTools = {
  tool,
  menu,
  toolMenu,
  zoom,
  foreground,
  brushSize,
  text,
  fontSize,
  pan,
  background,
  selectionMode,
  shapeMode,
  tolerance,
  brushMode,
  cloneOrigin,
}
const { composite, localPixels, image, imageCache } = useImageComposite(surface, {
  props,
  brightness,
  contrast,
  saturation,
  blur,
  localUrls,
})
const { deselect, selectionPixels, localSelectionMask, modifySelection, copySelection, pasteSelection, objectSelection } =
  useImageSelection(surface, layerActions, { props, localUrls, clipboard, image, localPixels, filterWorker })
const {
  selectLayer,
  groupLayers,
  ungroupLayers,
  mergeLayers,
  fillLayer,
  clippingMask,
  addLayer,
  duplicateLayer,
  deleteLayer,
  flip,
  layerOrder,
  layerMask,
  loadLayerSelection,
  normalizeLayer,
} = useImageLayers(surface, layerActions, { composite, localSelectionMask })
const { removeConnectedBackground, fillConnectedRegion } = useImageRegions(surface, layerActions, paintTools, { selectionPixels })
const { importFile, exportImage } = useImageFiles(layerActions, {
  props,
  emit,
  fileMode,
  error,
  localUrls,
  documentName,
  background,
  image,
  composite,
  flatten,
  fitCanvas,
})
const { pointerDown, pointerMove, pointerUp } = useImageDrawing(surface, layerActions, paintTools, {
  props,
  viewport,
  imageCache,
  localPixels,
  selectionPixels,
  localSelectionMask,
  removeConnectedBackground,
  objectSelection,
  fillConnectedRegion,
  exportImage,
})
const tools = [['move','移动','V','↖'],['select','矩形选框','M','□'],['wand','魔棒','W','⚒'],['ai','AI 创作','J','✧'],['crop','裁剪','C','⌗'],['eyedropper','吸管','I','♢'],['brush','画笔','B','╱'],['eraser','橡皮擦','E','▱'],['dodge','减淡','','☀'],['heal','污点修复画笔','','▤'],['fill','油漆桶','G','◒'],['gradient','渐变','Shift+G','◩'],['text','文字','T','T'],['shape','矩形','U','▭'],['hand','抓手','H','✋'],['zoom','缩放','Z','⊕']]
const toolGroups={select:[['rectangle','矩形选框'],['ellipse','椭圆选框'],['polygon','多边形套索']],wand:[['wand','魔棒'],['object','对象选择'],['quick','快速选择']],dodge:[['dodge','减淡'],['burn','加深']],heal:[['heal','污点修复画笔'],['clone','仿制图章']],shape:[['rectangle','矩形'],['ellipse','椭圆']]}
function chooseToolVariant(group,value){tool.value=group;toolMenu.value='';if(group==='select')selectionMode.value=value;else if(group==='shape')shapeMode.value=value;else brushMode.value=value}
function capture() { return JSON.stringify({ layers: layers.value, width: width.value, height: height.value, activeId: activeId.value, brightness: brightness.value, contrast: contrast.value, saturation: saturation.value, blur: blur.value }) }
function checkpoint() { history.value.push(capture()); if (history.value.length > 40) history.value.shift(); future.value = [] }
function restore(value) { const saved = JSON.parse(value); layers.value = saved.layers; width.value = saved.width; height.value = saved.height; activeId.value = saved.activeId; selectedLayerIds.value=[saved.activeId];brightness.value = saved.brightness; contrast.value = saved.contrast; saturation.value = saved.saturation; blur.value = saved.blur; selection.value = null; draw() }
function undo() { if (!history.value.length) return; future.value.push(capture()); restore(history.value.pop()) }
function redo() { if (!future.value.length) return; history.value.push(capture()); restore(future.value.pop()) }
function createLayer(type, values = {}) {
  const layer = { id: crypto.randomUUID(), name: type === 'text' ? '文字' : type === 'paint' ? '绘画图层' : '图层', type, x: 0, y: 0, width: width.value, height: height.value, rotation: 0, opacity: 1, visible: true, locked: false, ...values }
  layers.value.push(layer); activeId.value = layer.id; selectedLayerIds.value=[layer.id];draw(); return layer
}
function draw() { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => composite().catch(reason => { error.value = reason.message })) }
function filterWorker(image,id,parameters) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('../workers/imageFilter.js',import.meta.url),{type:'module'})
    const timer=setTimeout(()=>{worker.terminate();reject(new Error('图片处理超时，请减小半径后重试'))},120000)
    const finish=()=>{clearTimeout(timer);worker.terminate()}
    worker.onmessage=({data})=>{finish();data.error?reject(new Error(data.error)):resolve(data.result)}
    worker.onerror=()=>{finish();reject(new Error('图片处理失败，请重试'))}
    const copy=new Uint8ClampedArray(image.data);worker.postMessage({image:{width:image.width,height:image.height,data:copy},id,parameters:JSON.parse(JSON.stringify(parameters))},[copy.buffer])
  })
}
async function openFilter(id='brightness') {
  menu.value='';if(!activeLayer.value||activeLayer.value.locked)return
  try{if(activeLayer.value.type==='group')await mergeLayers('selected');const image=await localPixels(activeLayer.value);filterDialog.value={image,id,layerId:activeId.value}}catch(reason){error.value=reason.message}
}
async function applyFilter({id,parameters}) {
  editing.value=true
  try{
    const layer=layers.value.find(item=>item.id===filterDialog.value.layerId),original=filterDialog.value.image,result=await filterWorker(original,id,parameters)
    const target=document.createElement('canvas');target.width=result.width;target.height=result.height
    if(selection.value){const mask=await selectionPixels(),a=layer.rotation*Math.PI/180,cos=Math.cos(a),sin=Math.sin(a);for(let y=0;y<result.height;y++)for(let x=0;x<result.width;x++){const dx=(layer.flipX?result.width-x-1:x)-result.width/2,dy=(layer.flipY?result.height-y-1:y)-result.height/2,wx=Math.round(layer.x+result.width/2+dx*cos-dy*sin),wy=Math.round(layer.y+result.height/2+dx*sin+dy*cos),mix=wx<0||wy<0||wx>=width.value||wy>=height.value?0:mask[(wy*width.value+wx)*4+3]/255,i=(y*result.width+x)*4;for(let c=0;c<4;c++)result.data[i+c]=original.data[i+c]*(1-mix)+result.data[i+c]*mix}}
    target.getContext('2d').putImageData(new ImageData(result.data,result.width,result.height),0,0)
    checkpoint();Object.assign(layer,{type:'image',src:target.toDataURL('image/png'),base:null,strokes:[]});filterDialog.value=null;draw()
  }catch(reason){error.value=reason.message}finally{editing.value=false}
}
async function removeLayerBackground(){
  menu.value='';const layer=activeLayer.value;if(!layer||layer.locked)return
  if(!props.removeBackground){error.value='抠图服务暂不可用';return}
  editing.value=true;error.value=''
  try{const pixels=await localPixels(layer),target=document.createElement('canvas');target.width=pixels.width;target.height=pixels.height;target.getContext('2d').putImageData(pixels,0,0);const blob=await new Promise(resolve=>target.toBlob(resolve,'image/png')),result=await props.removeBackground(new File([blob],'cutout.png',{type:'image/png'})),url=URL.createObjectURL(result);localUrls.push(url);await image(url);checkpoint();Object.assign(layer,{type:'image',src:url,base:null,strokes:[]});draw()}catch(reason){error.value=reason.message}finally{editing.value=false}
}
function openDocumentDialog(kind){menu.value='';sizeForm.value={width:width.value,height:height.value,anchor:'center',format:'image/png',quality:.92,amount:8};documentDialog.value=kind}
async function applyDocumentDialog(){
  const kind=documentDialog.value,w=Math.round(Number(sizeForm.value.width)),h=Math.round(Number(sizeForm.value.height))
  if(['new','canvas','image','export'].includes(kind)&&(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>4096||h>4096)){error.value='宽度和高度须在 1—4096 像素之间';return}
  if(kind==='export'){await exportImage(false,sizeForm.value);documentDialog.value=null;return}
  if(['expand','contract','feather'].includes(kind)){await modifySelection(kind,Number(sizeForm.value.amount));documentDialog.value=null;return}
  checkpoint()
  if(kind==='new'){width.value=w;height.value=h;layers.value=[];createLayer('paint',{name:'背景',strokes:[]});brightness.value=contrast.value=saturation.value=100;blur.value=0}
  else if(kind==='canvas'){const dx=sizeForm.value.anchor==='center'?(w-width.value)/2:0,dy=sizeForm.value.anchor==='center'?(h-height.value)/2:0;layers.value.forEach(layer=>{layer.x+=dx;layer.y+=dy});width.value=w;height.value=h}
  else if(kind==='image'){const sx=w/width.value,sy=h/height.value;layers.value.forEach(layer=>{layer.x*=sx;layer.y*=sy;layer.width*=sx;layer.height*=sy;if(layer.fontSize)layer.fontSize*=sy;for(const stroke of layer.strokes||[]){stroke.size*=Math.sqrt(sx*sy);stroke.points.forEach(p=>{p.x*=sx;p.y*=sy})}if(layer.maskRect){layer.maskRect.x*=sx;layer.maskRect.y*=sy;layer.maskRect.width*=sx;layer.maskRect.height*=sy}});width.value=w;height.value=h}
  selection.value=null;documentDialog.value=null;await nextTick();fitCanvas();draw()
}
function transformCanvas(action){
  checkpoint();const w=width.value,h=height.value
  for(const layer of layers.value){
    const cx=layer.x+layer.width/2,cy=layer.y+layer.height/2
    if(action==='horizontal'){layer.x=w-layer.x-layer.width;layer.flipX=!layer.flipX;layer.rotation=-layer.rotation}
    else if(action==='vertical'){layer.y=h-layer.y-layer.height;layer.flipY=!layer.flipY;layer.rotation=-layer.rotation}
    else{const degrees=Number(action),a=degrees*Math.PI/180,newW=Math.abs(degrees)===90?h:w,newH=Math.abs(degrees)===90?w:h;layer.x=newW/2+(cx-w/2)*Math.cos(a)-(cy-h/2)*Math.sin(a)-layer.width/2;layer.y=newH/2+(cx-w/2)*Math.sin(a)+(cy-h/2)*Math.cos(a)-layer.height/2;layer.rotation+=degrees}
  }
  if(Math.abs(Number(action))===90){width.value=h;height.value=w}
  selection.value=null;draw();nextTick(fitCanvas)
}
async function flatten(src, dimensions) { layers.value = []; width.value = dimensions.width; height.value = dimensions.height; brightness.value=contrast.value=saturation.value=100;blur.value=0;createLayer('image', { src, name:documentName.value || '图片' }); await nextTick(); draw() }
async function crop() {
  const region = selection.value; if (!region || region.width < 1 || region.height < 1) return
  try { checkpoint(); const output = document.createElement('canvas'); output.width = Math.round(region.width); output.height = Math.round(region.height); output.getContext('2d').drawImage(canvas.value, region.x,region.y,region.width,region.height,0,0,output.width,output.height); await flatten(output.toDataURL('image/png'),output); selection.value = null } catch(reason) { error.value = reason.message }
}
function fitCanvas() { zoom.value=Math.max(.05,Math.min(1,(viewport.value.clientWidth-60)/width.value,(viewport.value.clientHeight-60)/height.value));pan.value={x:0,y:0} }
function menuAction(action) {menu.value='';action()}
const menuItems=computed(()=>({
  文件:[['新建…',()=>openDocumentDialog('new')],['打开…',()=>{fileMode.value='open';fileInput.value.click()}],['导出为… ⌘+Shift+E',()=>openDocumentDialog('export')]],
  编辑:[['撤销 ⌘Z',undo,!history.value.length],['重做 ⇧⌘Z',redo,!future.value.length],['剪切 ⌘+X',()=>copySelection(true),!selection.value||activeLayer.value?.locked],['拷贝 ⌘+C',()=>copySelection(),!selection.value],['粘贴 ⌘+V',pasteSelection,!clipboard.value]],
  图像:[['画布大小…',()=>openDocumentDialog('canvas')],['图像大小…',()=>openDocumentDialog('image')],['顺时针旋转 90°',()=>transformCanvas(90)],['逆时针旋转 90°',()=>transformCanvas(-90)],['旋转 180°',()=>transformCanvas(180)],['水平翻转画布',()=>transformCanvas('horizontal')],['垂直翻转画布',()=>transformCanvas('vertical')]],
  图层:[['图层编组 ⌘+G',groupLayers,!activeLayer.value],['取消分组 ⌘+Shift+G',ungroupLayers,activeLayer.value?.type!=='group'],['合并图层 ⌘+E',()=>mergeLayers('selected')],['向下合并',()=>mergeLayers('down'),layers.value.indexOf(activeLayer.value)<1],['合并可见图层',()=>mergeLayers('visible')],['新建图层',addLayer],['新建填充图层（白色）…',()=>fillLayer('#fff')],['新建填充图层（颜色）…',()=>fillLayer(foreground.value)],['复制图层',duplicateLayer],['删除图层',deleteLayer,!activeLayer.value||activeLayer.value.locked],['水平翻转图层',()=>flip('horizontal')],['垂直翻转图层',()=>flip('vertical')],[activeLayer.value?.clipToBelow?'释放剪贴蒙版 ⌘+Option+G':'创建剪贴蒙版 ⌘+Option+G',clippingMask,layers.value.indexOf(activeLayer.value)<1],['添加蒙版',layerMask]],
  选择:[['全部 ⌘+A',()=>selection.value={x:0,y:0,width:width.value,height:height.value}],['取消选择 ⌘+D',deselect,!selection.value],['重新选择 ⌘+Shift+D',()=>selection.value=lastSelection.value?JSON.parse(JSON.stringify(lastSelection.value)):null,!lastSelection.value],['反选 ⌘+Shift+I',()=>selection.value=selection.value?{...selection.value,inverted:!selection.value.inverted}:{x:0,y:0,width:width.value,height:height.value}],['载入图层选区',loadLayerSelection,!activeLayer.value],['修改 › 扩展…',()=>openDocumentDialog('expand'),!selection.value],['修改 › 收缩…',()=>openDocumentDialog('contract'),!selection.value],['修改 › 羽化…',()=>openDocumentDialog('feather'),!selection.value]],
  滤镜:[['滤镜库… ⌘+F',()=>openFilter()],...['brightness','levels','curves','hsl','balance','gaussian','motion','unsharp','edges','emboss','oil','outline','clouds','flare'].map(id=>[`${filters.find(item=>item.id===id).name}…`,()=>openFilter(id)])],
  视图:[['按屏幕大小缩放',fitCanvas],['实际像素',()=>zoom.value=1],[`透明网格：${transparentGrid.value?'深色':'浅色'}`,()=>transparentGrid.value=!transparentGrid.value]],
  AI:[['AI 改图 J',()=>exportImage('ai')],['AI 生图 Shift+J',()=>exportImage('ai',{aiMode:'generate'})],['AI 抠图 K',removeLayerBackground]],
}))
function showToolMenu(event,id){if(!toolGroups[id])return;event.preventDefault();toolMenu.value=toolMenu.value===id?'':id;toolPopup.value={x:Math.min(innerWidth-200,event.clientX+16),y:Math.max(8,Math.min(innerHeight-150,event.clientY))}}
function keyboard(event) {
  if(filterDialog.value||documentDialog.value||editing.value||/INPUT|TEXTAREA|SELECT/.test(event.target.tagName))return
  const key=event.key.toLowerCase(),command=event.ctrlKey||event.metaKey
  if(command&&event.altKey&&key==='g'){event.preventDefault();clippingMask();return}
  if(command){const actions={z:()=>event.shiftKey?redo():undo(),x:()=>copySelection(true),c:()=>copySelection(),v:pasteSelection,a:()=>selection.value={x:0,y:0,width:width.value,height:height.value},d:()=>event.shiftKey?selection.value=lastSelection.value:deselect(),g:()=>event.shiftKey?ungroupLayers():groupLayers(),e:()=>event.shiftKey?openDocumentDialog('export'):mergeLayers('selected'),f:()=>openFilter(),i:()=>{if(event.shiftKey&&selection.value)selection.value={...selection.value,inverted:!selection.value.inverted}}};if(actions[key]){event.preventDefault();actions[key]();return}}
  if(key==='escape'){if(toolMenu.value||menu.value){event.preventDefault();event.stopPropagation()}toolMenu.value='';menu.value='';return}
  if(key==='delete'||key==='backspace'){event.preventDefault();selection.value?copySelection(true):deleteLayer();return}
  if(key==='x'){[foreground.value,background.value]=[background.value,foreground.value];return}
  if(key==='d'){foreground.value='#000000';background.value='#ffffff';return}
  if(key==='l'){tool.value='select';selectionMode.value='polygon';return}
  if(key==='o'||key==='q'){tool.value='wand';brushMode.value=key==='o'?'object':'quick';return}
  if(key==='s'){tool.value='heal';brushMode.value='clone';return}
  if(key==='k'){removeLayerBackground();return}
  if(key==='j'&&event.shiftKey){exportImage('ai',{aiMode:'generate'});return}
  if(key==='m'&&event.shiftKey){tool.value='select';selectionMode.value='ellipse';return}
  const found=tools.find(item=>item[2].toLowerCase()===(event.shiftKey?'shift+':'')+key)
  if(found){event.preventDefault();tool.value=found[0];if(found[0]==='wand')brushMode.value='wand'}
}
watch([layers,brightness,contrast,saturation,blur],draw,{deep:true})
onMounted(async()=>{document.addEventListener('keydown',keyboard,true);try{if(!props.source.url){createLayer('paint',{name:'背景',width:width.value,height:height.value,strokes:[]});await nextTick();fitCanvas();draw();return}const img=await image(props.source.url);const scale=Math.min(1,4096/img.width,4096/img.height);width.value=Math.round(img.width*scale);height.value=Math.round(img.height*scale);createLayer('image',{src:props.source.url,name:props.source.name||'背景'});await nextTick();zoom.value=Math.min(.8,(viewport.value.clientWidth-80)/width.value,(viewport.value.clientHeight-80)/height.value);draw()}catch(reason){error.value=reason.message}})
onBeforeUnmount(()=>{document.removeEventListener('keydown',keyboard,true);cancelAnimationFrame(frame);localUrls.forEach(url=>URL.revokeObjectURL(url))})
</script>
<template>
  <WorkbenchOverlay title="图片编辑" kind="fullscreen" :busy="busy || editing" @close="$emit('close')">
    <template #heading>
    <input v-model="documentName" class="wb-editor-document-name" aria-label="图片名称" maxlength="100" />
    <div class="wb-editor-top-actions">
    <button type="button" @click="exportImage('ai')">AI 助手</button>
    <button type="button" @click="exportImage()">下载</button>
    <button type="button" @click="fileMode='import';fileInput.click()">导入文件</button>
    <button class="primary" type="button" :disabled="busy || editing" @click="exportImage(true)">{{ busy?'保存中…':'保存图片' }}</button>
  </div>
  </template>
    <input ref="fileInput" type="file" accept="image/*" hidden @change="importFile" />
    <nav class="wb-image-menubar" aria-label="图片菜单">
      <div v-for="name in Object.keys(menuItems)" :key="name" data-wb-menu>
      <button type="button" :aria-expanded="menu===name" @click="menu=menu===name?'':name">{{ name }}</button>
      <div v-if="menu===name" class="wb-dropdown" role="menu">
      <button v-for="item in menuItems[name]" :key="item[0]" role="menuitem" type="button" :disabled="editing || !!item[2]" @click="menuAction(item[1])">{{ item[0] }}</button>
    </div>
    </div>
      <span>{{ documentName }} · {{ width }} × {{ height }}</span>
    </nav>
    <div class="wb-image-options">
      <strong>{{ tools.find(item=>item[0]===tool)?.[1] }}</strong>
      <template v-if="['brush','eraser','dodge','heal'].includes(tool) || (tool==='wand' && brushMode==='quick')">
      <label>大小<input v-model.number="brushSize" type="number" min="1" max="300" /></label>
    </template>
      <template v-if="tool==='wand'">
      <label>容差<input v-model.number="tolerance" type="number" min="1" max="255" /></label>
    </template>
      <template v-if="tool==='text'">
      <input v-model="text" aria-label="文字内容" />
      <label>字号<input v-model.number="fontSize" type="number" min="8" max="300" /></label>
    </template>
      <button v-if="selection && tool==='crop'" class="primary" type="button" @click="crop">应用裁剪</button>
      <label class="wb-image-zoom">缩放<input :value="Math.round(zoom*100)" type="number" min="5" max="400" @change="zoom=Math.max(.05,Math.min(4,Number($event.target.value)/100))" />%</label>
    </div>
    <p v-if="editing && !filterDialog" class="wb-editor-processing" role="status">正在处理图片…</p>
      <p v-if="error || source.saveError" class="wb-error" role="alert">{{ error || source.saveError }}</p>
      <div class="wb-image-editor">
      <aside class="wb-image-tools" aria-label="图片工具">
      <button v-for="item in tools" :key="item[0]" :class="{active:tool===item[0],'has-variants':!!toolGroups[item[0]]}" :aria-label="`${item[1]}${item[2]?`（${item[2]}）`:''}`" :aria-haspopup="toolGroups[item[0]]?'menu':undefined" :title="`${item[1]} ${item[2]}`" type="button" :disabled="editing" @click="tool=item[0]" @contextmenu="showToolMenu($event,item[0])">{{ item[3] }}<span v-if="toolGroups[item[0]]" @click.stop="showToolMenu($event,item[0])">▸</span></button>
      <input v-model="foreground" type="color" aria-label="前景色" />
      <input v-model="background" type="color" aria-label="背景色" />
      <button type="button" aria-label="交换前景背景色" @click="[foreground,background]=[background,foreground]">⇄</button>
      <button type="button" aria-label="重置颜色" @click="foreground='#000000';background='#ffffff'">◐</button>
    </aside>
      <div ref="viewport" class="wb-image-viewport" @pointerdown.self="menu=''" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="pointerUp">
      <div class="wb-image-artboard" :class="{'is-dark-grid':transparentGrid}" :style="{width:`${width*zoom}px`,height:`${height*zoom}px`,transform:`translate(${pan.x}px,${pan.y}px)`}">
      <canvas ref="canvas" :style="{width:'100%',height:'100%',cursor:tool==='hand'?'grab':tool==='move'?'move':'crosshair'}" @pointerdown.prevent="pointerDown"></canvas>
      <div v-if="selection" class="wb-image-selection" :class="{'is-ellipse':selection.kind==='ellipse','is-inverted':selection.inverted,'is-mask':!!selection.mask}" :style="{left:`${selection.x*zoom}px`,top:`${selection.y*zoom}px`,width:`${selection.width*zoom}px`,height:`${selection.height*zoom}px`,maskImage:selection.mask?`url(${selection.mask})`:undefined,maskSize:'100% 100%',clipPath:selection.points?.length?`polygon(${selection.points.map(p=>`${(p.x-selection.x)/Math.max(1,selection.width)*100}% ${(p.y-selection.y)/Math.max(1,selection.height)*100}%`).join(',')})`:undefined}">
    </div>
    </div>
    </div>
      <aside class="wb-image-inspector" :inert="editing">
      <details open>
      <summary>属性</summary>
      <template v-if="activeLayer">
      <label>名称<input v-model="activeLayer.name" @focus="checkpoint" /></label>
      <div class="wb-transform-fields">
      <label v-for="[key,name] in [['x','X'],['y','Y'],['width','W'],['height','H'],['rotation','旋转角度']]" :key="key">{{ name }}<input v-model.number="activeLayer[key]" type="number" @focus="checkpoint" @change="normalizeLayer" /></label>
    </div>
      <label v-if="activeLayer.type==='text'">文本<input v-model="activeLayer.text" @focus="checkpoint" /></label>
    </template></details>
      <details open>
      <summary>图层</summary>
      <label v-if="activeLayer">混合模式<select v-model="activeLayer.blend" @focus="checkpoint">
      <option value="source-over">正常</option>
      <option value="multiply">正片叠底</option>
      <option value="screen">滤色</option>
      <option value="overlay">叠加</option>
      <option value="darken">变暗</option>
      <option value="lighten">变亮</option></select></label>
      <label v-if="activeLayer">不透明度<input v-model.number="activeLayer.opacity" type="range" min="0" max="1" step=".01" @pointerdown="checkpoint" /></label>
      <div class="wb-image-layer-list">
      <button v-for="layer in [...layers].reverse()" :key="layer.id" :class="{active:activeId===layer.id || selectedLayerIds.includes(layer.id)}" :style="layer.groupId?{paddingLeft:'24px'}:undefined" type="button" @click="selectLayer(layer,$event)">
      <span @click.stop="checkpoint();layer.visible=!layer.visible">{{ layer.visible?'◉':'○' }}</span>
      <strong>{{ layer.type==='group'?'▱ ':'' }}{{ layer.name }}</strong>
      <span @click.stop="layer.locked=!layer.locked">{{ layer.locked?'▣':'□' }}</span></button>
    </div>
      <nav>
      <button type="button" aria-label="图层编组" @click="groupLayers">▱</button>
      <button type="button" aria-label="取消分组" :disabled="activeLayer?.type!=='group'" @click="ungroupLayers">⊟</button>
      <button type="button" aria-label="合并图层" @click="mergeLayers('selected')">▤</button>
      <button type="button" aria-label="新建图层" @click="addLayer">＋</button>
      <button type="button" aria-label="复制图层" @click="duplicateLayer">▣</button>
      <button type="button" aria-label="上移图层" @click="layerOrder(1)">↑</button>
      <button type="button" aria-label="下移图层" @click="layerOrder(-1)">↓</button>
      <button type="button" aria-label="图层蒙版" @click="layerMask">◐</button>
      <button type="button" aria-label="删除图层" @click="deleteLayer">♲</button>
    </nav></details>
      <details>
      <summary>滤镜</summary>
      <button type="button" @click="openFilter()">滤镜库…</button>
      <label>亮度<input v-model.number="brightness" type="range" min="0" max="200" @pointerdown="checkpoint" /></label>
      <label>对比度<input v-model.number="contrast" type="range" min="0" max="200" @pointerdown="checkpoint" /></label>
      <label>饱和度<input v-model.number="saturation" type="range" min="0" max="200" @pointerdown="checkpoint" /></label>
      <label>模糊<input v-model.number="blur" type="range" min="0" max="20" @pointerdown="checkpoint" /></label></details>
      <details>
      <summary>历史记录</summary>
      <button type="button" :disabled="!history.length" @click="undo">撤销</button>
      <button type="button" :disabled="!future.length" @click="redo">重做</button>
      <span>{{ history.length }} 个编辑步骤</span></details>
    </aside>
    </div>
  </WorkbenchOverlay>
  <Teleport to="body">
    <div v-if="toolMenu" class="wb-image-tool-dropdown" :style="{left:`${toolPopup.x}px`,top:`${toolPopup.y}px`}" role="menu" aria-label="工具分组">
    <button v-for="item in toolGroups[toolMenu]" :key="item[0]" role="menuitem" type="button" @click="chooseToolVariant(toolMenu,item[0])">{{ item[1] }}</button>
  </div></Teleport>
  <WorkbenchFilterDialog v-if="filterDialog" :image="filterDialog.image" :initial="filterDialog.id" :busy="editing" @close="filterDialog=null" @apply="applyFilter" />
  <WorkbenchOverlay v-if="documentDialog" :title="({new:'新建图像',canvas:'画布大小',image:'图像大小',export:'导出为',expand:'扩展选区',contract:'收缩选区',feather:'羽化选区'})[documentDialog]" width="440px" :busy="editing" @close="documentDialog=null">
    <div class="wb-image-document-form">
    <template v-if="['expand','contract','feather'].includes(documentDialog)">
    <label class="wb-field">半径（像素）<input v-model.number="sizeForm.amount" autofocus type="number" min="1" max="40" /></label>
  </template>
    <template v-else>
    <label class="wb-field">宽度（像素）<input v-model.number="sizeForm.width" type="number" min="1" max="4096" /></label>
    <label class="wb-field">高度（像素）<input v-model.number="sizeForm.height" type="number" min="1" max="4096" /></label>
    <label v-if="documentDialog==='canvas'" class="wb-field">定位<select v-model="sizeForm.anchor">
    <option value="center">居中</option>
    <option value="top-left">左上</option></select></label>
    <template v-if="documentDialog==='export'">
    <label class="wb-field">格式<select v-model="sizeForm.format">
    <option value="image/png">PNG</option>
    <option value="image/jpeg">JPEG</option>
    <option value="image/webp">WebP</option></select></label>
    <label v-if="sizeForm.format!=='image/png'" class="wb-field">质量<input v-model.number="sizeForm.quality" type="range" min=".1" max="1" step=".01" /></label>
  </template>
  </template>
    <p v-if="error" class="wb-error" role="alert">{{ error }}</p>
  </div>
    <template #footer>
    <button type="button" @click="documentDialog=null">取消</button>
    <button class="primary" type="button" :disabled="editing" @click="applyDocumentDialog">{{ documentDialog==='export'?'导出':'确定' }}</button>
  </template></WorkbenchOverlay>
</template>
