<script setup>
import { computed, useId } from 'vue'
const gradientId = `story-loading-${useId()}`
const props = defineProps({
  message: { type: String, default: '正在准备创作内容…' },
  progress: { type: Number, default: null },
  jobs: { type: Array, default: () => [] },
  compact: Boolean,
  actionLabel: { type: String, default: '' },
})
defineEmits(['action'])
const percentage = computed(() => props.progress == null || !Number.isFinite(props.progress) ? null : Math.min(100, Math.max(0, props.progress)))
</script>
<template>
  <div class="story-loading" :class="{ 'is-compact': compact }" aria-busy="true">
    <div class="story-loading-bubble" aria-hidden="true">镜头就位，故事开场</div>
    <div class="story-loading-stage" aria-hidden="true">
      <span class="story-loading-spark spark-one">✦</span><span class="story-loading-spark spark-two">✧</span>
      <div class="story-loading-character">
        <svg viewBox="0 0 200 200" class="story-loading-art">
          <defs><linearGradient :id="gradientId" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fff1d6"/><stop offset="1" stop-color="#ffb873"/></linearGradient></defs>
          <g class="story-loading-arm"><path d="M145 119q25 8 29-13"/><path d="m168 106 7-6 3 8"/></g>
          <path class="story-loading-arm-rest" d="M54 122q-18 5-21 22"/>
          <g class="story-loading-body">
            <path class="story-loading-foot" d="m77 161-5 12m52-12 5 12"/>
            <rect class="story-loading-body-shell" x="49" y="76" width="102" height="88" rx="27" :fill="`url(#${gradientId})`"/>
            <path class="story-loading-body-shine" d="M61 111V99q0-11 12-11h15"/>
            <rect class="story-loading-face" x="68" y="103" width="64" height="37" rx="18"/>
            <g class="story-loading-eyes"><path d="M88 116v10m24-10v10"/></g>
            <path class="story-loading-smile" d="M95 148q5 4 10 0"/>
            <g class="story-loading-clapper"><rect x="46" y="61" width="108" height="22" rx="7"/><path d="m66 62-13 20m42-20L82 82m42-20-13 20m42-20-13 20"/></g>
            <circle class="story-loading-hinge" cx="56" cy="83" r="5"/>
          </g>
        </svg>
      </div>
      <div class="story-loading-shadow"></div>
    </div>
    <div class="story-loading-status" role="status" aria-live="polite">
      <details v-if="jobs.length > 1" class="story-loading-details"><summary><i></i><span>{{ message }}</span></summary><ul><li v-for="job in jobs" :key="job.id"><span>{{ job.message || '等待处理' }}</span><progress v-if="Number.isFinite(job.progress)" :value="job.progress" max="100" :aria-label="job.message || '任务进度'"></progress></li></ul></details>
      <div v-else class="story-loading-message"><i></i><span>{{ message }}</span><b v-if="percentage !== null">{{ Math.round(percentage) }}%</b></div>
      <progress v-if="percentage !== null" class="story-loading-progress" :value="percentage" max="100" aria-label="任务进度"></progress>
    </div>
    <button v-if="actionLabel" class="story-loading-action" type="button" @click="$emit('action')">{{ actionLabel }}</button>
  </div>
</template>
