<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRef, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { formatSeconds } from '@/utils/labels.js'
import { previewHidden } from '@/composables/previewVisibility.js'
import { episodeStatus, episodeTitle } from './episodeLabels.js'
import { useProjectCover } from './useProjectCover.js'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StorySelect from '@/components/StorySelect.vue'

const props = defineProps({ library:Boolean, loading:Boolean })
const emit = defineEmits(['create'])
const projects = defineModel({ type:Array, required:true })
const isProjectLibrary = toRef(props, 'library')
const loading = toRef(props, 'loading')
const { projectCoverImage, projectCoverVideo, markProjectMediaFailed, reset } = useProjectCover()
const projectLoading = ref(false)
const savingProject = ref(false)
const updatingProjectStatus = ref(false)
const deletingProject = ref(false)
const showEditProject = ref(false)
const showDeleteProject = ref(false)
const projectError = ref('')
const keyword = ref('')
const appliedProjectSearch = ref('')
const projectSort=ref('latest')
const projectStatus=ref('all')
const projectStatusLabels = { all: '全部项目', working: '制作中', completed: '已完成' }
const projectStatusKey = project => (project.production_status || project.status) === 'COMPLETED' ? 'completed' : 'working'
const episodeDone = project => project.resume_episode?.production_status === 'COMPLETED'
function compareNewestProject(a, b) {
  return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''))
}
const sortedProjects = computed(() => projects.value
  .filter(project => projectStatus.value === 'all' || projectStatusKey(project) === projectStatus.value)
  .sort((a, b) => projectSort.value === 'name'
    ? String(a.title).localeCompare(String(b.title), 'zh-CN')
    : compareNewestProject(a, b)))
const recentProjects = computed(() => [...projects.value].sort(compareNewestProject).slice(0, 4))
const listedProjects = computed(() => {
  const list = isProjectLibrary.value ? sortedProjects.value : recentProjects.value
  return [...list].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
})
function projectDate(project){const value=project.updated_at||project.created_at;if(!value)return '';const date=new Date(value);return Number.isNaN(date.getTime())?'':date.toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})}
const activeProject = ref(null)
const projectMenu = ref('')
const renameProjectOnly = ref(false)
const editProjectForm = ref({ title: '', summary: '', genre: '' })
const canSaveProject = computed(() => editProjectForm.value.title.trim() && editProjectForm.value.genre.trim() && !savingProject.value)
watch(
  () => !previewHidden.value && (isProjectLibrary.value ? projects.value : recentProjects.value)
    .some(project => project.auto_cover?.pending),
  (pending, _, onCleanup) => {
    if (!pending) return
    let stopped = false
    let timer
    async function refresh() {
      try {
        if (loading.value || projectLoading.value) return
        const search = appliedProjectSearch.value
        const updated = await storyApi.projectCards(search)
        if (!stopped && !projectLoading.value && appliedProjectSearch.value === search) projects.value = updated
      } catch {
        // A transient refresh failure can be retried while a cover is pending.
      } finally {
        if (!stopped) timer = window.setTimeout(refresh, 3500)
      }
    }
    timer = window.setTimeout(refresh, 3500)
    onCleanup(() => {
      stopped = true
      window.clearTimeout(timer)
    })
  },
  { immediate:true },
)

async function loadProjects() {
  if (loading.value || projectLoading.value) return
  projectLoading.value = true
  projectError.value = ''
  try {
    const search = isProjectLibrary.value ? keyword.value.trim() : ''
    projects.value = await storyApi.projectCards(search)
    appliedProjectSearch.value = search
    reset()
  } catch (requestError) {
    projectError.value = requestError.message
  } finally {
    projectLoading.value = false
  }
}

watch([isProjectLibrary, projectLoading], ([library, refreshing]) => {
  if (!library && !refreshing && appliedProjectSearch.value) {
    keyword.value = ''
    appliedProjectSearch.value = ''
    projects.value = []
    void loadProjects()
  }
})

function refreshRecentProjects() {
  if (!isProjectLibrary.value) void loadProjects()
}

onMounted(() => window.addEventListener('story:projects-updated', refreshRecentProjects))
onBeforeUnmount(() => window.removeEventListener('story:projects-updated', refreshRecentProjects))

