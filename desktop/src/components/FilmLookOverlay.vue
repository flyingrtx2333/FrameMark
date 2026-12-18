<script>
let cachedGrainUrl = ''
function grainTileUrl() {
  if (cachedGrainUrl || typeof document === 'undefined') return cachedGrainUrl
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  const img = ctx.createImageData(size, size)
  let seed = 0x9e3779b9
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0
    const tone = seed >>> 24
    img.data[i] = tone
    img.data[i + 1] = tone
    img.data[i + 2] = tone
    img.data[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  cachedGrainUrl = canvas.toDataURL('image/png')
  canvas.width = 0
  canvas.height = 0
  return cachedGrainUrl
}
</script>

<script setup>
import { computed } from 'vue'
import FilmPostOverlay from './FilmPostOverlay.vue'
import { activePost, readPost } from '../../desktop/film-post.mjs'
import { filmLook, filmLookInsets } from '../../desktop/film-look.mjs'
import { filterStrengthAt, readFilmFilter } from '../../desktop/film-filter.mjs'
const props = defineProps({ source:String, look: Object, area: Object, filterId: String, mirrorX:Boolean, sourceTime: { type: Number, default: 0 } })
const post = computed(() => readPost(props.look?.post))
const grainStyle = computed(() => value.value.grain ? { opacity: value.value.grain * .18, backgroundImage: `url(${grainTileUrl()})` } : null)
const grade = computed(() => readFilmFilter(props.look?.filter))
const weight = computed(() => filterStrengthAt(grade.value, props.sourceTime))
const matrix = computed(() => grade.value?.preset.rgb.flatMap(row => [...row, 0, 0]).concat([0, 0, 0, 1, 0]).join(' '))
const value = computed(() => filmLook(props.look))
const insets = computed(() => filmLookInsets(value.value, props.area?.width || 640, props.area?.height || 360))
const style = computed(() => props.area ? { left: `${props.area.left || 0}px`, top: `${props.area.top || 0}px`, width: `${props.area.width}px`, height: `${props.area.height}px` } : { inset: 0 })
</script>

<template>
  <svg v-if="look?.layer && filterId" width="0" height="0" aria-hidden="true" style="position:absolute;pointer-events:none">
    <defs><filter :id="filterId+'-adjust'" x="0%" y="0%" width="100%" height="100%" color-interpolation-filters="sRGB">
      <feColorMatrix type="saturate" :values="String(1+look.layer.saturation/100)" result="tone"/>
      <feGaussianBlur in="tone" stdDeviation="1" result="smooth" edgeMode="duplicate"/>
      <feComposite in="tone" in2="smooth" operator="arithmetic" :k2="1+look.layer.sharpness/100" :k3="-look.layer.sharpness/100" :k4="look.layer.exposure"/>
    </filter></defs>
  </svg>
  <svg v-if="grade && filterId" width="0" height="0" aria-hidden="true" style="position:absolute;pointer-events:none">
    <defs><filter :id="filterId" color-interpolation-filters="sRGB" x="0%" y="0%" width="100%" height="100%">
      <feColorMatrix type="matrix" :values="matrix" result="tint" />
      <template v-if="grade.preset.bloom">
        <feGaussianBlur in="tint" :stdDeviation="(area?.width || 640) * .008" edgeMode="duplicate" result="soft" />
        <feBlend in="tint" in2="soft" mode="screen" result="screen" />
        <feComposite in="screen" in2="tint" operator="arithmetic" :k2="grade.preset.bloom" :k3="1 - grade.preset.bloom" />
      </template>
      <feComposite in2="SourceGraphic" operator="arithmetic" :k2="weight" :k3="1 - weight" />
    </filter></defs>
  </svg>
  <div class="film-look-overlay" :style="style" aria-hidden="true">
    <FilmPostOverlay :source="source" v-if="activePost(post) && filterId && area?.width && area?.height" :post="post" :area="area" :filter-id="filterId" :mirror-x="mirrorX" :source-time="sourceTime" />
    <i v-if="value.glow" class="film-look-glow" :style="{ opacity: value.glow * .35 }"></i>
    <i v-if="value.vignette" class="film-look-vignette" :style="{ opacity: value.vignette }"></i>
    <i v-if="value.grain" class="film-look-grain" :style="grainStyle"></i>
    <i v-if="insets.x" class="film-look-bars" :style="{ borderLeftWidth: `${insets.x}px`, borderRightWidth: `${insets.x}px` }"></i>
    <i v-if="insets.y" class="film-look-bars" :style="{ borderTopWidth: `${insets.y}px`, borderBottomWidth: `${insets.y}px` }"></i>
  </div>
</template>
