<script setup>
import { computed, ref } from 'vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { costTotals } from '@/utils/historyCost.js'

const props = defineProps({
  overview: { type: Object, default: null },
  range: { type: String, default: 'all' },
  activeState: { type: String, default: 'ALL' },
  keyword: { type: String, default: '' },
  projectId: { type: String, default: '' },
  syncingPrices: Boolean,
  priceError: { type: String, default: '' },
  loading: { type: Boolean, default: false },
  resolveModelName: { type: Function, default: null },
})

const emit = defineEmits(['update:range', 'select-state', 'select-project', 'sync-prices'])

const ranges = [
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部' },
]

const collapsed = ref(false)
const chartMetric = ref('count')
const breakdownTab = ref('projects')
const hoveredBucketKey = ref('')

const summary = computed(() => props.overview?.summary || {
  total: 0,
  succeeded: 0,
  active: 0,
  failed: 0,
  success_rate: null,
  total_duration_seconds: 0,
  avg_duration_seconds: 0,
  quick_count: 0,
  segment_count: 0,
  today_count: 0,
  today_duration_seconds: 0,
})

const trend = computed(() => props.overview?.trend || [])
const costs = computed(() => costTotals(summary.value.cost_micros))
const isProjects = computed(() => breakdownTab.value === 'projects')
const breakdown = computed(() => (props.overview?.[breakdownTab.value] || []).map(item => ({
  ...item,
  label: isProjects.value ? item.title : displayModelName(item.model_name),
  costs: costTotals(item.cost_micros),
})))

const maxTrendValue = computed(() => {
  const values = trend.value.map((item) => (chartMetric.value === 'duration' ? Number(item.duration_seconds || 0) : Number(item.total || 0)))
  return Math.max(1, ...values)
})

const activeBucket = computed(() => {
  if (!trend.value.length || !hoveredBucketKey.value) return null
  return trend.value.find((item) => item.key === hoveredBucketKey.value) || null
})

function durationParts(seconds) {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0
  return [
    { value: Math.floor(total / 3600), unit: '小时' },
    { value: Math.floor(total / 60) % 60, unit: '分钟' },
    { value: total % 60, unit: '秒' },
  ]
}

const axisTickIndexes = computed(() => {
  const count = trend.value.length
  if (count <= 0) return new Set()
  if (count <= 7) return new Set(Array.from({ length: count }, (_, idx) => idx))
  const desired = Math.min(5, count)
  const ticks = new Set([0, count - 1])
  for (let i = 1; i < desired - 1; i += 1) {
    ticks.add(Math.round((i * (count - 1)) / (desired - 1)))
  }
  return ticks
})

function formatNumber(value) {
  return Number(value || 0).toLocaleString('zh-CN')
}

function formatDuration(seconds) {
  return durationParts(seconds).map(({ value, unit }) => value + unit).join('')
}

function barHeightPercent(value) {
  const numeric = Number(value || 0)
  if (numeric <= 0) return 0
  return Math.max(5, Math.min(100, Math.round((numeric / maxTrendValue.value) * 100)))
}

function segmentPercent(part, total) {
  if (!total || !part) return 0
  return Math.max(0, Math.min(100, (part / total) * 100))
}

function axisAlignClass(index) {
  if (index === 0) return 'is-start'
  if (index === trend.value.length - 1) return 'is-end'
  return ''
}

function displayModelName(modelName) {
  if (typeof props.resolveModelName === 'function') {
    return props.resolveModelName({ model_name: modelName }) || modelName
  }
  return modelName || '未知模型'
}

</script>

