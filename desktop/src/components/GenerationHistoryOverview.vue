<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
  overview: { type: Object, default: null },
  range: { type: String, default: 'all' },
  activeState: { type: String, default: 'ALL' },
  keyword: { type: String, default: '' },
  loading: { type: Boolean, default: false },
  resolveModelName: { type: Function, default: null },
})

const emit = defineEmits(['update:range', 'select-state', 'select-project'])

const ranges = [
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部' },
]

const collapsed = ref(false)
const chartMetric = ref('count')
const breakdownTab = ref('models')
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
const models = computed(() => props.overview?.models || [])
const projects = computed(() => props.overview?.projects || [])

const maxTrendValue = computed(() => {
  const values = trend.value.map((item) => (chartMetric.value === 'duration' ? Number(item.duration_seconds || 0) : Number(item.total || 0)))
  return Math.max(1, ...values)
})

const activeBucket = computed(() => {
  if (!trend.value.length || !hoveredBucketKey.value) return null
  return trend.value.find((item) => item.key === hoveredBucketKey.value) || null
})

const granularityHint = computed(() => {
  const map = { hour: '每 2 小时', day: '按日统计', month: '按月统计' }
  return map[props.overview?.granularity] || '按日统计'
})

const rangeLabel = computed(() => ranges.find((item) => item.value === props.range)?.label || '全部')

