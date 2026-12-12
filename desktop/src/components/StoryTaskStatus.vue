<script setup>
import { computed } from 'vue'
import { vFloatingDrag } from '@/utils/floatingDrag.js'
const props = defineProps({ job: { type: Object, required: true }, title: { type: String, default: '创作任务' }, expandable: Boolean })
defineEmits(['show'])
const progress = computed(() => props.job.progress == null || !Number.isFinite(Number(props.job.progress)) ? null : Math.max(0, Math.min(100, Number(props.job.progress))))
</script>
<template>
  <aside v-floating-drag:task class="story-task-status" role="status" aria-live="polite">
    <header><span>{{ title }}</span><b v-if="progress !== null">{{ Math.round(progress) }}%</b></header>
    <p>{{ job.message || '正在处理…' }}</p>
    <progress v-if="progress !== null" :value="progress" max="100" aria-label="任务进度"></progress>
    <button v-if="expandable" type="button" @click="$emit('show')">查看进度</button>
  </aside>
</template>
