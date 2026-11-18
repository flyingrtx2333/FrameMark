<script setup>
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
const history = ref([]), future = ref([]), imageCache = new Map(), localUrls = []
const filterDialog = ref(null), editing = ref(false), documentDialog = ref(null), documentName = ref(props.source.name || '未命名')
const background=ref('#ffffff'), transparentGrid=ref(true), clipboard=ref(null), selectedLayerIds=ref([]), lastSelection=ref(null)
const toolMenu=ref(''), selectionMode=ref('rectangle'), shapeMode=ref('rectangle'), tolerance=ref(30), brushMode=ref('brush'), cloneOrigin=ref(null)
const sizeForm=ref({width:1536,height:1024,anchor:'center',format:'image/png',quality:.92})
const toolPopup=ref({x:0,y:0})
let gesture = null, frame = 0
const activeLayer = computed(() => layers.value.find(layer => layer.id === activeId.value))
const tools = [['move','移动','V','↖'],['select','矩形选框','M','□'],['wand','魔棒','W','⚒'],['ai','AI 创作','J','✧'],['crop','裁剪','C','⌗'],['eyedropper','吸管','I','♢'],['brush','画笔','B','╱'],['eraser','橡皮擦','E','▱'],['dodge','减淡','','☀'],['heal','污点修复画笔','','▤'],['fill','油漆桶','G','◒'],['gradient','渐变','Shift+G','◩'],['text','文字','T','T'],['shape','矩形','U','▭'],['hand','抓手','H','✋'],['zoom','缩放','Z','⊕']]
const toolGroups={select:[['rectangle','矩形选框'],['ellipse','椭圆选框'],['polygon','多边形套索']],wand:[['wand','魔棒'],['object','对象选择'],['quick','快速选择']],dodge:[['dodge','减淡'],['burn','加深']],heal:[['heal','污点修复画笔'],['clone','仿制图章']],shape:[['rectangle','矩形'],['ellipse','椭圆']]}
function chooseToolVariant(group,value){tool.value=group;toolMenu.value='';if(group==='select')selectionMode.value=value;else if(group==='shape')shapeMode.value=value;else brushMode.value=value}
function capture() { return JSON.stringify({ layers: layers.value, width: width.value, height: height.value, activeId: activeId.value, brightness: brightness.value, contrast: contrast.value, saturation: saturation.value, blur: blur.value }) }
function checkpoint() { history.value.push(capture()); if (history.value.length > 40) history.value.shift(); future.value = [] }
function restore(value) { const saved = JSON.parse(value); layers.value = saved.layers; width.value = saved.width; height.value = saved.height; activeId.value = saved.activeId; selectedLayerIds.value=[saved.activeId];brightness.value = saved.brightness; contrast.value = saved.contrast; saturation.value = saved.saturation; blur.value = saved.blur; selection.value = null; draw() }
function undo() { if (!history.value.length) return; future.value.push(capture()); restore(history.value.pop()) }
function redo() { if (!future.value.length) return; history.value.push(capture()); restore(future.value.pop()) }
async function image(url) {
  if (imageCache.has(url)) return imageCache.get(url)
  const loading = (async () => {
    let source=url
    if(props.fetchImage && /^https?:/.test(url)) {
      const blob=await props.fetchImage(url);source=URL.createObjectURL(blob);localUrls.push(source)
    }
    return new Promise((resolve,reject)=>{const img=new Image();img.crossOrigin='anonymous';img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('图片加载失败，请检查素材地址后重试'));img.src=source})
  })()
  imageCache.set(url, loading)
  return loading
}
function createLayer(type, values = {}) {
  const layer = { id: crypto.randomUUID(), name: type === 'text' ? '文字' : type === 'paint' ? '绘画图层' : '图层', type, x: 0, y: 0, width: width.value, height: height.value, rotation: 0, opacity: 1, visible: true, locked: false, ...values }
  layers.value.push(layer); activeId.value = layer.id; selectedLayerIds.value=[layer.id];draw(); return layer
}
async function composite(target = canvas.value, sourceLayers = layers.value, dimensions = {width:width.value,height:height.value}, filtered = true, clipping = true) {
  if (!target) return
  target.width = dimensions.width; target.height = dimensions.height
  const ctx = target.getContext('2d'); ctx.clearRect(0, 0, target.width, target.height)
  ctx.filter = filtered ? `brightness(${brightness.value}%) contrast(${contrast.value}%) saturate(${saturation.value}%) blur(${blur.value}px)` : 'none'
  for (const layer of sourceLayers) {
    if (!layer.visible || layer.type==='group') continue
    let parent=layers.value.find(item=>item.id===layer.groupId),groupOpacity=1,visible=true,depth=0
    while(parent&&depth++<layers.value.length){visible&&=parent.visible;groupOpacity*=parent.opacity;parent=layers.value.find(item=>item.id===parent.groupId)}
    if(!visible)continue
    const layerCanvas = document.createElement('canvas'); layerCanvas.width = Math.max(1,layer.width); layerCanvas.height = Math.max(1,layer.height)
    const paint = layerCanvas.getContext('2d')
    if (layer.base) paint.drawImage(await image(layer.base),0,0,layer.width,layer.height)
    ctx.save(); ctx.globalCompositeOperation = layer.blend || 'source-over'; ctx.globalAlpha = layer.opacity*groupOpacity; ctx.translate(layer.x + layer.width / 2, layer.y + layer.height / 2); ctx.rotate(layer.rotation * Math.PI / 180); ctx.scale(layer.flipX ? -1 : 1,layer.flipY ? -1 : 1); ctx.translate(-layer.width / 2, -layer.height / 2)
    if (layer.type === 'image') paint.drawImage(await image(layer.src), 0, 0, layer.width, layer.height)
    else if (layer.type === 'text') { paint.fillStyle = layer.color; paint.font = `${layer.fontSize}px sans-serif`; paint.textBaseline = 'top'; paint.fillText(layer.text, 0, 0) }
    else if (layer.type === 'shape') { paint.fillStyle = layer.color; if(layer.shape==='ellipse'){paint.beginPath();paint.ellipse(layer.width/2,layer.height/2,layer.width/2,layer.height/2,0,0,Math.PI*2);paint.fill()}else paint.fillRect(0, 0, layer.width, layer.height) }
    else if (layer.type === 'gradient') { const gradient = paint.createLinearGradient(layer.from?.x||0,layer.from?.y||0,layer.to?.x??layer.width,layer.to?.y??layer.height); gradient.addColorStop(0, layer.color); gradient.addColorStop(1, layer.endColor||'transparent'); paint.fillStyle = gradient; paint.fillRect(0, 0, layer.width, layer.height) }
    else for (const stroke of layer.strokes || []) {
      const surface=stroke.clip?document.createElement('canvas'):null
      if(surface){surface.width=layerCanvas.width;surface.height=layerCanvas.height}
      const brush=surface?surface.getContext('2d'):paint
      brush.globalCompositeOperation=surface?'source-over':stroke.erase?'destination-out':'source-over';brush.strokeStyle=stroke.color;brush.lineWidth=stroke.size;brush.lineCap='round';brush.lineJoin='round';brush.beginPath()
      stroke.points.forEach((point,index)=>index?brush.lineTo(point.x,point.y):brush.moveTo(point.x,point.y));if(stroke.points.length===1)brush.lineTo(stroke.points[0].x+.01,stroke.points[0].y);brush.stroke()
      if(surface){brush.globalCompositeOperation='destination-in';brush.drawImage(await image(stroke.clip),0,0,layer.width,layer.height);paint.globalCompositeOperation=stroke.erase?'destination-out':'source-over';paint.drawImage(surface,0,0)}
    }
    if(layer.mask){paint.globalCompositeOperation='destination-in';paint.drawImage(await image(layer.mask),0,0,layer.width,layer.height);paint.globalCompositeOperation='source-over'}
    if(layer.clipToBelow&&clipping){
      let index=layers.value.findIndex(item=>item.id===layer.id)-1
      while(index>=0&&layers.value[index].clipToBelow)index--
      const base=layers.value[index]
      if(base){const world=document.createElement('canvas'),mask=document.createElement('canvas');mask.width=layer.width;mask.height=layer.height;await composite(world,base.type==='group'?layers.value.filter(item=>item.groupId===base.id):[base],{width:width.value,height:height.value},false,false);const clip=mask.getContext('2d'),angle=layer.rotation*Math.PI/180,sx=layer.flipX?-1:1,sy=layer.flipY?-1:1,a=sx*Math.cos(angle),b=-sy*Math.sin(angle),c=sx*Math.sin(angle),d=sy*Math.cos(angle),cx=layer.x+layer.width/2,cy=layer.y+layer.height/2;clip.setTransform(a,b,c,d,layer.width/2-a*cx-c*cy,layer.height/2-b*cx-d*cy);clip.drawImage(world,0,0);paint.globalCompositeOperation='destination-in';paint.drawImage(mask,0,0);paint.globalCompositeOperation='source-over'}
    }
    if (layer.maskRect) { ctx.beginPath(); ctx.rect(layer.maskRect.x,layer.maskRect.y,layer.maskRect.width,layer.maskRect.height); ctx.clip() }
    ctx.drawImage(layerCanvas,0,0)
    ctx.restore()
  }
  ctx.filter = 'none'
}
function draw() { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => composite().catch(reason => { error.value = reason.message })) }
async function localPixels(layer) {
  const target=document.createElement('canvas')
  await composite(target,[{...JSON.parse(JSON.stringify(layer)),x:0,y:0,rotation:0,flipX:false,flipY:false,opacity:1,blend:'source-over',visible:true,groupId:null}],layer,false)
  return target.getContext('2d').getImageData(0,0,target.width,target.height)
}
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
function selectedLayers(){return layers.value.filter(item=>(selectedLayerIds.value.length?selectedLayerIds.value:[activeId.value]).includes(item.id))}
function selectLayer(layer,event){if(event?.metaKey||event?.ctrlKey||event?.shiftKey){const ids=new Set(selectedLayerIds.value.length?selectedLayerIds.value:[activeId.value]);ids.has(layer.id)?ids.delete(layer.id):ids.add(layer.id);selectedLayerIds.value=[...ids]}else selectedLayerIds.value=[layer.id];activeId.value=layer.id}
function groupLayers(){const selected=selectedLayers();if(!selected.length)return;checkpoint();const group=createLayer('group',{name:'组',strokes:[]});selected.forEach(item=>item.groupId=group.id);selectedLayerIds.value=[group.id]}
function ungroupLayers(){const group=activeLayer.value;if(group?.type!=='group')return;checkpoint();layers.value.forEach(item=>{if(item.groupId===group.id)delete item.groupId});layers.value=layers.value.filter(item=>item.id!==group.id);activeId.value=layers.value.at(-1)?.id||'';selectedLayerIds.value=[]}
async function mergeLayers(mode='selected'){
  const selected=selectedLayers(),ids=new Set(selected.map(item=>item.id));layers.value.forEach(item=>{if(ids.has(item.groupId))ids.add(item.id)})
  if(mode==='down'){const index=layers.value.indexOf(activeLayer.value);if(index<1)return;ids.add(layers.value[index-1].id)}
  const candidates=mode==='visible'?layers.value.filter(item=>item.visible):layers.value.filter(item=>ids.has(item.id))
  if(!candidates.length)return
  try{const output=document.createElement('canvas');await composite(output,candidates,{width:width.value,height:height.value},false);checkpoint();const insertion=Math.max(...candidates.map(item=>layers.value.indexOf(item)));layers.value=layers.value.filter(item=>!candidates.includes(item));const layer=createLayer('image',{name:'合并图层',src:output.toDataURL('image/png')});layers.value.pop();layers.value.splice(Math.min(insertion,layers.value.length),0,layer);selectedLayerIds.value=[layer.id];draw()}catch(reason){error.value=reason.message}
}
function fillLayer(color){checkpoint();createLayer('shape',{name:'填充图层',color})}
function clippingMask(){const layer=activeLayer.value;if(!layer||layer.locked||layers.value.indexOf(layer)<1)return;checkpoint();layer.clipToBelow=!layer.clipToBelow;draw()}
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
function deselect(){if(selection.value)lastSelection.value=JSON.parse(JSON.stringify(selection.value));selection.value=null}
async function selectionPixels(){
  const target=document.createElement('canvas');target.width=width.value;target.height=height.value;const ctx=target.getContext('2d'),s=selection.value
  ctx.fillStyle='#fff'
  if(!s)ctx.fillRect(0,0,target.width,target.height)
  else{
    const shape=document.createElement('canvas');shape.width=target.width;shape.height=target.height;const paint=shape.getContext('2d');paint.fillStyle='#fff'
    if(s.mask)paint.drawImage(await image(s.mask),0,0)
    else if(s.kind==='ellipse'){paint.beginPath();paint.ellipse(s.x+s.width/2,s.y+s.height/2,s.width/2,s.height/2,0,0,Math.PI*2);paint.fill()}
    else if(s.points?.length){paint.beginPath();s.points.forEach((p,i)=>i?paint.lineTo(p.x,p.y):paint.moveTo(p.x,p.y));paint.closePath();paint.fill()}
    else paint.fillRect(s.x,s.y,s.width,s.height)
    if(s.inverted){ctx.fillRect(0,0,target.width,target.height);ctx.globalCompositeOperation='destination-out'}
    ctx.drawImage(shape,0,0)
  }
  return ctx.getImageData(0,0,target.width,target.height).data
}
async function localSelectionMask(layer){
  if(!selection.value)return null
  const mask=document.createElement('canvas');mask.width=width.value;mask.height=height.value;mask.getContext('2d').putImageData(new ImageData(await selectionPixels(),width.value,height.value),0,0)
  const target=document.createElement('canvas');target.width=layer.width;target.height=layer.height;const ctx=target.getContext('2d'),angle=layer.rotation*Math.PI/180,sx=layer.flipX?-1:1,sy=layer.flipY?-1:1,a=sx*Math.cos(angle),b=-sy*Math.sin(angle),c=sx*Math.sin(angle),d=sy*Math.cos(angle),cx=layer.x+layer.width/2,cy=layer.y+layer.height/2
  ctx.setTransform(a,b,c,d,layer.width/2-a*cx-c*cy,layer.height/2-b*cx-d*cy);ctx.drawImage(mask,0,0)
  return target.toDataURL('image/png')
}
async function modifySelection(kind,radius){
  if(!selection.value)return
  if(!Number.isFinite(radius)||radius<1||radius>40){error.value='选区修改范围须在 1—40 像素之间';return}
  editing.value=true
  try{
    const original=await selectionPixels(),result=await filterWorker({width:width.value,height:height.value,data:original},'gaussian',{radius})
    if(kind!=='feather')for(let i=3;i<result.data.length;i+=4)result.data[i]=result.data[i]>(kind==='expand'?12:242)?255:0
    const target=document.createElement('canvas');target.width=width.value;target.height=height.value;target.getContext('2d').putImageData(new ImageData(result.data,width.value,height.value),0,0)
    lastSelection.value=selection.value;selection.value={x:0,y:0,width:width.value,height:height.value,mask:target.toDataURL('image/png')}
  }catch(reason){error.value=reason.message}finally{editing.value=false}
}
async function copySelection(cut=false){
  if(!selection.value||!activeLayer.value)return
  try{
    const layer=activeLayer.value,pixels=await localPixels(layer),mask=await selectionPixels(),copy=pixels.data.slice(),a=layer.rotation*Math.PI/180,cos=Math.cos(a),sin=Math.sin(a)
    for(let y=0;y<pixels.height;y++)for(let x=0;x<pixels.width;x++){const dx=(layer.flipX?pixels.width-x-1:x)-pixels.width/2,dy=(layer.flipY?pixels.height-y-1:y)-pixels.height/2,wx=Math.round(layer.x+pixels.width/2+dx*cos-dy*sin),wy=Math.round(layer.y+pixels.height/2+dx*sin+dy*cos),m=wx<0||wy<0||wx>=width.value||wy>=height.value?0:mask[(wy*width.value+wx)*4+3]/255,i=(y*pixels.width+x)*4+3;copy[i]*=m;if(cut)pixels.data[i]*=1-m}
    const target=document.createElement('canvas');target.width=pixels.width;target.height=pixels.height;target.getContext('2d').putImageData(new ImageData(copy,pixels.width,pixels.height),0,0)
    clipboard.value={...JSON.parse(JSON.stringify(layer)),type:'image',base:null,strokes:[],src:target.toDataURL('image/png'),maskRect:null}
    if(cut&&!layer.locked){checkpoint();target.getContext('2d').putImageData(pixels,0,0);Object.assign(layer,{type:'image',base:null,strokes:[],src:target.toDataURL('image/png')});draw()}
  }catch(reason){error.value=reason.message}
}
function pasteSelection(){if(!clipboard.value)return;checkpoint();createLayer('image',{...JSON.parse(JSON.stringify(clipboard.value)),id:crypto.randomUUID(),name:'粘贴图层'});selectedLayerIds.value=[activeId.value];draw()}
function point(event) { const rect = canvas.value.getBoundingClientRect(); return { x: (event.clientX - rect.left) * width.value / rect.width, y: (event.clientY - rect.top) * height.value / rect.height } }
async function pointerDown(event) {
  if (props.busy || editing.value) return
  const p = point(event); viewport.value.setPointerCapture(event.pointerId)
  menu.value='';toolMenu.value=''
  if(tool.value==='ai'){await exportImage('ai');return}
  if (tool.value === 'hand') { gesture = { type: 'pan', start: { x:event.clientX, y:event.clientY }, origin: { ...pan.value } }; return }
  if (tool.value === 'zoom') { zoom.value = Math.min(4,zoom.value * 1.2); return }
  if (tool.value === 'eyedropper') { try { const pixel = canvas.value.getContext('2d').getImageData(p.x,p.y,1,1).data; foreground.value = '#' + [...pixel].slice(0,3).map(value => value.toString(16).padStart(2,'0')).join('') } catch (reason) { error.value = reason.message }; return }
  if (tool.value === 'wand' && !['object','quick'].includes(brushMode.value)) { await removeConnectedBackground(p); return }
  if(tool.value==='wand'&&brushMode.value==='quick'){await startQuickSelection(p,event.shiftKey);return}
  if(tool.value==='dodge'||tool.value==='heal'){await startRetouch(p,event);return}
  if (tool.value === 'fill') { await fillConnectedRegion(p); return }
  if(tool.value==='select'&&selectionMode.value==='polygon'){
    if(!selection.value?.points||selection.value.closed)selection.value={x:p.x,y:p.y,width:0,height:0,kind:'polygon',points:[]}
    selection.value.points.push(p);if(event.detail===2&&selection.value.points.length>=3)selection.value.closed=true
    const xs=selection.value.points.map(v=>v.x),ys=selection.value.points.map(v=>v.y);Object.assign(selection.value,{x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)});return
  }
  if (tool.value === 'crop' || tool.value === 'select' || tool.value==='wand') { lastSelection.value=selection.value;selection.value = { x:p.x,y:p.y,width:0,height:0,kind:tool.value==='select'?selectionMode.value:'rectangle' }; gesture = { type:'selection',start:p }; return }
  if (activeLayer.value?.locked) { error.value = '当前图层已锁定'; return }
  checkpoint()
  if (tool.value === 'text') { createLayer('text', { name:text.value, text:text.value, color:foreground.value, fontSize:fontSize.value, x:p.x,y:p.y,width:Math.min(width.value-p.x, text.value.length * fontSize.value),height:fontSize.value * 1.3 }); return }
  if (tool.value === 'shape') { const layer=createLayer('shape', { shape:shapeMode.value,color:foreground.value, ...(selection.value || { x:p.x,y:p.y,width:200,height:120 }) });gesture={type:'shape',start:p,layer,moved:false};return }
  if (tool.value === 'gradient') { const layer=createLayer('gradient', { color:foreground.value,endColor:background.value });layer.mask=await localSelectionMask(layer);gesture={type:'gradient',start:p,layer};return }
  if (tool.value === 'brush' || tool.value === 'eraser') {
    let layer = activeLayer.value
    if (tool.value === 'eraser' && layer?.type === 'image') {
      layer.type = 'paint'; layer.base = layer.src; layer.strokes = []
    }
    if (layer?.type !== 'paint') layer = createLayer('paint', { strokes: [] })
    const clip=await localSelectionMask(layer)
    layer.strokes.push({ points:[localPoint(layer,p)], color:foreground.value, size:brushSize.value, erase:tool.value === 'eraser',clip }); gesture = { type:'paint',layer }; draw(); return
  }
  if (activeLayer.value) gesture = { type:'move',start:p,origin:{x:activeLayer.value.x,y:activeLayer.value.y},layer:activeLayer.value,members:layers.value.filter(item=>item.groupId===activeId.value).map(layer=>({layer,x:layer.x,y:layer.y})) }
}
function pointerMove(event) {
  if (!gesture) return
  if (gesture.type === 'pan') { pan.value = { x:gesture.origin.x + event.clientX-gesture.start.x, y:gesture.origin.y + event.clientY-gesture.start.y }; return }
  const p = point(event)
  if (gesture.type === 'selection') selection.value = { ...selection.value,x:Math.min(p.x,gesture.start.x), y:Math.min(p.y,gesture.start.y), width:Math.abs(p.x-gesture.start.x), height:Math.abs(p.y-gesture.start.y) }
  if (gesture.type === 'move') { const dx=p.x-gesture.start.x,dy=p.y-gesture.start.y;gesture.layer.x = gesture.origin.x+dx;gesture.layer.y = gesture.origin.y+dy;if(gesture.layer.type==='group'){for(const member of gesture.members || []){member.layer.x=member.x+dx;member.layer.y=member.y+dy}} }
  if(gesture.type==='shape'){gesture.moved=true;Object.assign(gesture.layer,{x:Math.min(p.x,gesture.start.x),y:Math.min(p.y,gesture.start.y),width:Math.max(1,Math.abs(p.x-gesture.start.x)),height:Math.max(1,Math.abs(p.y-gesture.start.y))})}
  if (gesture.type === 'paint') gesture.layer.strokes.at(-1).points.push(localPoint(gesture.layer,p))
  if(gesture.type==='retouch')retouch(p)
  if(gesture.type==='quick')quickSelection(p)
  if(gesture.type==='gradient'){gesture.layer.from=gesture.start;gesture.layer.to=p}
  draw()
}
function pointerUp() { if(gesture?.type==='retouch'){const key=gesture.layer.src;gesture.layer.src=gesture.output.toDataURL('image/png');imageCache.delete(key);draw()}if(gesture?.type==='quick')finishQuickSelection();if(gesture?.type==='selection'&&tool.value==='wand'&&brushMode.value==='object')objectSelection({...selection.value});gesture = null }
async function flatten(src, dimensions) { layers.value = []; width.value = dimensions.width; height.value = dimensions.height; brightness.value=contrast.value=saturation.value=100;blur.value=0;createLayer('image', { src, name:documentName.value || '图片' }); await nextTick(); draw() }
async function crop() {
  const region = selection.value; if (!region || region.width < 1 || region.height < 1) return
  try { checkpoint(); const output = document.createElement('canvas'); output.width = Math.round(region.width); output.height = Math.round(region.height); output.getContext('2d').drawImage(canvas.value, region.x,region.y,region.width,region.height,0,0,output.width,output.height); await flatten(output.toDataURL('image/png'),output); selection.value = null } catch(reason) { error.value = reason.message }
}
async function removeConnectedBackground(p) {
  try {
    const w=width.value,h=height.value,data=canvas.value.getContext('2d').getImageData(0,0,w,h).data,x=Math.max(0,Math.min(w-1,Math.floor(p.x))),y=Math.max(0,Math.min(h-1,Math.floor(p.y))),start=y*w+x,target=data.slice(start*4,start*4+4),visited=new Uint8Array(w*h),queue=new Uint32Array(w*h),mask=new Uint8ClampedArray(w*h*4)
    let head=0,tail=1;queue[0]=start;visited[start]=1
    while(head<tail){const i=queue[head++],at=i*4;if(Math.abs(data[at+3]-target[3])>tolerance.value||Math.abs(data[at]-target[0])+Math.abs(data[at+1]-target[1])+Math.abs(data[at+2]-target[2])>tolerance.value*3)continue;mask.set([255,255,255,255],at);const px=i%w,py=Math.floor(i/w);for(const next of [i-1,i+1,i-w,i+w]){const nx=next%w,ny=Math.floor(next/w);if(nx<0||nx>=w||ny<0||ny>=h||Math.abs(nx-px)+Math.abs(ny-py)!==1||visited[next])continue;visited[next]=1;queue[tail++]=next}}
    const output=document.createElement('canvas');output.width=w;output.height=h;output.getContext('2d').putImageData(new ImageData(mask,w,h),0,0);lastSelection.value=selection.value;selection.value={x:0,y:0,width:w,height:h,mask:output.toDataURL('image/png')}
  }catch(reason){error.value=reason.message}
}
async function objectSelection(region){
  if(!props.removeBackground||region.width<2||region.height<2)return
  editing.value=true;error.value=''
  try{
    const x=Math.max(0,Math.floor(region.x)),y=Math.max(0,Math.floor(region.y)),w=Math.min(width.value-x,Math.round(region.width)),h=Math.min(height.value-y,Math.round(region.height))
    if(w<2||h<2)return
    const crop=document.createElement('canvas');crop.width=w;crop.height=h;crop.getContext('2d').drawImage(canvas.value,x,y,w,h,0,0,w,h)
    const blob=await new Promise(resolve=>crop.toBlob(resolve,'image/png')),result=await props.removeBackground(new File([blob],'selection.png',{type:'image/png'})),url=URL.createObjectURL(result);localUrls.push(url)
    const cutout=await image(url),mask=document.createElement('canvas');mask.width=width.value;mask.height=height.value;mask.getContext('2d').drawImage(cutout,x,y,w,h)
    lastSelection.value=selection.value;selection.value={x:0,y:0,width:width.value,height:height.value,mask:mask.toDataURL('image/png')}
  }catch(reason){error.value=reason.message}finally{editing.value=false}
}
async function startQuickSelection(p,append){
  const w=width.value,h=height.value
  gesture={type:'quick',pixels:canvas.value.getContext('2d').getImageData(0,0,w,h).data,mask:append&&selection.value?await selectionPixels():new Uint8ClampedArray(w*h*4)}
  lastSelection.value=selection.value;quickSelection(p)
}
function quickSelection(p){
  const w=width.value,h=height.value,x=Math.floor(p.x),y=Math.floor(p.y),r=Math.max(2,Math.round(brushSize.value/2)),left=Math.max(0,x-r),top=Math.max(0,y-r),right=Math.min(w-1,x+r),bottom=Math.min(h-1,y+r)
  if(x<0||y<0||x>=w||y>=h)return
  const rw=right-left+1,rh=bottom-top+1,visited=new Uint8Array(rw*rh),queue=[y*w+x],target=gesture.pixels.slice((y*w+x)*4,(y*w+x)*4+4)
  while(queue.length){const i=queue.pop(),px=i%w,py=Math.floor(i/w);if(px<left||py<top||px>right||py>bottom||Math.hypot(px-x,py-y)>r)continue;const local=(py-top)*rw+px-left;if(visited[local])continue;visited[local]=1;const at=i*4,data=gesture.pixels;if(Math.abs(data[at]-target[0])+Math.abs(data[at+1]-target[1])+Math.abs(data[at+2]-target[2])>tolerance.value*3||Math.abs(data[at+3]-target[3])>tolerance.value)continue;gesture.mask.set([255,255,255,255],at);if(px>left)queue.push(i-1);if(px<right)queue.push(i+1);if(py>top)queue.push(i-w);if(py<bottom)queue.push(i+w)}
  selection.value={x:left,y:top,width:right-left+1,height:bottom-top+1}
}
function finishQuickSelection(){const output=document.createElement('canvas');output.width=width.value;output.height=height.value;output.getContext('2d').putImageData(new ImageData(gesture.mask,width.value,height.value),0,0);selection.value={x:0,y:0,width:width.value,height:height.value,mask:output.toDataURL('image/png')}}
function localPoint(layer,p){const a=-layer.rotation*Math.PI/180,dx=p.x-layer.x-layer.width/2,dy=p.y-layer.y-layer.height/2,x=dx*Math.cos(a)-dy*Math.sin(a)+layer.width/2,y=dx*Math.sin(a)+dy*Math.cos(a)+layer.height/2;return {x:layer.flipX?layer.width-x:x,y:layer.flipY?layer.height-y:y}}
async function startRetouch(p,event){
  const layer=activeLayer.value;if(!layer||layer.locked)return
  const point=localPoint(layer,p)
  if(brushMode.value==='clone'&&event.altKey){cloneOrigin.value=point;return}
  if(brushMode.value==='clone'&&!cloneOrigin.value){error.value='按住 Option / Alt 点击设置仿制来源';return}
  const pixels=await localPixels(layer),output=document.createElement('canvas');output.width=pixels.width;output.height=pixels.height;output.getContext('2d').putImageData(pixels,0,0)
  checkpoint();const key=`paint:${crypto.randomUUID()}`;imageCache.set(key,Promise.resolve(output));Object.assign(layer,{type:'image',src:key,base:null,strokes:[]});gesture={type:'retouch',layer,output,pixels,start:point,mask:selection.value?await selectionPixels():null};retouch(p)
}
function retouch(p){
  const {layer,output,pixels,start,mask}=gesture,point=localPoint(layer,p),w=output.width,h=output.height,r=Math.max(1,brushSize.value/2),ctx=output.getContext('2d'),left=Math.max(0,Math.floor(point.x-r)),top=Math.max(0,Math.floor(point.y-r)),right=Math.min(w,Math.ceil(point.x+r)),bottom=Math.min(h,Math.ceil(point.y+r))
  if(right<=left||bottom<=top)return
  const patch=ctx.getImageData(left,top,right-left,bottom-top),mode=tool.value==='dodge'?(brushMode.value==='burn'?'burn':'dodge'):brushMode.value==='clone'?'clone':'heal'
  let average=[0,0,0],count=0
  if(mode==='heal')for(let a=0;a<24;a++){const theta=a/24*Math.PI*2,x=Math.max(0,Math.min(w-1,Math.round(point.x+Math.cos(theta)*r*1.2))),y=Math.max(0,Math.min(h-1,Math.round(point.y+Math.sin(theta)*r*1.2))),at=(y*w+x)*4;if(pixels.data[at+3]){for(let c=0;c<3;c++)average[c]+=pixels.data[at+c];count++}}
  for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
    const distance=Math.hypot(x-point.x,y-point.y)/r;if(distance>1)continue
    let strength=(1-distance)*.5
    if(mask){const a=layer.rotation*Math.PI/180,dx=x-w/2,dy=y-h/2,wx=Math.round(layer.x+w/2+dx*Math.cos(a)-dy*Math.sin(a)),wy=Math.round(layer.y+h/2+dx*Math.sin(a)+dy*Math.cos(a));strength*=wx<0||wy<0||wx>=width.value||wy>=height.value?0:mask[(wy*width.value+wx)*4+3]/255}
    const i=((y-top)*patch.width+x-left)*4,sx=Math.round(cloneOrigin.value?.x+x-start.x),sy=Math.round(cloneOrigin.value?.y+y-start.y),source=(sy*w+sx)*4
    for(let c=0;c<3;c++){const old=patch.data[i+c];let next=mode==='dodge'?old+(255-old)*.35:mode==='burn'?old*.65:mode==='heal'?(count?average[c]/count:old):sx<0||sy<0||sx>=w||sy>=h?old:pixels.data[source+c];patch.data[i+c]=old*(1-strength)+next*strength}
    if(mode==='clone'&&sx>=0&&sy>=0&&sx<w&&sy<h)patch.data[i+3]=pixels.data[source+3]
  }
  ctx.putImageData(patch,left,top);draw()
}
async function fillConnectedRegion(p) {
  if (activeLayer.value?.locked) { error.value = '当前图层已锁定'; return }
  try {
    const w=width.value,h=height.value,x=Math.floor(p.x),y=Math.floor(p.y),mask=selection.value?await selectionPixels():null
    const inside=(px,py)=>px>=0&&py>=0&&px<w&&py<h&&(!mask||mask[(py*w+px)*4+3]>0)
    if(!inside(x,y))return
    const source=canvas.value.getContext('2d').getImageData(0,0,w,h).data, start=y*w+x, at=start*4, target=source.slice(at,at+4)
    const rgb=foreground.value.match(/[a-f\d]{2}/gi).map(value=>parseInt(value,16))
    const output=document.createElement('canvas');output.width=w;output.height=h
    const ctx=output.getContext('2d'),pixels=ctx.createImageData(w,h),visited=new Uint8Array(w*h),queue=new Uint32Array(w*h)
    let head=0,tail=1;queue[0]=start;visited[start]=1
    while(head<tail){
      const index=queue[head++],offset=index*4,px=index%w,py=Math.floor(index/w)
      if(Math.abs(source[offset+3]-target[3])>24 || (target[3] && Math.abs(source[offset]-target[0])+Math.abs(source[offset+1]-target[1])+Math.abs(source[offset+2]-target[2])>65))continue
      pixels.data.set([...rgb,mask?mask[offset+3]:255],offset)
      for(const next of [index-1,index+1,index-w,index+w]){
        const nx=next%w,ny=Math.floor(next/w)
        if(Math.abs(nx-px)+Math.abs(ny-py)!==1||!inside(nx,ny)||visited[next])continue
        visited[next]=1;queue[tail++]=next
      }
    }
    ctx.putImageData(pixels,0,0);checkpoint();createLayer('paint',{name:'填充',base:output.toDataURL('image/png'),strokes:[]})
  }catch(reason){error.value=reason.message}
}
function addLayer() { checkpoint(); createLayer('paint',{strokes:[]}) }
function duplicateLayer() { if(!activeLayer.value) return;checkpoint();const source=[activeLayer.value,...layers.value.filter(item=>item.groupId===activeId.value)],ids=new Map(source.map(item=>[item.id,crypto.randomUUID()]));for(const layer of source)createLayer(layer.type,{...JSON.parse(JSON.stringify(layer)),id:ids.get(layer.id),groupId:ids.get(layer.groupId)||layer.groupId,name:`${layer.name} 副本`,x:layer.x+20,y:layer.y+20});activeId.value=ids.get(source[0].id);selectedLayerIds.value=[activeId.value] }
function deleteLayer() { if(!activeLayer.value||activeLayer.value.locked)return;checkpoint();layers.value=layers.value.filter(layer=>layer.id!==activeId.value&&layer.groupId!==activeId.value);activeId.value=layers.value.at(-1)?.id||'';selectedLayerIds.value=[activeId.value];draw() }
async function importFile(event) { const file=event.target.files[0];if(!file)return;try{const url=URL.createObjectURL(file);localUrls.push(url);const img=await image(url),scale=Math.min(1,4096/img.width,4096/img.height);checkpoint();if(fileMode.value==='open'){documentName.value=file.name;await flatten(url,{width:Math.round(img.width*scale),height:Math.round(img.height*scale)});await nextTick();fitCanvas()}else createLayer('image',{src:url,name:file.name,width:Math.round(img.width*scale),height:Math.round(img.height*scale)})}catch(reason){error.value=reason.message}finally{event.target.value='';fileMode.value='import'} }
async function exportImage(save=false,options={}) { try {const temp=document.createElement('canvas');await composite(temp);const output=document.createElement('canvas');output.width=options.width||temp.width;output.height=options.height||temp.height;const ctx=output.getContext('2d'),format=save?'image/png':options.format||'image/png';if(format==='image/jpeg'){ctx.fillStyle=background.value;ctx.fillRect(0,0,output.width,output.height)}ctx.drawImage(temp,0,0,output.width,output.height);const blob=await new Promise(resolve=>output.toBlob(resolve,format,options.quality||.92));if(!blob)throw new Error('无法导出图片');const extension=format==='image/jpeg'?'jpg':format==='image/webp'?'webp':'png';if(save){const file = new File([blob],`${documentName.value||'图片'}.png`,{type:'image/png'});if(save==='ai')emit('ai',{...props.source,imageFile:file,aiMode:options.aiMode||'edit'});else emit('save',file);return}const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`${documentName.value||'图片'}.${extension}`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch(reason){error.value=`图片保存失败：${reason.message}`} }
function flip(axis) { if(!activeLayer.value)return;checkpoint();if(axis==='horizontal')activeLayer.value.flipX=!activeLayer.value.flipX;else activeLayer.value.flipY=!activeLayer.value.flipY;draw() }
function fitCanvas() { zoom.value=Math.max(.05,Math.min(1,(viewport.value.clientWidth-60)/width.value,(viewport.value.clientHeight-60)/height.value));pan.value={x:0,y:0} }
function layerOrder(direction) { if(!activeLayer.value)return;const index=layers.value.indexOf(activeLayer.value),next=Math.max(0,Math.min(layers.value.length-1,index+direction));if(index===next)return;checkpoint();const [layer]=layers.value.splice(index,1);layers.value.splice(next,0,layer) }
async function layerMask() { if(!activeLayer.value||activeLayer.value.locked)return;checkpoint();const layer=activeLayer.value;if(layer.mask){delete layer.mask;return}layer.mask=await localSelectionMask(layer);if(!layer.mask){const target=document.createElement('canvas');target.width=layer.width;target.height=layer.height;const ctx=target.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,target.width,target.height);layer.mask=target.toDataURL('image/png')}selection.value=null;draw() }
async function loadLayerSelection(){if(!activeLayer.value)return;const target=document.createElement('canvas'),selected=selectedLayers();await composite(target,layers.value.filter(item=>selected.includes(item)||selected.some(group=>group.id===item.groupId)),{width:width.value,height:height.value},false);lastSelection.value=selection.value;selection.value={x:0,y:0,width:width.value,height:height.value,mask:target.toDataURL('image/png')}}
function normalizeLayer(){const layer=activeLayer.value;if(!layer)return;for(const key of ['x','y','width','height','rotation']){const value=Number(layer[key]);layer[key]=Number.isFinite(value)?value:0}layer.width=Math.max(1,Math.min(4096,layer.width));layer.height=Math.max(1,Math.min(4096,layer.height));draw()}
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
  <WorkbenchOverlay title="图片编辑" kind="fullscreen" :busy="busy || editing" @close="$emit('close')"><template #heading><input v-model="documentName" class="wb-editor-document-name" aria-label="图片名称" maxlength="100" /><div class="wb-editor-top-actions"><button type="button" @click="exportImage('ai')">AI 助手</button><button type="button" @click="exportImage()">下载</button><button type="button" @click="fileMode='import';fileInput.click()">导入文件</button><button class="primary" type="button" :disabled="busy || editing" @click="exportImage(true)">{{ busy?'保存中…':'保存图片' }}</button></div></template>
    <input ref="fileInput" type="file" accept="image/*" hidden @change="importFile" />
    <nav class="wb-image-menubar" aria-label="图片菜单"><div v-for="name in Object.keys(menuItems)" :key="name" data-wb-menu><button type="button" :aria-expanded="menu===name" @click="menu=menu===name?'':name">{{ name }}</button><div v-if="menu===name" class="wb-dropdown" role="menu"><button v-for="item in menuItems[name]" :key="item[0]" role="menuitem" type="button" :disabled="editing || !!item[2]" @click="menuAction(item[1])">{{ item[0] }}</button></div></div><span>{{ documentName }} · {{ width }} × {{ height }}</span></nav>
    <div class="wb-image-options"><strong>{{ tools.find(item=>item[0]===tool)?.[1] }}</strong><template v-if="['brush','eraser','dodge','heal'].includes(tool) || (tool==='wand' && brushMode==='quick')"><label>大小<input v-model.number="brushSize" type="number" min="1" max="300" /></label></template><template v-if="tool==='wand'"><label>容差<input v-model.number="tolerance" type="number" min="1" max="255" /></label></template><template v-if="tool==='text'"><input v-model="text" aria-label="文字内容" /><label>字号<input v-model.number="fontSize" type="number" min="8" max="300" /></label></template><button v-if="selection && tool==='crop'" class="primary" type="button" @click="crop">应用裁剪</button><label class="wb-image-zoom">缩放<input :value="Math.round(zoom*100)" type="number" min="5" max="400" @change="zoom=Math.max(.05,Math.min(4,Number($event.target.value)/100))" />%</label></div>
    <p v-if="editing && !filterDialog" class="wb-editor-processing" role="status">正在处理图片…</p><p v-if="error || source.saveError" class="wb-error" role="alert">{{ error || source.saveError }}</p><div class="wb-image-editor"><aside class="wb-image-tools" aria-label="图片工具"><button v-for="item in tools" :key="item[0]" :class="{active:tool===item[0],'has-variants':!!toolGroups[item[0]]}" :aria-label="`${item[1]}${item[2]?`（${item[2]}）`:''}`" :aria-haspopup="toolGroups[item[0]]?'menu':undefined" :title="`${item[1]} ${item[2]}`" type="button" :disabled="editing" @click="tool=item[0]" @contextmenu="showToolMenu($event,item[0])">{{ item[3] }}<span v-if="toolGroups[item[0]]" @click.stop="showToolMenu($event,item[0])">▸</span></button><input v-model="foreground" type="color" aria-label="前景色" /><input v-model="background" type="color" aria-label="背景色" /><button type="button" aria-label="交换前景背景色" @click="[foreground,background]=[background,foreground]">⇄</button><button type="button" aria-label="重置颜色" @click="foreground='#000000';background='#ffffff'">◐</button></aside><div ref="viewport" class="wb-image-viewport" @pointerdown.self="menu=''" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="pointerUp"><div class="wb-image-artboard" :class="{'is-dark-grid':transparentGrid}" :style="{width:`${width*zoom}px`,height:`${height*zoom}px`,transform:`translate(${pan.x}px,${pan.y}px)`}"><canvas ref="canvas" :style="{width:'100%',height:'100%',cursor:tool==='hand'?'grab':tool==='move'?'move':'crosshair'}" @pointerdown.prevent="pointerDown"></canvas><div v-if="selection" class="wb-image-selection" :class="{'is-ellipse':selection.kind==='ellipse','is-inverted':selection.inverted,'is-mask':!!selection.mask}" :style="{left:`${selection.x*zoom}px`,top:`${selection.y*zoom}px`,width:`${selection.width*zoom}px`,height:`${selection.height*zoom}px`,maskImage:selection.mask?`url(${selection.mask})`:undefined,maskSize:'100% 100%',clipPath:selection.points?.length?`polygon(${selection.points.map(p=>`${(p.x-selection.x)/Math.max(1,selection.width)*100}% ${(p.y-selection.y)/Math.max(1,selection.height)*100}%`).join(',')})`:undefined}"></div></div></div><aside class="wb-image-inspector" :inert="editing"><details open><summary>属性</summary><template v-if="activeLayer"><label>名称<input v-model="activeLayer.name" @focus="checkpoint" /></label><div class="wb-transform-fields"><label v-for="[key,name] in [['x','X'],['y','Y'],['width','W'],['height','H'],['rotation','旋转角度']]" :key="key">{{ name }}<input v-model.number="activeLayer[key]" type="number" @focus="checkpoint" @change="normalizeLayer" /></label></div><label v-if="activeLayer.type==='text'">文本<input v-model="activeLayer.text" @focus="checkpoint" /></label></template></details><details open><summary>图层</summary><label v-if="activeLayer">混合模式<select v-model="activeLayer.blend" @focus="checkpoint"><option value="source-over">正常</option><option value="multiply">正片叠底</option><option value="screen">滤色</option><option value="overlay">叠加</option><option value="darken">变暗</option><option value="lighten">变亮</option></select></label><label v-if="activeLayer">不透明度<input v-model.number="activeLayer.opacity" type="range" min="0" max="1" step=".01" @pointerdown="checkpoint" /></label><div class="wb-image-layer-list"><button v-for="layer in [...layers].reverse()" :key="layer.id" :class="{active:activeId===layer.id || selectedLayerIds.includes(layer.id)}" :style="layer.groupId?{paddingLeft:'24px'}:undefined" type="button" @click="selectLayer(layer,$event)"><span @click.stop="checkpoint();layer.visible=!layer.visible">{{ layer.visible?'◉':'○' }}</span><strong>{{ layer.type==='group'?'▱ ':'' }}{{ layer.name }}</strong><span @click.stop="layer.locked=!layer.locked">{{ layer.locked?'▣':'□' }}</span></button></div><nav><button type="button" aria-label="图层编组" @click="groupLayers">▱</button><button type="button" aria-label="取消分组" :disabled="activeLayer?.type!=='group'" @click="ungroupLayers">⊟</button><button type="button" aria-label="合并图层" @click="mergeLayers('selected')">▤</button><button type="button" aria-label="新建图层" @click="addLayer">＋</button><button type="button" aria-label="复制图层" @click="duplicateLayer">▣</button><button type="button" aria-label="上移图层" @click="layerOrder(1)">↑</button><button type="button" aria-label="下移图层" @click="layerOrder(-1)">↓</button><button type="button" aria-label="图层蒙版" @click="layerMask">◐</button><button type="button" aria-label="删除图层" @click="deleteLayer">♲</button></nav></details><details><summary>滤镜</summary><button type="button" @click="openFilter()">滤镜库…</button><label>亮度<input v-model.number="brightness" type="range" min="0" max="200" @pointerdown="checkpoint" /></label><label>对比度<input v-model.number="contrast" type="range" min="0" max="200" @pointerdown="checkpoint" /></label><label>饱和度<input v-model.number="saturation" type="range" min="0" max="200" @pointerdown="checkpoint" /></label><label>模糊<input v-model.number="blur" type="range" min="0" max="20" @pointerdown="checkpoint" /></label></details><details><summary>历史记录</summary><button type="button" :disabled="!history.length" @click="undo">撤销</button><button type="button" :disabled="!future.length" @click="redo">重做</button><span>{{ history.length }} 个编辑步骤</span></details></aside></div>
  </WorkbenchOverlay>
  <Teleport to="body"><div v-if="toolMenu" class="wb-image-tool-dropdown" :style="{left:`${toolPopup.x}px`,top:`${toolPopup.y}px`}" role="menu" aria-label="工具分组"><button v-for="item in toolGroups[toolMenu]" :key="item[0]" role="menuitem" type="button" @click="chooseToolVariant(toolMenu,item[0])">{{ item[1] }}</button></div></Teleport>
  <WorkbenchFilterDialog v-if="filterDialog" :image="filterDialog.image" :initial="filterDialog.id" :busy="editing" @close="filterDialog=null" @apply="applyFilter" />
  <WorkbenchOverlay v-if="documentDialog" :title="({new:'新建图像',canvas:'画布大小',image:'图像大小',export:'导出为',expand:'扩展选区',contract:'收缩选区',feather:'羽化选区'})[documentDialog]" width="440px" :busy="editing" @close="documentDialog=null"><div class="wb-image-document-form"><template v-if="['expand','contract','feather'].includes(documentDialog)"><label class="wb-field">半径（像素）<input v-model.number="sizeForm.amount" autofocus type="number" min="1" max="40" /></label></template><template v-else><label class="wb-field">宽度（像素）<input v-model.number="sizeForm.width" type="number" min="1" max="4096" /></label><label class="wb-field">高度（像素）<input v-model.number="sizeForm.height" type="number" min="1" max="4096" /></label><label v-if="documentDialog==='canvas'" class="wb-field">定位<select v-model="sizeForm.anchor"><option value="center">居中</option><option value="top-left">左上</option></select></label><template v-if="documentDialog==='export'"><label class="wb-field">格式<select v-model="sizeForm.format"><option value="image/png">PNG</option><option value="image/jpeg">JPEG</option><option value="image/webp">WebP</option></select></label><label v-if="sizeForm.format!=='image/png'" class="wb-field">质量<input v-model.number="sizeForm.quality" type="range" min=".1" max="1" step=".01" /></label></template></template><p v-if="error" class="wb-error" role="alert">{{ error }}</p></div><template #footer><button type="button" @click="documentDialog=null">取消</button><button class="primary" type="button" :disabled="editing" @click="applyDocumentDialog">{{ documentDialog==='export'?'导出':'确定' }}</button></template></WorkbenchOverlay>
</template>
