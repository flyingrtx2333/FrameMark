<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'

const props = defineProps({
  modelValue: { type: [String, Number], default: '' },
  options: { type: Array, default: () => [] },
  placeholder: { type: String, default: '请选择' },
  disabled: { type: Boolean, default: false },
  ariaLabel: { type: String, default: '选择选项' },
  menuMinWidth: { type: Number, default: 132 },
  menuAutoWidth: { type: Boolean, default: false },
  menuTarget: { type: String, default: 'body' },
  menuClass: { type: String, default: '' },
})

const emit = defineEmits(['update:modelValue', 'change'])
const root = ref(null)
const menu = ref(null)
const open = ref(false)
const activeIndex = ref(-1)
const menuStyle = ref({})
const workbenchContext = computed(() => Boolean(root.value?.closest('.production-workbench,.wb-overlay')))

const normalizedOptions = computed(() => props.options.map((item) => (
  typeof item === 'object' && item !== null
    ? item
    : { value: item, label: String(item) }
)))
const selectedIndex = computed(() => normalizedOptions.value.findIndex((item) => sameValue(item.value, props.modelValue)))
const selectedOption = computed(() => normalizedOptions.value[selectedIndex.value] || null)

function sameValue(left, right) {
  return Object.is(left, right) || String(left ?? '') === String(right ?? '')
}

function updatePosition() {
  const rect = root.value?.getBoundingClientRect()
  if (!rect) return
  const gap = 6
  const maxWidth = Math.max(132, window.innerWidth - 16)
  let menuWidth = Math.min(maxWidth, Math.max(rect.width, props.menuMinWidth))
  if (props.menuAutoWidth && menu.value) {
    menu.value.style.width = 'max-content'
    menu.value.style.maxWidth = `${maxWidth}px`
    menuWidth = Math.min(maxWidth, Math.max(rect.width, menu.value.getBoundingClientRect().width))
    menu.value.style.width = `${menuWidth}px`
  }
  const preferredHeight = Math.min(280, Math.max(44, normalizedOptions.value.length * 38 + 8))
  const spaceBelow = window.innerHeight - rect.bottom - gap
  const openUp = spaceBelow < preferredHeight && rect.top > spaceBelow
  const maxHeight = Math.max(88, Math.min(280, openUp ? rect.top - gap - 10 : spaceBelow - 10))
  menuStyle.value = {
    left: `${Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8))}px`,
    top: openUp ? 'auto' : `${rect.bottom + gap}px`,
    bottom: openUp ? `${window.innerHeight - rect.top + gap}px` : 'auto',
    width: `${menuWidth}px`,
    maxHeight: `${maxHeight}px`,
  }
}

async function toggle() {
  if (props.disabled) return
  open.value = !open.value
  if (!open.value) return
  activeIndex.value = selectedIndex.value >= 0 ? selectedIndex.value : firstEnabledIndex()
  await nextTick()
  updatePosition()
  scrollActiveIntoView()
}

function close() {
  open.value = false
}

function selectOption(option) {
  if (option.disabled) return
  emit('update:modelValue', option.value)
  emit('change', option.value)
  close()
  root.value?.querySelector('button')?.focus()
}

function firstEnabledIndex() {
  return normalizedOptions.value.findIndex((item) => !item.disabled)
}

function moveActive(direction) {
  const items = normalizedOptions.value
  if (!items.length) return
  let index = activeIndex.value
  for (let attempt = 0; attempt < items.length; attempt += 1) {
    index = (index + direction + items.length) % items.length
    if (!items[index].disabled) {
      activeIndex.value = index
      nextTick(scrollActiveIntoView)
      return
    }
  }
}

async function onKeydown(event) {
  if (props.disabled) return
  if (event.key === 'Escape' && open.value) {
    event.stopPropagation()
    close()
    return
  }
  if (event.key === 'Tab') close()
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value) await toggle()
    else moveActive(event.key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (!open.value) await toggle()
    else if (activeIndex.value >= 0) selectOption(normalizedOptions.value[activeIndex.value])
  }
}

function scrollActiveIntoView() {
  const list = menu.value
  const item = list?.querySelector(`[data-index="${activeIndex.value}"]`)
  if (!list || !item) return
  if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop
  else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight
}

function onDocumentPointerDown(event) {
  if (!open.value || root.value?.contains(event.target) || menu.value?.contains(event.target)) return
  close()
}

function onViewportChange(event) {
  const target = event?.target
  if (!open.value || (target?.nodeType && menu.value?.contains(target))) return
  const rect = root.value?.getBoundingClientRect()
  if (!rect || rect.bottom <= 0 || rect.top >= window.innerHeight) close()
  else updatePosition()
}

watch(() => props.disabled, (disabled) => {
  if (disabled) close()
})

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  window.addEventListener('resize', onViewportChange)
  document.addEventListener('scroll', onViewportChange, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('resize', onViewportChange)
  document.removeEventListener('scroll', onViewportChange, true)
})
</script>

<template>
  <div ref="root" class="story-select" :class="{ open, disabled }">
    <button
      type="button"
      :aria-label="ariaLabel"
      :aria-expanded="open"
      aria-haspopup="listbox"
      :disabled="disabled"
      @click="toggle"
      @keydown="onKeydown"
    >
      <slot name="trigger">
        <span v-if="selectedOption?.logo || selectedOption?.icon" class="model-option-label">
          <img v-if="selectedOption.logo" :src="selectedOption.logo" alt="" class="model-option-logo" />
          <WorkbenchIcon v-else :name="selectedOption.icon" class="model-option-icon" />
          <span>{{ selectedOption.label }}</span>
        </span>
        <span v-else :class="{ placeholder: !selectedOption }">{{ selectedOption?.label || placeholder }}</span>
        <i aria-hidden="true"></i>
      </slot>
    </button>
    <Teleport :to="menuTarget">
      <Transition name="story-select-menu">
        <div v-if="open" ref="menu" class="story-select__menu" :class="[menuClass, { 'is-workbench': workbenchContext }]" :style="menuStyle" role="listbox" :aria-label="ariaLabel">
          <button
            v-for="(option, index) in normalizedOptions"
            :key="`${String(option.value)}-${index}`"
            type="button"
            role="option"
            :data-index="index"
            :aria-selected="sameValue(option.value, modelValue)"
            :disabled="option.disabled"
            :class="{ selected: sameValue(option.value, modelValue), active: activeIndex === index }"
            @mouseenter="activeIndex = index"
            @click="selectOption(option)"
          >
            <slot name="option" :option="option">
              <span v-if="option.logo || option.icon" class="model-option-label">
                <img v-if="option.logo" :src="option.logo" alt="" class="model-option-logo" />
                <WorkbenchIcon v-else :name="option.icon" class="model-option-icon" />
                <span>{{ option.label }}</span>
              </span>
              <span v-else>{{ option.menuLabel || option.label }}</span>
            </slot>
            <i v-if="sameValue(option.value, modelValue)" aria-hidden="true">✓</i>
          </button>
          <div v-if="!normalizedOptions.length" class="story-select__empty">暂无可选项</div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
