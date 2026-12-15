<script setup>
import { opticsFields } from '../../desktop/stage/material.mjs'

import { detailFields, environmentPresets, environmentOptics } from '../../desktop/stage/environment-material.mjs'

const props = defineProps(['value', 'imported', 'environment', 'source', 'maps'])
const basic = Object.fromEntries(Object.entries(opticsFields).filter(([key]) => !Object.hasOwn(detailFields, key)))
function resetDetail() {
  const remaining = Object.fromEntries(Object.entries(props.value ?? {}).filter(([key]) => !Object.hasOwn(detailFields, key)))
  emit('change', Object.keys(remaining).length ? remaining : undefined)
}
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
  <template v-if="environment">
    <label v-if="!imported">环境材质<select value="" @change="emit('change', environmentOptics($event.target.value, maps, source)); $event.target.value = ''">
      <option value="" disabled>选择材质</option>
      <option v-for="([title], key) in environmentPresets" :key="key" :value="key">{{ title }}</option>
    </select></label>
    <details>
      <summary>环境细节 · Cycles</summary>
      <label v-for="([title, min, max, step, initial], key) in detailFields" :key="key">
        {{ title }}<input type="number" :min="min" :max="max" :step="step" :placeholder="String(initial)"
          :value="value?.[key] ?? ''" @change="set(key, $event.target.value)" />
      </label>
      <button type="button" @click="resetDetail">清除细节</button>
    </details>
  </template>
  <label v-for="([label, min, max, step, fallback], key) in basic" :key="key"
    v-show="imported || value?.[key] != null || !['roughness', 'metallic'].includes(key)">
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