<template>
  <section class="history-overview" :aria-busy="loading">
    <header class="history-overview__toolbar">
      <h1>生成记录</h1>
      <div class="history-overview__controls">
        <div class="history-overview__segmented" role="tablist" aria-label="统计时间范围">
          <button
            v-for="item in ranges"
            :key="item.value"
            type="button"
            role="tab"
            :aria-selected="range === item.value"
            :class="{ active: range === item.value }"
            @click="emit('update:range', item.value)"
          >
            {{ item.label }}
          </button>
        </div>
        <button
          type="button"
          class="history-overview__toggle"
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed"
        >
          {{ collapsed ? '展开概览' : '收起概览' }}<WorkbenchIcon name="chevron" />
        </button>
      </div>
    </header>

    <div v-if="!collapsed" class="history-overview__body">
      <div class="history-overview__metrics">
        <button
          type="button"
          class="history-metric"
          :class="{ active: activeState === 'ALL' }"
          @click="emit('select-state', 'ALL')"
        >
          <span class="history-metric__label">生成总量</span>
          <strong class="history-metric__value">{{ formatNumber(summary.total) }}</strong>
          <small class="history-metric__meta">分镜 {{ formatNumber(summary.segment_count) }} · 快速生成 {{ formatNumber(summary.quick_count) }}</small>
        </button>

        <div class="history-metric">
          <span class="history-metric__label">产出时长</span>
          <strong class="history-metric__value">
            <template v-for="(part, idx) in durationParts(summary.total_duration_seconds)" :key="idx">
              <span>{{ part.value }}</span><em>{{ part.unit }}</em>
            </template>
          </strong>
          <small class="history-metric__meta">
            平均 {{ summary.avg_duration_seconds ? `${summary.avg_duration_seconds} 秒` : '—' }} · 今日 {{ formatDuration(summary.today_duration_seconds) }}
          </small>
        </div>

        <button
          type="button"
          class="history-metric"
          :class="{ active: activeState === 'SUCCEEDED' }"
          @click="emit('select-state', 'SUCCEEDED')"
        >
          <span class="history-metric__label">成功率</span>
          <strong class="history-metric__value">
            <template v-if="summary.success_rate !== null"><span>{{ summary.success_rate }}</span><em>%</em></template>
            <template v-else>—</template>
          </strong>
          <small class="history-metric__meta">完成 {{ formatNumber(summary.succeeded) }} · 失败 {{ formatNumber(summary.failed) }}</small>
        </button>

        <button
          type="button"
          class="history-metric"
          :class="{ active: activeState === 'ACTIVE' }"
          @click="emit('select-state', 'ACTIVE')"
        >
          <span class="history-metric__label">
            <i v-if="summary.active > 0" class="history-metric__dot" aria-hidden="true"></i>
            生成中
          </span>
          <strong class="history-metric__value">{{ formatNumber(summary.active) }}</strong>
          <small class="history-metric__meta">今日新增 {{ formatNumber(summary.today_count) }} 条</small>
        </button>

        <div class="history-metric">
          <span class="history-metric__label">已记录花费</span>
          <strong class="history-metric__value history-cost-total" :title="costs.join(' · ')">{{ costs[0] || '—' }}</strong>
          <small v-if="syncingPrices" class="history-metric__meta" role="status">正在同步花费…</small>
          <button v-else-if="summary.missing_price_count" type="button" class="history-cost-sync"
            :title="priceError || '同步 vgenv 花费'" @click="emit('sync-prices')">
            {{ priceError ? '同步失败，重试' : `同步 ${formatNumber(summary.missing_price_count)} 条` }}
          </button>
          <small v-else class="history-metric__meta" :title="costs.join(' · ')">
            {{ [...costs.slice(1), `${formatNumber(summary.priced_count)} 条`].join(' · ') }}
          </small>
        </div>
      </div>

      <div class="history-overview__workspace">
        <section class="history-overview__trend" aria-label="产出趋势">
          <header class="history-section-head">
            <h3>产出趋势</h3>
            <div class="history-trend__legend">
              <span v-if="activeBucket" class="history-trend__inspect">
                {{ activeBucket.label }} · {{ formatDuration(activeBucket.duration_seconds) }} · {{ activeBucket.total }} 条 · 失败 {{ activeBucket.failed }}
              </span>
              <template v-else-if="chartMetric === 'count'">
                <span><i class="is-succeeded"></i>已完成</span>
                <span><i class="is-active"></i>进行中</span>
                <span><i class="is-failed"></i>失败</span>
              </template>
            </div>
            <div class="history-overview__segmented is-compact" role="group" aria-label="趋势指标">
              <button type="button" :class="{ active: chartMetric === 'count' }" @click="chartMetric = 'count'">条数</button>
              <button type="button" :class="{ active: chartMetric === 'duration' }" @click="chartMetric = 'duration'">时长</button>
            </div>
          </header>

          <div
            class="history-trend-chart" :data-metric="chartMetric"
            :class="{ 'has-hover': Boolean(hoveredBucketKey) }"
            @mouseleave="hoveredBucketKey = ''"
          >
            <div class="history-trend-chart__grid" aria-hidden="true">
              <span>{{ chartMetric === 'count' ? maxTrendValue : formatDuration(maxTrendValue) }}</span>
              <span></span>
              <span>0</span>
            </div>
            <div
              v-for="(bucket, index) in trend"
              :key="bucket.key"
              class="history-trend-bar"
              :class="{ 'is-hovered': hoveredBucketKey === bucket.key, 'is-empty': (chartMetric === 'duration' ? bucket.duration_seconds : bucket.total) <= 0 }"
              tabindex="0"
              :aria-label="`${bucket.label}：共 ${bucket.total} 条，产出 ${formatDuration(bucket.duration_seconds)}`"
              @mouseenter="hoveredBucketKey = bucket.key"
              @focus="hoveredBucketKey = bucket.key"
              @blur="hoveredBucketKey = ''"
            >
              <div class="history-trend-bar__track">
                <div
                  v-if="chartMetric === 'duration'"
                  class="history-trend-bar__fill is-duration"
                  :style="{ height: `${barHeightPercent(bucket.duration_seconds)}%` }"
                ></div>
                <div
                  v-else
                  class="history-trend-bar__stack"
                  :style="{ height: `${barHeightPercent(bucket.total)}%` }"
                >
                  <span
                    v-if="bucket.failed"
                    class="is-failed"
                    :style="{ height: `${segmentPercent(bucket.failed, bucket.total)}%` }"
                  ></span>
                  <span
                    v-if="bucket.active"
                    class="is-active"
                    :style="{ height: `${segmentPercent(bucket.active, bucket.total)}%` }"
                  ></span>
                  <span
                    v-if="bucket.succeeded"
                    class="is-succeeded"
                    :style="{ height: `${segmentPercent(bucket.succeeded, bucket.total)}%` }"
                  ></span>
                </div>
              </div>
              <span
                v-if="axisTickIndexes.has(index)"
                class="history-trend-bar__axis"
                :class="axisAlignClass(index)"
              >
                {{ bucket.label }}
              </span>
            </div>
          </div>

        </section>

        <section class="history-overview__breakdown" aria-label="项目与模型分布">
          <header class="history-section-head">
            <h3>{{ isProjects ? '项目与来源' : '模型分布' }} <span>{{ breakdown.length }}</span></h3>
            <div class="history-overview__segmented is-compact" role="group" aria-label="分布维度">
              <button type="button" :aria-pressed="isProjects" :class="{ active: isProjects }" @click="breakdownTab = 'projects'">项目</button>
              <button type="button" :aria-pressed="!isProjects" :class="{ active: !isProjects }" @click="breakdownTab = 'models'">模型</button>
            </div>
          </header>

          <ul v-if="breakdown.length" :key="`${breakdownTab}-${range}-${keyword}`"
            class="history-breakdown-list" :aria-label="isProjects ? '项目列表' : '模型列表'" tabindex="0">
            <li v-for="item in breakdown" :key="item.id || item.model_name">
              <component :is="isProjects ? 'button' : 'div'" class="history-breakdown-item"
                :type="isProjects ? 'button' : undefined"
                :aria-pressed="isProjects ? projectId === item.id : undefined"
                @click="isProjects && emit('select-project', item)">
                <strong :title="item.label">{{ item.label }}</strong>
                <span>{{ formatNumber(item.count) }} 次</span>
                <span class="history-breakdown-duration">{{ formatDuration(item.duration_seconds) }}</span>
                <span class="history-breakdown-cost">
                  <span v-for="value in item.costs" :key="value">{{ value }}</span>
                  <template v-if="!item.costs.length">—</template>
                </span>
                <span class="history-breakdown-meter" aria-hidden="true">
                  <i :style="{ width: `${item.share}%` }"></i>
                </span>
              </component>
            </li>
          </ul>
          <p v-else class="history-breakdown-empty">暂无记录</p>
        </section>
      </div>
    </div>
  </section>
</template>
