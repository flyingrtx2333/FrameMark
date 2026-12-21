<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { storyApi } from '@/api/story.js'
import { useRouter } from 'vue-router'
import { useProjectCover } from '@/home/useProjectCover.js'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'

const router = useRouter()
const openAiSettings = () => router.push({ name: 'profile', query: { section: 'ai' } })

const props = defineProps({
  profile: { type: Object, required: true },
  info: { type: Object, required: true },
})

const stats = computed(() => props.profile?.stats || {})
const statCards = computed(() => [
  { key: 'projects', label: '项目', value: stats.value.projects || 0, hint: '进入我的项目', icon: 'library', to: { name: 'projects' } },
  { key: 'characters', label: '角色', value: stats.value.characters || 0, hint: '管理角色库', icon: 'star', to: { name: 'characters' } },
  { key: 'styles', label: '风格', value: stats.value.styles || 0, hint: '管理风格库', icon: 'image', to: { name: 'styles' } },
  { key: 'generations', label: '生成记录', value: stats.value.generations || 0, hint: '查看生成历史', icon: 'history', to: { name: 'profile', query: { section: 'history' } } },
])

const { projectCoverImage, projectCoverVideo, markProjectMediaFailed } = useProjectCover()
const projects = ref([])
const projectsLoading = ref(true)
const projectsError = ref('')
const recentProjects = computed(() => [...projects.value]
  .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))
  .slice(0, 5))

const ai = ref(null)
const aiLoading = ref(true)
const aiError = ref('')
const aiSummary = computed(() => ai.value?.summary || null)
const topModel = computed(() => ai.value?.models?.[0] || null)
const topStages = computed(() => (ai.value?.stages || []).slice(0, 3))

const copied = ref(false)
const updating = ref(false)
const update = ref(null)
const notice = ref('')
const error = ref('')
let copyTimer = 0

onMounted(() => {
  loadProjects()
  loadAiUsage()
})
onBeforeUnmount(() => clearTimeout(copyTimer))

async function loadProjects() {
  projectsLoading.value = true
  projectsError.value = ''
  try {
    const list = await storyApi.projectCards()
    projects.value = Array.isArray(list) ? list : []
  } catch (reason) {
    projectsError.value = reason?.message || '读取项目失败'
  } finally {
    projectsLoading.value = false
  }
}

async function loadAiUsage() {
  aiLoading.value = true
  aiError.value = ''
  try {
    ai.value = await storyApi.aiUsageOverview({ range: 'all' })
  } catch (reason) {
    aiError.value = reason?.message || '读取 AI 用量失败'
  } finally {
    aiLoading.value = false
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

function formatUpdated(value) {
  const date = new Date(value || '')
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date)
}

function projectMeta(project) {
  const episodes = Number(project.episode_count || 0)
  const segments = Number(project.segment_count || 0)
  const parts = [`${episodes} 集`]
  if (segments > 0) parts.push(`${segments} 个镜头`)
  return parts.join(' · ')
}

async function copyPath() {
  const text = String(props.info?.directory || '')
  if (!text) return
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
    else {
      const input = document.createElement('textarea')
      input.value = text
      input.style.position = 'fixed'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.select()
      document.execCommand('copy')
      input.remove()
    }
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copied.value = false }, 1600)
  } catch {
    error.value = '复制数据位置失败'
  }
}

function exportBackup() {
  const link = document.createElement('a')
  link.href = '/api/local/backup?format=archive'
  link.download = '帧章备份-' + new Date().toISOString().slice(0, 10) + '.framemark'
  link.click()
}

async function checkUpdate() {
  updating.value = true
  notice.value = ''
  error.value = ''
  try {
    const response = await fetch('/api/local/windows-update', { cache: 'no-store' })
    const data = await response.json()
    if (!response.ok) throw new Error(data.detail || '检查更新失败')
    update.value = data
    notice.value = data.available ? `发现新版本 ${data.version}` : '已是最新版本'
  } catch (reason) {
    error.value = reason?.message || '检查更新失败'
  } finally {
    updating.value = false
  }
}
</script>

