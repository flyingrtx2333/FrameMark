<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({
  modelValue: { type: [Number, String], default: 5 },
  durations: { type: Array, default: () => [] },
  ariaLabel: { type: String, default: '自定义视频时长' },
})

const emit = defineEmits(['update:modelValue'])
const inputValue = ref(String(props.modelValue || 5))
const supportedDurations = computed(() => [...new Set(props.durations.map(Number))]
  .filter((item) => Number.isInteger(item))
  .sort((left, right) => left - right))
const presets = computed(() => [5, 10, 15].filter((item) => supportedDurations.value.includes(item)))
const minimum = computed(() => supportedDurations.value[0] || 4)
const maximum = computed(() => supportedDurations.value.at(-1) || 15)
const isCustom = computed(() => !presets.value.includes(Number(props.modelValue)))
const isInvalid = computed(() => !supportedDurations.value.includes(Number(props.modelValue)))

watch(() => props.modelValue, (value) => {
  inputValue.value = String(value ?? '')
})

watch(supportedDurations, (durations) => {
  if (!durations.length || durations.includes(Number(props.modelValue))) return
  selectDuration(durations.includes(5) ? 5 : durations[0])
})

function selectDuration(value) {
  const duration = Number(value)
  if (!Number.isInteger(duration) || !supportedDurations.value.includes(duration)) return
  inputValue.value = String(duration)
  emit('update:modelValue', duration)
}

function updateCustomDuration(event) {
  inputValue.value = event.target.value
  emit('update:modelValue', event.target.value === '' ? '' : Number(event.target.value))
}
</script>

<template>
  <div class="video-duration-picker">
    <span class="video-duration-picker__label">时长</span>
    <div class="video-duration-picker__controls">
      <div class="video-duration-picker__presets" aria-label="视频时长快捷选项">
        <button
          v-for="duration in presets"
          :key="duration"
          :class="{ active: Number(modelValue) === duration }"
          type="button"
          @click="selectDuration(duration)"
        >{{ duration }}</button>
      </div>
      <label :class="['video-duration-picker__custom', { active: isCustom }]">
        <input
          :value="inputValue"
          type="number"
          inputmode="numeric"
          step="1"
          :min="minimum"
          :max="maximum"
          :aria-label="ariaLabel"
          @input="updateCustomDuration"
        />
        <span>秒</span>
      </label>
    </div>
    <small :class="{ invalid: isInvalid }">{{ isInvalid ? `请输入 ${minimum}–${maximum} 秒整数` : `${minimum}–${maximum} 秒整数` }}</small>
  </div>
</template>
