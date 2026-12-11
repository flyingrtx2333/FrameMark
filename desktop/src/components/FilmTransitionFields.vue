<script setup>
import { filmTransitions } from '@/utils/filmTimeline.js'

defineProps({ effect: Object, disabled: Boolean })
defineEmits(['change', 'preview', 'remove'])
const durations = [.2, .3, .4, .5, .6, .7, .8, .9, 1]
function selection(type) {
  return { type, sound: type === 'whip', duration: filmTransitions.find(item => item.type === type)?.duration ?? .4 }
}
</script>

<template>
  <label>转场<select :value="effect ? effect.type || 'whip' : ''" :disabled="disabled" @change="$emit('change', selection($event.target.value))">
    <option value="" disabled>选择转场</option>
    <option v-for="item in filmTransitions" :key="item.type" :value="item.type">{{ item.label }}</option>
  </select></label>
  <template v-if="effect">
    <label v-if="!effect.type || effect.type === 'whip'">方向<select :value="effect.direction" :disabled="disabled" @change="$emit('change', { direction: $event.target.value })"><option value="left">向左</option><option value="right">向右</option></select></label>
    <label v-if="effect.type !== 'match-cut'">时长<select :value="effect.duration" :disabled="disabled" @change="$emit('change', { duration: Number($event.target.value) })">
      <option v-for="duration in durations" :key="duration" :value="duration">{{ duration.toFixed(1) }} 秒</option>
    </select></label>
    <label v-if="!effect.type || effect.type === 'whip'"><input type="checkbox" :checked="effect.sound ?? (!effect.type || effect.type === 'whip')" :disabled="disabled" @change="$emit('change', { sound: $event.target.checked })" /> 风切音效</label>
    <button type="button" :disabled="disabled" @click="$emit('preview')">预览转场</button>
    <button type="button" :disabled="disabled" @click="$emit('remove')">移除转场</button>
  </template>
</template>
