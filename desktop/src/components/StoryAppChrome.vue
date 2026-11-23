<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { formatBillingAmount } from '@/utils/billingUnits.js'
import { hasStorySession, storyApi, storyCreatorProfile } from '@/api/story.js'
import BrandMark from '@/components/BrandMark.vue'
import CreatorAccount from '@/components/CreatorAccount.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'
import { useProjectNavigation } from '@/composables/useProjectNavigation.js'

const props = defineProps({
  authenticated: { type: Boolean, default: true },
  tenantName: { type: String, default: '' },
  showRail: { type: Boolean, default: true },
  minimal: { type: Boolean, default: false },
  currentProjectId: { type: String, default: '' },
})
const emit = defineEmits(['login', 'register', 'logout'])
const route = useRoute()
const router = useRouter()
const headerProfile=ref(storyCreatorProfile())
function syncHeaderProfile(event){headerProfile.value=event.detail||storyCreatorProfile()}
const headerBalance=computed(()=>{const [whole,fraction]=formatBillingAmount(headerProfile.value.wallet,'available_cny').replace(/\s*积分$/,'').split('.');return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(fraction?'.'+fraction:'')})
const signedIn = computed(() => props.authenticated && hasStorySession())
const mobileMedia = window.matchMedia('(max-width: 900px)')
const mobileViewport = ref(mobileMedia.matches)
const drawerMode = computed(() => true)
const railCollapsed = ref(true)
const {
  projects,
  projectsLoading,
  projectsError,
  loadProjectNavigation,
  clearProjectNavigation,
  quickVideos,
  quickVideosLoading,
  quickVideosError,
  loadQuickVideoNavigation,
  clearQuickVideoNavigation,
} = useProjectNavigation()
const links = [
  { name: 'home', to: '/', label: '主页', path: 'M4 11l8-7 8 7v9h-6v-6h-4v6H4v-9Z' },
  { name: 'quick-generate', to: '/?mode=quick', label: '快速生成', path: 'm13 2-9 12h7l-1 8 10-13h-7Z' },
  { name: 'video-templates', to: '/templates', label: '拍同款', path: 'M4 4h16v16H4zM10 8l6 4-6 4z' },
  { name: 'generation-history', to: '/history', label: '生成历史', path: 'M4 5h16M4 12h16M4 19h10M7 3v4m10-4v4' },
  { name: 'camera-learning', to: '/learn/camera', label: '运镜学习', path: 'M3 5h12v14H3zM15 9l6-4v14l-6-4' },
  { name: 'production-rules', to: '/production-rules', label: '制作规则库', path: 'M5 3h14v18H5zM8 7h8m-8 5h8m-8 5h5' },
]
const activeProjectId = computed(() => String(
  props.currentProjectId || route.params.projectId || route.query.project || '',
))
const activeQuickVideoId = computed(() => String(route.query.record || ''))
const hasActiveQuickVideos = computed(() => quickVideos.value.some((video) => quickVideoState(video) === 'working'))
const projectMenu = ref(null)
const projectMenuPosition = ref({ top: 0, left: 0 })
const projectDialog = ref(null)
const projectTitleDraft = ref('')
const projectActionError = ref('')
const projectActionPending = ref(false)
let quickVideoPollTimer = null
let initialQuickVideoLoadTimer = null

function active(link) {
  if (link.name === 'quick-generate') return route.name === 'home' && route.query.mode === 'quick'
  if (link.name === 'home') return route.name === 'home' && route.query.mode !== 'quick'
  return route.name === link.name
}

function projectState(project) {
  const progress = Number(project.progress || 0)
  if (project.status === 'COMPLETED') return 'complete'
  if (progress > 5 || !['DRAFT', ''].includes(String(project.status || ''))) return 'working'
  return 'draft'
}

function projectStateLabel(state) {
  if (state === 'complete') return '已完成'
  if (state === 'working') return '制作中'
  return '草稿'
}