const durationParts = computed(() => {
  const total = Math.round(Number(summary.value.total_duration_seconds || 0))
  if (!Number.isFinite(total) || total <= 0) return [{ value: '0', unit: '秒' }]
  if (total < 60) return [{ value: String(total), unit: '秒' }]
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remain = total % 60
  if (hours > 0) {
    return minutes > 0
      ? [{ value: String(hours), unit: '小时' }, { value: String(minutes), unit: '分' }]
      : [{ value: String(hours), unit: '小时' }]
  }
  return remain > 0
    ? [{ value: String(minutes), unit: '分' }, { value: String(remain), unit: '秒' }]
    : [{ value: String(minutes), unit: '分' }]
})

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
  const total = Math.round(Number(seconds || 0))
  if (!Number.isFinite(total) || total <= 0) return '0 秒'
  if (total < 60) return `${total} 秒`
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remain = total % 60
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`
  return remain > 0 ? `${minutes} 分 ${remain} 秒` : `${minutes} 分`
}

function formatCompactDuration(seconds) {
  const total = Number(seconds || 0)
  if (!Number.isFinite(total) || total <= 0) return '0s'
  if (total < 60) return `${Number(total.toFixed(1))}s`
  if (total < 3600) return `${Number((total / 60).toFixed(1))}m`
  return `${Number((total / 3600).toFixed(1))}h`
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
  if (modelName === '__other__') return '其他模型'
  if (typeof props.resolveModelName === 'function') {
    return props.resolveModelName({ model_name: modelName }) || modelName
  }
  return modelName || '未知模型'
}

function onSelectProject(item) {
  if (!item || item.source_type !== 'SEGMENT' || !item.title || item.title === '未命名项目') return
  emit('select-project', item.title)
}
</script>

<template>
  <section class="history-overview" :class="{ 'is-collapsed': collapsed, 'is-loading': loading }" aria-label="生成记录概览看板">
    <header class="history-overview__toolbar">
      <div class="history-overview__title">
        <h2>产出概览</h2>
        <span>{{ rangeLabel }}</span>
        <span v-if="keyword.trim()" class="history-overview__filter-chip">筛选：{{ keyword.trim() }}</span>
      </div>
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
          {{ collapsed ? '展开' : '收起' }}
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
          <small class="history-metric__meta">项目分镜 {{ formatNumber(summary.segment_count) }} · 快速生成 {{ formatNumber(summary.quick_count) }}</small>
        </button>

        <div class="history-metric is-static">
          <span class="history-metric__label">累计产出时长</span>
          <strong class="history-metric__value">
            <template v-for="(part, idx) in durationParts" :key="idx">
              <span>{{ part.value }}</span><em>{{ part.unit }}</em>
            </template>
          </strong>
          <small class="history-metric__meta">
            单条均值 {{ summary.avg_duration_seconds ? `${summary.avg_duration_seconds} 秒` : '—' }} · 今日 +{{ formatCompactDuration(summary.today_duration_seconds) }}
          </small>
        </div>

        <button
          type="button"
          class="history-metric"
          :class="{ active: activeState === 'SUCCEEDED' }"
          @click="emit('select-state', 'SUCCEEDED')"
        >
          <span class="history-metric__label">完成与成功率</span>
          <strong class="history-metric__value">
            <template v-if="summary.success_rate !== null"><span>{{ summary.success_rate }}</span><em>%</em></template>
            <template v-else>—</template>
          </strong>
          <small class="history-metric__meta">完成 {{ formatNumber(summary.succeeded) }} · 失败 {{ formatNumber(summary.failed) }}</small>
        </button>

        <button
          type="button"
          class="history-metric"
          :class="{ active: activeState === 'ACTIVE', 'is-running': summary.active > 0 }"
          @click="emit('select-state', 'ACTIVE')"
        >
          <span class="history-metric__label">
            <i v-if="summary.active > 0" class="history-metric__dot" aria-hidden="true"></i>
            当前进行中
          </span>
          <strong class="history-metric__value">{{ formatNumber(summary.active) }}</strong>
          <small class="history-metric__meta">今日新增 {{ formatNumber(summary.today_count) }} 条</small>
        </button>
      </div>

      <div class="history-overview__workspace">
        <section class="history-overview__trend" aria-label="产出趋势">
          <header class="history-section-head">
            <div class="history-section-head__copy">
              <h3>产出趋势</h3>
              <span v-if="activeBucket" class="history-trend__inspect">
                {{ activeBucket.label }} · {{ activeBucket.total }} 条（完成 {{ activeBucket.succeeded }} / 失败 {{ activeBucket.failed }}）· {{ formatDuration(activeBucket.duration_seconds) }}
              </span>
              <span v-else>{{ granularityHint }}</span>
            </div>
            <div class="history-overview__segmented is-compact" role="group" aria-label="趋势指标">
              <button type="button" :class="{ active: chartMetric === 'count' }" @click="chartMetric = 'count'">条数</button>
              <button type="button" :class="{ active: chartMetric === 'duration' }" @click="chartMetric = 'duration'">时长</button>
            </div>
          </header>

          <div
            class="history-trend-chart"
            :class="{ 'has-hover': Boolean(hoveredBucketKey) }"
            @mouseleave="hoveredBucketKey = ''"
          >
            <div class="history-trend-chart__grid" aria-hidden="true">
              <span></span>
              <span></span>
              <span></span>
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

          <footer class="history-trend__legend">
            <template v-if="chartMetric === 'count'">
              <span><i class="is-succeeded"></i>已完成</span>
              <span><i class="is-active"></i>进行中</span>
              <span><i class="is-failed"></i>失败</span>
            </template>
            <template v-else>
              <span><i class="is-duration"></i>成功视频时长</span>
            </template>
          </footer>
        </section>

        <section class="history-overview__breakdown" aria-label="模型与项目分布">
          <header class="history-section-head">
            <div class="history-section-head__copy">
              <h3>{{ breakdownTab === 'models' ? '模型分布' : '项目与来源' }}</h3>
              <span>{{ breakdownTab === 'models' ? '按调用次数排行' : '点击项目快速筛选列表' }}</span>
            </div>
            <div class="history-overview__segmented is-compact" role="tablist" aria-label="分布维度">
              <button
                type="button"
                role="tab"
                :aria-selected="breakdownTab === 'models'"
                :class="{ active: breakdownTab === 'models' }"
                @click="breakdownTab = 'models'"
              >
                模型
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="breakdownTab === 'projects'"
                :class="{ active: breakdownTab === 'projects' }"
                @click="breakdownTab = 'projects'"
              >
                项目
              </button>
            </div>
          </header>

          <ul v-if="breakdownTab === 'models' && models.length" class="history-breakdown-list">
            <li v-for="item in models" :key="item.model_name" class="history-breakdown-item">
              <div class="history-breakdown-item__row">
                <strong :title="displayModelName(item.model_name)">{{ displayModelName(item.model_name) }}</strong>
                <span>{{ formatNumber(item.count) }} 次 · {{ formatCompactDuration(item.duration_seconds) }}</span>
              </div>
              <div class="history-breakdown-item__meter">
                <i :style="{ width: `${Math.max(3, item.share)}%` }"></i>
              </div>
            </li>
          </ul>

          <ul v-else-if="breakdownTab === 'projects' && projects.length" class="history-breakdown-list">
            <li v-for="item in projects" :key="item.id" class="history-breakdown-item">
              <button
                v-if="item.source_type === 'SEGMENT' && item.title !== '未命名项目'"
                type="button"
                class="history-breakdown-item__trigger"
                @click="onSelectProject(item)"
              >
                <div class="history-breakdown-item__row">
                  <strong :title="item.title">{{ item.title }}</strong>
                  <span>{{ formatNumber(item.count) }} 次 · {{ formatCompactDuration(item.duration_seconds) }}</span>
                </div>
                <div class="history-breakdown-item__meter">
                  <i :style="{ width: `${Math.max(3, item.share)}%` }"></i>
                </div>
              </button>
              <template v-else>
                <div class="history-breakdown-item__row">
                  <strong :title="item.title">
                    {{ item.title }}
                    <em v-if="item.source_type === 'QUICK'" class="history-breakdown-item__tag">快速</em>
                  </strong>
                  <span>{{ formatNumber(item.count) }} 次 · {{ formatCompactDuration(item.duration_seconds) }}</span>
                </div>
                <div class="history-breakdown-item__meter">
                  <i :style="{ width: `${Math.max(3, item.share)}%` }"></i>
                </div>
              </template>
            </li>
          </ul>

          <p v-else class="history-breakdown-empty">当前范围内暂无记录</p>
        </section>
      </div>
    </div>
  </section>
</template>
