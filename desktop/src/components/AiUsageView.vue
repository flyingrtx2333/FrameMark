<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'

const ranges = [
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部' },
]
const MODEL_PALETTE_SIZE = 10

const range = ref('all')
const overview = ref(null)
const loading = ref(true)
const refreshing = ref(false)
const error = ref('')
const chartMetric = ref('cost')
const hoveredBucketKey = ref('')
const highlightedModel = ref('')
let loadToken = 0

const summary = computed(() => overview.value?.summary || {
  total_calls: 0, success_calls: 0, failed_calls: 0,
  input_tokens: 0, output_tokens: 0, cached_tokens: 0, total_tokens: 0,
  estimated_calls: 0, estimated_tokens: 0, today_calls: 0, today_tokens: 0,
  avg_tokens_per_call: 0, cost_cny: 0, today_cost_cny: 0, unpriced_calls: 0,
})
const trend = computed(() => overview.value?.trend || [])
const models = computed(() => overview.value?.models || [])
const stages = computed(() => overview.value?.stages || [])
const recent = computed(() => overview.value?.recent || [])
const catalog = computed(() => overview.value?.catalog || null)
const catalogModelCount = computed(() => (catalog.value?.providers || []).reduce((total, provider) => total + provider.models.length, 0))

const rangeLabel = computed(() => ranges.find((item) => item.value === range.value)?.label || '全部')
const cacheHitRate = computed(() => {
  const input = Number(summary.value.input_tokens || 0)
  if (input <= 0) return 0
  return Math.round((Number(summary.value.cached_tokens || 0) / input) * 1000) / 10
})
const granularityHint = computed(() => ({ hour: '每 2 小时', day: '按日统计', month: '按月统计' }[overview.value?.granularity] || '按日统计'))
const metricLabel = computed(() => ({ cost: '预估花费', tokens: 'Token 消耗', calls: '调用次数' }[chartMetric.value]))
const modelOrder = computed(() => models.value.map((item) => item.model))
const maxTrendValue = computed(() => Math.max(0.000001, ...trend.value.map(metricValue)))
const hasTrendData = computed(() => trend.value.some((bucket) => Number(bucket.calls || 0) > 0))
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

const trendBars = computed(() => trend.value.map((bucket) => {
  const total = metricValue(bucket)
  const height = total > 0 ? Math.max(5, Math.min(100, Math.round((total / maxTrendValue.value) * 100))) : 0
  const merged = []
  const extra = { model: '其他', calls: 0, tokens: 0, cost_cny: 0, extra: true }
  for (const item of bucket.models || []) {
    if (modelSlot(item.model) < 0) {
      extra.calls += Number(item.calls || 0)
      extra.tokens += Number(item.tokens || 0)
      extra.cost_cny += Number(item.cost_cny || 0)
    } else {
      merged.push({ ...item, extra: false })
    }
  }
  if (extra.calls > 0) merged.push(extra)
  const segments = merged
    .map((item) => {
      const value = metricOf(item)
      return {
        ...item,
        value,
        percent: total > 0 ? (value / total) * 100 : 0,
        color: item.extra ? 'var(--ai-model-other)' : modelColor(item.model),
      }
    })
    .filter((item) => item.value > 0)
    .sort((a, b) => segmentSlot(b) - segmentSlot(a))
  return { bucket, total, height, segments }
}))

const chartLegend = computed(() => {
  const items = modelOrder.value.slice(0, MODEL_PALETTE_SIZE).map((model) => {
    const entry = models.value.find((item) => item.model === model)
    return { model, color: modelColor(model), value: entry ? breakdownValue(entry) : 0, extra: false }
  })
  const overflow = models.value.slice(MODEL_PALETTE_SIZE)
  if (overflow.length) {
    items.push({
      model: '其他',
      color: 'var(--ai-model-other)',
      value: overflow.reduce((sum, item) => sum + breakdownValue(item), 0),
      extra: true,
    })
  }
  return items
})

const breakdownLabel = computed(() => ({ cost: '预估花费', tokens: 'Token 消耗', calls: '调用次数' }[chartMetric.value]))
const rankedModels = computed(() => rankList(models.value))
const rankedStages = computed(() => rankList(stages.value))

