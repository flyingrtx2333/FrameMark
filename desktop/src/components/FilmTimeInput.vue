<script setup>
const seconds = defineModel({ type: Number, required: true })
const props = defineProps({ min: { type: Number, default: 0 }, max: Number })
const roundSeconds = time => Math.round(time * 1000) / 1000

// Round only the displayed value. Changing text or volume must not move a frame boundary.
function edit(event) {
  const input = event.target
  const value = roundSeconds(input.valueAsNumber)
  if (Number.isFinite(value) && value !== input.valueAsNumber) input.value = String(value)
  seconds.value = props.max != null && value === roundSeconds(props.max) ? props.max : value
}
</script>

<template>
  <input class="film-time-input" type="number" inputmode="decimal" required step="0.001"
    :min="min" :max="max == null ? undefined : roundSeconds(max)"
    :value="Number.isFinite(seconds) ? roundSeconds(seconds) : ''" @input="edit" />
</template>
