<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'

const props = defineProps({
  modelValue: { type: Number, required: true },
  presets: { type: Array, default: () => [30, 60, 90] },
  disabled: Boolean,
})
const emit = defineEmits(['update:modelValue'])
const minimum = 4
const maximum = 600
const panelId = useId()
const root = ref(null)
const trigger = ref(null)
const input = ref(null)
const open = ref(false)
const draft = ref('')
const duration = computed(() => Number(draft.value))
const valid = computed(() => Number.isInteger(duration.value) && duration.value >= minimum && duration.value <= maximum)

async function toggle() {
  if (open.value) {
    open.value = false
    return
  }
  draft.value = String(props.modelValue)
  open.value = true
  await nextTick()
  input.value?.focus()
}

function closeAndFocusTrigger() {
  open.value = false
  trigger.value?.focus()
}

function select(value) {
  emit('update:modelValue', value)
  closeAndFocusTrigger()
}

function applyCustomDuration() {
  if (valid.value) select(duration.value)
}

function dismissOutside(event) {
  if (open.value && !root.value?.contains(event.target)) open.value = false
}

function onEscape(event) {
  if (!open.value) return
  event.preventDefault()
  event.stopPropagation()
  closeAndFocusTrigger()
}

watch(() => props.disabled, (disabled) => {
  if (disabled) open.value = false
})
onMounted(() => document.addEventListener('pointerdown', dismissOutside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', dismissOutside))
</script>

<template>
  <div ref="root" class="home-duration-picker" @keydown.esc="onEscape">
    <button ref="trigger" class="duration-trigger" type="button" :disabled="disabled"
      :aria-label="`首页目标时长，${modelValue} 秒`" :aria-expanded="open" :aria-controls="open ? panelId : undefined"
      @click="toggle">
      {{ modelValue }} 秒 <WorkbenchIcon name="chevron" />
    </button>
    <div v-if="open" :id="panelId" class="duration-popover" role="group" aria-label="目标时长">
      <div class="duration-presets">
        <button v-for="preset in presets" :key="preset" type="button" :aria-pressed="modelValue === Number(preset)"
          @click="select(Number(preset))">{{ preset }} 秒</button>
      </div>
      <div class="duration-custom">
        <label class="duration-input">
          <input ref="input" v-model="draft" type="number" inputmode="numeric" :min="minimum" :max="maximum" step="1"
            aria-label="自定义项目时长（秒）" :aria-invalid="!valid" @keydown.enter.stop.prevent="applyCustomDuration" />
          <span>秒</span>
        </label>
        <button type="button" :disabled="!valid" @click="applyCustomDuration">应用</button>
      </div>
      <small v-if="!valid" class="duration-error" role="status">请输入 4–600 秒整数</small>
    </div>
  </div>
</template>
