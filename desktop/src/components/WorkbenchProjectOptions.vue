<script setup>
import StorySelect from './StorySelect.vue'
import WorkbenchIcon from './WorkbenchIcon.vue'

defineProps({
  ratio: { type: String, default: '16:9' },
  ratioOptions: { type: Array, required: true },
  aspectSaving: Boolean,
  styleName: { type: String, default: '未指定' },
  styleImage: { type: String, default: '' },
})

defineEmits(['update:ratio', 'select-style'])
</script>

<template>
  <div class="workbench-project-options">
    <slot name="leading" />
    <div class="workbench-project-option">
      <span>画幅</span>
      <StorySelect :model-value="ratio" :options="ratioOptions" :disabled="aspectSaving" aria-label="项目画幅"
        @update:model-value="$emit('update:ratio', $event)" />
    </div>
    <div class="workbench-project-option">
      <span>画面风格</span>
      <button class="workbench-project-style" type="button" :aria-label="`项目画面风格，当前${styleName}`"
        :title="styleName" @click="$emit('select-style')">
        <img v-if="styleImage" :src="styleImage" alt="" />
        <span>{{ styleName }}</span><WorkbenchIcon name="chevron" />
      </button>
    </div>
  </div>
</template>