onMounted(() => load())
watch(chartMetric, () => { highlightedModel.value = '' })
watch(chartMetric, () => { highlightedModel.value = '' })

async function load(nextRange) {
  if (nextRange) range.value = nextRange
  const token = ++loadToken
  refreshing.value = true
  error.value = ''
  try {
    const result = await storyApi.aiUsageOverview({ range: range.value })
    if (token !== loadToken) return
    overview.value = result
    hoveredBucketKey.value = ''
    if (highlightedModel.value && !result.models.some((item) => item.model === highlightedModel.value)) {
      highlightedModel.value = ''
    }
  } catch (reason) {
    if (token === loadToken) error.value = reason?.message || '读取 AI 调用记录失败'
  } finally {
    if (token === loadToken) {
      loading.value = false
      refreshing.value = false
    }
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

function formatCost(value) {
  const numeric = Number(value || 0)
  if (!Number.isFinite(numeric) || numeric <= 0) return '¥0.00'
  if (numeric >= 1000) return `¥${numeric.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  if (numeric >= 1) return `¥${numeric.toFixed(2)}`
  if (numeric >= 0.01) return `¥${numeric.toFixed(3)}`
  if (numeric >= 0.0001) return `¥${numeric.toFixed(4)}`
  return '< ¥0.0001'
}

function formatPrice(value) {
  return `¥${Number(value || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
}

function metricValue(bucket) {
  if (chartMetric.value === 'calls') return Number(bucket.calls || 0)
  if (chartMetric.value === 'cost') return Number(bucket.cost_cny || 0)
  return Number(bucket.tokens || 0)
}

function metricOf(item) {
  if (chartMetric.value === 'calls') return Number(item.calls || 0)
  if (chartMetric.value === 'cost') return Number(item.cost_cny || 0)
  return Number(item.tokens || 0)
}

function breakdownValue(item) {
  if (chartMetric.value === 'cost') return Number(item.cost_cny || 0)
  if (chartMetric.value === 'calls') return Number(item.calls || 0)
  return Number(item.total_tokens || 0)
}

function rankList(list) {
  const total = list.reduce((sum, item) => sum + breakdownValue(item), 0)
  return [...list]
    .sort((a, b) => breakdownValue(b) - breakdownValue(a) || Number(b.calls || 0) - Number(a.calls || 0))
    .map((item) => ({
      ...item,
      rank_share: total > 0 ? Math.round((breakdownValue(item) / total) * 1000) / 10 : 0,
    }))
}

function modelSlot(model) {
  const index = modelOrder.value.indexOf(model)
  return index >= 0 && index < MODEL_PALETTE_SIZE ? index : -1
}

function segmentSlot(segment) {
  return segment.extra ? MODEL_PALETTE_SIZE : modelSlot(segment.model)
}

function modelColor(model) {
  const slot = modelSlot(model)
  return slot >= 0 ? `var(--ai-model-${slot})` : 'var(--ai-model-other)'
}

function toggleModel(model) {
  highlightedModel.value = highlightedModel.value === model ? '' : model
}

function formatAxisValue(value) {
  if (chartMetric.value === 'cost') return formatCost(value)
  if (chartMetric.value === 'tokens') return formatTokens(Math.round(Number(value || 0)))
  return formatNumber(Math.round(Number(value || 0)))
}

function formatBucketMetric(bucket) {
  if (chartMetric.value === 'cost') return formatCost(bucket.cost_cny)
  if (chartMetric.value === 'tokens') return `${formatTokens(bucket.tokens)} Token`
  return `${formatNumber(bucket.calls)} 次`
}

function formatSegmentMetric(segment) {
  if (chartMetric.value === 'cost') return formatCost(segment.cost_cny)
  if (chartMetric.value === 'tokens') return `${formatTokens(segment.tokens)} Token`
  return `${formatNumber(segment.calls)} 次`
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

function axisAlignClass(index) {
  if (index === 0) return 'is-start'
  if (index === trend.value.length - 1) return 'is-end'
  return ''
}

function tipAlign(index) {
  if (index <= 1) return 'is-start'
  if (index >= trend.value.length - 2) return 'is-end'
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
        <span class="ai-usage-metric__label">预估花费</span>
        <strong class="ai-usage-metric__value" :title="`约 ¥${Number(summary.cost_cny || 0).toFixed(4)}`">{{ formatCost(summary.cost_cny) }}</strong>
        <small class="ai-usage-metric__meta">今日 {{ formatCost(summary.today_cost_cny) }} · 今日 {{ formatNumber(summary.today_calls) }} 次</small>
      </div>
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
    </div>
    <p class="ai-usage-cost-note">
      金额按内置模型目录的参考价估算（美元按 {{ catalog?.usd_to_cny || 7.2 }} 折算人民币），实际以服务商账单为准{{ summary.unpriced_calls ? `；有 ${formatNumber(summary.unpriced_calls)} 次调用的模型未收录定价，未计入金额` : '' }}。
    </p>

    <section class="ai-usage-trend" :class="{ 'is-refreshing': refreshing }" aria-label="Token 消耗趋势">
      <header class="history-section-head">
        <div class="history-section-head__copy">
          <h3>{{ chartMetric === 'tokens' ? 'Token 消耗趋势' : chartMetric === 'cost' ? '预估花费趋势' : '调用次数趋势' }}</h3>
          <span v-if="activeBucket">
            {{ activeBucket.label }} · {{ formatNumber(activeBucket.calls) }} 次 · {{ formatNumber(activeBucket.tokens) }} Token · {{ formatCost(activeBucket.cost_cny) }}
          </span>
          <span v-else>{{ granularityHint }} · 按模型堆叠</span>
        </div>
        <div class="history-overview__segmented is-compact" role="group" aria-label="趋势指标">
          <button type="button" :aria-pressed="chartMetric === 'cost'" :class="{ active: chartMetric === 'cost' }" @click="chartMetric = 'cost'">金额</button>
          <button type="button" :aria-pressed="chartMetric === 'tokens'" :class="{ active: chartMetric === 'tokens' }" @click="chartMetric = 'tokens'">Token</button>
          <button type="button" :aria-pressed="chartMetric === 'calls'" :class="{ active: chartMetric === 'calls' }" @click="chartMetric = 'calls'">次数</button>
        </div>
      </header>
      <div v-if="loading && !overview" class="ai-usage-trend__empty">正在读取调用记录…</div>
      <div v-else-if="!hasTrendData" class="ai-usage-trend__empty">当前范围内暂无 AI 调用，使用 AI 生成后会自动统计</div>
      <template v-else>
        <div class="history-trend-chart" :class="{ 'has-hover': Boolean(hoveredBucketKey) }" @mouseleave="hoveredBucketKey = ''">
          <div class="history-trend-chart__grid" aria-hidden="true"><span></span><span></span><span></span></div>
          <div class="ai-usage-trend__scale" aria-hidden="true">
            <span>{{ formatAxisValue(maxTrendValue) }}</span>
            <span>{{ formatAxisValue(maxTrendValue / 2) }}</span>
            <span>0</span>
          </div>
          <div
            v-for="(bar, index) in trendBars"
            :key="bar.bucket.key"
            class="history-trend-bar ai-usage-bar"
            :class="{
              'is-hovered': hoveredBucketKey === bar.bucket.key,
              'is-empty': bar.total <= 0,
              'is-dimmed': highlightedModel && !bar.segments.some((segment) => segment.model === highlightedModel),
            }"
            tabindex="0"
            :aria-label="`${bar.bucket.label}：${bar.bucket.calls} 次调用，${bar.bucket.tokens} Token，约 ${formatCost(bar.bucket.cost_cny)}`"
            @mouseenter="hoveredBucketKey = bar.bucket.key"
            @focus="hoveredBucketKey = bar.bucket.key"
            @blur="hoveredBucketKey = ''"
          >
            <div class="history-trend-bar__track">
              <div
                v-if="bar.total > 0"
                class="history-trend-bar__stack ai-usage-bar__stack"
                :style="{ height: `${bar.height}%` }"
              >
                <span
                  v-for="segment in bar.segments"
                  :key="segment.model"
                  class="ai-usage-bar__segment"
                  :class="{ 'is-muted': highlightedModel && highlightedModel !== segment.model }"
                  :style="{ height: `${segment.percent}%`, background: segment.color }"
                ></span>
              </div>
            </div>
            <span v-if="axisTickIndexes.has(index)" class="history-trend-bar__axis" :class="axisAlignClass(index)">{{ bar.bucket.label }}</span>
            <div v-if="hoveredBucketKey === bar.bucket.key" class="ai-usage-tip" :class="tipAlign(index)" role="tooltip">
              <header>
                <strong>{{ bar.bucket.label }}</strong>
                <span>{{ formatBucketMetric(bar.bucket) }}</span>
              </header>
              <ul v-if="bar.segments.length">
                <li v-for="segment in bar.segments" :key="segment.model">
                  <i :style="{ background: segment.color }"></i>
                  <span :title="segment.model">{{ segment.model }}</span>
                  <em>{{ formatSegmentMetric(segment) }}</em>
                  <b>{{ Math.round(segment.percent) }}%</b>
                </li>
              </ul>
              <p v-else>暂无调用</p>
            </div>
          </div>
        </div>
        <footer class="history-trend__legend ai-usage-legend">
          <button
            v-for="item in chartLegend"
            :key="item.model"
            type="button"
            class="ai-usage-legend__item"
            :class="{ active: highlightedModel === item.model, 'is-zero': item.value <= 0 }"
            :aria-pressed="highlightedModel === item.model"
            :disabled="item.value <= 0"
            @click="toggleModel(item.model)"
          >
            <i :style="{ background: item.color }"></i><span>{{ item.model }}</span>
          </button>
          <button v-if="highlightedModel" type="button" class="ai-usage-legend__clear" @click="highlightedModel = ''">清除筛选</button>
        </footer>
      </template>
    </section>

    <div class="ai-usage-breakdowns">
      <section class="ai-usage-block" aria-label="各模型统计">
        <header class="history-section-head">
          <div class="history-section-head__copy">
            <h3>按模型统计</h3>
            <span>按{{ breakdownLabel }}排行</span>
          </div>
        </header>
        <ul v-if="rankedModels.length" class="ai-usage-rank">
          <li v-for="item in rankedModels" :key="item.model" class="ai-usage-rank__item">
            <div class="ai-usage-rank__row">
              <strong :title="item.model"><i class="ai-usage-dot" :style="{ background: modelColor(item.model) }"></i><span>{{ item.model }}</span></strong>
              <div class="ai-usage-rank__meter"><i :style="{ width: `${Math.max(2, item.rank_share)}%`, background: modelColor(item.model) }"></i></div>
              <span :title="`${formatNumber(item.total_tokens)} Token`">{{ formatNumber(item.calls) }} 次 · {{ formatTokens(item.total_tokens) }}</span>
            </div>
            <small class="ai-usage-rank__meta">{{ item.unpriced_calls === item.calls ? '未收录定价' : `约 ${formatCost(item.cost_cny)}` }} · 输入 {{ formatTokens(item.input_tokens) }} · 输出 {{ formatTokens(item.output_tokens) }} · 占比 {{ item.rank_share }}%</small>
          </li>
        </ul>
        <p v-else class="history-breakdown-empty">当前范围内暂无模型调用</p>
      </section>

      <section class="ai-usage-block" aria-label="各环节统计">
        <header class="history-section-head">
          <div class="history-section-head__copy">
            <h3>按环节统计</h3>
            <span>按{{ breakdownLabel }}排行</span>
          </div>
        </header>
        <ul v-if="rankedStages.length" class="ai-usage-rank">
          <li v-for="item in rankedStages" :key="item.stage" class="ai-usage-rank__item">
            <div class="ai-usage-rank__row">
              <strong :title="item.stage"><span>{{ item.stage }}</span></strong>
              <div class="ai-usage-rank__meter"><i :style="{ width: `${Math.max(2, item.rank_share)}%` }"></i></div>
              <span :title="`${formatNumber(item.total_tokens)} Token`">{{ formatNumber(item.calls) }} 次 · {{ formatTokens(item.total_tokens) }}</span>
            </div>
            <small class="ai-usage-rank__meta">{{ item.unpriced_calls === item.calls ? '未收录定价' : `约 ${formatCost(item.cost_cny)}` }} · 输入 {{ formatTokens(item.input_tokens) }} · 输出 {{ formatTokens(item.output_tokens) }} · 占比 {{ item.rank_share }}%</small>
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
          <span>时间</span><span>环节</span><span>模型</span><span>输入</span><span>输出</span><span>合计 Token</span><span>金额</span><span>耗时</span><span>状态</span>
        </div>
        <div v-for="(item, index) in recent" :key="item.id || index" class="ai-usage-table__row" :class="{ 'is-failed': !item.ok }" role="row">
          <time :datetime="item.time">{{ formatTime(item.time) }}</time>
          <span><em class="ai-usage-stage" :title="item.stage">{{ item.stage }}</em></span>
          <strong class="ai-usage-table__model" :title="item.model"><i class="ai-usage-dot" :style="{ background: modelColor(item.model) }"></i><span>{{ item.model }}</span></strong>
          <span>{{ formatNumber(item.input_tokens) }}</span>
          <span>{{ formatNumber(item.output_tokens) }}</span>
          <strong>{{ formatNumber(item.total_tokens) }}</strong>
          <span :title="item.priced ? '' : '未收录该模型定价'">{{ item.priced ? formatCost(item.cost_cny) : '—' }}</span>
          <span>{{ formatDuration(item.duration_ms) }}</span>
          <span class="ai-usage-status" :class="item.ok ? 'is-ok' : 'is-failed'" :title="item.error || ''">{{ statusLabel(item) }}</span>
        </div>
      </div>
      <p v-else-if="!loading" class="history-breakdown-empty">暂无 AI 调用记录，使用 AI 生成后会在这里自动统计。</p>
      <p v-else class="history-breakdown-empty">正在读取 AI 调用记录…</p>
    </section>

    <details v-if="catalog" class="ai-usage-catalog">
      <summary>
        <WorkbenchIcon name="chevron" />
        <span>内置模型价格目录</span>
        <small>{{ catalog.providers.length }} 家提供商 · {{ catalogModelCount }} 个模型 · 更新于 {{ catalog.updated_at }}</small>
      </summary>
      <p class="ai-usage-catalog__note">以下为参考价，单位均为人民币；国际厂商美元定价按 1 美元 ≈ {{ catalog.usd_to_cny }} 元折算，Token 价格按每百万 Token 计。实际费用以服务商账单为准，可在 desktop/desktop/model-pricing.cjs 中调整。</p>
      <div class="ai-usage-catalog__providers">
        <section v-for="provider in catalog.providers" :key="provider.id" class="ai-usage-catalog__provider">
          <header>
            <strong>{{ provider.name }}</strong>
            <span>{{ provider.currency === 'USD' ? '美元定价' : '人民币定价' }}</span>
          </header>
          <ul>
            <li v-for="model in provider.models" :key="model.id">
              <div class="ai-usage-catalog__model">
                <strong :title="model.name">{{ model.name }}</strong>
                <code :title="model.id">{{ model.id }}</code>
              </div>
              <div class="ai-usage-catalog__prices">
                <span v-if="model.input_cny != null">输入 {{ formatPrice(model.input_cny) }}</span>
                <span v-if="model.cached_cny != null">缓存 {{ formatPrice(model.cached_cny) }}</span>
                <span v-if="model.output_cny != null">输出 {{ formatPrice(model.output_cny) }}</span>
                <span v-if="model.image_cny != null">约 {{ formatPrice(model.image_cny) }} / 张</span>
                <span v-if="model.second_cny != null">约 {{ formatPrice(model.second_cny) }} / 秒</span>
              </div>
              <small v-if="model.note">{{ model.note }}</small>
            </li>
          </ul>
        </section>
      </div>
    </details>
  </section>
</template>
