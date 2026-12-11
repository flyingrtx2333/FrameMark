<script setup>
import { computed, useId } from 'vue'
import { filmLook, filmLookInsets } from '../../desktop/film-look.mjs'
const props = defineProps({ look: Object, area: Object })
const grainId = useId()
const value = computed(() => filmLook(props.look))
const insets = computed(() => filmLookInsets(value.value, props.area?.width || 640, props.area?.height || 360))
const style = computed(() => props.area ? { left: `${props.area.left || 0}px`, top: `${props.area.top || 0}px`, width: `${props.area.width}px`, height: `${props.area.height}px` } : { inset: 0 })
</script>

<template>
  <div class="film-look-overlay" :style="style" aria-hidden="true">
    <i v-if="value.glow" class="film-look-glow" :style="{ opacity: value.glow * .35 }"></i>
    <i v-if="value.vignette" class="film-look-vignette" :style="{ opacity: value.vignette }"></i>
    <svg v-if="value.grain" class="film-look-grain" :style="{ opacity: value.grain * .18 }" width="100%" height="100%"><filter :id="grainId"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3" stitchTiles="stitch" /></filter><rect width="100%" height="100%" :filter="`url(#${grainId})`" /></svg>
    <i v-if="insets.x" class="film-look-bars" :style="{ borderLeftWidth: `${insets.x}px`, borderRightWidth: `${insets.x}px` }"></i>
    <i v-if="insets.y" class="film-look-bars" :style="{ borderTopWidth: `${insets.y}px`, borderBottomWidth: `${insets.y}px` }"></i>
  </div>
</template>
