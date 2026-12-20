<script setup>
import { computed, onMounted, ref } from 'vue'
import { storyApi } from '@/api/story.js'

const ranges = [
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部' },
]

const range = ref('all')
const overview = ref(null)
const loading = ref(true)
const refreshing = ref(false)
const error = ref('')
const chartMetric = ref('tokens')
const hoveredBucketKey = ref('')

const summary = computed(() => overview.value?.summary || {
  total_calls: 0, success_calls: 0, failed_calls: 0,
  input_tokens: 0, output_tokens: 0, cached_tokens: 0, total_tokens: 0,
  estimated_calls: 0, estimated_tokens: 0, today_calls: 0, today_tokens: 0,
  avg_tokens_per_call: 0,
})
const trend = computed(() => overview.value?.trend || [])
const models = computed(() => overview.value?.models || [])
const stages = computed(() => overview.value?.stages || [])
const recent = computed(() => overview.value?.recent || [])

const rangeLabel = computed(() => ranges.find((item) => item.value === range.value)?.label || '全部')
const cacheHitRate = computed(() => {
  const input = Number(summary.value.input_tokens || 0)
  if (input <= 0) return 0
  return Math.round((Number(summary.value.cached_tokens || 0) / input) * 1000) / 10
})
const granularityHint = computed(() => ({ hour: '每 2 小时', day: '按日统计', month: '按月统计' }[overview.value?.granularity] || '按日统计'))
const maxTrendValue = computed(() => {
  const values = trend.value.map((item) => (chartMetric.value === 'calls' ? Number(item.calls || 0) : Number(item.tokens || 0)))
  return Math.max(1, ...values)
})
const activeBucket = computed(() => {
  if (!trend.value.length || !hoveredBucketKey.value) return null
  return trend.value.find((item) => item.key === hoveredBucketKey.value) || null
})
const axisTickIndexes = computed(() => {
  const count = trend.value.length
  if (count <= 0) return new Set()
  if (count <= 7) return new Set(Array.from({ length: count }, (_, idx) => idx))
  const desired = Math.min(5, count)
  const ticks = new Set([0, count - 1])
  for (let i = 1; i < desired - 1; i += 1) ticks.add(Math.round((i * (count - 1)) / (desired - 1)))
  return ticks
})

onMounted(() => load())

async function load(nextRange) {
  if (nextRange) range.value = nextRange
  refreshing.value = true
  error.value = ''
  try {
    overview.value = await storyApi.aiUsageOverview({ range: range.value })
  } catch (reason) {
    error.value = reason?.message || '读取 AI 调用记录失败'
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('zh-CN')
}

function formatTokens(value) {
  const numeric = Number(value || 0)
  if (numeric >= 100000000) return `${(numeric / 100000000).toFixed(2)} 亿`
  if (numeric >= 10000) return `${(numeric / 10000).toFixed(1)} 万`
  return formatNumber(numeric)
}

function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(date)
}

function formatDuration(ms) {
  const numeric = Number(ms || 0)
  if (numeric < 1000) return `${Math.round(numeric)} ms`
  return `${(numeric / 1000).toFixed(1)} s`
}

function barHeightPercent(value) {
  const numeric = Number(value || 0)
  if (numeric <= 0) return 0
  return Math.max(5, Math.min(100, Math.round((numeric / maxTrendValue.value) * 100)))
}

function axisAlignClass(index) {
  if (index === 0) return 'is-start'
  if (index === trend.value.length - 1) return 'is-end'
  return ''
}

function statusLabel(item) {
  if (!item.ok) return '失败'
  return item.source === 'estimated' ? '估算' : '成功'
}
</script>

