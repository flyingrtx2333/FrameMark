<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import H3MachineStatus from '@/components/H3MachineStatus.vue'
import GenerationHistoryOverview from '@/components/GenerationHistoryOverview.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { recordBilling } from '@/utils/historyCost.js'
import { isLocalDerivative } from '../../shared/contracts/video-cost.mjs'
import { localH3ProgressLabel } from '@/utils/videoProgress.js'
import { localVideoThumbnailUrl } from '@/utils/videoThumbnail.js'
import { normalizeVideoModelName, vgenvModelName, vgenvTiers } from '../../desktop/vgenv-model.mjs'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useVisiblePoll } from '@/composables/previewVisibility.js'
import { useRoute, useRouter } from 'vue-router'

import { authApi, clearStorySession, storyApi, storySession } from '@/api/story.js'
import StoryAppChrome from '@/components/StoryAppChrome.vue'

const props = defineProps({ embedded: Boolean })
const router = useRouter()
const route = useRoute()
const user = ref(storySession())
const options = ref({ models: [] })
const records = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const state = ref('ALL')
const range = ref('all')
const keyword = ref('')
const searchInput = ref('')
const project = ref(null)
const filtersBar = ref(null)
const syncingPrices = ref(false)
const priceError = ref('')
let requestId = 0
let disposed = false
const overview = ref(null)
const loading = ref(true)
const refreshing = ref(false)
const deleting = ref(false)
const error = ref('')
const notice = ref('')
const previewRecord = ref(null)
const deleteCandidate = ref(null)
const { schedule: schedulePoll, stop: stopPolling } = useVisiblePoll(() => loadHistory(false, true), 5000)

const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))
const hasActiveRecords = computed(() => records.value.some((item) => isActive(item.status)))
const filters = [
  { value: 'ALL', label: '全部' },
  { value: 'ACTIVE', label: '生成中' },
  { value: 'SUCCEEDED', label: '已完成' },
  { value: 'FAILED', label: '失败' },
]

onMounted(load)
onUnmounted(() => { disposed = true })

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [profile, videoOptions] = await Promise.all([
      props.embedded ? null : authApi.me(),
      storyApi.videoOptions(),
    ])
    if (profile) user.value = profile
    options.value = videoOptions
    await loadHistory(true)
    if (overview.value?.summary?.missing_price_count) syncPrices(false)
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    loading.value = false
  }
}

async function syncPrices(manual) {
  if (syncingPrices.value || disposed) return
  priceError.value = ''
  syncingPrices.value = true
  try {
    await storyApi.syncGenerationPrices(manual)
  } catch (err) {
    priceError.value = err.message
  } finally {
    if (!disposed) await loadHistory(false, true)
    syncingPrices.value = false
  }
}

async function loadHistory(resetPage = false, silent = false) {
  const id = ++requestId
  stopPolling()
  if (resetPage) page.value = 1
  if (!silent) refreshing.value = true
  error.value = ''
  try {
    const trimmedKeyword = keyword.value.trim()
    const [payload, overviewPayload] = await Promise.all([
      storyApi.generationHistory({
        keyword: trimmedKeyword,
        state: state.value,
        source: project.value?.id || '',
        range: range.value,
        limit: pageSize,
        offset: (page.value - 1) * pageSize,
      }),
      storyApi.generationHistoryOverview({
        keyword: trimmedKeyword,
        range: range.value,
      }),
    ])
    if (id !== requestId || disposed) return
    records.value = (payload.items || []).map(item => ({ ...item, billing: recordBilling(item) }))
    total.value = Number(payload.total || 0)
    overview.value = overviewPayload || null
    await openRequestedRecord()
    if (previewRecord.value) {
      const latest = records.value.find((item) => item.id === previewRecord.value.id)
      if (latest) previewRecord.value = latest
    }
    if (hasActiveRecords.value) schedulePoll()
    else stopPolling()
  } catch (requestError) {
    if (id === requestId) error.value = requestError.message
  } finally {
    if (id === requestId) refreshing.value = false
  }
}

