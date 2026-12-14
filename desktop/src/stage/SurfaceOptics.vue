<script setup>
import { opticsFields } from '../../desktop/stage/material.mjs'

const props = defineProps(['value', 'imported'])
const emit = defineEmits(['change'])

function set(key, raw) {
  const next = { ...props.value }
  if (raw === '') delete next[key]
  else if (key === 'absorptionColor') next[key] = raw
  else {
    const [, min, max] = opticsFields[key]
    next[key] = Math.min(max, Math.max(min, Number(raw)))
  }
  emit('change', Object.keys(next).length ? next : undefined)
}
</script>

<template>
  <label v-for="([label, min, max, step, fallback], key) in opticsFields" :key="key"
    v-show="imported || !['roughness', 'metallic'].includes(key)">
    {{ label }}
    <input
      type="number"
      :min="min"
      :max="max"
      :step="step"
      :placeholder="imported ? '原始' : String(fallback)"
      :value="value?.[key] ?? ''"
      @change="set(key, $event.target.value)"
    />
  </label>
  <label v-if="value?.absorptionDistance > 0">
    透光色
    <input
      type="color"
      :value="value.absorptionColor || '#ffffff'"
      @change="set('absorptionColor', $event.target.value)"
    />
  </label>
</template>