function quickVideoState(video) {
  const status = String(video?.status || '')
  if (status === 'SUCCEEDED') return 'complete'
  if (['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(status)) return 'working'
  return 'failed'
}

function quickVideoStateLabel(state) {
  if (state === 'complete') return '已完成'
  if (state === 'working') return '生成中'
  return '失败'
}

function quickVideoTitle(video) {
  return String(video?.prompt_snapshot || '快速生成视频').replace(/\s+/g, ' ').trim()
}

function quickVideoDuration(video) {
  const duration = Number(video?.duration_seconds || 0)
  return duration > 0 ? `${duration}秒` : ''
}

function loadProjects(force = false) {
  if (!signedIn.value) {
    clearProjectNavigation()
    clearQuickVideoNavigation()
    return Promise.resolve([])
  }
  if (!props.showRail) return Promise.resolve(projects.value)
  return loadProjectNavigation({ force })
}

async function loadQuickVideos(force = false) {
  if (!signedIn.value || !props.showRail) return []
  const items = await loadQuickVideoNavigation({ force, limit: 6 })
  scheduleQuickVideoPolling()
  return items
}

function stopQuickVideoPolling() {
  if (quickVideoPollTimer) window.clearTimeout(quickVideoPollTimer)
  quickVideoPollTimer = null
}

function scheduleQuickVideoPolling() {
  stopQuickVideoPolling()
  if (!hasActiveQuickVideos.value) return
  quickVideoPollTimer = window.setTimeout(() => loadQuickVideos(true), 5000)
}

function toggleRail() {
  if (!drawerMode.value) return
  railCollapsed.value = !railCollapsed.value
}

function closeRail() {
  if (drawerMode.value) railCollapsed.value = true
}

function closeProjectMenu() {
  projectMenu.value = null
}

function toggleProjectMenu(project, event) {
  if (projectMenu.value?.id === project.id) {
    closeProjectMenu()
    return
  }
  const rect = event.currentTarget.getBoundingClientRect()
  projectMenuPosition.value = {
    top: Math.min(window.innerHeight - 126, rect.bottom + 5),
    left: Math.max(8, Math.min(window.innerWidth - 150, rect.right - 142)),
  }
  projectMenu.value = project
}

function openRenameProject(project = projectMenu.value) {
  if (!project) return
  projectDialog.value = { mode: 'rename', project }
  projectTitleDraft.value = String(project.title || '').slice(0, 120)
  projectActionError.value = ''
  closeProjectMenu()
}

function openDeleteProject(project = projectMenu.value) {
  if (!project) return
  projectDialog.value = { mode: 'delete', project }
  projectActionError.value = ''
  closeProjectMenu()
}

function openProjectCompletion(project = projectMenu.value) {
  if (!project) return
  projectDialog.value = {
    mode: 'completion',
    project,
    nextStatus: String(project.status || '') === 'COMPLETED' ? 'APPROVED' : 'COMPLETED',
  }
  projectActionError.value = ''
  closeProjectMenu()
}

function closeProjectDialog() {
  if (projectActionPending.value) return
  projectDialog.value = null
  projectTitleDraft.value = ''
  projectActionError.value = ''
}

async function renameProject() {
  const target = projectDialog.value?.project
  const title = projectTitleDraft.value.trim()
  if (!target || projectActionPending.value) return
  if (!title) {
    projectActionError.value = '请输入项目名称'
    return
  }
  projectActionPending.value = true
  projectActionError.value = ''
  try {
    const updated = await storyApi.updateProject(target.id, { title })
    const index = projects.value.findIndex((project) => project.id === target.id)
    const nextProject = { ...(index >= 0 ? projects.value[index] : target), ...updated, title }
    if (index >= 0) projects.value.splice(index, 1, nextProject)
    window.dispatchEvent(new CustomEvent('story:project-updated', { detail: { project: nextProject } }))
    window.dispatchEvent(new CustomEvent('story:projects-updated'))
    projectDialog.value = null
    projectTitleDraft.value = ''
  } catch (requestError) {
    projectActionError.value = requestError.message || '项目重命名失败'
  } finally {
    projectActionPending.value = false
  }
}

async function deleteProject() {
  const target = projectDialog.value?.project
  if (!target || projectActionPending.value) return
  projectActionPending.value = true
  projectActionError.value = ''
  try {
    await storyApi.deleteProject(target.id)
    projects.value = projects.value.filter((project) => project.id !== target.id)
    window.dispatchEvent(new CustomEvent('story:project-deleted', { detail: { projectId: target.id } }))
    window.dispatchEvent(new CustomEvent('story:projects-updated'))
    const deletingActiveProject = activeProjectId.value === String(target.id)
    projectDialog.value = null
    projectTitleDraft.value = ''
    if (deletingActiveProject) await router.push({ name: 'home' })
  } catch (requestError) {
    projectActionError.value = requestError.message || '项目删除失败'
  } finally {
    projectActionPending.value = false
  }
}

async function toggleProjectCompletion() {
  const dialog = projectDialog.value
  const target = dialog?.project
  const status = dialog?.nextStatus
  if (!target || !status || projectActionPending.value) return
  projectActionPending.value = true
  projectActionError.value = ''
  try {
    const updated = await storyApi.updateProject(target.id, { status })
    const index = projects.value.findIndex((project) => project.id === target.id)
    const nextProject = { ...(index >= 0 ? projects.value[index] : target), ...updated, status }
    if (index >= 0) projects.value.splice(index, 1, nextProject)
    window.dispatchEvent(new CustomEvent('story:project-updated', { detail: { project: nextProject } }))
    window.dispatchEvent(new CustomEvent('story:projects-updated'))
    projectDialog.value = null
  } catch (requestError) {
    projectActionError.value = requestError.message || '项目状态更新失败'
  } finally {
    projectActionPending.value = false
  }
}

function handlePagePointerDown(event) {
  if (event.target.closest('.story-app-project-menu') || event.target.closest('.story-app-project-more')) return
  closeProjectMenu()
}

function handlePageKeydown(event) {
  if (event.key !== 'Escape') return
  if (drawerMode.value && !railCollapsed.value) closeRail()
  else if (projectDialog.value) closeProjectDialog()
  else closeProjectMenu()
}

function syncViewport(event) {
  mobileViewport.value = event.matches
  railCollapsed.value = true
}

function handleProjectsUpdated() {
  loadProjects(true)
}

function handleQuickVideosUpdated() {
  loadQuickVideos(true)
}

onMounted(() => {
  window.addEventListener('story:profile-updated',syncHeaderProfile)
  mobileMedia.addEventListener('change', syncViewport)
  document.addEventListener('pointerdown', handlePagePointerDown)
  document.addEventListener('keydown', handlePageKeydown)
  window.addEventListener('resize', closeProjectMenu)
  window.addEventListener('story:projects-updated', handleProjectsUpdated)
  window.addEventListener('story:quick-videos-updated', handleQuickVideosUpdated)
  loadProjects()
  initialQuickVideoLoadTimer = window.setTimeout(() => {
    initialQuickVideoLoadTimer = null
    loadQuickVideos()
  }, 300)
})
onBeforeUnmount(() => {
  window.removeEventListener('story:profile-updated',syncHeaderProfile)
  mobileMedia.removeEventListener('change', syncViewport)
  document.removeEventListener('pointerdown', handlePagePointerDown)
  document.removeEventListener('keydown', handlePageKeydown)
  window.removeEventListener('resize', closeProjectMenu)
  window.removeEventListener('story:projects-updated', handleProjectsUpdated)
  window.removeEventListener('story:quick-videos-updated', handleQuickVideosUpdated)
  if (initialQuickVideoLoadTimer) window.clearTimeout(initialQuickVideoLoadTimer)
  stopQuickVideoPolling()
})
watch(signedIn, (value) => {
  if (value) {
    loadProjects()
    loadQuickVideos()
  } else {
    clearProjectNavigation()
    clearQuickVideoNavigation()
    stopQuickVideoPolling()
  }
})
watch(() => props.minimal, (value) => {
  railCollapsed.value = true
})
</script>

<template>
  <header class="story-platform-header" aria-label="平台导航">
    <RouterLink class="story-platform-brand" to="/" aria-label="帧章首页"><BrandMark /></RouterLink>
    <nav aria-label="主导航">
      <RouterLink to="/" :class="{active:route.name==='home' && route.query.mode!=='quick'}">开始创作</RouterLink>
      <RouterLink to="/?mode=quick" :class="{active:route.name==='home' && route.query.mode==='quick'}">快速生成</RouterLink>
      <RouterLink to="/templates" :class="{active:route.name==='video-templates'}">拍同款</RouterLink>
      <RouterLink to="/projects" :class="{active:route.name==='projects'||route.name==='project-detail'}">我的项目</RouterLink>
      <RouterLink to="/characters" :class="{active:['characters','scenes','styles','music'].includes(route.name)}">资产库</RouterLink>
      <RouterLink to="/history" :class="{active:route.name==='generation-history'}">生成记录</RouterLink>
      <RouterLink to="/learn/camera" :class="{active:route.name==='camera-learning'}">运镜学习</RouterLink>
      <RouterLink to="/production-rules" :class="{active:route.name==='production-rules'}">制作规则库</RouterLink>
    </nav>
    <div class="story-platform-account">
      <span v-if="signedIn" class="story-platform-balance">本机工作区</span>
      <RouterLink v-if="signedIn" class="story-platform-recharge" to="/profile?section=ai">AI 接口</RouterLink>
      <ThemeToggle />
  <button v-if="showRail && drawerMode" class="story-app-mobile-toggle" type="button" :aria-label="railCollapsed ? '展开导航' : '收起导航'" @click="toggleRail">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="drawerMode && !railCollapsed ? 'M6 6l12 12M18 6 6 18' : 'M4 7h16M4 12h16M4 17h16'" /></svg>
  </button>
      <CreatorAccount v-if="signedIn" compact :tenant-name="tenantName" @logout="emit('logout')" />
      <button v-else type="button" @click="emit('login')">登录</button>
    </div>
  </header>

  <button v-if="showRail && drawerMode && !railCollapsed" class="story-app-rail-backdrop" type="button" aria-label="关闭导航" @click="closeRail"></button>
  <aside v-if="showRail" class="story-app-rail" :class="{ 'is-collapsed': railCollapsed, 'is-drawer': drawerMode }" :aria-hidden="drawerMode && railCollapsed" aria-label="快捷导航">
    <div class="story-app-rail__masthead">
      <RouterLink class="story-app-rail__brand" to="/" aria-label="返回帧章主页" @click="closeRail"><BrandMark /></RouterLink>
      <ThemeToggle />
    </div>
    <template v-for="link in links" :key="link.name">
      <RouterLink :class="{ active: active(link) }" :to="link.to" :title="link.label" :aria-label="link.label" :aria-current="active(link) ? 'page' : undefined" @click="closeRail">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="link.path" /></svg>
        <span>{{ link.label }}</span>
      </RouterLink>
    </template>
    <section v-if="$slots.center" class="story-app-rail__workspace" aria-label="当前项目制作导航">
      <slot name="center"></slot>
    </section>
    <section v-if="signedIn" class="story-app-projects" aria-label="全部项目">
      <header><strong>项目</strong><RouterLink :to="{ name: 'home', query: { create: '1' } }" title="新建项目" aria-label="新建项目" @click="closeRail">＋</RouterLink></header>
      <div v-if="projectsLoading && !projects.length" class="story-app-projects__loading"><i></i><span>正在读取项目</span></div>
      <button v-else-if="projectsError && !projects.length" class="story-app-projects__retry" type="button" @click="loadProjects(true)">重新加载项目</button>
      <nav v-else-if="projects.length">
        <div v-for="project in projects" :key="project.id" class="story-app-project-row" :class="{ active: activeProjectId === String(project.id) }">
          <RouterLink :to="{ name: 'project-detail', params: { projectId: project.id } }" :title="project.title" @click="closeRail">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 6.5h6l1.8 2H20.5v10h-17v-12Z" /></svg>
            <span>{{ project.title }}</span>
          </RouterLink>
          <small class="project-nav-status" :class="`is-${projectState(project)}`" :title="projectStateLabel(projectState(project))" :aria-label="projectStateLabel(projectState(project))">
            <svg v-if="projectState(project) === 'complete'" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="m8.2 12.1 2.5 2.5 5.3-5.4" /></svg>
            <svg v-else-if="projectState(project) === 'working'" class="project-nav-status__working" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
            <span v-else>草稿</span>
          </small>
          <button class="story-app-project-more" type="button" :class="{ active: projectMenu?.id === project.id }" :aria-expanded="projectMenu?.id === project.id" :aria-label="`${project.title}项目操作`" title="项目操作" @click.stop="toggleProjectMenu(project, $event)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></svg>
          </button>
        </div>
      </nav>
      <RouterLink v-else class="story-app-projects__empty" :to="{ name: 'home', query: { create: '1' } }" @click="closeRail">创建第一个项目</RouterLink>
    </section>
    <section v-if="signedIn" class="story-app-quick-history" aria-label="快速生成记录">
      <header><strong>快速生成</strong><RouterLink :to="{ name: 'generation-history' }" title="查看全部生成记录" @click="closeRail">全部</RouterLink></header>
      <div v-if="quickVideosLoading && !quickVideos.length" class="story-app-projects__loading"><i></i><span>正在读取记录</span></div>
      <button v-else-if="quickVideosError && !quickVideos.length" class="story-app-projects__retry" type="button" @click="loadQuickVideos(true)">重新加载记录</button>
      <nav v-else-if="quickVideos.length">
        <RouterLink v-for="video in quickVideos" :key="video.id" :to="{ name: 'generation-history', query: { record: video.id } }" :class="{ active: activeQuickVideoId === String(video.id) }" :title="quickVideoTitle(video)" @click="closeRail">
          <span class="quick-video-nav-status" :class="`is-${quickVideoState(video)}`" :title="quickVideoStateLabel(quickVideoState(video))" :aria-label="quickVideoStateLabel(quickVideoState(video))">
            <svg v-if="quickVideoState(video) === 'complete'" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 7 8 5-8 5V7Z" /></svg>
            <svg v-else-if="quickVideoState(video) === 'working'" class="quick-video-nav-status__spinner" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /></svg>
            <svg v-else viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7v6m0 4h.01" /></svg>
          </span>
          <span>{{ quickVideoTitle(video) }}</span>
          <small>{{ quickVideoDuration(video) }}</small>
        </RouterLink>
      </nav>
    </section>
    <CreatorAccount v-if="signedIn && !railCollapsed" :tenant-name="tenantName" @navigate="closeRail" @logout="emit('logout')" />
    <div v-else-if="!signedIn" class="story-app-rail__auth">
      <button type="button" @click="emit('login'); closeRail()">登录</button>
      <button class="primary" type="button" @click="emit('register'); closeRail()">免费注册</button>
    </div>
  </aside>

  <Teleport to="body">
    <div v-if="projectMenu" class="story-app-project-menu" :style="{ top: `${projectMenuPosition.top}px`, left: `${projectMenuPosition.left}px` }" role="menu" :aria-label="`${projectMenu.title}项目操作`">
      <button type="button" role="menuitem" @click="openRenameProject()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16.5-.5 4 4-.5L19 8.5 15.5 5 4 16.5Z" /><path d="m13.8 6.7 3.5 3.5" /></svg>
        <span>编辑</span>
      </button>
      <button type="button" role="menuitem" @click="openProjectCompletion()">
        <svg v-if="String(projectMenu.status || '') !== 'COMPLETED'" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="m8.2 12.1 2.5 2.5 5.3-5.4" /></svg>
        <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M4.8 9A8 8 0 1 1 4 14" /><path d="M4.8 9H9M4.8 9V4.8" /></svg>
        <span>{{ String(projectMenu.status || '') === 'COMPLETED' ? '恢复制作中' : '标记为已完成' }}</span>
      </button>
      <button class="danger" type="button" role="menuitem" @click="openDeleteProject()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" /></svg>
        <span>删除</span>
      </button>
    </div>

    <div v-if="projectDialog" class="story-app-project-dialog" role="presentation" @pointerdown.self="closeProjectDialog">
      <section role="dialog" aria-modal="true" :aria-labelledby="projectDialog.mode === 'rename' ? 'project-rename-title' : projectDialog.mode === 'completion' ? 'project-completion-title' : 'project-delete-title'">
        <header>
          <h2 :id="projectDialog.mode === 'rename' ? 'project-rename-title' : projectDialog.mode === 'completion' ? 'project-completion-title' : 'project-delete-title'">
            {{ projectDialog.mode === 'rename' ? '重命名项目' : projectDialog.mode === 'completion' ? (projectDialog.nextStatus === 'COMPLETED' ? '标记项目完成' : '恢复项目制作') : '删除项目' }}
          </h2>
          <button type="button" aria-label="关闭" :disabled="projectActionPending" @click="closeProjectDialog"><StoryCloseIcon /></button>
        </header>
        <template v-if="projectDialog.mode === 'rename'">
          <label class="story-app-project-dialog__field">
            <span>项目名称</span>
            <input v-model="projectTitleDraft" maxlength="120" autofocus @keydown.enter.prevent="renameProject" />
          </label>
        </template>
        <p v-else-if="projectDialog.mode === 'completion'">
          {{ projectDialog.nextStatus === 'COMPLETED' ? `将“${projectDialog.project.title}”标记为已完成？` : `将“${projectDialog.project.title}”恢复为制作中？` }}
        </p>
        <p v-else>确定删除“{{ projectDialog.project.title }}”吗？</p>
        <p v-if="projectActionError" class="story-app-project-dialog__error">{{ projectActionError }}</p>
        <footer>
          <button type="button" :disabled="projectActionPending" @click="closeProjectDialog">取消</button>
          <button v-if="projectDialog.mode === 'rename'" class="primary" type="button" :disabled="projectActionPending || !projectTitleDraft.trim()" @click="renameProject">
            <i v-if="projectActionPending"></i>{{ projectActionPending ? '保存中' : '保存' }}
          </button>
          <button v-else-if="projectDialog.mode === 'completion'" class="primary" type="button" :disabled="projectActionPending" @click="toggleProjectCompletion">
            <i v-if="projectActionPending"></i>{{ projectActionPending ? '更新中' : (projectDialog.nextStatus === 'COMPLETED' ? '标记完成' : '恢复制作') }}
          </button>
          <button v-else class="danger" type="button" :disabled="projectActionPending" @click="deleteProject">
            <i v-if="projectActionPending"></i>{{ projectActionPending ? '删除中' : '确认删除' }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>