async function openRequestedRecord() {
  const recordId = String(route.query.record || '')
  if (!recordId || String(previewRecord.value?.id || '') === recordId) return
  const listedRecord = records.value.find((item) => String(item.id) === recordId)
  if (listedRecord) {
    previewRecord.value = listedRecord
    return
  }
  try {
    previewRecord.value = await storyApi.quickVideo(recordId)
  } catch {
    // The record may have been deleted between navigation and loading.
  }
}

watch(() => route.query.record, openRequestedRecord)

function selectState(value) {
  if (state.value === value) return
  state.value = value
  loadHistory(true)
}

function selectRange(value) {
  if (range.value === value) return
  range.value = value
  loadHistory(true)
}

function filterByProject(item) {
  project.value = project.value?.id === item?.id ? null : item
  loadHistory(true)
}

function search() {
  keyword.value = searchInput.value.trim()
  loadHistory(true)
}

function changePage(nextPage) {
  if (nextPage < 1 || nextPage > pageCount.value || nextPage === page.value) return
  page.value = nextPage
  loadHistory()
  filtersBar.value?.scrollIntoView({ behavior: 'smooth' })
}

function openPreview(record) {
  previewRecord.value = record
}

function reuseRecord(record) {
  sessionStorage.setItem('story_quick_draft', JSON.stringify({
    prompt: record.original_prompt_snapshot || record.prompt_snapshot,
    modelName: record.model_name,
    resolution: record.resolution,
    durationSeconds: Number(record.duration_seconds),
    aspectRatio: record.aspect_ratio,
    generateAudio: Boolean(record.generate_audio),
  }))
  router.push('/')
}

function openRecordProject(record) {
  if (!record.episode_id) return
  router.push(`/studio/${record.episode_id}`)
}

function recordSource(record) {
  if (record.source_type !== 'SEGMENT') return '快速生成'
  const project = record.project_title || '项目视频'
  return `${project} · 分镜 ${record.segment_index || '-'}`
}

function hasPromptOptimization(record) {
  return record.source_type !== 'SEGMENT' && Boolean(record.prompt_optimization_audit_id)
}

function optimizationStatusText(status) {
  return ({ SUCCEEDED: '优化成功', FALLBACK: '保留原提示词', FAILED: '优化失败' })[status] || '已自动优化'
}

function optimizerSummary(record) {
  const provider = [record.prompt_optimizer_provider_key, record.prompt_optimizer_provider_model].filter(Boolean).join(' / ')
  const details = [
    provider,
    record.prompt_optimization_attempts ? `${record.prompt_optimization_attempts} 次调用` : '',
    record.prompt_optimization_latency_ms !== null && record.prompt_optimization_latency_ms !== undefined
      ? `${record.prompt_optimization_latency_ms} ms`
      : '',
  ].filter(Boolean)
  return details.join(' · ') || record.prompt_optimizer_version || '内置提示词优化器'
}

async function copyPrompt(record, original = false) {
  try {
    await navigator.clipboard.writeText((original ? record.original_prompt_snapshot : record.prompt_snapshot) || '')
    notice.value = original ? '原始提示词已复制' : '优化后提示词已复制'
  } catch {
    error.value = '复制失败，请手动选择提示词'
  }
}

async function deleteRecord() {
  if (!deleteCandidate.value || deleting.value) return
  deleting.value = true
  error.value = ''
  try {
    const deletingId = deleteCandidate.value.id
    await storyApi.deleteQuickVideo(deletingId)
    window.dispatchEvent(new CustomEvent('story:quick-videos-updated'))
    deleteCandidate.value = null
    if (previewRecord.value?.id === deletingId) previewRecord.value = null
    notice.value = '记录已删除'
    await loadHistory()
    if (!records.value.length && page.value > 1) {
      page.value -= 1
      await loadHistory()
    }
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    deleting.value = false
  }
}

function isActive(status) {
  return ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(status)
}

