<script setup>
import { computed, ref, watchEffect } from 'vue'
import { postCurves, postBlur, bloomThreshold, bloomGain, bloomBlur, focusStops, focusRadius, focusAt, maskSize, postMattes } from '../../desktop/film-post.mjs'

import { hasTone, toneTables, hasZone, colorMatrix, svgMatrix, lightAt, halationRadius, halationGate, halationColor, halationStrength, grainOpacity } from '../../desktop/film-grade.mjs'
import { useGradeTextures } from '@/utils/filmGradePreview.js'
const props = defineProps({ source:String, post:Object, filterId:String, area:Object, sourceTime:Number, mirrorX:Boolean })
const matte = ref(null)
const short = computed(() => Math.min(props.area.width,props.area.height))
const curves = computed(() => postCurves(props.post))
const center = computed(() => {
  const {x,y} = focusAt(props.post.points, props.sourceTime)
  const {width,height,left=0,top=0} = props.area
  return {x:left+width*(props.mirrorX ? 1-x : x),y:top+height*y}
})
const radius = computed(() => focusRadius(props.post,props.area.width,props.area.height))
const {grade:g,matte:tracked,grain}=useGradeTextures(props)
const shift=computed(()=>g.value?.light?.source===props.source ? lightAt(g.value,props.sourceTime)/255 : 0)
const tone=computed(()=>hasTone(g.value) ? toneTables(g.value).map(row=>row.join(' ')) : null)
const zones=computed(()=>tracked.value && (hasZone(g.value.person) || hasZone(g.value.background)))
const base=computed(()=>tone.value?'balanced':'graded')
const masked=computed(()=>zones.value?'isolated':base.value)
const corrected=computed(()=>tracked.value && g.value.skin?'skinSafe':masked.value)
const afterBloom=computed(()=>props.post.bloom?'bloomed':corrected.value)
const focusedSource=computed(()=>g.value?.halation?'halated':afterBloom.value)
const finalSource=computed(()=>props.post.protect?'protected':props.post.blur?'focused':focusedSource.value)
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
      <feComponentTransfer in="SourceGraphic" result="stable">
        <feFuncR type="linear" :intercept="shift" />
        <feFuncG type="linear" :intercept="shift" />
        <feFuncB type="linear" :intercept="shift" />
      </feComponentTransfer>
      <feComponentTransfer in="stable" result="graded">
        <feFuncR type="table" :tableValues="curves[0].table" />
        <feFuncG type="table" :tableValues="curves[1].table" />
        <feFuncB type="table" :tableValues="curves[2].table" />
      </feComponentTransfer>
      <template v-if="tone">
        <feComponentTransfer in="graded" result="curved">
          <feFuncR type="table" :tableValues="tone[0]" />
          <feFuncG type="table" :tableValues="tone[1]" />
          <feFuncB type="table" :tableValues="tone[2]" />
        </feComponentTransfer>
        <feColorMatrix in="curved" :values="svgMatrix(colorMatrix({saturation:g.saturation}))" result="balanced" />
      </template>
      <template v-if="tracked">
        <feImage :href="tracked.src" :x="tracked.x" :y="tracked.y" :width="tracked.w" :height="tracked.h" preserveAspectRatio="none" result="atlas" />
        <template v-if="zones">
          <feColorMatrix in="atlas" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0" result="people" />
          <feColorMatrix :in="base" :values="svgMatrix(colorMatrix(g.background))" result="back" />
          <feColorMatrix :in="base" :values="svgMatrix(colorMatrix(g.person))" result="front" />
          <feComposite in="front" in2="people" operator="in" result="person" />
          <feComposite in="person" in2="back" operator="over" result="isolated" />
        </template>
        <template v-if="g.skin">
          <feColorMatrix in="atlas" :values="'0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 '+g.skin+' 0 0 0'" result="skin" />
          <feComposite in="stable" in2="skin" operator="in" result="originalSkin" />
          <feComposite in="originalSkin" :in2="masked" operator="over" result="skinSafe" />
        </template>
      </template>
      <template v-if="post.bloom">
        <feComponentTransfer :in="corrected" result="high">
          <feFuncR type="linear" :slope="1" :intercept="-bloomThreshold" />
          <feFuncG type="linear" :slope="1" :intercept="-bloomThreshold" />
          <feFuncB type="linear" :slope="1" :intercept="-bloomThreshold" />
        </feComponentTransfer>
        <feGaussianBlur in="high" :stdDeviation="bloomBlur(short)" edgeMode="duplicate" result="spill" />
        <feBlend :in="corrected" in2="spill" mode="screen" result="screen" />
        <feComposite in="screen" :in2="corrected" operator="arithmetic" :k2="post.bloom*bloomGain" :k3="1-post.bloom*bloomGain" result="bloomed" />
      </template>
      <template v-if="g?.halation">
        <feColorMatrix :in="afterBloom" type="saturate" values="0" result="lightness" />
        <feComponentTransfer in="lightness" result="redEdge">
          <feFuncR type="linear" :slope="halationColor[0]" :intercept="-halationGate" />
          <feFuncG type="linear" :slope="halationColor[1]" :intercept="-halationGate*halationColor[1]" />
          <feFuncB type="linear" :slope="halationColor[2]" :intercept="-halationGate*halationColor[2]" />
        </feComponentTransfer>
        <feGaussianBlur in="redEdge" :stdDeviation="halationRadius(short)" edgeMode="duplicate" result="halo" />
        <feComposite in="halo" in2="redEdge" operator="arithmetic" k2="1" k3="-1" k4="0" result="edgeRed" />
        <feBlend :in="afterBloom" in2="edgeRed" mode="screen" result="spread" />
        <feComposite in="spread" :in2="afterBloom" operator="arithmetic" :k2="halationStrength(g)" :k3="1-halationStrength(g)" result="halated" />
      </template>
      <feImage v-if="post.blur || post.protect" :href="feather" :x="center.x-radius" :y="center.y-radius" :width="2*radius" :height="2*radius" result="mask" />
      <template v-if="post.blur">
        <feGaussianBlur :in="focusedSource" :stdDeviation="postBlur(post,short)" edgeMode="duplicate" result="far" />
        <feComposite :in="focusedSource" in2="mask" operator="in" result="near" />
        <feComposite in="near" in2="far" operator="over" result="focused" />
      </template>
      <template v-if="post.protect">
        <feComponentTransfer in="mask" result="restore"><feFuncA type="linear" :slope="post.protect" /></feComponentTransfer>
        <feComposite in="stable" in2="restore" operator="in" result="subject" />
        <feComposite in="subject" :in2="post.blur ? 'focused' : focusedSource" operator="over" result="protected" />
      </template>
      <template v-if="grain">
        <feImage :href="grain.src" x="0" y="0" :width="grain.w" :height="grain.h" preserveAspectRatio="none" result="field" />
        <feTile in="field" result="emulsion" />
        <feBlend in="emulsion" :in2="finalSource" mode="soft-light" result="grainMix" />
        <feComposite in="grainMix" :in2="finalSource" operator="arithmetic" :k2="grainOpacity(g)" :k3="1-grainOpacity(g)" />
      </template>
      <feComposite v-else :in="finalSource" :in2="finalSource" operator="over" />
    </filter></defs>
  </svg>
  <canvas v-if="post.shade || post.ripples" ref="matte" aria-hidden="true" class="film-post-light"></canvas>
</template>
