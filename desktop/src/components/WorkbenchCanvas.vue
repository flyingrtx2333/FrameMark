<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { computed, onBeforeUnmount, ref } from 'vue'
const props = defineProps({ wb: Object, items: Array, kind: String })
const selected = ref(''), zoom = ref(1), pan = ref({ x: 0, y: 0 }), drag = ref(null), showMap = ref(true), snapping = ref(true), edges = ref(true)
const nodes = computed(() => props.wb.data.canvas?.nodes || [])
const selectedAsset = computed(() => props.items.find(item => (item.id || item.sceneKey) === selected.value) || props.items[0])
const nodeImage = item => item?.url || item?.face_url || item?.selectedScene?.reference_url
const itemName = item => item?.name || item?.extracted_name || item?.location || '未命名'
let timer
function flush() { clearTimeout(timer);timer=0;props.wb.persist().catch(error=>{props.wb.error=error.message}) }
function persist() { clearTimeout(timer); timer = setTimeout(flush, 350) }
function ensureCanvas() { props.wb.data.canvas ||= { nodes: [] }; props.wb.data.canvas.nodes ||= [] }
function addNode(type) { ensureCanvas(); props.wb.data.canvas.nodes.push({ id: crypto.randomUUID(), type, text: type === 'text' ? '双击编辑文字' : '', x: 540 - pan.value.x / zoom.value, y: 240 - pan.value.y / zoom.value }); persist() }
function start(event, node) { if (event.target.closest('button,input,textarea')) return; drag.value = { id: node?.id, x: event.clientX, y: event.clientY, start: node ? { x: node.x, y: node.y } : { ...pan.value } }; event.currentTarget.setPointerCapture(event.pointerId) }
function move(event) { if (!drag.value) return; const { id,x,y,start } = drag.value, dx = event.clientX-x,dy = event.clientY-y; if (!id) pan.value = { x:start.x+dx,y:start.y+dy }; else { const node=nodes.value.find(item=>item.id===id); if(node){const grid=snapping.value?20:1;node.x=Math.round((start.x+dx/zoom.value)/grid)*grid;node.y=Math.round((start.y+dy/zoom.value)/grid)*grid} } }
function end() { if (drag.value?.id) persist(); drag.value = null }
function remove(id) { props.wb.data.canvas.nodes=nodes.value.filter(item=>item.id!==id);persist() }
function reset() {zoom.value=1;pan.value={x:0,y:0}}
onBeforeUnmount(()=>{if(timer)flush()})
</script>
<template>
  <section class="wb-story-canvas" aria-label="Story画布" @pointerdown="start($event)" @pointermove="move" @pointerup="end" @pointercancel="end" @wheel.ctrl.prevent="zoom=Math.max(.25,Math.min(2,zoom-$event.deltaY*.001))">
    <nav class="wb-canvas-assets"><button v-for="item in items" :key="item.id || item.sceneKey" :class="{ active: selectedAsset===item }" type="button" @click="selected=item.id || item.sceneKey">{{ itemName(item) }}</button><button type="button" @click="wb.openAsset(kind)">＋ 新建{{ kind==='character'?'角色':kind==='scene'?'场景':'道具' }}</button></nav>
    <aside class="wb-canvas-tools"><button type="button" aria-label="新增图片素材" @click="wb.openAsset(kind)">▧</button><button type="button" aria-label="新增文本" @click="addNode('text')">T</button><button type="button" aria-label="新增便签" @click="addNode('note')">▤</button><button v-if="kind==='character' && selectedAsset" type="button" title="音色" @click="wb.openVoice(selectedAsset)">♩</button></aside>
    <div class="wb-canvas-world" :style="{transform:`translate(${pan.x}px,${pan.y}px) scale(${zoom})`}">
      <svg v-if="edges && nodes.length" class="wb-canvas-edges" width="4000" height="3000"><path v-for="node in nodes" :key="node.id" :d="`M470 310C550 310 ${node.x-80} ${node.y+50} ${node.x} ${node.y+50}`" /></svg>
      <article v-if="selectedAsset" class="wb-canvas-asset-node"><header>{{ itemName(selectedAsset) }}<button type="button" aria-label="编辑素材" @click="wb.openAsset(kind,selectedAsset)">✎</button></header><button class="wb-canvas-node-image" type="button" @click="wb.openAsset(kind,selectedAsset)"><img v-if="nodeImage(selectedAsset)" :src="nodeImage(selectedAsset)" :alt="itemName(selectedAsset)" /><span v-else>▧</span></button><footer><button v-if="kind==='character'" type="button" @click="wb.openVoice(selectedAsset)">♩ {{ wb.data.voices?.[selectedAsset.id]?.name || '选择音色' }}</button><button type="button" @click="wb.openAsset(kind,selectedAsset)">＋ 编辑设定</button></footer><i class="wb-node-port"></i></article>
      <article v-for="node in nodes" :key="node.id" class="wb-canvas-text-node" :style="{left:`${node.x}px`,top:`${node.y}px`}" @pointerdown.stop="start($event,node)"><header>⠿ {{ node.type==='text'?'文本':'便签' }}<button type="button" aria-label="删除节点" @click="remove(node.id)"><StoryCloseIcon /></button></header><textarea v-model="node.text" aria-label="画布节点文本" @change="persist"></textarea><i class="wb-node-port"></i></article>
    </div>
    <div v-if="!items.length && !nodes.length" class="wb-empty">暂无素材<button type="button" @click="wb.openAsset(kind)">＋ 新建素材</button></div>
    <div class="wb-canvas-controls"><button type="button" :aria-pressed="showMap" @click="showMap=!showMap">小地图</button><button type="button" :aria-pressed="edges" @click="edges=!edges">连线</button><button type="button" :aria-pressed="snapping" @click="snapping=!snapping">吸附</button><button type="button" @click="reset">复位</button><input v-model.number="zoom" aria-label="画布缩放" type="range" min=".25" max="2" step=".05" /><span>{{ Math.round(zoom*100) }}%</span></div><div v-if="showMap" class="wb-canvas-minimap" @click="reset"><i :style="{left:`${50+pan.x/20}%`,top:`${40+pan.y/20}%`}"></i></div>
  </section>
</template>