function statusText(status) {
  return ({
    PENDING: '等待提交', SUBMITTING: '正在提交', QUEUED: '排队中', RUNNING: '生成中',
    SUCCEEDED: '已完成', FAILED: '失败', STALE: '已失效', CANCELLED: '已取消', REJECTED: '未通过',
  })[status] || status
}

function modelLabel(record) {
  const modelName = normalizeVideoModelName(record.model_name)
  if (modelName === 'FrameMark-H3-Q3') return '本地 MiniMax H3 Q3'
  if (modelName === 'MiniMax-H3') return '优云智算 MiniMax H3'
  if (modelName === vgenvModelName) {
    const label = vgenvTiers.find(option => option.value === (record.generation_tier || record.request_json?.tier))?.label
    return ['vgenv · MiniMax H3 Base', label].filter(Boolean).join(' · ')
  }
  return options.value.models?.find((item) => item.model_name === modelName)?.display_name || modelName
}

function balanceText(record) {
  const billing = recordBilling(record)
  return [billing.amount || billing.label, billing.detail].filter(Boolean).join(' · ')
}

function formatDate(value) {
  if (!value) return ''
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value))
}

function recordThumbnailUrl(record) {
  return record.first_frame_url || record.last_frame_url || localVideoThumbnailUrl(record)
}

function onThumbnailError(event, record) {
  const image = event.currentTarget
  const fallback = localVideoThumbnailUrl(record)
  if (fallback && image.getAttribute('src') !== fallback) image.src = fallback
  else image.hidden = true
}

function formatRecordSpec(record) {
  const seconds = Number(record.duration_seconds)
  return [
    record.resolution?.toUpperCase(),
    record.aspect_ratio,
    Number.isFinite(seconds) && seconds > 0 ? `${Number(seconds.toFixed(2))} 秒` : '',
    typeof record.generate_audio === 'boolean' ? (record.generate_audio ? '有声' : '无声') : '',
  ].filter(Boolean).join(' · ')
}

function logout() {
  clearStorySession()
  router.replace({ name: 'home' })
}
</script>