async function toggleProjectMenu(id, event) {
  const trigger = event.currentTarget
  projectMenu.value = projectMenu.value === id ? '' : id
  if (projectMenu.value) { await nextTick(); trigger.parentElement.querySelector('[role="menuitem"]')?.focus() }
}
function onProjectMenuKeydown(event) {
  if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return
  const choices = [...event.currentTarget.querySelectorAll('[role="menuitem"]')]
  const index = choices.indexOf(document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
  event.preventDefault(); choices[next]?.focus()
}
function closeProjectMenu(event) {
  if (!event.target.closest('[data-project-menu]')) projectMenu.value = ''
}
onMounted(() => document.addEventListener('pointerdown', closeProjectMenu))
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeProjectMenu))
function openEditProject(project, renameOnly = false) {
  projectMenu.value = ''
  renameProjectOnly.value = renameOnly
  activeProject.value = project
  editProjectForm.value = {
    title: String(project.title || '').slice(0, 120),
    summary: String(project.summary || '').slice(0, 1000),
    genre: String(project.genre || '剧情短剧').slice(0, 80),
  }
  projectError.value = ''
  showEditProject.value = true
}

async function saveProjectChanges() {
  if (!activeProject.value || !canSaveProject.value) return
  savingProject.value = true
  projectError.value = ''
  try {
    const updated = await storyApi.updateProject(activeProject.value.id, {
      title: editProjectForm.value.title.trim(),
      ...(renameProjectOnly.value ? {} : { summary: editProjectForm.value.summary.trim(), genre: editProjectForm.value.genre.trim() }),
    })
    projects.value = projects.value.map(item => item.id === activeProject.value.id ? { ...item, ...updated } : item)
    window.dispatchEvent(new CustomEvent('story:projects-updated'))
    showEditProject.value = false
    activeProject.value = null
  } catch (requestError) {
    projectError.value = requestError.message
  } finally {
    savingProject.value = false
  }
}

async function toggleProjectPin(project, event) {
  if (updatingProjectStatus.value) return
  const trigger = event.currentTarget.closest('[data-project-menu]')?.querySelector('button')
  projectMenu.value = ''
  trigger?.focus()
  updatingProjectStatus.value = true
  projectError.value = ''
  try {
    const updated = await storyApi.updateProject(project.id, { pinned: !project.pinned })
    projects.value = projects.value.map(item => item.id === project.id ? { ...item, ...updated, pinned: !project.pinned } : item)
  } catch (requestError) {
    projectError.value = requestError.message || '更新项目置顶状态失败'
  } finally {
    updatingProjectStatus.value = false
  }
}

async function toggleProjectCompletion(project, event) {
  if (updatingProjectStatus.value) return
  const trigger = event.currentTarget.closest('[data-project-menu]')?.querySelector('button')
  projectMenu.value = ''
  trigger?.focus()
  updatingProjectStatus.value = true
  projectError.value = ''
  try {
    const updated = await storyApi.completeEpisode(project.id, project.resume_episode.id, !episodeDone(project))
    projects.value = projects.value.map(item => item.id === project.id ? updated : item)
    window.dispatchEvent(new CustomEvent('story:projects-updated'))
  } catch (requestError) {
    projectError.value = requestError.message || '剧集状态更新失败'
  } finally {
    updatingProjectStatus.value = false
  }
}

function openDeleteProject(project) {
  activeProject.value = project
  projectError.value = ''
  showDeleteProject.value = true
}

async function confirmDeleteProject() {
  if (!activeProject.value || deletingProject.value) return
  deletingProject.value = true
  projectError.value = ''
  try {
    const projectId = activeProject.value.id
    await storyApi.deleteProject(projectId)
    projects.value = projects.value.filter((project) => project.id !== projectId)
    window.dispatchEvent(new CustomEvent('story:projects-updated'))
    showDeleteProject.value = false
    activeProject.value = null
  } catch (requestError) {
    projectError.value = requestError.message
  } finally {
    deletingProject.value = false
  }
}
</script>

