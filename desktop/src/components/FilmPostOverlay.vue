<script setup>
import { computed, ref, watchEffect } from 'vue'
import { postCurves, postBlur, bloomThreshold, bloomGain, bloomBlur, focusStops, focusRadius, focusAt, maskSize, postMattes } from '../../desktop/film-post.mjs'

const props = defineProps({ post:Object, filterId:String, area:Object, sourceTime:Number, mirrorX:Boolean })
const matte = ref(null)
const short = computed(() => Math.min(props.area.width,props.area.height))
const curves = computed(() => postCurves(props.post))
const center = computed(() => {
  const {x,y} = focusAt(props.post.points, props.sourceTime)
  const {width,height,left=0,top=0} = props.area
  return {x:left+width*(props.mirrorX ? 1-x : x),y:top+height*y}
})
const radius = computed(() => focusRadius(props.post,props.area.width,props.area.height))
const focusedSource = computed(() => props.post.bloom ? 'bloomed' : 'graded')
// Move a static feathered alpha matte in the SVG filter. Only the small light map
// changes per video frame, so no video readback or canvas copy is needed.
const feather = computed(() => {
  const texture = document.createElement('canvas')
  texture.width = texture.height = 192
  const ctx = texture.getContext('2d')
  const gradient = ctx.createRadialGradient(96,96,0,96,96,96)
  for (const [offset,alpha] of focusStops(props.post)) gradient.addColorStop(offset,`rgba(0,0,0,${alpha})`)
  ctx.fillStyle = gradient
  ctx.fillRect(0,0,192,192)
  return texture.toDataURL()
})
let pixels, light
watchEffect(() => {
  const canvas = matte.value
  if (!canvas) return
  const { width, height } = maskSize(props.area.width, props.area.height)
  const ctx = canvas.getContext('2d')
  if (!pixels || pixels.width !== width || pixels.height !== height) {
    canvas.width = width
    canvas.height = height
    pixels = ctx.createImageData(width,height)
    light = new Uint8Array(width*height)
  }
  postMattes(props.post,width,height,props.sourceTime,null,light)
  for (let i=0;i<light.length;i++) pixels.data[i*4+3]=255-light[i]
  ctx.putImageData(pixels,0,0)
}, {flush:'post'})
</script>

<template>
  <svg width="0" height="0" aria-hidden="true" style="position:absolute;pointer-events:none">
    <defs><filter :id="filterId+'-post'" color-interpolation-filters="sRGB" x="0%" y="0%" width="100%" height="100%">
      <feComponentTransfer in="SourceGraphic" result="graded">
        <feFuncR type="table" :tableValues="curves[0].table" />
        <feFuncG type="table" :tableValues="curves[1].table" />
        <feFuncB type="table" :tableValues="curves[2].table" />
      </feComponentTransfer>
      <template v-if="post.bloom">
        <feComponentTransfer in="graded" result="high">
          <feFuncR type="linear" :slope="1" :intercept="-bloomThreshold" />
          <feFuncG type="linear" :slope="1" :intercept="-bloomThreshold" />
          <feFuncB type="linear" :slope="1" :intercept="-bloomThreshold" />
        </feComponentTransfer>
        <feGaussianBlur in="high" :stdDeviation="bloomBlur(short)" edgeMode="duplicate" result="spill" />
        <feBlend in="graded" in2="spill" mode="screen" result="screen" />
        <feComposite in="screen" in2="graded" operator="arithmetic" :k2="post.bloom*bloomGain" :k3="1-post.bloom*bloomGain" result="bloomed" />
      </template>
      <feImage v-if="post.blur || post.protect" :href="feather" :x="center.x-radius" :y="center.y-radius" :width="2*radius" :height="2*radius" result="mask" />
      <template v-if="post.blur">
        <feGaussianBlur :in="focusedSource" :stdDeviation="postBlur(post,short)" edgeMode="duplicate" result="far" />
        <feComposite :in="focusedSource" in2="mask" operator="in" result="near" />
        <feComposite in="near" in2="far" operator="over" result="focused" />
      </template>
      <template v-if="post.protect">
        <feComponentTransfer in="mask" result="restore"><feFuncA type="linear" :slope="post.protect" /></feComponentTransfer>
        <feComposite in="SourceGraphic" in2="restore" operator="in" result="subject" />
        <feComposite in="subject" :in2="post.blur ? 'focused' : focusedSource" operator="over" />
      </template>
    </filter></defs>
  </svg>
  <canvas v-if="post.shade || post.ripples" ref="matte" aria-hidden="true" class="film-post-light"></canvas>
</template>
