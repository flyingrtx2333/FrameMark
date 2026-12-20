<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import H3MachineStatus from '@/components/H3MachineStatus.vue'
import GenerationHistoryOverview from '@/components/GenerationHistoryOverview.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { formatCnyCredits } from '@/utils/billingUnits.js'
import { localH3ProgressLabel } from '@/utils/videoProgress.js'
import { localVideoThumbnailUrl } from '@/utils/videoThumbnail.js'
import { normalizeVideoModelName, vgenvModelName, vgenvTiers } from '../../desktop/vgenv-model.mjs'
import { computed, onMounted, ref, watch } from 'vue'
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
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    loading.value = false
  }
}

async function loadHistory(resetPage = false, silent = false) {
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
        range: range.value,
        limit: pageSize,
        offset: (page.value - 1) * pageSize,
      }),
      storyApi.generationHistoryOverview({
        keyword: trimmedKeyword,
        range: range.value,
      }),
    ])
    records.value = payload.items || []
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
    error.value = requestError.message
  } finally {
    refreshing.value = false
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

function filterByProject(projectTitle) {
  const next = keyword.value.trim() === projectTitle ? '' : projectTitle
  keyword.value = next
  loadHistory(true)
}

function changePage(nextPage) {
  if (nextPage < 1 || nextPage > pageCount.value || nextPage === page.value) return
  page.value = nextPage
  loadHistory()
  window.scrollTo({ top: 0, behavior: 'smooth' })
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
    SUCCEEDED: '已完成', FAILED: '失败', STALE: '已失效',
  })[status] || status
}

function modelLabel(record) {
  const modelName = normalizeVideoModelName(record.model_name)
  if (modelName === 'FrameMark-H3-Q3') return '本地 MiniMax H3 Q3'
  if (modelName === 'MiniMax-H3') return '优云智算 MiniMax H3'
  if (modelName === vgenvModelName) {
    const label = vgenvTiers.find(option => option.value === record.generation_tier)?.label
    return ['vgenv · MiniMax H3 Base', label].filter(Boolean).join(' · ')
  }
  return options.value.models?.find((item) => item.model_name === modelName)?.display_name || modelName
}

function recordProvider(record) {
  return ({ compshare: '优云智算', autodl: 'AutoDL', vgenv: 'vgenv' })[record.generation_provider || record.cloud_h3_provider] || ''
}

function balanceLabel(record) {
  const provider = recordProvider(record)
  if (record.edit || record.upscale) return provider || '本地处理'
  if (record.billing_status === 'NO_CHARGE_EDIT') return '免费剪辑'
  if (record.billing_mode === 'LOCAL_H3' || record.billing_mode === 'LOCAL_GPU' || record.local_h3_config) return '本地机器'
  if (record.credential_mode === 'LOCAL_COMPSHARE' || record.billing_mode === 'LOCAL_COMPSHARE' || record.billing_status === 'LOCAL_COMPSHARE') {
    return '优云智算'
  }
  if (record.credential_mode === 'PLATFORM_H3' || record.billing_status === 'PLATFORM_H3') {
    return '平台统一提供'
  }
  if (record.credential_mode === 'BYOK' || record.billing_mode === 'BYOK' || record.billing_status === 'BYOK') {
    return provider || '自有 API'
  }
  if (record.billing_mode === 'PROVIDER') return provider || '服务商计费'
  if (record.billing_mode === 'LOCAL' || record.billing_mode === 'IMPORT') return provider || '本机素材'
  if (record.balance_consumed_cny !== null && record.balance_consumed_cny !== undefined) {
    return `${formatCnyCredits(record.balance_consumed_cny || 0)}`
  }
  if (record.status === 'FAILED' || record.billing_status === 'RELEASED') return '0 积分'
  return record.billing_mode ? '待结算' : '未记录'
}

function balanceDetail(record) {
  const provider = recordProvider(record)
  if (record.upscale) return '超分 · 无新增生成费用'
  if (record.edit) return '剪辑 · 无新增生成费用'
  if (provider && ['LOCAL', 'IMPORT'].includes(record.billing_mode)) return '来源素材 · 费用未记录'
  if (provider && record.billing_mode === 'PROVIDER') return '服务商计费'
  if (record.credential_mode === 'LOCAL_COMPSHARE' || record.billing_mode === 'LOCAL_COMPSHARE'
    || record.billing_status === 'LOCAL_COMPSHARE'
    || (provider && [record.billing_mode, record.credential_mode, record.billing_status].includes('BYOK'))) {
    return '自有 API'
  }
  return ''
}

