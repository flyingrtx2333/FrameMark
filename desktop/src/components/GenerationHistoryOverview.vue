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
  if (!trend.value.length) return null
  if (hoveredBucketKey.value) {
    const found = trend.value.find((item) => item.key === hoveredBucketKey.value)
    if (found) return found
  }
  return null
})

const granularityHint = computed(() => {
  const map = { hour: '按 2 小时统计', day: '按日统计', month: '按月统计' }
  return map[props.overview?.granularity] || '按日统计'
})

const rangeLabel = computed(() => ranges.find((item) => item.value === props.range)?.label || '全部')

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
  return Math.max(6, Math.min(100, Math.round((numeric / maxTrendValue.value) * 100)))
}

function segmentPercent(part, total) {
  if (!total || !part) return 0
  return Math.max(0, Math.min(100, (part / total) * 100))
}

function showAxisLabel(index) {
  const count = trend.value.length
  if (count <= 10) return true
  if (index === 0 || index === count - 1) return true
  const step = count <= 16 ? 2 : 5
  return index % step === 0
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
        <div class="history-overview__ranges" role="tablist" aria-label="统计时间范围">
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
          {{ collapsed ? '展开看板' : '收起' }}
        </button>
      </div>
    </header>

    <div v-if="!collapsed" class="history-overview__body">
      <div class="history-overview__kpis">
        <button
          type="button"
          class="history-kpi-card"
          :class="{ active: activeState === 'ALL' }"
          @click="emit('select-state', 'ALL')"
        >
          <span class="history-kpi-card__label">生成总量</span>
          <strong class="history-kpi-card__value">{{ summary.total }}</strong>
          <small class="history-kpi-card__meta">项目分镜 {{ summary.segment_count }} · 快速生成 {{ summary.quick_count }}</small>
        </button>

        <article class="history-kpi-card is-static">
          <span class="history-kpi-card__label">累计产出时长</span>
          <strong class="history-kpi-card__value">{{ formatDuration(summary.total_duration_seconds) }}</strong>
          <small class="history-kpi-card__meta">
            单条均值 {{ summary.avg_duration_seconds ? `${summary.avg_duration_seconds} 秒` : '—' }} · 今日 +{{ formatCompactDuration(summary.today_duration_seconds) }}
          </small>
        </article>

        <button
          type="button"
          class="history-kpi-card"
          :class="{ active: activeState === 'SUCCEEDED' }"
          @click="emit('select-state', 'SUCCEEDED')"
        >
          <span class="history-kpi-card__label">完成与成功率</span>
          <strong class="history-kpi-card__value">{{ summary.success_rate !== null ? `${summary.success_rate}%` : '—' }}</strong>
          <small class="history-kpi-card__meta">完成 {{ summary.succeeded }} · 失败 {{ summary.failed }}</small>
        </button>

        <button
          type="button"
          class="history-kpi-card"
          :class="{ active: activeState === 'ACTIVE', 'is-running': summary.active > 0 }"
          @click="emit('select-state', 'ACTIVE')"
        >
          <span class="history-kpi-card__label">
            <i v-if="summary.active > 0" class="history-kpi-card__dot" aria-hidden="true"></i>
            当前进行中
          </span>
          <strong class="history-kpi-card__value">{{ summary.active }}</strong>
          <small class="history-kpi-card__meta">今日新增 {{ summary.today_count }} 条</small>
        </button>
      </div>

      <div class="history-overview__panels">
        <section class="history-overview-card history-trend-card" aria-label="产出趋势">
          <header class="history-overview-card__head">
            <div>
              <h3>产出趋势</h3>
              <span v-if="activeBucket" class="history-trend-card__inspect">
                {{ activeBucket.label }} · 共 {{ activeBucket.total }} 条（完成 {{ activeBucket.succeeded }} / 失败 {{ activeBucket.failed }}）· {{ formatDuration(activeBucket.duration_seconds) }}
              </span>
              <span v-else>{{ granularityHint }}</span>
            </div>
            <div class="history-trend-card__switch" role="group" aria-label="趋势指标">
              <button type="button" :class="{ active: chartMetric === 'count' }" @click="chartMetric = 'count'">条数</button>
              <button type="button" :class="{ active: chartMetric === 'duration' }" @click="chartMetric = 'duration'">时长</button>
            </div>
          </header>

          <div class="history-trend-chart" @mouseleave="hoveredBucketKey = ''">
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
              <span class="history-trend-bar__axis" :class="{ 'is-hidden': !showAxisLabel(index) }">{{ bucket.label }}</span>
            </div>
          </div>

          <footer class="history-trend-card__legend">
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

        <div class="history-overview__breakdowns">
          <section class="history-overview-card" aria-label="模型分布">
            <header class="history-overview-card__head">
              <div>
                <h3>模型分布</h3>
                <span>按调用次数</span>
              </div>
            </header>
            <ul v-if="models.length" class="history-breakdown-list">
              <li v-for="item in models" :key="item.model_name" class="history-breakdown-item">
                <div class="history-breakdown-item__row">
                  <strong :title="displayModelName(item.model_name)">{{ displayModelName(item.model_name) }}</strong>
                  <span>{{ item.count }} 次 · {{ formatCompactDuration(item.duration_seconds) }}</span>
                </div>
                <div class="history-breakdown-item__meter">
                  <i :style="{ width: `${Math.max(4, item.share)}%` }"></i>
                </div>
              </li>
            </ul>
            <p v-else class="history-breakdown-empty">当前范围内暂无模型记录</p>
          </section>

          <section class="history-overview-card" aria-label="项目与来源分布">
            <header class="history-overview-card__head">
              <div>
                <h3>项目与来源</h3>
                <span>点击项目快速筛选</span>
              </div>
            </header>
            <ul v-if="projects.length" class="history-breakdown-list">
              <li v-for="item in projects" :key="item.id" class="history-breakdown-item">
                <button
                  v-if="item.source_type === 'SEGMENT' && item.title !== '未命名项目'"
                  type="button"
                  class="history-breakdown-item__trigger"
                  @click="onSelectProject(item)"
                >
                  <div class="history-breakdown-item__row">
                    <strong :title="item.title">{{ item.title }}</strong>
                    <span>{{ item.count }} 次 · {{ formatCompactDuration(item.duration_seconds) }}</span>
                  </div>
                  <div class="history-breakdown-item__meter">
                    <i :style="{ width: `${Math.max(4, item.share)}%` }"></i>
                  </div>
                </button>
                <template v-else>
                  <div class="history-breakdown-item__row">
                    <strong :title="item.title">
                      {{ item.title }}
                      <em v-if="item.source_type === 'QUICK'" class="history-breakdown-item__tag">快速</em>
                    </strong>
                    <span>{{ item.count }} 次 · {{ formatCompactDuration(item.duration_seconds) }}</span>
                  </div>
                  <div class="history-breakdown-item__meter">
                    <i :style="{ width: `${Math.max(4, item.share)}%` }"></i>
                  </div>
                </template>
              </li>
            </ul>
            <p v-else class="history-breakdown-empty">当前范围内暂无项目记录</p>
          </section>
        </div>
      </div>
    </div>
  </section>
</template>
