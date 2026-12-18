<script setup>
import {computed,ref,watchEffect} from 'vue'
import {fieldSize,textureField} from '../../desktop/film-adjustment.mjs'
import {filmLookInsets} from '../../desktop/film-look.mjs'
const props=defineProps({layer:Object,position:Number,fps:Number,area:Object,frame:String})
const canvas=ref(null)
const frameIndex=computed(()=>Math.floor(props.position*(props.fps||30)+.0001))
const style=computed(()=>{
  const {width,height,left=0,top=0}=props.area
  const {x,y}=filmLookInsets({frame:props.frame},width,height)
  return {width:width+'px',height:height+'px',left:left+'px',top:top+'px',clipPath:'inset('+y+'px '+x+'px)',opacity:props.layer.opacity/100}
})
watchEffect(()=>{
  if(!canvas.value||!props.layer||!props.area?.width||!props.area.height)return
  const {width,height}=props.area
  const [w,h]=fieldSize(props.layer,width*2,height*2)
  if(canvas.value.width!==w)canvas.value.width=w
  if(canvas.value.height!==h)canvas.value.height=h
  const ctx=canvas.value.getContext('2d')
  const image=ctx.createImageData(w,h)
  const field=textureField(props.layer,frameIndex.value,props.fps||30,w,h,new Uint8Array(w*h))
  const rgba=new Uint32Array(image.data.buffer)
  for(let i=0;i<field.length;i++)rgba[i]=0xff000000|field[i]*0x10101
  ctx.putImageData(image,0,0)
},{flush:'post'})
</script>
<template>
  <canvas v-if="layer?.opacity && area?.width" ref="canvas" class="film-adjustment-overlay" :style="style" aria-hidden="true"></canvas>
</template>
