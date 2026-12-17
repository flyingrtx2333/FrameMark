<script setup>
import { computed, ref, watch } from 'vue'
import { vgenvDeoilAvailable, vgenvUpscaleSource } from '../../desktop/vgenv-model.mjs'

const props = defineProps({ settings: { type: Object, required: true }, tier: String, resolution: String, disabled: Boolean })
const emit = defineEmits(['change'])
const swift = computed(() => props.tier === 'swift')
const canDeoil = computed(() => vgenvDeoilAvailable(props.tier, props.resolution, props.settings.combatEnhancement))
const deoilTitle = computed(() => canDeoil.value ? '去油优化'
  : props.settings.combatEnhancement ? '武打增强时不支持去油'
  : vgenvUpscaleSource(props.resolution) ? '超分时不支持去油' : '去油仅支持快速、标准档')
const speed = ref(3)
watch(() => props.settings.motionSpeed, value => { speed.value = value ?? 3 }, { immediate: true })
</script>

<template>
  <div class="vgenv-combat">
    <button type="button" :aria-pressed="canDeoil && settings.deoil !== false" :disabled="disabled || !canDeoil"
      :title="deoilTitle" @click="emit('change', { deoil: settings.deoil === false })">去油优化</button>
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
