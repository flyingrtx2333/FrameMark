<script setup>
import { ref, watch } from 'vue'

const props = defineProps({ settings: { type: Object, required: true }, swift: Boolean, disabled: Boolean })
const emit = defineEmits(['change'])
const speed = ref(3)
watch(() => props.settings.motionSpeed, value => { speed.value = value ?? 3 }, { immediate: true })
</script>

<template>
  <div class="vgenv-combat">
    <button type="button" :aria-pressed="settings.combatEnhancement" :disabled="disabled || (swift && !settings.combatEnhancement)"
      :title="swift ? '极速档不支持武打增强' : '武打增强'"
      @click="emit('change', { combatEnhancement: !settings.combatEnhancement, motionSpeed: speed })">
      武打增强
    </button>
    <small v-if="swift">极速档不支持</small>
    <label v-else-if="settings.combatEnhancement">
      动作速度
      <input v-model.number="speed" type="range" min="-10" max="10" step="1" aria-label="动作速度" :disabled="disabled"
        @change="emit('change', { combatEnhancement: true, motionSpeed: speed })" />
      <output>{{ speed }}</output>
    </label>
  </div>
</template>