function balanceText(record) {
  return [balanceLabel(record), balanceDetail(record)].filter(Boolean).join(' · ')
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
    <header v-else class="profile-section-heading">
      <h1>生成记录</h1><span v-if="!loading">共 {{ total }} 条</span>
    </header>

    <section :class="{ 'library-main': !embedded }">
      <header class="generation-history-topbar" :class="{ 'library-topbar': !embedded }">
        <div v-if="!embedded"><span>生成历史</span><i>/</i><strong>{{ user.tenant_name || '帧章创作空间' }}</strong></div>
        <nav class="generation-state-tabs" aria-label="生成状态">
          <button v-for="item in filters" :key="item.value" :class="{ active: state === item.value }" type="button" @click="selectState(item.value)">{{ item.label }}</button>
        </nav>
        <form class="generation-history-search" @submit.prevent="loadHistory(true)"><span>⌕</span><input v-model="keyword" maxlength="200" placeholder="搜索项目或提示词" /><button type="submit">搜索</button></form>
        <button type="button" :disabled="refreshing" @click="loadHistory()">{{ refreshing ? '正在刷新…' : '刷新' }}</button>
      </header>

      <div class="generation-history-content" :class="{ 'library-content': !embedded }">
        <header v-if="!embedded" class="generation-history-heading"><h1>生成记录</h1><span>共 {{ total }} 条</span></header>
        <H3MachineStatus />
        <GenerationHistoryOverview
          v-if="!loading || overview"
          :overview="overview"
          :range="range"
          :active-state="state"
          :keyword="keyword"
          :loading="refreshing"
          :resolve-model-name="modelLabel"
          @update:range="selectRange"
          @select-state="selectState"
          @select-project="filterByProject"
        />

        <p v-if="error" class="quick-message error">{{ error }}</p>
        <p v-else-if="notice" class="quick-message">{{ notice }}</p>

        <StoryLoading v-if="loading" compact message="正在读取生成记录" />
        <section v-else-if="records.length" class="generation-history-list">
          <header><span>时间</span><span>状态</span><span>所属项目</span><span>视频</span><span>提示词</span><span>生成规格</span><span>计费方式</span><span>操作</span></header>
          <article v-for="record in records" :key="record.id">
            <time class="generation-record-time" :datetime="record.created_at">{{ formatDate(record.created_at) }}</time>
            <span class="generation-record-status" :class="record.status?.toLowerCase()">{{ statusText(record.status) }}</span>
            <div class="generation-record-project" :title="record.project_title">
              <strong>{{ record.project_title || '—' }}</strong>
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
            <div class="generation-record-balance" :class="{ pending: ['待结算', '未记录'].includes(balanceLabel(record)) }">
              <span>{{ balanceLabel(record) }}</span><small v-if="balanceDetail(record)">{{ balanceDetail(record) }}</small>
            </div>
            <div class="generation-record-actions"><button type="button" @click="openPreview(record)">查看</button><button v-if="record.source_type === 'SEGMENT'" type="button" @click="openRecordProject(record)">打开项目</button><button v-else type="button" @click="reuseRecord(record)">再次生成</button><button v-if="record.source_type !== 'SEGMENT'" class="danger" type="button" :disabled="isActive(record.status)" @click="deleteCandidate = record">删除</button></div>
          </article>
        </section>
        <section v-else class="library-empty generation-history-empty"><h2>暂无生成记录</h2><button class="primary" type="button" @click="router.push('/')">生成视频</button></section>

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
        <dl><div><dt>来源</dt><dd>{{ recordSource(previewRecord) }}{{ previewRecord.edit ? ' · 剪辑版' : '' }}</dd></div><div><dt>模型</dt><dd>{{ modelLabel(previewRecord) }}</dd></div><div><dt>规格</dt><dd>{{ formatRecordSpec(previewRecord) }}</dd></div><div><dt>计费方式</dt><dd>{{ balanceText(previewRecord) }}</dd></div></dl>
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
