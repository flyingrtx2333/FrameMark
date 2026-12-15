<script setup>
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { openCreativeAgent, quickPromptDraft } from '@/composables/creativeAgent.js'
import HomeProjects from '@/home/HomeProjects.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { authApi, clearStorySession, hasStorySession, storyApi, storySession } from '@/api/story.js'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import { lockedStyleVersions } from '@/utils/styleVersions.js'

const AuthOverlay = defineAsyncComponent(() => import('@/components/AuthOverlay.vue'))
const HomeCreation = defineAsyncComponent(() => import('@/home/HomeCreation.vue'))
const StylePickerDialog = defineAsyncComponent(() => import('@/components/StylePickerDialog.vue'))

const route = useRoute()
const router = useRouter()
const isAuthenticated = ref(hasStorySession())
const isProjectLibrary = computed(() => route.name === 'projects')
const loading = ref(true)
const creating = ref(false)
const showCreate = ref(false)
const showAuth = ref(false)
const authMode = ref('login')
const authRedirect = ref('')
const authExpired = ref(false)
const homeEntryReady = ref(false)
const error = ref('')
const projectError = ref('')
const user = ref(storySession())
const projects = ref([])
const styleLibrary = ref([])
const styleVersions = computed(() => lockedStyleVersions(styleLibrary.value))
const defaultStyleId = computed(() => (
  styleVersions.value.find((version) => version.preset_key === 'cinematic-realism')
  || styleVersions.value.find((version) => version.isPreset)
)?.id || '')
const createForm = ref({
  title: '',
  summary: '',
  entryMode: 'IMPORT',
  aspectRatio: '9:16',
  targetDurationSeconds: 60,
  styleVersionId: null,
  idea: '',
})
const createStyleId = computed(() => createForm.value.styleVersionId ?? defaultStyleId.value)
const canCreate = computed(() => createForm.value.title.trim() && !creating.value)

const choosingStyle = ref(false)
const creationEntry = ref('idea')
const visitedHome = ref(false)
const sessionKey = ref(0)
const styleLabel = computed(() => {
  if (!createStyleId.value && styleVersions.value.length) return '不使用风格'
  return styleVersions.value.find(item => item.id === createStyleId.value)?.styleName || '选择风格'
})

function selectCreationEntry(entry) {
  if (entry !== 'idea' && !isAuthenticated.value) {
    openAuth('login', `/?mode=${entry}`)
    return
  }
  error.value = ''
  creationEntry.value = entry
  if (entry !== 'idea') openCreativeAgent()
}

watch([() => route.name, () => route.query.mode, isAuthenticated], ([page, mode, signedIn]) => {
  if (page !== 'home') return
  visitedHome.value = true
  if (signedIn && ['quick','comic'].includes(mode)) selectCreationEntry(mode)
}, { immediate:true })

watch([quickPromptDraft, () => route.name], ([draft, page]) => {
  if (draft && page === 'home') selectCreationEntry('quick')
}, { immediate:true })

watch(() => showCreate.value || (!isProjectLibrary.value && creationEntry.value === 'idea'), needsStyles => {
  if (needsStyles && !styleLibrary.value.length) void loadStyleLibrary()
}, { immediate:true })

onMounted(async () => {
  await load()
  homeEntryReady.value = true
  await handleHomeEntry()
})

watch(
  () => [route.query.auth, route.query.redirect, route.query.expired],
  () => handleAuthEntry(),
  { immediate: true },
)
let styleRequest
async function loadStyleLibrary() {
  if (styleRequest) return
  const key = sessionKey.value
  styleRequest = storyApi.styleLibrary()
  try {
    const styles = await styleRequest
    if (sessionKey.value === key) styleLibrary.value = styles
  } catch {
    if (sessionKey.value === key) styleLibrary.value = []
  } finally {
    if (sessionKey.value === key) styleRequest = null
  }
}

watch(
  () => route.query.create,
  async (create) => {
    if (!homeEntryReady.value || create !== '1') return
    await handleHomeEntry()
  },
)

function handleAuthEntry() {
  const requestedMode = String(route.query.auth || '')
  if (!['login', 'register'].includes(requestedMode) && !route.query.expired) return
  openAuth(requestedMode === 'register' ? 'register' : 'login', String(route.query.redirect || ''))
  authExpired.value = route.query.expired === '1'
}

async function handleHomeEntry() {
  if (route.name !== 'home') return
  if (route.query.create === '1') {
    let draft = null
    try {
      draft = JSON.parse(sessionStorage.getItem('story_project_draft') || 'null')
    } catch {
      draft = null
    }
    sessionStorage.removeItem('story_project_draft')
    if (isAuthenticated.value) openCreate(draft)
    else openAuth('login', '/')
    await router.replace({ name: 'home' })
    return
  }
}

async function load() {
  if (!isAuthenticated.value) {
    loading.value = false
    projects.value = []
    return
  }
  loading.value = true
  error.value = ''
  try {
    const [profile, projectList] = await Promise.all([
      authApi.me(),
      storyApi.projectCards().catch(() => []),
    ])
    user.value = profile
    projects.value = projectList
  } catch (requestError) {
    if (requestError.status === 401) isAuthenticated.value = false
    error.value = requestError.message
  } finally {
    loading.value = false
  }
}

function openCreate(draft = null) {
  if (!isAuthenticated.value) {
    openAuth('login', '/')
    return
  }
  createForm.value = {
    title: String(draft?.title || '').slice(0, 120),
    summary: String(draft?.summary || '').slice(0, 1000),
    entryMode: draft?.entryMode === 'AI_CREATE' ? 'AI_CREATE' : 'IMPORT',
    aspectRatio: ['9:16', '16:9'].includes(draft?.aspectRatio) ? draft.aspectRatio : '9:16',
    targetDurationSeconds: Number(draft?.targetDurationSeconds) || 60,
    styleVersionId: null,
    idea: String(draft?.idea || '').slice(0, 100000),
  }
  projectError.value = ''
  choosingStyle.value = false
  showCreate.value = true
}

