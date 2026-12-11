<script setup>
import { computed } from 'vue'
import { filmLook, filmLookPresets } from '../../desktop/film-look.mjs'
const props = defineProps({ look: Object, disabled: Boolean })
const emit = defineEmits(['change'])
const value = computed(() => filmLook(props.look))
function change(key, next) { emit('change', { ...value.value, [key]: next }) }
</script>

<template>
  <div class="film-look-fields">
    <div class="film-look-presets"><button v-for="preset in filmLookPresets" :key="preset.id" type="button" :disabled="disabled"
      :aria-pressed="JSON.stringify(value) === JSON.stringify(filmLook(preset.value))" @click="emit('change', { ...preset.value })">{{ preset.label }}</button></div>
    <label>画幅<select :value="value.frame" :disabled="disabled" @change="change('frame', $event.target.value)"><option value="source">原画幅</option><option value="2.39:1">2.39:1 宽银幕</option><option value="4:3">4:3 老照片</option></select></label>
    <label v-for="[key, label] in [['warmth', '暖色'], ['glow', '柔光'], ['vignette', '暗角'], ['grain', '颗粒']]" :key="key">{{ label }}<input type="range" min="0" max="1" step=".01" :value="value[key]" :disabled="disabled" @change="change(key, Number($event.target.value))" /><output>{{ Math.round(value[key] * 100) }}</output></label>
  </div>
</template>