<template>
  <section class="story-home-projects" :class="isProjectLibrary ? 'is-project-library' : 'story-recent-projects'" :aria-label="isProjectLibrary ? '我的项目' : undefined" :aria-labelledby="isProjectLibrary ? undefined : 'home-projects-title'">
    <header>
      <nav v-if="isProjectLibrary" class="story-project-status" aria-label="项目状态"><button v-for="(label, key) in projectStatusLabels" :key="key" :class="{active:projectStatus===key}" type="button" @click="projectStatus=key">{{ label }}</button></nav>
      <div v-else>
        <h2 id="home-projects-title">最近项目</h2>
      </div>
      <div v-if="isProjectLibrary" class="story-home-project-actions">
        <form @submit.prevent="loadProjects"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 5 5" /></svg><input v-model="keyword" placeholder="搜索项目名称/简介" /><button type="submit" :disabled="loading || projectLoading">搜索</button></form>
        <StorySelect v-model="projectSort" aria-label="项目排序" :options="[{value:'latest',label:'最新'},{value:'name',label:'名称'}]" />
        <button class="project-refresh" type="button" :disabled="loading || projectLoading" @click="loadProjects">
          <WorkbenchIcon name="reset" />刷新
        </button>
        <button type="button" @click="emit('create')"><b>＋</b>新建项目</button>
      </div>
      <RouterLink v-else class="story-recent-projects__all" :to="{ name: 'projects' }">全部项目</RouterLink>
    </header>
    <div v-if="projectError && !showEditProject && !showDeleteProject" class="library-error"><span>!</span>{{ projectError }}<button type="button" @click="loadProjects">重试</button></div>
    <div v-if="loading || projectLoading" class="home-project-loading" role="status"><i></i><span>正在读取项目</span></div>
    <div v-else-if="listedProjects.length" class="story-home-project-grid">
      <article
        v-for="(project, index) in listedProjects"
        :key="project.id"
        :style="{ '--delay': `${index * 55}ms` }"
      >
        <RouterLink class="story-home-project-card__link" :aria-label="project.episode_count > 1 ? `${project.title}，继续第${project.resume_episode.episode_no}集` : project.title" :to="{ name: 'project-detail', params: { projectId: project.id } }" />
        <div class="story-home-project-card__media">
          <img v-if="projectCoverImage(project)" :src="projectCoverImage(project)" alt="" loading="lazy" @error="markProjectMediaFailed($event.currentTarget.getAttribute('src'))" />
          <video v-else-if="projectCoverVideo(project)" :src="projectCoverVideo(project)" muted playsinline preload="metadata" @error="markProjectMediaFailed(project.cover_video_url)"></video>
          <div v-else class="story-home-project-card__fallback" aria-hidden="true">
            <span v-if="isProjectLibrary">{{ String(index + 1).padStart(2, '0') }}</span>
            <WorkbenchIcon v-else name="file" />
          </div>
          <i>{{ project.title }}</i>
          <span v-if="project.resume_episode && project.episode_count > 1" class="project-resume-badge"
            :data-status="project.resume_episode.production_status">
            第{{ project.resume_episode.episode_no }}集<span>{{ episodeStatus[project.resume_episode.production_status] }}</span>
          </span>
          <b v-if="isProjectLibrary">{{ formatSeconds(project.target_duration_seconds) }} 秒</b>
          <div v-if="isProjectLibrary" class="story-home-project-card__tools" :class="{ 'is-open': projectMenu === project.id }" data-project-menu @keydown.esc.stop="projectMenu = ''; $event.currentTarget.querySelector('button')?.focus()">
            <button type="button" aria-label="项目操作" aria-haspopup="menu" :aria-expanded="projectMenu === project.id" @click.stop="toggleProjectMenu(project.id, $event)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3" /></svg></button>
            <div v-if="projectMenu === project.id" class="story-project-menu" role="menu" aria-label="项目操作" @keydown="onProjectMenuKeydown">
              <button type="button" role="menuitem" :aria-disabled="updatingProjectStatus" @click.stop="toggleProjectPin(project, $event)">
                <svg class="wb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1Z" /></svg>
                <span>{{ project.pinned ? '取消置顶' : '置顶项目' }}</span>
              </button>
              <button type="button" role="menuitem" @click.stop="openEditProject(project, true)"><WorkbenchIcon name="edit" /><span>重命名</span></button>
              <button type="button" role="menuitem" @click.stop="openEditProject(project)"><WorkbenchIcon name="file" /><span>编辑项目</span></button>
              <button v-if="project.resume_episode" type="button" role="menuitem" :aria-disabled="updatingProjectStatus" @click.stop="toggleProjectCompletion(project, $event)">
                <WorkbenchIcon v-if="episodeDone(project)" name="reset" />
                <svg v-else class="wb-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="m8.2 12.1 2.5 2.5 5.3-5.4" /></svg>
                <span><template v-if="project.episode_count > 1">第{{ project.resume_episode.episode_no }}集 · </template>{{ episodeDone(project) ? '恢复制作' : '标记完成' }}</span>
              </button>
              <button class="danger" type="button" role="menuitem" @click.stop="projectMenu = ''; openDeleteProject(project)"><WorkbenchIcon name="trash" /><span>删除项目</span></button>
            </div>
          </div>
        </div>
        <div v-if="isProjectLibrary" class="story-project-copy">
          <h3>{{ project.title }}</h3>
          <div v-if="project.episode_count > 1 && episodeTitle(project.resume_episode)" class="project-resume-title" :title="project.resume_episode.title">{{ episodeTitle(project.resume_episode) }}</div>
          <div class="story-project-card-meta">
            <b v-if="project.pinned" class="story-project-card-pin">置顶</b>
            <template v-if="project.episode_count > 1">
              <span>共 {{ project.episode_count }} 集 · 已完成 {{ project.completed_episode_count }} 集</span>
              <progress aria-label="全剧完成进度" :class="{complete:projectStatusKey(project) === 'completed'}" :value="project.completed_episode_count" :max="project.episode_count" />
            </template>
            <template v-else>
              <span>{{ project.episode_count ?? 0 }} 集<span v-if="projectDate(project)"> · {{ projectDate(project) }}</span></span>
              <span class="story-project-card-status" :data-status="projectStatusKey(project)">
                {{ episodeStatus[project.resume_episode?.production_status] || projectStatusLabels[projectStatusKey(project)] }}
              </span>
            </template>
          </div>
          <p v-if="project.summary && project.episode_count <= 1">{{ project.summary }}</p>
        </div>
      </article>
    </div>
    <section v-else-if="isProjectLibrary" class="home-project-empty"><strong>{{ projects.length || keyword ? '没有匹配的项目' : '还没有项目' }}</strong><button class="primary" type="button" @click="emit('create')">新建项目</button></section>
    <p v-else-if="!projectError" class="story-recent-projects__empty">还没有项目</p>
  </section>
  <Teleport defer to=".story-home-page">
    <div v-if="showEditProject" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel project-edit-panel" :class="{ 'project-rename-panel': renameProjectOnly }" role="dialog" aria-modal="true" aria-labelledby="edit-project-title">
        <header><div><h2 id="edit-project-title">{{ renameProjectOnly ? '重命名项目' : '编辑项目' }}</h2></div><button type="button" aria-label="关闭编辑项目弹窗" @click="showEditProject = false; projectError = ''"><StoryCloseIcon /></button></header>
        <form @submit.prevent="saveProjectChanges">
          <label class="wide"><span>项目名称 *</span><input v-model="editProjectForm.title" maxlength="120" /></label>
          <label v-if="!renameProjectOnly" class="wide"><span>项目类型 *</span><input v-model="editProjectForm.genre" maxlength="80" placeholder="例如：剧情短剧" /></label>
          <label v-if="!renameProjectOnly" class="wide"><span>项目简介</span><textarea v-model="editProjectForm.summary" maxlength="1000" placeholder="一句话描述故事核心冲突"></textarea></label>
          <p v-if="projectError" class="create-project-error wide">{{ projectError }}</p>
          <footer class="wide"><button type="button" @click="showEditProject = false; projectError = ''">取消</button><button class="primary" :disabled="!canSaveProject" type="submit">{{ savingProject ? '正在保存…' : '保存修改' }}</button></footer>
        </form>
      </section>
    </div>

    <div v-if="showDeleteProject" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="project-delete-panel" role="dialog" aria-modal="true" aria-labelledby="delete-project-title">
        <header><span>删除项目</span><button type="button" aria-label="关闭删除项目弹窗" @click="showDeleteProject = false; projectError = ''"><StoryCloseIcon /></button></header>
        <div><h2 id="delete-project-title">确定删除“{{ activeProject?.title }}”？</h2><p>项目内的剧本、分镜和生成版本将一并删除，且无法恢复。</p></div>
        <p v-if="projectError" class="project-delete-error">{{ projectError }}</p>
        <footer><button type="button" @click="showDeleteProject = false; projectError = ''">取消</button><button class="danger" type="button" :disabled="deletingProject" @click="confirmDeleteProject">{{ deletingProject ? '正在删除…' : '确认删除' }}</button></footer>
      </section>
    </div>
  </Teleport>
</template>
