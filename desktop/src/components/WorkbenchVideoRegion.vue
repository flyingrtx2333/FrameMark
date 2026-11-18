<script setup>
import { computed, ref } from 'vue'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
const props=defineProps({shot:Object,wb:Object})
const player=ref(null),surface=ref(null),width=ref(1920),height=ref(1080),region=ref({x:80,y:850,width:1760,height:160}),drag=ref(null)
const style=computed(()=>({left:`${region.value.x/width.value*100}%`,top:`${region.value.y/height.value*100}%`,width:`${region.value.width/width.value*100}%`,height:`${region.value.height/height.value*100}%`}))
function loaded(){width.value=player.value.videoWidth;height.value=player.value.videoHeight;region.value={x:Math.round(width.value*.05),y:Math.round(height.value*.78),width:Math.round(width.value*.9),height:Math.round(height.value*.15)}}
function point(event){const rect=surface.value.getBoundingClientRect();return{x:Math.round(Math.max(1,Math.min(width.value-2,(event.clientX-rect.left)/rect.width*width.value))),y:Math.round(Math.max(1,Math.min(height.value-2,(event.clientY-rect.top)/rect.height*height.value)))}}
function start(event){drag.value=point(event);surface.value.setPointerCapture(event.pointerId)}
function move(event){if(!drag.value)return;const p=point(event),start=drag.value;region.value={x:Math.min(p.x,start.x),y:Math.min(p.y,start.y),width:Math.max(2,Math.abs(p.x-start.x)),height:Math.max(2,Math.abs(p.y-start.y))}}
function apply(){const r=region.value;if(r.x<1||r.y<1||r.width<2||r.height<2||r.x+r.width>=width.value||r.y+r.height>=height.value){props.wb.error='选区需完整位于画面内';return}props.wb.ask('去除字幕','确认去除框选区域内的字幕？该区域会根据周围画面进行填充。',async()=>{await props.wb.mediaOperation('remove_subtitles',props.shot,{rectangle:[r.x,r.y,r.width,r.height]});if(!props.wb.error)props.wb.videoRegion=null})}
</script>
<template><WorkbenchOverlay title="去除字幕" width="840px" @close="wb.videoRegion=null"><div ref="surface" class="wb-video-region" :style="{aspectRatio:`${width}/${height}`}" @pointerdown.prevent="start" @pointermove="move" @pointerup="drag=null" @pointercancel="drag=null"><video ref="player" :src="shot.video.output_url" playsinline muted @loadedmetadata="loaded"></video><div :style="style"></div></div><div class="wb-video-region-fields"><label v-for="[key,name] in [['x','X'],['y','Y'],['width','宽度'],['height','高度']]" :key="key">{{ name }}<input v-model.number="region[key]" type="number" min="1" /></label></div><p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p><template #footer><button type="button" @click="wb.videoRegion=null">取消</button><button class="primary" type="button" @click="apply">去除字幕</button></template></WorkbenchOverlay></template>