<template>
  <section class="profile-section-content ai-usage-panel" aria-label="AI 调用记录">
    <div class="ai-usage-toolbar">
      <div class="ai-usage-toolbar__title">
        <h2>Token 消耗概览</h2>
        <span>{{ rangeLabel }}</span>
      </div>
      <div class="ai-usage-toolbar__controls">
        <div class="history-overview__segmented" role="tablist" aria-label="统计时间范围">
          <button
            v-for="item in ranges"
            :key="item.value"
            type="button"
            role="tab"
            :aria-selected="range === item.value"
            :class="{ active: range === item.value }"
            @click="load(item.value)"
          >
            {{ item.label }}
          </button>
        </div>
        <button type="button" class="ai-usage-refresh" :disabled="refreshing" @click="load()">
          {{ refreshing ? '正在刷新…' : '刷新' }}
        </button>
      </div>
    </div>

    <p v-if="error" class="quick-message error" role="alert">{{ error }}</p>

    <div class="ai-usage-metrics">
      <div class="ai-usage-metric">
        <span class="ai-usage-metric__label">调用次数</span>
        <strong class="ai-usage-metric__value">{{ formatNumber(summary.total_calls) }}</strong>
        <small class="ai-usage-metric__meta">成功 {{ formatNumber(summary.success_calls) }} · 失败 {{ formatNumber(summary.failed_calls) }}</small>
      </div>
      <div class="ai-usage-metric">
        <span class="ai-usage-metric__label">Token 总消耗</span>
        <strong class="ai-usage-metric__value" :title="formatNumber(summary.total_tokens)">{{ formatTokens(summary.total_tokens) }}</strong>
        <small class="ai-usage-metric__meta">输入 {{ formatTokens(summary.input_tokens) }} · 输出 {{ formatTokens(summary.output_tokens) }}</small>
      </div>
      <div class="ai-usage-metric">
        <span class="ai-usage-metric__label">缓存命中</span>
        <strong class="ai-usage-metric__value" :title="formatNumber(summary.cached_tokens)">{{ formatTokens(summary.cached_tokens) }}</strong>
        <small class="ai-usage-metric__meta">占输入 {{ cacheHitRate }}% · 估算调用 {{ formatNumber(summary.estimated_calls) }} 次</small>
      </div>
      <div class="ai-usage-metric">
        <span class="ai-usage-metric__label">今日消耗</span>
        <strong class="ai-usage-metric__value" :title="formatNumber(summary.today_tokens)">{{ formatTokens(summary.today_tokens) }}</strong>
        <small class="ai-usage-metric__meta">今日调用 {{ formatNumber(summary.today_calls) }} 次 · 单次均值 {{ formatTokens(summary.avg_tokens_per_call) }}</small>
      </div>
    </div>

    <section class="ai-usage-trend" aria-label="Token 消耗趋势">
      <header class="history-section-head">
        <div class="history-section-head__copy">
          <h3>{{ chartMetric === 'tokens' ? 'Token 消耗趋势' : '调用次数趋势' }}</h3>
          <span v-if="activeBucket">
            {{ activeBucket.label }} · {{ formatNumber(activeBucket.calls) }} 次 · {{ formatNumber(activeBucket.tokens) }} Token
          </span>
          <span v-else>{{ granularityHint }}</span>
        </div>
        <div class="history-overview__segmented is-compact" role="group" aria-label="趋势指标">
          <button type="button" :class="{ active: chartMetric === 'tokens' }" @click="chartMetric = 'tokens'">Token</button>
          <button type="button" :class="{ active: chartMetric === 'calls' }" @click="chartMetric = 'calls'">次数</button>
        </div>
      </header>
      <div class="history-trend-chart" :class="{ 'has-hover': Boolean(hoveredBucketKey) }" @mouseleave="hoveredBucketKey = ''">
        <div class="history-trend-chart__grid" aria-hidden="true"><span></span><span></span><span></span></div>
        <div
          v-for="(bucket, index) in trend"
          :key="bucket.key"
          class="history-trend-bar"
          :class="{ 'is-hovered': hoveredBucketKey === bucket.key, 'is-empty': (chartMetric === 'calls' ? bucket.calls : bucket.tokens) <= 0 }"
          tabindex="0"
          :aria-label="`${bucket.label}：${bucket.calls} 次调用，${bucket.tokens} Token`"
          @mouseenter="hoveredBucketKey = bucket.key"
          @focus="hoveredBucketKey = bucket.key"
          @blur="hoveredBucketKey = ''"
        >
          <div class="history-trend-bar__track">
            <div
              class="history-trend-bar__fill is-duration"
              :style="{ height: `${barHeightPercent(chartMetric === 'calls' ? bucket.calls : bucket.tokens)}%` }"
            ></div>
          </div>
          <span v-if="axisTickIndexes.has(index)" class="history-trend-bar__axis" :class="axisAlignClass(index)">{{ bucket.label }}</span>
        </div>
      </div>
      <footer class="history-trend__legend">
        <span><i class="is-duration"></i>{{ chartMetric === 'tokens' ? 'Token 消耗' : '调用次数' }}</span>
      </footer>
    </section>

    <div class="ai-usage-breakdowns">
      <section class="ai-usage-block" aria-label="各模型统计">
        <header class="history-section-head">
          <div class="history-section-head__copy">
            <h3>按模型统计</h3>
            <span>按 Token 消耗排行</span>
          </div>
        </header>
        <ul v-if="models.length" class="ai-usage-rank">
          <li v-for="item in models" :key="item.model" class="ai-usage-rank__item">
            <div class="ai-usage-rank__row">
              <strong :title="item.model">{{ item.model }}</strong>
              <span :title="`${formatNumber(item.total_tokens)} Token`">{{ formatNumber(item.calls) }} 次 · {{ formatTokens(item.total_tokens) }}</span>
            </div>
            <div class="ai-usage-rank__meter"><i :style="{ width: `${Math.max(2, item.token_share)}%` }"></i></div>
            <small class="ai-usage-rank__meta">输入 {{ formatTokens(item.input_tokens) }} · 输出 {{ formatTokens(item.output_tokens) }} · 占比 {{ item.token_share }}%</small>
          </li>
        </ul>
        <p v-else class="history-breakdown-empty">当前范围内暂无模型调用</p>
      </section>

      <section class="ai-usage-block" aria-label="各环节统计">
        <header class="history-section-head">
          <div class="history-section-head__copy">
            <h3>按环节统计</h3>
            <span>按 Token 消耗排行</span>
          </div>
        </header>
        <ul v-if="stages.length" class="ai-usage-rank">
          <li v-for="item in stages" :key="item.stage" class="ai-usage-rank__item">
            <div class="ai-usage-rank__row">
              <strong :title="item.stage">{{ item.stage }}</strong>
              <span :title="`${formatNumber(item.total_tokens)} Token`">{{ formatNumber(item.calls) }} 次 · {{ formatTokens(item.total_tokens) }}</span>
            </div>
            <div class="ai-usage-rank__meter"><i :style="{ width: `${Math.max(2, item.token_share)}%` }"></i></div>
            <small class="ai-usage-rank__meta">输入 {{ formatTokens(item.input_tokens) }} · 输出 {{ formatTokens(item.output_tokens) }} · 占比 {{ item.token_share }}%</small>
          </li>
        </ul>
        <p v-else class="history-breakdown-empty">当前范围内暂无环节记录</p>
      </section>
    </div>

    <section class="ai-usage-recent" aria-label="最近调用记录">
      <header class="history-section-head">
        <div class="history-section-head__copy">
          <h3>最近调用</h3>
          <span>显示最近 {{ recent.length }} 次调用</span>
        </div>
      </header>
      <div v-if="recent.length" class="ai-usage-table" role="table" aria-label="最近 AI 调用记录">
        <div class="ai-usage-table__head" role="row">
          <span>时间</span><span>环节</span><span>模型</span><span>输入</span><span>输出</span><span>合计 Token</span><span>耗时</span><span>状态</span>
        </div>
        <div v-for="(item, index) in recent" :key="item.id || index" class="ai-usage-table__row" role="row">
          <time :datetime="item.time">{{ formatTime(item.time) }}</time>
          <span><em class="ai-usage-stage" :title="item.stage">{{ item.stage }}</em></span>
          <strong :title="item.model">{{ item.model }}</strong>
          <span>{{ formatNumber(item.input_tokens) }}</span>
          <span>{{ formatNumber(item.output_tokens) }}</span>
          <strong>{{ formatNumber(item.total_tokens) }}</strong>
          <span>{{ formatDuration(item.duration_ms) }}</span>
          <span class="ai-usage-status" :class="item.ok ? 'is-ok' : 'is-failed'" :title="item.error || ''">{{ statusLabel(item) }}</span>
        </div>
      </div>
      <p v-else-if="!loading" class="history-breakdown-empty">暂无 AI 调用记录，使用 AI 生成后会在这里自动统计。</p>
      <p v-else class="history-breakdown-empty">正在读取 AI 调用记录…</p>
    </section>
  </section>
</template>
