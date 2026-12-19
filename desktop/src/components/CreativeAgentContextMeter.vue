<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { agentWorkspace, scriptExcerptLength } from '../../shared/contracts/agent-context.mjs'
import { estimateTokens } from '../../desktop/estimate-tokens.mjs'
import { storyApi } from '@/api/story.js'

const props = defineProps({
  chat: { type: Object, default: null },
  context: { type: Object, default: null },
  entry: { type: String, default: '' },
  busy: Boolean,
  uploading: Boolean,
  compacting: Boolean,
})
const emit = defineEmits(['compact'])

const contextMeter = ref(null)
const contextPinned = ref(false)
const ringRadius = 7.5
const ringCircumference = Number((2 * Math.PI * ringRadius).toFixed(3))
const budget = shallowRef()

const contextMaxTokens = computed(() => props.chat?.contextUsage?.maxTokens || 128000)
const contextUsedTokens = computed(() => {
  const usage = props.chat?.contextUsage, value = props.context
  if (usage?.usedTokens > 0) return usage.inputTokens ?? usage.usedTokens
  const scope = agentWorkspace(!!value?.episodeId, value?.hasShots, value?.step)
  return (budget.value?.[scope] || 0) + estimateTokens(props.entry)
    + estimateTokens(value?.scriptDraft?.slice(0, scriptExcerptLength(!!value.segmentId)))
    + estimateTokens(value?.sourcePrompt?.slice(0, 4000))
})
const contextUsageLabel = computed(() => props.chat?.contextUsage?.inputTokens != null
  ? '上轮输入' : props.chat?.contextUsage?.source === 'api' ? '上轮用量' : '估算')
const contextRawPercent = computed(() => {
  const max = contextMaxTokens.value
  if (!max) return 0
  return Math.min(100, Math.max(0, (contextUsedTokens.value / max) * 100))
})
const contextPercentLabel = computed(() => {
  const value = contextRawPercent.value
  if (value <= 0) return '0%'
  if (value < 1) return `${value.toFixed(1)}%`
  return `${Math.round(value)}%`
})
const ringDashOffset = computed(() => {
  const ratio = contextRawPercent.value <= 0 ? 0 : Math.max(contextRawPercent.value / 100, 0.03)
  return Number((ringCircumference * (1 - ratio)).toFixed(3))
})
const contextToneClass = computed(() => {
  if (contextRawPercent.value >= 90) return 'is-danger'
  if (contextRawPercent.value >= 75) return 'is-warning'
  return ''
})

function formatTokenCount(tokens) {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1)}k`
  return String(tokens)
}

function toggleContextPopover() {
  contextPinned.value = !contextPinned.value
  if (!contextPinned.value && contextMeter.value?.contains(document.activeElement)) {
    document.activeElement.blur()
  }
}

function closeContextOnOutside(event) {
  if (contextPinned.value && !contextMeter.value?.contains(event.target)) contextPinned.value = false
}

function closePopover() {
  if (!contextPinned.value) return false
  contextPinned.value = false
  if (contextMeter.value?.contains(document.activeElement)) document.activeElement.blur()
  return true
}

function compact() {
  if (props.busy || props.uploading || !props.chat?.compactableMessages) return
  emit('compact')
}

onMounted(() => {
  document.addEventListener('pointerdown', closeContextOnOutside)
  void storyApi.agentBudget().then(value => { budget.value = value }).catch(() => {})
})
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeContextOnOutside))
defineExpose({ closePopover })
</script>

<template>
          <div ref="contextMeter" class="creative-agent-context-meter" :class="{ 'is-open': contextPinned }">
            <div class="creative-agent-context-popover" role="region" aria-label="上下文占用详情">
              <div class="creative-agent-context-card">
                <div class="creative-agent-context-head">
                  <span>上下文</span>
                  <strong>{{ contextPercentLabel }}</strong>
                </div>
                <div class="creative-agent-context-bar" aria-hidden="true">
                  <span :class="contextToneClass" :style="{ width: `${contextRawPercent}%` }"></span>
                </div>
                <p class="creative-agent-context-tokens">{{ contextUsageLabel }} {{ contextUsedTokens.toLocaleString('zh-CN') }} / {{ formatTokenCount(contextMaxTokens) }} tokens</p>
                <p v-if="chat?.contextUsage?.planner?.totalRequests > 1" class="creative-agent-context-tokens">整轮已报输入 {{ chat.contextUsage.planner.inputTokens.toLocaleString() }} · {{ chat.contextUsage.planner.requests }}/{{ chat.contextUsage.planner.totalRequests }} 次</p>
                <p v-if="chat?.contextUsage?.cache" class="creative-agent-context-tokens">规划缓存命中 {{ chat.contextUsage.cache.cachedTokens.toLocaleString() }} / {{ chat.contextUsage.cache.inputTokens.toLocaleString() }} · 已统计 {{ chat.contextUsage.cache.requests }}/{{ chat.contextUsage.cache.totalRequests }} 次</p>
                <p v-if="chat?.contextUsage?.historyCount != null" class="creative-agent-context-tokens">历史消息 {{ chat.contextUsage.historyCount }} 条 · 图片 {{ chat.contextUsage.imageCount }} 张</p>
                <p v-if="context?.label" class="creative-agent-context-workspace" :title="context.label">{{ context.label }}</p>
                <div v-if="chat?.messages?.length || chat?.contextSummary" class="creative-agent-context-memory" :aria-busy="compacting">
                  <span aria-live="polite">{{ chat?.contextSummary ? `已压缩 ${chat.contextSummary.messageCount} 条消息` : '保留最近 10 条' }}</span>
                  <button type="button" :disabled="busy || uploading || !chat?.compactableMessages" @click="compact">{{ compacting ? '压缩中…' : '压缩对话' }}</button>
                </div>
              </div>
            </div>
            <button type="button" class="creative-agent-context-trigger" :class="contextToneClass"
              :aria-label="`上下文 ${contextPercentLabel}`" :aria-expanded="contextPinned" @click="toggleContextPopover">
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
                <circle class="creative-agent-context-track" cx="10" cy="10" :r="ringRadius" />
                <circle class="creative-agent-context-progress" cx="10" cy="10" :r="ringRadius"
                  :stroke-dasharray="ringCircumference" :stroke-dashoffset="ringDashOffset" />
              </svg>
            </button>
          </div>
</template>
