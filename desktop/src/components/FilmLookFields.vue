<script setup>
import { computed } from 'vue'
import { filmLook, filmLookPresets } from '../../desktop/film-look.mjs'
import { filmFilters, readFilmFilter } from '../../desktop/film-filter.mjs'
const props = defineProps({ look: Object, disabled: Boolean, clipStart: { type: Number, default: 0 }, clipEnd: Number,
  speed: { type: Number, default: 1 } })
const emit = defineEmits(['change', 'preview'])
const value = computed(() => filmLook(props.look))
const grade = computed(() => readFilmFilter(props.look?.filter))
const duration = computed(() => (props.clipEnd - props.clipStart) / props.speed)
function change(key, next) { emit('change', { ...props.look, [key]: next }) }
function strength(event, action) {
  emit(action, { ...props.look, filter: { ...props.look.filter, strength: event.target.valueAsNumber / 100 } })
}
function setFade(input) {
  const seconds = input.valueAsNumber
  const end = Number.isFinite(seconds) ? props.clipStart + Math.min(duration.value, Math.max(.01, seconds)) * props.speed : null
  change('filter', { ...props.look.filter, fadeEnd: end })
}
</script>

<template>
  <div class="film-look-fields">
    <label>滤镜<select :value="grade?.preset.id || ''" :disabled="disabled" @change="change('filter', $event.target.value ? { id: $event.target.value, strength: 1 } : null)">
      <option value="">无</option><option v-for="filter in filmFilters" :key="filter.id" :value="filter.id">{{ filter.label }}</option>
    </select></label>
    <template v-if="grade">
      <label>强度<input type="range" min="0" max="100" :value="Math.round(grade.strength * 100)" :disabled="disabled"
        @input="strength($event, 'preview')" @change="strength($event, 'change')" /><output>{{ Math.round(grade.strength * 100) }}%</output></label>
      <label v-if="duration > 0">淡出至<input type="number" min=".01" :max="duration" step=".01" placeholder="片尾不淡出"
        :value="grade.fadeEnd == null ? '' : Number(((grade.fadeEnd - clipStart) / speed).toFixed(2))"
        :disabled="disabled" @change="setFade($event.target)" /> 秒</label>
    </template>
    <details><summary>画面效果</summary><div class="film-look-fields">
    <div class="film-look-presets"><button v-for="preset in filmLookPresets" :key="preset.id" type="button" :disabled="disabled"
      :aria-pressed="JSON.stringify(value) === JSON.stringify(filmLook(preset.value))" @click="emit('change', { ...preset.value, filter: look?.filter, post: look?.post })">{{ preset.label }}</button></div>
    <label>画幅<select :value="value.frame" :disabled="disabled" @change="change('frame', $event.target.value)"><option value="source">原画幅</option><option value="2.39:1">2.39:1 宽银幕</option><option value="4:3">4:3 老照片</option></select></label>
    <label v-for="[key, label] in [['warmth', '暖色'], ['glow', '柔光'], ['vignette', '暗角'], ['grain', '颗粒']]" :key="key">{{ label }}<input type="range" min="0" max="1" step=".01" :value="value[key]" :disabled="disabled" @change="change(key, Number($event.target.value))" /><output>{{ Math.round(value[key] * 100) }}</output></label>
    </div></details>
  </div>
</template>