<template>
  <section class="profile-section-content local-overview" aria-label="本机总览">
    <div class="local-stats">
      <RouterLink v-for="card in statCards" :key="card.key" class="local-stat" :to="card.to">
        <span class="local-stat__top">{{ card.label }}<i class="local-stat__icon"><WorkbenchIcon :name="card.icon" /></i></span>
        <strong class="local-stat__value">{{ formatNumber(card.value) }}</strong>
        <span class="local-stat__hint">{{ card.hint }}</span>
      </RouterLink>
    </div>

    <div class="local-grid">
      <section class="local-panel" aria-label="最近项目">
        <header class="local-panel-head">
          <h2>最近项目</h2>
          <RouterLink class="local-panel-link" :to="{ name: 'projects' }">全部项目</RouterLink>
        </header>
        <p v-if="projectsLoading" class="local-muted">正在读取项目…</p>
        <div v-else-if="projectsError" class="local-empty">
          <p>{{ projectsError }}</p>
          <button type="button" class="local-link-button" @click="loadProjects">重试</button>
        </div>
        <ul v-else-if="recentProjects.length" class="local-projects">
          <li v-for="project in recentProjects" :key="project.id">
            <RouterLink class="local-project" :to="{ name: 'project-detail', params: { projectId: project.id } }">
              <span class="local-project__cover">
                <img v-if="projectCoverImage(project)" :src="projectCoverImage(project)" alt="" loading="lazy" @error="markProjectMediaFailed($event.currentTarget.getAttribute('src'))">
                <video v-else-if="projectCoverVideo(project)" :src="projectCoverVideo(project)" muted playsinline preload="metadata"></video>
                <WorkbenchIcon v-else name="image" />
              </span>
              <span class="local-project__copy">
                <strong :title="project.title">{{ project.title }}</strong>
                <span>{{ projectMeta(project) }}</span>
              </span>
              <span class="local-project__time">{{ formatUpdated(project.updated_at) }}</span>
            </RouterLink>
          </li>
        </ul>
        <div v-else class="local-empty">
          <WorkbenchIcon name="library" />
          <p>还没有项目，创建后这里会显示最近编辑的内容</p>
          <RouterLink class="local-link-button" :to="{ name: 'projects' }">去新建项目</RouterLink>
        </div>
      </section>

      <section class="local-panel local-ai" aria-label="AI 用量">
        <header class="local-panel-head">
          <h2>AI 用量</h2>
          <RouterLink class="local-panel-link" :to="{ name: 'profile', query: { section: 'ai-usage' } }">查看明细</RouterLink>
        </header>
        <p v-if="aiLoading" class="local-muted">正在读取 AI 用量…</p>
        <p v-else-if="aiError" class="local-muted">{{ aiError }}</p>
        <template v-else-if="aiSummary && aiSummary.total_calls > 0">
          <div class="local-ai-hero">
            <span>今日 Token 消耗</span>
            <strong :title="formatNumber(aiSummary.today_tokens)">{{ formatTokens(aiSummary.today_tokens) }}</strong>
            <small>今日 {{ formatNumber(aiSummary.today_calls) }} 次调用</small>
          </div>
          <dl class="local-ai-facts">
            <div>
              <dt>累计 Token</dt>
              <dd :title="formatNumber(aiSummary.total_tokens)">{{ formatTokens(aiSummary.total_tokens) }}</dd>
            </div>
            <div>
              <dt>累计调用</dt>
              <dd>{{ formatNumber(aiSummary.total_calls) }} 次</dd>
            </div>
          </dl>
          <p v-if="topModel" class="local-ai-top">最常用模型<strong :title="topModel.model">{{ topModel.model }}</strong></p>
          <div v-if="topStages.length" class="local-ai-stages" aria-label="主要环节 Token 占比">
            <div v-for="stage in topStages" :key="stage.stage" class="local-ai-stage">
              <span class="local-ai-stage__name" :title="stage.stage">{{ stage.stage }}</span>
              <span class="local-ai-stage__meter"><i :style="{ width: `${Math.max(2, stage.token_share)}%` }"></i></span>
              <span class="local-ai-stage__share">{{ stage.token_share }}%</span>
            </div>
          </div>
        </template>
        <div v-else class="local-empty">
          <WorkbenchIcon name="sparkles" />
          <p>暂无 AI 调用记录，配置接口后开始统计</p>
          <button type="button" class="local-link-button" @click="openAiSettings">配置 AI 接口</button>
        </div>
      </section>
    </div>

    <section class="local-panel local-workspace" aria-label="工作区">
      <header class="local-panel-head">
        <h2>工作区</h2>
        <span class="local-version">桌面本地版 {{ info.version }}</span>
      </header>
      <div class="local-workspace-body">
        <dl class="local-workspace-facts">
          <div>
            <dt>数据位置</dt>
            <dd>
              <code :title="info.directory">{{ info.directory }}</code>
              <button type="button" class="local-copy" @click="copyPath"><WorkbenchIcon name="copy" />{{ copied ? '已复制' : '复制' }}</button>
            </dd>
          </div>
          <div>
            <dt>素材文件</dt>
            <dd>
              {{ formatNumber(info.media) }} 个
              <RouterLink class="local-inline-link" :to="{ name: 'profile', query: { section: 'storage' } }">存储管理</RouterLink>
            </dd>
          </div>
        </dl>
        <div class="local-workspace-actions">
          <RouterLink class="local-button is-primary" :to="{ name: 'projects' }">打开我的项目</RouterLink>
          <button type="button" class="local-button" @click="openAiSettings">配置 AI 接口</button>
          <button type="button" class="local-button" @click="exportBackup">导出备份</button>
          <a v-if="update?.available" class="local-button is-primary" :href="update.downloadPage" target="_blank" rel="noopener">下载 {{ update.version }}</a>
          <button v-else-if="info.canCheckUpdate" type="button" class="local-button" :disabled="updating" @click="checkUpdate">{{ updating ? '检查中…' : '检查更新' }}</button>
        </div>
      </div>
      <p v-if="error" class="wb-error" role="alert">{{ error }}</p>
      <p v-if="notice" class="local-notice" role="status">{{ notice }}</p>
    </section>
  </section>
</template>