async function createProject() {
  if (!canCreate.value) return
  const duration = Number(createForm.value.targetDurationSeconds)
  if (duration < 5 || duration > 600 || duration % 5 !== 0) {
    projectError.value = '总时长必须在 5–600 秒之间，且为 5 秒倍数'
    return
  }
  creating.value = true
  projectError.value = ''
  try {
    const created = await storyApi.createProject({
      ...createForm.value,
      title: createForm.value.title.trim(),
      summary: createForm.value.summary.trim(),
      targetDurationSeconds: duration,
      styleVersionId: createStyleId.value || null,
    })
    window.dispatchEvent(new CustomEvent('story:projects-updated'))
    showCreate.value = false
    await router.push({ name: 'studio', params: { episodeId: created.id } })
  } catch (requestError) {
    projectError.value = requestError.message
  } finally {
    creating.value = false
  }
}

function openAuth(mode = 'login', redirect = '') {
  authMode.value = mode === 'register' ? 'register' : 'login'
  authRedirect.value = redirect
  authExpired.value = false
  showAuth.value = true
}

async function closeAuth() {
  showAuth.value = false
  authExpired.value = false
  const query = { ...route.query }
  delete query.auth
  delete query.expired
  delete query.redirect
  delete query.mode
  if (['home', 'quick-generate'].includes(route.name)) await router.replace({ name: route.name, query })
}

async function handleAuthenticated(payload) {
  isAuthenticated.value = true
  user.value = payload.user || storySession()
  const redirect = authRedirect.value
  await closeAuth()
  await load()
  if (redirect && redirect !== '/') await router.push(redirect)
}


function logout() {
  clearStorySession()
  isAuthenticated.value = false
  user.value = {}
  projects.value = []
  styleRequest = null
  styleLibrary.value = []
  creationEntry.value = 'idea'
  showCreate.value = choosingStyle.value = false
  sessionKey.value++
  router.replace({ name:'home' })
}
</script>

<template>
  <main class="story-home-page" :class="{ 'is-guest': !isAuthenticated, 'is-project-library': isProjectLibrary, 'is-inline-quick': creationEntry === 'quick' && !isProjectLibrary, 'is-creation-home': route.name === 'home' }">
    <StoryAppChrome
      :authenticated="isAuthenticated"
      :tenant-name="user.tenant_name"
      :minimal="false"
      @login="openAuth('login')"
      @register="openAuth('register')"
      @logout="logout"
    />

    <section class="story-home-main">
      <HomeCreation v-if="visitedHome" :key="sessionKey" :active="!isProjectLibrary" :entry="creationEntry"
        :authenticated="isAuthenticated" :projects="projects" v-model:error="error" :profile="user"
        :versions="styleVersions" :default-style-id="defaultStyleId" @login="openAuth('login','/')" @select="selectCreationEntry" />
      <HomeProjects v-if="isAuthenticated" v-model="projects" :loading="loading" :library="isProjectLibrary" @create="openCreate" />
    </section>

    <div v-if="showCreate" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel" role="dialog" aria-modal="true" aria-labelledby="create-project-title">
        <header><div><h2 id="create-project-title">新建短剧项目</h2></div><button type="button" aria-label="关闭新建项目弹窗" @click="showCreate = false"><StoryCloseIcon /></button></header>
        <form @submit.prevent="createProject">
          <label class="wide"><span>项目名称 *</span><input v-model="createForm.title" maxlength="120" placeholder="例如：最后一班地铁" autofocus /></label>
          <label class="wide"><span>项目简介</span><textarea v-model="createForm.summary" maxlength="1000" placeholder="一句话描述故事核心冲突"></textarea></label>
          <div class="wide create-project-style">
            <label for="create-project-style">画面风格</label>
            <button id="create-project-style" type="button" aria-label="选择画面风格" aria-haspopup="dialog" :aria-expanded="choosingStyle" @click="choosingStyle = true">{{ styleLabel }}</button>
          </div>
          <label><span>固定画幅</span><div class="segmented-control"><button v-for="item in ['9:16', '16:9']" :key="item" :class="{ active: createForm.aspectRatio === item }" type="button" @click="createForm.aspectRatio = item">{{ item }}</button></div></label>
          <label><span>目标时长</span><div class="segmented-control"><button v-for="item in [30, 60, 90]" :key="item" :class="{ active: createForm.targetDurationSeconds === item }" type="button" @click="createForm.targetDurationSeconds = item">{{ item }} 秒</button></div></label>
          <label class="wide"><span>自定义时长（5 秒倍数）</span><input v-model.number="createForm.targetDurationSeconds" min="5" max="600" step="5" type="number" /></label>
          <p v-if="projectError" class="create-project-error wide">{{ projectError }}</p>
          <footer class="wide"><button type="button" @click="showCreate = false">取消</button><button class="primary" :disabled="!canCreate" type="submit">{{ creating ? '正在创建…' : '创建项目' }}</button></footer>
        </form>
      </section>
    </div>

    <StylePickerDialog v-if="showCreate && choosingStyle" :versions="styleVersions" :selected-id="createStyleId"
      :profile="user" @select="createForm.styleVersionId = $event; choosingStyle = false" @close="choosingStyle = false" />
    <AuthOverlay v-if="showAuth" open :initial-mode="authMode" :expired="authExpired" @close="closeAuth" @authenticated="handleAuthenticated" />
  </main>
</template>