<template>
  <component :is="embedded ? 'section' : 'main'"
    :class="embedded ? 'profile-section-content profile-history' : 'library-page generation-history-page app-chrome-page'">
    <StoryAppChrome v-if="!embedded" :tenant-name="user.tenant_name" @logout="logout" />

    <section :class="{ 'library-main': !embedded }">
      <div class="generation-history-content" :class="{ 'library-content': !embedded }">
        <GenerationHistoryOverview
          v-if="!loading || overview"
          :overview="overview"
          :range="range"
          :active-state="state"
          :project-id="project?.id"
          :keyword="keyword"
          :loading="refreshing"
          :syncing-prices="syncingPrices"
          :price-error="priceError"
          :resolve-model-name="modelLabel"
          @update:range="selectRange"
          @select-state="selectState"
          @select-project="filterByProject"
          @sync-prices="syncPrices(true)"
        />
        <H3MachineStatus />

        <header ref="filtersBar" class="generation-history-topbar">
          <nav class="generation-state-tabs" aria-label="生成状态">
            <button v-for="item in filters" :key="item.value" :class="{ active: state === item.value }" type="button"
              :aria-pressed="state === item.value" @click="selectState(item.value)">{{ item.label }}</button>
          </nav>
          <button v-if="project" class="history-project-filter" type="button" :aria-label="`取消筛选：${project.title}`" @click="filterByProject(null)">
            <span>{{ project.title }}</span><WorkbenchIcon name="close" />
          </button>
          <span v-if="!loading" class="history-record-count">{{ total.toLocaleString('zh-CN') }} 条</span>
          <div class="history-list-tools">
            <form class="generation-history-search" @submit.prevent="search">
              <input v-model="searchInput" type="search" maxlength="200" placeholder="搜索项目或提示词" aria-label="搜索项目或提示词"
                @input="!searchInput && keyword && search()" />
              <button type="submit" aria-label="搜索" title="搜索">
                <svg viewBox="0 0 24 24" class="wb-icon" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>
              </button>
            </form>
            <button type="button" :disabled="refreshing" aria-label="刷新" title="刷新" @click="loadHistory()"><WorkbenchIcon name="reset" /></button>
          </div>
        </header>

        <p v-if="error" class="quick-message error">{{ error }}</p>
        <p v-else-if="notice" class="quick-message">{{ notice }}</p>

        <StoryLoading v-if="loading" compact message="正在读取生成记录" />
        <section v-else-if="records.length" class="generation-history-list">
          <header><span>时间</span><span>状态</span><span>所属项目</span><span>视频</span><span>提示词</span><span>生成规格</span><span>花费</span><span>操作</span></header>
          <article v-for="record in records" :key="record.id">
            <time class="generation-record-time" :datetime="record.created_at">{{ formatDate(record.created_at) }}</time>
            <span class="generation-record-status" :class="record.status?.toLowerCase()">{{ statusText(record.status) }}</span>
            <div class="generation-record-project" :title="record.project_title">
              <strong>{{ record.project_title || (record.source_type === 'QUICK' ? '快速生成' : '未命名项目') }}</strong>
              <small v-if="record.segment_index">分镜 {{ record.segment_index }}</small>
            </div>
            <button class="generation-record-thumbnail" type="button" aria-label="查看视频记录" @click="openPreview(record)">
              <WorkbenchIcon :name="record.output_url ? 'play' : 'image'" />
              <img v-if="recordThumbnailUrl(record)" :key="recordThumbnailUrl(record)" :src="recordThumbnailUrl(record)"
                alt="" loading="lazy" decoding="async" @error="onThumbnailError($event, record)" />
            </button>
            <button class="generation-record-prompt" type="button" :title="record.prompt_snapshot || '查看视频详情'" @click="openPreview(record)">
              <span class="generation-record-copy">
                <span>{{ record.prompt_snapshot || '查看视频详情' }}</span>
                <small v-if="hasPromptOptimization(record)"><i>{{ optimizationStatusText(record.prompt_optimization_status) }}</i> 原始：{{ record.original_prompt_snapshot }}</small>
              </span>
            </button>
            <div class="generation-record-spec"><strong :title="modelLabel(record)">{{ modelLabel(record) }}</strong><span>{{ formatRecordSpec(record) }}</span><small v-if="localH3ProgressLabel(record)">{{ localH3ProgressLabel(record) }}</small></div>
            <div class="generation-record-balance">
              <strong v-if="record.billing.amount">{{ record.billing.amount }}</strong>
              <span v-else>{{ record.billing.label }}</span>
              <small v-if="record.billing.detail">{{ record.billing.detail }}</small>
            </div>
            <div class="generation-record-actions"><button type="button" @click="openPreview(record)">查看</button><button v-if="record.source_type === 'SEGMENT'" type="button" @click="openRecordProject(record)">打开项目</button><button v-else type="button" @click="reuseRecord(record)">再次生成</button><button v-if="record.source_type !== 'SEGMENT'" class="danger" type="button" :disabled="isActive(record.status)" @click="deleteCandidate = record">删除</button></div>
          </article>
        </section>
        <section v-else class="library-empty generation-history-empty"><h2>暂无生成记录</h2><button v-if="!keyword && !project && state === 'ALL' && range === 'all'" class="primary" type="button" @click="router.push('/')">生成视频</button></section>

        <nav v-if="total > pageSize" class="generation-pagination" aria-label="历史记录分页"><button type="button" :disabled="page <= 1" @click="changePage(page - 1)">上一页</button><span>{{ page }} / {{ pageCount }}</span><button type="button" :disabled="page >= pageCount" @click="changePage(page + 1)">下一页</button></nav>
      </div>
    </section>

    <div v-if="previewRecord" class="history-preview-layer">
      <div class="history-preview-backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="history-preview-title">
        <header><div><h2 id="history-preview-title">视频详情</h2><span :class="previewRecord.status?.toLowerCase()">{{ statusText(previewRecord.status) }}</span></div><button type="button" aria-label="关闭" @click="previewRecord = null"><StoryCloseIcon /></button></header>
        <div class="history-preview-stage">
          <div class="history-preview-media" :class="`ratio-${previewRecord.aspect_ratio?.replace(':', '-')}`">
            <video v-if="previewRecord.output_url" :src="previewRecord.output_url" :poster="previewRecord.last_frame_url || previewRecord.first_frame_url || undefined" controls playsinline preload="metadata"></video>
            <div v-else><i v-if="isActive(previewRecord.status)"></i><strong>{{ statusText(previewRecord.status) }}</strong><span v-if="localH3ProgressLabel(previewRecord)">{{ localH3ProgressLabel(previewRecord) }}</span><span v-if="previewRecord.error_message">{{ previewRecord.error_message }}</span></div>
          </div>
        </div>
        <dl><div><dt>来源</dt><dd>{{ recordSource(previewRecord) }}{{ isLocalDerivative(previewRecord) ? (previewRecord.upscale ? ' · 超分版' : ' · 剪辑版') : '' }}</dd></div><div><dt>模型</dt><dd>{{ modelLabel(previewRecord) }}</dd></div><div><dt>规格</dt><dd>{{ formatRecordSpec(previewRecord) }}</dd></div><div><dt>花费</dt><dd>{{ balanceText(previewRecord) }}</dd></div></dl>
        <template v-if="hasPromptOptimization(previewRecord)">
          <div class="history-preview-prompt is-original"><span>原始提示词</span><p>{{ previewRecord.original_prompt_snapshot }}</p></div>
          <div class="history-preview-prompt is-optimized"><span>优化后提示词</span><p>{{ previewRecord.prompt_snapshot }}</p></div>
          <div class="history-preview-optimization">
            <div><span :class="`is-${previewRecord.prompt_optimization_status?.toLowerCase()}`">{{ optimizationStatusText(previewRecord.prompt_optimization_status) }}</span><strong>{{ optimizerSummary(previewRecord) }}</strong></div>
            <small>审计 ID：{{ previewRecord.prompt_optimization_audit_id }}</small>
            <p v-if="previewRecord.prompt_optimization_warnings?.length">{{ previewRecord.prompt_optimization_warnings.join('；') }}</p>
          </div>
        </template>
        <div v-else class="history-preview-prompt"><span>提示词</span><p>{{ previewRecord.prompt_snapshot }}</p></div>
        <footer><button v-if="hasPromptOptimization(previewRecord)" type="button" @click="copyPrompt(previewRecord, true)">复制原始提示词</button><button type="button" @click="copyPrompt(previewRecord)">{{ hasPromptOptimization(previewRecord) ? '复制优化后提示词' : '复制提示词' }}</button><button v-if="previewRecord.source_type === 'SEGMENT'" type="button" @click="openRecordProject(previewRecord)">打开项目剪辑</button><button v-else type="button" @click="reuseRecord(previewRecord)">再次生成</button><a v-if="previewRecord.output_url" :href="previewRecord.output_url" target="_blank" rel="noreferrer">打开视频</a></footer>
      </section>
    </div>

    <div v-if="deleteCandidate" class="cost-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="delete-history-title">
        <header><span>生成历史</span><button type="button" aria-label="关闭" @click="deleteCandidate = null"><StoryCloseIcon /></button></header>
        <h2 id="delete-history-title">删除这条记录？</h2>
        <p>删除后不会出现在生成历史中。</p>
        <div class="cost-modal__actions"><button class="cost-modal__cancel" type="button" @click="deleteCandidate = null">取消</button><button class="cost-modal__confirm danger-confirm" type="button" :disabled="deleting" @click="deleteRecord">{{ deleting ? '正在删除…' : '确认删除' }}</button></div>
      </section>
    </div>
  </component>
</template>
