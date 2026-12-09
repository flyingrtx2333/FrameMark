<script setup>
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { authApi, clearStorySession, hasStorySession, storyApi, storySession } from '@/api/story.js'
import AuthOverlay from '@/components/AuthOverlay.vue'
import ProjectIdeaComposer from '@/components/ProjectIdeaComposer.vue'
import StylePickerDialog from '@/components/StylePickerDialog.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import StorySelect from '@/components/StorySelect.vue'
import { videoModelOption } from '@/utils/labels.js'
import AutodlVideoInputs from '@/components/AutodlVideoInputs.vue'
import QuickConversationVideo from '@/components/QuickConversationVideo.vue'
import QuickVideoProgress from '@/components/QuickVideoProgress.vue'
import ComicCreationPanel from '@/components/ComicCreationPanel.vue'
import { creativeAgentOpen, openCreativeAgent, submitCreativeAgentTask, quickPromptDraft } from '@/composables/creativeAgent.js'
import { aiSettingsRevision } from '@/composables/aiSettings.js'
import { detectTargetDuration } from '@/utils/creation.js'
import { localVideoThumbnailUrl } from '@/utils/videoThumbnail.js'
import { lockedStyleVersions } from '@/utils/styleVersions.js'
import {
  orderQuickConversationVideos,
  quickConversationRequestAssets,
  upsertQuickConversationVideo,
} from '@/utils/quickConversation.js'

const route = useRoute()
const router = useRouter()
const isAuthenticated = ref(hasStorySession())
const isProjectLibrary = computed(() => route.name === 'projects')
const loading = ref(true)
const projectLoading = ref(false)
const creating = ref(false)
const creatingFromIdea = ref(false)
const creatingComic = ref(false)
const creativeInput = ref(null)
const creativeIdea = ref('')
const creationEntry = ref(route.query.mode === 'quick' ? 'quick' : 'idea')
const homeMode = computed(() => creationEntry.value === 'quick' ? 'quick' : 'professional')
const importedScript = ref('')
const scriptFilename = ref('')
const scriptAttachment = computed(() => importedScript.value.trim().length >= 2 ? { name: scriptFilename.value || '已导入剧本', chars: importedScript.value.trim().length } : null)
const entryPlaceholder = '写下你的故事创意或分镜想法，也可点击左下角 ＋ 添加图片、视频或剧本…'
const quickInput = ref(null)
const quickPrompt = ref('')
const quickOptions = ref({ models: [] })
const quickOptionsLoading = ref(false)
const quickGenerating = ref(false)
const quickError = ref('')
const quickModelName = ref('')
const quickResolution = ref('768p')
const quickDuration = ref(5)
const quickAspectRatio = ref('9:16')
const quickAdvancedOpen = ref(false)
const quickAutoOptimizePrompt = ref(false)
const quickPolishing = ref(false)
const quickPromptOptimizationAudit = ref({ id: '', prompt: '' })
const quickAudioUrls = ref([])
const quickSeed = ref(null)
const quickAutodlEditor = ref('')
const quickVideo = ref(null)
const quickConversationVideos = ref([])
const quickConversation = ref(null)
const quickConversationLoaded = ref(!isAuthenticated.value)
const quickConversationLoadingOlder = ref(false)
const quickConversationHasMore = ref(false)
const quickConversationCursor = ref(null)
const quickImageInput = ref(null)
const quickVideoInput = ref(null)
const quickAttachments = ref([])
const quickResourceMenuOpen = ref(false)
const quickDragging = ref(false)
const quickUploading = ref(false)
const savingProject = ref(false)
const updatingProjectStatus = ref(false)
const deletingProject = ref(false)
const showCreate = ref(false)
const showEditProject = ref(false)
const showDeleteProject = ref(false)
const showAuth = ref(false)
const authMode = ref('login')
const authRedirect = ref('')
const authExpired = ref(false)
const homeEntryReady = ref(false)
const error = ref('')
const projectError = ref('')
const keyword = ref('')
const appliedProjectSearch = ref('')
const projectSort=ref('latest')
const projectStatus=ref('all')
const projectStatusLabels = { all: '全部项目', working: '制作中', completed: '已完成' }
const projectStatusKey = project => project.status === 'COMPLETED' ? 'completed' : 'working'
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
const user = ref(storySession())
const projects = ref([])
const activeProject = ref(null)
const characters = ref([])
const scenes = ref([])
const creativeSourceProject = ref(null)
const creativeCharacters = ref([])
const creativeScenes = ref([])
const resourcePickerType = ref('')
const resourcePickerSearch = ref('')
const resourcePickerLoading = ref(false)
const resourceCharacterCandidate = ref(null)
const resourceCharacterMode = ref('reuse')
const resourceCharacterOutfit = ref('')
const failedProjectMedia = ref(new Set())
const loadedCreativeLibraries = new Set()
const creativeLibraryRequests = new Map()
const scriptModels = [
  { model_name: 'doubao-seed-character-260628', display_name: '豆包 Seed Character' },
]
const creativeModelName = ref(scriptModels[0].model_name)
const styleLibrary = ref([])
const styleVersions = computed(() => lockedStyleVersions(styleLibrary.value))
const defaultStyleId = computed(() => (
  styleVersions.value.find((version) => version.preset_key === 'cinematic-realism')
  || styleVersions.value.find((version) => version.isPreset)
)?.id || '')
const creativeStyleOverride = ref(null)
const creativeStyleId = computed(() => creativeStyleOverride.value
  ?? (creativeSourceProject.value?.detail?.active_style_version_id || defaultStyleId.value))
const stylePickerTarget = ref('')
const creativeAspectRatio = ref('16:9')
const creativeDuration = ref(60)
const homeCustomDuration = ref(false)
const homeIsCustomDuration = computed(() => homeCustomDuration.value || ![30, 60, 90].includes(Number(creativeDuration.value)))
function onHomeDurationSelect(value) {
  if (value === '__custom__') {
    homeCustomDuration.value = true
    return
  }
  homeCustomDuration.value = false
  creativeDuration.value = Number(value)
}
function onHomeCustomDurationInput(event) {
  const value = Number(event.target.value)
  if (Number.isFinite(value)) creativeDuration.value = Math.max(4, Math.min(600, Math.round(value)))
}
const creativeSegmentDuration = ref(8)
const creativeAttachments = ref([])
const professionalInspirationPrompts = [
  '未来城市中的赛博朋克冒险',
  '盗墓探险队的地下世界',
  '机甲驾驶员对抗外星入侵',
  '古代权谋斗争与家族纷争',
].map((prompt) => ({ label: prompt, prompt }))
const quickInspirationPrompts = [
  { label: '雨夜回眸', prompt: '无字幕，雨夜街头，一名红衣女子撑伞停下脚步，缓缓回头望向镜头，霓虹灯倒映在积水中，镜头从水面倒影向上抬升并轻微推进，电影感，真实光影' },
  { label: '电梯惊魂', prompt: '无字幕，深夜老旧电梯内，灯光忽明忽暗，年轻男子紧张地望向不断变化的楼层数字，电梯门突然打开，镜头快速推近他的惊恐表情，悬疑氛围' },
  { label: '屋顶追逐', prompt: '无字幕，古装女侠在雨后的青瓦屋顶高速奔跑，跃过屋脊并回身拔剑，镜头低机位跟随移动，随后环绕到人物正面，衣袂随风摆动，动作电影质感' },
  { label: '地铁重逢', prompt: '无字幕，空旷的末班地铁车厢里，一对多年未见的恋人隔着车门意外对视，列车启动时两人同时追向彼此，镜头从中景缓慢推进到近景，克制而温暖' },
  { label: '机甲出击', prompt: '无字幕，巨型机甲从城市废墟中起身，胸口能源核心逐层点亮，随后冲向云层中的外星战舰，镜头先环绕展示机甲全貌，再快速跟随升空，宏大科幻场面' },
  { label: '沙漠车队', prompt: '无字幕，夕阳下的沙漠公路上，越野车队卷起金色沙尘高速驶过，领航车突然漂移转向峡谷入口，航拍镜头俯冲跟随，宽银幕电影感' },
]
const inspirationPrompts = computed(() => homeMode.value === 'quick' ? quickInspirationPrompts : professionalInspirationPrompts)
const createForm = ref({
  title: '',
  summary: '',
  entryMode: 'IMPORT',
  aspectRatio: '9:16',
  targetDurationSeconds: 60,
  styleVersionId: null,
  idea: '',
})
const quickModels = computed(() => quickOptions.value.models || [])
const selectedQuickModel = computed(() => quickModels.value.find((item) => item.model_name === quickModelName.value) || null)
const quickLocalH3 = computed(() => selectedQuickModel.value?.provider_key === 'local-h3')
const quickVgenv = computed(() => selectedQuickModel.value?.provider_key === 'vgenv')
const quickVideoReferenceLimit = computed(() => ['local-h3', 'vgenv'].includes(selectedQuickModel.value?.provider_key) ? 1 : 3)
const quickModelSelectOptions = computed(() => quickModels.value.map(videoModelOption))
const quickResolutionOptions = computed(() => (selectedQuickModel.value?.resolutions || []).map((resolution) => ({
  value: resolution,
  label: String(resolution).toUpperCase(),
})))
const quickDurationOptions = computed(() => {
  const durations = selectedQuickModel.value?.duration_seconds || quickOptions.value.duration_seconds || [5]
  return [...new Set((Array.isArray(durations) ? durations : [durations]).map(Number))]
    .filter((duration) => Number.isInteger(duration) && duration >= (selectedQuickModel.value?.provider_key === 'autodl' ? 1 : quickLocalH3.value ? 3 : 4) && duration <= 15)
    .sort((left, right) => left - right)
    .map((duration) => ({ value: duration, label: `${duration}秒` }))
})
const quickVideoActive = computed(() => ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(String(quickVideo.value?.status || '')))
const quickConversationEmpty = computed(() => !quickConversationVideos.value.length)
const showQuickHeroTitle = computed(() => quickConversationEmpty.value && (!isAuthenticated.value || quickConversationLoaded.value))
const showQuickWelcome = computed(() => quickConversationEmpty.value && (!isAuthenticated.value || quickConversationLoaded.value))
const quickAttachmentCounts = computed(() => quickAttachments.value.reduce((counts, attachment) => {
  counts[attachment.mediaType] += 1
  return counts
}, { image: 0, video: 0 }))
const canGenerateQuickVideo = computed(() => (
  quickPrompt.value.trim().length >= 2
  && (!isAuthenticated.value || (quickModelName.value && quickResolution.value && quickDuration.value))
  && !quickGenerating.value
  && !quickUploading.value
  && !quickVideoActive.value
))
const projectMenu = ref('')
const renameProjectOnly = ref(false)
const editProjectForm = ref({ title: '', summary: '', genre: '' })
const canStartCreation = computed(() => (creativeIdea.value.trim().length >= 2 || importedScript.value.trim().length >= 2) && !creatingFromIdea.value)
const detectedCreativeDuration = computed(() => detectTargetDuration(creativeIdea.value))
const creativeTargetDuration = computed(() => Number(creativeDuration.value) || detectedCreativeDuration.value || 60)
const creativeResources = computed(() => [
  ...(creativeSourceProject.value ? [{
    key: `project:${creativeSourceProject.value.id}`,
    typeLabel: '项目',
    label: creativeSourceProject.value.title,
    meta: '沿用人物、场景与风格',
    image: projectCoverImage(creativeSourceProject.value),
  }] : []),
  ...creativeCharacters.value.map((item) => ({
    key: `character:${item.character.id}`,
    typeLabel: '角色',
    label: item.character.name,
    meta: item.mode === 'variant' ? `换装：${item.outfit}` : `沿用第 ${item.version.version_no} 版`,
    image: item.version.face_url || '',
  })),
  ...creativeScenes.value.map((item) => ({
    key: `scene:${item.scene.id}`,
    typeLabel: '场景',
    label: item.scene.name,
    meta: `沿用第 ${item.version.version_no} 版`,
    image: item.version.reference_url || '',
  })),
])
const resourcePickerItems = computed(() => {
  const query = resourcePickerSearch.value.trim().toLowerCase()
  let items = []
  if (resourcePickerType.value === 'project') items = projects.value
  if (resourcePickerType.value === 'character') items = characters.value.filter((character) => usableCharacterVersion(character))
  if (resourcePickerType.value === 'scene') items = scenes.value.filter((scene) => usableSceneVersion(scene))
  if (!query) return items
  return items.filter((item) => `${item.title || item.name || ''} ${item.summary || item.description || ''}`.toLowerCase().includes(query))
})
const createStyleId = computed(() => createForm.value.styleVersionId ?? defaultStyleId.value)
function styleVersion(id) {
  return styleVersions.value.find((version) => version.id === id) || null
}
function styleName(id) {
  if (!id && styleVersions.value.length) return '不使用风格'
  return styleVersion(id)?.styleName || '选择风格'
}
function styleImage(id) {
  return id ? styleVersion(id)?.reference_url || '' : ''
}

function selectHomeStyle(id) {
  if (stylePickerTarget.value === 'project') createForm.value.styleVersionId = id
  else creativeStyleOverride.value = id
  stylePickerTarget.value = ''
}
const canCreate = computed(() => createForm.value.title.trim() && !creating.value)
const canSaveProject = computed(() => editProjectForm.value.title.trim() && editProjectForm.value.genre.trim() && !savingProject.value)
const totalSegments = computed(() => projects.value.reduce((sum, item) => sum + Number(item.segment_count || 0), 0))
const generatedVideos = computed(() => projects.value.reduce((sum, item) => sum + Number(item.generated_video_count || 0), 0))

let quickModeLoaded = false
let quickPollTimer = null

watch(aiSettingsRevision, () => {
  quickModeLoaded = false
  if (homeMode.value === 'quick') void loadQuickMode()
})

watch(detectedCreativeDuration, (duration) => {
  if (duration) creativeDuration.value = duration
})

watch(quickModelName, () => syncQuickModelSettings())

watch(
  () => [route.query.auth, route.query.redirect, route.query.expired],
  () => handleAuthEntry(),
  { immediate: true },
)
function projectCoverImage(project) {
  const explicit = project?.cover_url
  if (explicit && !failedProjectMedia.value.has(explicit)) return explicit
  if (projectCoverVideo(project)) return ''
  const auto = project?.auto_cover
  const urls = [localVideoThumbnailUrl(auto?.video), auto?.video?.first_frame_url, auto?.frame_url]
  return urls.find(url => url && !failedProjectMedia.value.has(url)) || ''
}

function projectCoverVideo(project) {
  const url = String(project?.cover_video_url || '')
  return url && !failedProjectMedia.value.has(url) ? url : ''
}

function markProjectMediaFailed(url) {
  if (!url) return
  failedProjectMedia.value = new Set([...failedProjectMedia.value, String(url)])
}

onMounted(async () => {
  const initialData = Promise.all([load(), loadStyleLibrary()])
  if (homeMode.value === 'quick') void loadQuickMode()
  await initialData
  homeEntryReady.value = true
  await handleHomeEntry()
})

watch(
  () => isAuthenticated.value && (isProjectLibrary.value ? projects.value : recentProjects.value)
    .some(project => project.auto_cover?.pending),
  (pending, _, onCleanup) => {
    if (!pending) return
    let stopped = false
    let timer
    async function refresh() {
      try {
        if (loading.value || projectLoading.value) return
        const search = appliedProjectSearch.value
        const updated = await storyApi.projects(search)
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
)

async function loadStyleLibrary() {
  try {
    styleLibrary.value = await storyApi.styleLibrary()
  } catch {
    styleLibrary.value = []
  }
}

watch(
  () => route.query.create,
  async (create) => {
    if (!homeEntryReady.value || create !== '1') return
    await handleHomeEntry()
  },
)

onBeforeUnmount(() => {
  clearCreativeAttachments()
  clearQuickAttachments()
  stopQuickPolling()
})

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
    characters.value = []
    scenes.value = []
    return
  }
  loading.value = true
  error.value = ''
  try {
    const [profile, projectList] = await Promise.all([
      authApi.me(),
      storyApi.projects().catch(() => []),
    ])
    user.value = profile
    projects.value = projectList
    appliedProjectSearch.value = ''
    loading.value = false
  } catch (requestError) {
    if (requestError.status === 401) isAuthenticated.value = false
    error.value = requestError.message
  } finally {
    loading.value = false
  }
}

function setHomeMode(mode) {
  selectCreationEntry(mode === 'quick' ? 'quick' : 'idea')
}
function selectCreationEntry(entry) {
  if (entry !== 'idea' && !isAuthenticated.value) {
    openAuth('login', `/?mode=${entry}`)
    return
  }
  creationEntry.value = entry
  if (entry !== 'idea') openCreativeAgent()
  if (entry === 'quick') void loadQuickMode()
}
watch([() => route.query.mode, isAuthenticated], ([mode, signedIn]) => {
  if (route.name === 'home' && ['quick', 'comic'].includes(mode) && signedIn) {
    selectCreationEntry(mode)
  }
}, { immediate: true })
watch(homeMode, () => {
  error.value = ''
  quickError.value = ''
  if (homeMode.value === 'quick') void loadQuickMode()
})
function clearAttachedScript() {
  importedScript.value = ''
  scriptFilename.value = ''
}
async function handleHomeFiles(files) {
  const list = Array.from(files || [])
  if (!list.length) return
  const scriptFile = list.find(file => /\.(txt|md)$/i.test(file.name))
  const mediaFiles = list.filter(file => !/\.(txt|md)$/i.test(file.name))
  if (scriptFile) await readScriptFiles([scriptFile])
  if (mediaFiles.length) await addCreativeFiles(mediaFiles)
}
async function readScriptFiles(files) {
  const file = Array.from(files || [])[0]
  if (!file) return
  error.value = ''
  if (!/\.(txt|md)$/i.test(file.name)) { error.value = '请选择 TXT 或 MD 剧本；其他文档可复制正文后粘贴。'; return }
  if (file.size > 1024 * 1024) { error.value = '剧本文件不能超过 1 MB'; return }
  try {
    const text = await file.text()
    if (text.length > 100000) { error.value = '剧本不能超过 100000 字'; return }
    importedScript.value = text
    scriptFilename.value = file.name
  } catch { error.value = '无法读取剧本文件，请重新选择。' }
}
async function startHomeCreation() {
  const script = importedScript.value.trim()
  const idea = creativeIdea.value.trim()
  if (creatingFromIdea.value || (script.length < 2 && !canStartCreation.value)) return
  if (!isAuthenticated.value) { openAuth('login', '/'); return }
  const imported = script.length >= 2
  const resources = new Map(sourceProjectCharacterVersions().map(item => [item.characterId || item.name, item]))
  for (const item of creativeCharacters.value) {
    const description = item.character.description || item.version.identity_prompt || ''
    resources.set(item.character.id, {
      characterVersionId: item.version.id,
      name: item.character.name,
      description: item.mode === 'variant' ? `${description}。本集造型：${item.outfit}` : description,
    })
  }
  const characterContexts = [...resources.values()].slice(0, 20)
  const attachments = [...creativeAttachments.value]
  const options = {
    title: imported ? scriptFilename.value.split('.').slice(0, -1).join('.').trim().slice(0, 120) || '新建短剧' : '新建短剧',
    summary: imported ? idea : '',
    brief: imported ? '' : buildCreativeBrief(idea, characterContexts, [...sourceProjectScenes(), ...creativeScenes.value]),
    aspectRatio: creativeAspectRatio.value,
    targetDurationSeconds: creativeTargetDuration.value,
    segmentDurationSeconds: creativeSegmentDuration.value,
    styleVersionId: creativeStyleId.value || null,
    characterVersionIds: characterContexts.map(item => item.characterVersionId).filter(Boolean),
    characterOutfits: imported ? [] : creativeCharacters.value.filter(item => item.mode === 'variant').map(item => ({
      name: item.character.name, versionId: item.version.id, outfit: item.outfit,
    })).slice(0, 20),
  }
  creatingFromIdea.value = true
  error.value = ''
  try {
    await submitCreativeAgentTask(imported ? 'import_script' : 'create_story', imported ? script : idea, async () => {
      const referenceAssetIds = []
      const videoReferenceAssetIds = []
      for (const attachment of attachments) {
        attachment.assetId ||= (await storyApi.uploadMedia(attachment.file,
          attachment.mediaType === 'video' ? 'segment_video_reference_source' : 'project_reference')).id
        const ids = attachment.mediaType === 'video' ? videoReferenceAssetIds : referenceAssetIds
        ids.push(attachment.assetId)
      }
      return { ...options, referenceAssetIds, videoReferenceAssetIds }
    })
    clearAttachedScript()
    clearCreativeAttachments()
    clearCreativeResources()
    creativeIdea.value = ''
  } catch (reason) {
    error.value = reason.message
  } finally {
    creatingFromIdea.value = false
  }
}

function syncQuickModelSettings() {
  const model = selectedQuickModel.value
  if (!model) return
  if (model.aspect_ratios?.length && !model.aspect_ratios.includes(quickAspectRatio.value)) quickAspectRatio.value = model.aspect_ratios[0]
  const resolutions = model.resolutions || []
  if (!resolutions.includes(quickResolution.value)) {
    quickResolution.value = model.default_resolution || quickOptions.value.default_resolution || resolutions[0] || ''
  }
  const durations = quickDurationOptions.value.map((item) => item.value)
  if (!durations.includes(Number(quickDuration.value))) {
    const preferred = Number(model.default_duration_seconds || quickOptions.value.duration_seconds || 5)
    quickDuration.value = durations.includes(preferred) ? preferred : (durations[0] || 5)
  }
}

function applyQuickOptions(payload) {
  const previousDefault = quickOptions.value.default_model
  quickOptions.value = payload || { models: [] }
  const models = quickOptions.value.models || []
  const preferred = models.find(model => model.model_name === quickOptions.value.default_model)
  if (preferred?.provider_key === 'vgenv' && quickModelName.value === previousDefault) {
    quickModelName.value = preferred.model_name
  } else if (!models.some((model) => model.model_name === quickModelName.value)) {
    const autodlModel = models.find((model) => model.provider_key === 'autodl')
    quickModelName.value = (preferred?.provider_key === 'vgenv' ? preferred.model_name : autodlModel?.model_name)
      || preferred?.model_name || models[0]?.model_name || ''
  }
  syncQuickModelSettings()
}

function toggleQuickAdvanced() {
  quickAdvancedOpen.value = !quickAdvancedOpen.value
  if (quickAdvancedOpen.value) quickResourceMenuOpen.value = false
}

async function prepareQuickReferences(attachments) {
  const referenceAssetIds = []
  const referenceQuickVideoIds = []
  for (const attachment of attachments) {
    if (attachment.sourceQuickVideoId) {
      referenceQuickVideoIds.push(attachment.sourceQuickVideoId)
      continue
    }
    attachment.assetId ||= (await storyApi.uploadMedia(attachment.file,
      attachment.mediaType === 'video' ? 'segment_video_reference_source' : 'quick_video_reference')).id
    referenceAssetIds.push(attachment.assetId)
  }
  return { referenceAssetIds, referenceQuickVideoIds }
}

function quickPromptOptions() {
  return {
    modelName: quickModelName.value,
    aspectRatio: quickAspectRatio.value,
    durationSeconds: Number(quickDuration.value),
    referenceImageCount: quickAttachmentCounts.value.image,
    referenceVideoCount: quickAttachmentCounts.value.video,
  }
}

async function polishQuickPrompt() {
  if (!isAuthenticated.value) { openAuth('login', '/'); return }
  const text = quickPrompt.value.trim()
  if (text.length < 2 || quickPolishing.value || quickGenerating.value) return
  quickPolishing.value = true
  quickError.value = ''
  const options = quickPromptOptions()
  const attachments = [...quickAttachments.value]
  try {
    await submitCreativeAgentTask('polish_prompt', text, async () => ({ ...options, ...await prepareQuickReferences(attachments) }))
  } catch (reason) {
    quickError.value = reason.message
  } finally {
    quickPolishing.value = false
  }
}

watch([quickPromptDraft, () => route.name], ([draft, page]) => {
  if (!draft || page !== 'home') return
  selectCreationEntry('quick')
  quickPrompt.value = draft.prompt
  quickPromptOptimizationAudit.value = { id: draft.auditId || '', prompt: draft.prompt }
  quickPromptDraft.value = null
  void nextTick(() => quickInput.value?.focus())
}, { immediate: true })

function toggleQuickResourceMenu() {
  quickResourceMenuOpen.value = !quickResourceMenuOpen.value
  if (quickResourceMenuOpen.value) quickAdvancedOpen.value = false
}

function quickVideoStatusLabel(video = quickVideo.value) {
  const status = String(video?.status || '')
  if (status === 'SUCCEEDED') return '视频已生成'
  if (status === 'FAILED') return '生成失败'
  if (status === 'QUEUED') return '正在排队'
  if (status === 'RUNNING') return '正在生成视频'
  return '正在准备视频任务'
}

function quickVideoPrompt(video) {
  return String(video?.original_prompt_snapshot || video?.originalPrompt || video?.prompt_snapshot || video?.prompt || '').trim()
}

function quickVideoMeta(video) {
  return [
    video?.model_name,
    video?.duration_seconds ? `${Number(video.duration_seconds)} 秒` : '',
    video?.resolution ? String(video.resolution).toUpperCase() : '',
    video?.aspect_ratio,
  ].filter(Boolean)
}

function scrollQuickConversation() {
  nextTick(() => {
    if (quickConversation.value) quickConversation.value.scrollTop = quickConversation.value.scrollHeight
  })
}

function mergeQuickConversationVideo(video) {
  const container = quickConversation.value
  const previousHeight = container?.scrollHeight || 0
  const wasNearBottom = !container || previousHeight - container.clientHeight - container.scrollTop <= 48
  quickConversationVideos.value = upsertQuickConversationVideo(quickConversationVideos.value, video)
  if (wasNearBottom) {
    nextTick(() => {
      const current = quickConversation.value
      if (current && Math.abs(current.scrollHeight - previousHeight) > 1) current.scrollTop = current.scrollHeight
    })
  }
}

function stopQuickPolling() {
  if (quickPollTimer) window.clearTimeout(quickPollTimer)
  quickPollTimer = null
}

function scheduleQuickPolling() {
  stopQuickPolling()
  if (!quickVideoActive.value || !quickVideo.value?.id) return
  quickPollTimer = window.setTimeout(refreshQuickVideo, 4000)
}

async function refreshQuickVideo() {
  if (!quickVideo.value?.id) return
  try {
    const previousStatus = String(quickVideo.value.status || '')
    quickVideo.value = await storyApi.quickVideo(quickVideo.value.id)
    mergeQuickConversationVideo(quickVideo.value)
    if (String(quickVideo.value.status || '') !== previousStatus) {
      window.dispatchEvent(new CustomEvent('story:quick-videos-updated'))
    }
    if (quickVideo.value.status === 'FAILED') quickError.value = quickVideo.value.error_message || '视频生成失败'
  } catch (requestError) {
    quickError.value = requestError.message
  }
  scheduleQuickPolling()
}

async function loadLatestQuickVideo(force = false) {
  if (!isAuthenticated.value) return
  try {
    const canHydrate = !quickVideo.value
    const page = await storyApi.quickVideoConversation({ limit: 1 })
    const videos = Array.isArray(page?.items) ? page.items : []
    quickConversationVideos.value = orderQuickConversationVideos(videos)
    quickConversationHasMore.value = Boolean(page?.has_more)
    quickConversationCursor.value = page?.next_cursor || null
    scrollQuickConversation()
    if (!canHydrate || quickVideo.value) return
    const latest = videos?.[0] || null
    if (!latest) return
    quickVideo.value = latest
    scheduleQuickPolling()
  } finally {
    quickConversationLoaded.value = true
  }
}

async function loadOlderQuickVideos() {
  if (!isAuthenticated.value || quickConversationLoadingOlder.value || !quickConversationHasMore.value || !quickConversationCursor.value) return
  const container = quickConversation.value
  const previousHeight = container?.scrollHeight || 0
  const previousTop = container?.scrollTop || 0
  quickConversationLoadingOlder.value = true
  try {
    const page = await storyApi.quickVideoConversation({ limit: 3, cursor: quickConversationCursor.value })
    const olderVideos = Array.isArray(page?.items) ? page.items : []
    quickConversationVideos.value = orderQuickConversationVideos([...olderVideos, ...quickConversationVideos.value])
    quickConversationHasMore.value = Boolean(page?.has_more)
    quickConversationCursor.value = page?.next_cursor || null
    await nextTick()
    if (container) container.scrollTop = Math.max(0, container.scrollHeight - previousHeight + previousTop)
  } catch (requestError) {
    quickError.value = requestError.message
  } finally {
    quickConversationLoadingOlder.value = false
  }
}

function onQuickConversationScroll() {
  if ((quickConversation.value?.scrollTop || 0) <= 48) void loadOlderQuickVideos()
}

async function loadQuickMode(force = false) {
  if (!isAuthenticated.value || quickOptionsLoading.value || (quickModeLoaded && !force)) return
  const revision = aiSettingsRevision.value
  quickOptionsLoading.value = true
  quickError.value = ''
  try {
    const optionsPayload = await storyApi.videoOptions()
    if (revision === aiSettingsRevision.value) {
      applyQuickOptions(optionsPayload)
      quickModeLoaded = true
    }
  } catch (requestError) {
    quickError.value = requestError.message
  } finally {
    quickOptionsLoading.value = false
  }
  if (revision !== aiSettingsRevision.value && homeMode.value === 'quick') return loadQuickMode(force)
  void loadLatestQuickVideo(force)
}

async function generateQuickVideo() {
  if (!isAuthenticated.value) { openAuth('login', '/'); return }
  if (!canGenerateQuickVideo.value) return
  quickGenerating.value = true
  quickError.value = ''
  const text = quickPrompt.value.trim()
  const submittedAutoOptimizePrompt = quickAutoOptimizePrompt.value && !quickLocalH3.value && !quickVgenv.value
  const submittedOptimizationAuditId = quickPromptOptimizationAudit.value.prompt === text
    ? quickPromptOptimizationAudit.value.id : ''
  const attachments = [...quickAttachments.value]
  try {
    const autodlWorkflowId = quickAudioUrls.value.length
      ? 'minimax_h3_image_audio_to_video_v2_15s'
      : (quickAttachmentCounts.value.image
          ? (Number(quickDuration.value) > 10 ? 'minimax_h3_lightx2v_v5_15s' : 'minimax_h3_lightx2v_v5')
          : 'minimax_h3_lightx2v_no_pic')
    const payload = {
      ...quickPromptOptions(),
      autoOptimizePrompt: submittedAutoOptimizePrompt,
      ...(submittedOptimizationAuditId ? { promptOptimizationAuditId: submittedOptimizationAuditId } : {}),
      resolution: quickResolution.value,
      generateAudio: selectedQuickModel.value?.supports_audio !== false,
      ...(selectedQuickModel.value?.provider_key === 'autodl' ? {
        workflowId: autodlWorkflowId,
        referenceAudioUrls: quickAudioUrls.value,
        seed: autodlWorkflowId === 'minimax_h3_lightx2v_no_pic' ? null : quickSeed.value,
      } : {}),
    }

    await submitCreativeAgentTask('quick_video', text, async () => ({ ...payload, ...await prepareQuickReferences(attachments) }))
    quickPrompt.value = ''
    quickPromptOptimizationAudit.value = { id: '', prompt: '' }
    quickAdvancedOpen.value = false
    quickAudioUrls.value = []
    quickSeed.value = null
    clearQuickAttachments()
    selectCreationEntry('idea')
  } catch (reason) {
    quickError.value = reason.message
  } finally {
    quickGenerating.value = false
  }
}

function openQuickAutodlInput(kind) {
  if (quickVideoActive.value || quickGenerating.value || selectedQuickModel.value?.provider_key !== 'autodl') return
  quickAutodlEditor.value = kind
  quickResourceMenuOpen.value = false
}

function openQuickFilePicker(mediaType) {
  quickResourceMenuOpen.value = false
  if (quickVideoActive.value || quickGenerating.value) return
  if (mediaType === 'video' && selectedQuickModel.value?.supports_video_reference === false) {
    quickError.value = '当前 AutoDL 工作流不支持参考视频，请添加图片或参考音频'
    return
  }
  if (mediaType === 'video') quickVideoInput.value?.click()
  else quickImageInput.value?.click()
}

function addQuickFiles(files) {
  if (quickVideoActive.value || quickGenerating.value) return
  const existing = new Set(quickAttachments.value
    .filter((item) => item.file)
    .map((item) => `${item.file.name}:${item.file.size}:${item.file.lastModified}`))
  let rejected = ''
  for (const file of Array.from(files || [])) {
    const isImage = ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
    const isVideo = file.type === 'video/mp4'
    if (isVideo && selectedQuickModel.value?.supports_video_reference === false) {
      rejected = '当前 AutoDL 工作流不支持参考视频'
      continue
    }
    if (!isImage && !isVideo) {
      rejected = '仅支持 JPEG、PNG、WebP 图片或 MP4 视频'
      continue
    }
    if (quickAttachments.value.length >= 12) {
      rejected = '参考素材合计最多 12 个'
      break
    }
    if (isImage && quickAttachmentCounts.value.image >= 9) {
      rejected = '参考图片最多 9 张'
      continue
    }
    if (isVideo && quickAttachmentCounts.value.video >= quickVideoReferenceLimit.value) {
      rejected = `参考视频最多 ${quickVideoReferenceLimit.value} 段`
      continue
    }
    const maxSize = isVideo ? 250 * 1024 * 1024 : 10 * 1024 * 1024
    if (!file.size || file.size > maxSize) {
      rejected = isVideo ? '单个参考视频不能超过 250MB' : '单张参考图片不能超过 10MB'
      continue
    }
    const fingerprint = `${file.name}:${file.size}:${file.lastModified}`
    if (existing.has(fingerprint)) continue
    existing.add(fingerprint)
    quickAttachments.value.push({
      id: `${file.lastModified}-${file.size}-${quickAttachments.value.length}`,
      file,
      name: file.name,
      sizeLabel: readableFileSize(file.size),
      previewUrl: URL.createObjectURL(file),
      mediaType: isVideo ? 'video' : 'image',
      assetId: '',
    })
  }
  if (rejected) quickError.value = rejected
}

function onQuickFileChange(event) {
  addQuickFiles(event.target.files)
  event.target.value = ''
}

function onQuickDrop(event) {
  quickDragging.value = false
  addQuickFiles(event.dataTransfer?.files)
}

function removeQuickAttachment(index) {
  const [removed] = quickAttachments.value.splice(index, 1)
  if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl)
}

function referenceQuickVideoTail(video) {
  if (quickVideoActive.value || quickGenerating.value) return
  const videoId = String(video?.id || '').trim()
  const tailUrl = String(video?.last_frame_url || '').trim()
  if (!videoId || !tailUrl) {
    quickError.value = '该视频暂无可用尾帧'
    return
  }
  if (quickAttachments.value.some((attachment) => attachment.sourceQuickVideoId === videoId)) {
    quickError.value = ''
    quickInput.value?.focus()
    return
  }
  if (quickAttachments.value.length >= 12 || quickAttachmentCounts.value.image >= 9) {
    quickError.value = quickAttachmentCounts.value.image >= 9 ? '参考图片最多 9 张' : '参考素材合计最多 12 个'
    return
  }
  quickAttachments.value.push({
    id: `quick-tail-${videoId}`,
    file: null,
    name: '视频尾帧',
    sizeLabel: '来自上一条视频',
    previewUrl: tailUrl,
    mediaType: 'image',
    assetId: '',
    sourceQuickVideoId: videoId,
  })
  quickError.value = ''
  nextTick(() => quickInput.value?.focus())
}

function clearQuickAttachments() {
  quickAttachments.value.forEach((attachment) => {
    if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl)
  })
  quickAttachments.value = []
}

function loadCreativeLibrary(type) {
  if (loadedCreativeLibraries.has(type)) return Promise.resolve()
  if (creativeLibraryRequests.has(type)) return creativeLibraryRequests.get(type)
  const request = ({
    character: () => storyApi.characters(),
    scene: () => storyApi.sceneLibrary(),
  })[type]
  if (!request) return Promise.resolve()
  const pending = request()
    .then((items) => {
      if (type === 'character') characters.value = items
      if (type === 'scene') scenes.value = items
      loadedCreativeLibraries.add(type)
    })
    .catch(() => {})
    .finally(() => creativeLibraryRequests.delete(type))
  creativeLibraryRequests.set(type, pending)
  return pending
}

function loadCreativeLibraries() {
  return Promise.all([
    loadCreativeLibrary('character'),
    loadCreativeLibrary('scene'),
  ])
}

function readableFileSize(size) {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function addCreativeFiles(files) {
  const allowedImages = new Set(['image/jpeg', 'image/png', 'image/webp'])
  const existing = new Set(creativeAttachments.value.map((item) => `${item.file.name}:${item.file.size}:${item.file.lastModified}`))
  let rejected = ''
  for (const file of files) {
    const isImage = allowedImages.has(file.type)
    const isVideo = file.type === 'video/mp4'
    if (creativeAttachments.value.length >= 12) {
      rejected = '参考素材合计最多 12 个'
      break
    }
    if (!isImage && !isVideo) {
      rejected = '仅支持 JPEG、PNG、WebP 图片或 MP4 视频'
      continue
    }
    const imageCount = creativeAttachments.value.filter((item) => item.mediaType === 'image').length
    const videoCount = creativeAttachments.value.filter((item) => item.mediaType === 'video').length
    if ((isImage && imageCount >= 9) || (isVideo && videoCount >= 3)) {
      rejected = isVideo ? '参考视频最多 3 段' : '参考图片最多 9 张'
      continue
    }
    const maxSize = isVideo ? 250 * 1024 * 1024 : 10 * 1024 * 1024
    if (!file.size || file.size > maxSize) {
      rejected = isVideo ? '单个参考视频不能超过 250MB' : '单张参考图不能超过 10MB'
      continue
    }
    const fingerprint = `${file.name}:${file.size}:${file.lastModified}`
    if (existing.has(fingerprint)) continue
    existing.add(fingerprint)
    creativeAttachments.value.push({
      id: `${file.lastModified}-${file.size}-${creativeAttachments.value.length}`,
      file,
      name: file.name,
      sizeLabel: readableFileSize(file.size),
      previewUrl: URL.createObjectURL(file),
      mediaType: isVideo ? 'video' : 'image',
    })
  }
  if (rejected) error.value = rejected
}

function removeCreativeFile(index) {
  const [removed] = creativeAttachments.value.splice(index, 1)
  if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl)
}

function clearCreativeAttachments() {
  creativeAttachments.value.forEach((item) => {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
  })
  creativeAttachments.value = []
}

function usableCharacterVersion(character) {
  return (character?.versions || []).find((version) => version.status === 'LOCKED' && version.face_url)
    || (character?.versions || []).find((version) => version.status === 'LOCKED')
    || null
}

function usableSceneVersion(scene) {
  return (scene?.versions || []).filter(version=>version.status==='LOCKED' && version.reference_url)
    .sort((a,b)=>b.version_no-a.version_no)[0] || null
}

function resourceImage(item) {
  if (resourcePickerType.value === 'project') return projectCoverImage(item)
  if (resourcePickerType.value === 'character') return usableCharacterVersion(item)?.face_url || ''
  return usableSceneVersion(item)?.reference_url || ''
}

function resourceTitle(item) {
  return item?.title || item?.name || '未命名素材'
}

function resourceMeta(item) {
  if (resourcePickerType.value === 'project') return `${item.target_duration_seconds || 0} 秒 · ${item.segment_count || 0} 个分镜`
  const version = resourcePickerType.value === 'character' ? usableCharacterVersion(item) : usableSceneVersion(item)
  return version ? `第 ${version.version_no} 版` : '暂无可用版本'
}

function isResourceSelected(item) {
  if (resourcePickerType.value === 'project') return creativeSourceProject.value?.id === item.id
  if (resourcePickerType.value === 'character') return creativeCharacters.value.some((entry) => entry.character.id === item.id)
  if (resourcePickerType.value === 'scene') return creativeScenes.value.some((entry) => entry.scene.id === item.id)
  return false
}

async function openResourcePicker(type) {
  if (!isAuthenticated.value) {
    openAuth('login', '/')
    return
  }
  resourcePickerType.value = type
  resourcePickerSearch.value = ''
  resourceCharacterCandidate.value = null
  resourceCharacterMode.value = 'reuse'
  resourceCharacterOutfit.value = ''
  if (!['character', 'scene'].includes(type)) return
  resourcePickerLoading.value = true
  try {
    await loadCreativeLibrary(type)
  } finally {
    resourcePickerLoading.value = false
  }
}

function closeResourcePicker() {
  if (resourcePickerLoading.value) return
  resourcePickerType.value = ''
  resourceCharacterCandidate.value = null
  resourceCharacterOutfit.value = ''
}

async function selectProjectResource(project) {
  if (resourcePickerLoading.value) return
  resourcePickerLoading.value = true
  error.value = ''
  try {
    const [detail, episode] = await Promise.all([
      storyApi.project(project.id),
      project.first_episode_id ? storyApi.episode(project.first_episode_id) : Promise.resolve(null),
    ])
    creativeSourceProject.value = { ...project, detail, episode }
    if (detail?.active_style_version_id) creativeStyleOverride.value = null
    closeResourcePicker()
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    resourcePickerLoading.value = false
    resourcePickerType.value = ''
  }
}

function selectSceneResource(scene) {
  const version = usableSceneVersion(scene)
  if (!version) return
  const existing = creativeScenes.value.findIndex((item) => item.scene.id === scene.id)
  if (existing >= 0) creativeScenes.value.splice(existing, 1)
  else creativeScenes.value.push({ scene, version })
}

function beginCharacterResource(character) {
  const version = usableCharacterVersion(character)
  if (!version) return
  const existing = creativeCharacters.value.find((item) => item.character.id === character.id)
  resourceCharacterCandidate.value = character
  resourceCharacterMode.value = existing?.mode || 'reuse'
  resourceCharacterOutfit.value = existing?.outfit || ''
}

function confirmCharacterResource() {
  const character = resourceCharacterCandidate.value
  const version = usableCharacterVersion(character)
  if (!character || !version) return
  const outfit = resourceCharacterOutfit.value.trim()
  if (resourceCharacterMode.value === 'variant' && !outfit) return
  const next = { character, version, mode: resourceCharacterMode.value, outfit }
  const existing = creativeCharacters.value.findIndex((item) => item.character.id === character.id)
  if (existing >= 0) creativeCharacters.value.splice(existing, 1, next)
  else creativeCharacters.value.push(next)
  resourceCharacterCandidate.value = null
  resourceCharacterMode.value = 'reuse'
  resourceCharacterOutfit.value = ''
}

function removeCreativeResource(key) {
  const [type, id] = String(key || '').split(':')
  if (type === 'project') {
    creativeSourceProject.value = null
  }
  if (type === 'character') creativeCharacters.value = creativeCharacters.value.filter((item) => item.character.id !== id)
  if (type === 'scene') creativeScenes.value = creativeScenes.value.filter((item) => item.scene.id !== id)
}

function clearCreativeResources() {
  creativeSourceProject.value = null
  creativeCharacters.value = []
  creativeScenes.value = []
}

function sourceProjectCharacterVersions() {
  const cast = creativeSourceProject.value?.detail?.cast || creativeSourceProject.value?.episode?.cast || []
  return cast
    .filter((item) => item.resolution_status === 'MATCHED' && item.character_version_id && item.version_status === 'LOCKED')
    .map((item) => ({
      characterId: item.character_id,
      characterVersionId: item.character_version_id,
      name: item.library_name || item.extracted_name,
      description: item.library_description || item.identity_prompt || '',
    }))
}

function sourceProjectScenes() {
  const seen = new Set()
  return (creativeSourceProject.value?.episode?.segments || []).flatMap((segment) => {
    const version = segment.scene
    if (!version?.id || !version.reference_url || seen.has(version.id)) return []
    seen.add(version.id)
    return [{
      scene: { id: version.scene_id, name: version.name, description: version.description || '' },
      version,
    }]
  })
}

function buildCreativeBrief(idea, characterContexts, sceneContexts) {
  const context = []
  const source = creativeSourceProject.value
  if (source) {
    context.push(`续作项目：${source.title}`)
    if (source.episode?.script) context.push(`前作剧情：${String(source.episode.script).slice(0, 7000)}`)
  }
  if (characterContexts.length) {
    context.push(`必须沿用角色：${characterContexts.map((item) => `${item.name}（${item.description || '保持既有人物身份与外貌'}）`).join('；')}`)
  }
  if (sceneContexts.length) {
    context.push(`可沿用场景：${sceneContexts.map((item) => `${item.scene.name}（${item.scene.description || item.version.prompt || ''}）`).join('；')}`)
  }
  if (!context.length) return idea
  return `${idea}\n\n连续创作约束：\n${context.join('\n')}\n沿用角色不得改名或改变身份；剧情需要新人物或新场景时才新增。`.slice(0, 20000)
}

async function loadProjects() {
  if (!isAuthenticated.value || loading.value || projectLoading.value) return
  projectLoading.value = true
  projectError.value = ''
  try {
    const search = isProjectLibrary.value ? keyword.value.trim() : ''
    projects.value = await storyApi.projects(search)
    appliedProjectSearch.value = search
    failedProjectMedia.value = new Set()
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
  showCreate.value = true
  if (!styleLibrary.value.length) void loadStyleLibrary()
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
    const index = projects.value.findIndex((project) => project.id === activeProject.value.id)
    if (index >= 0) projects.value.splice(index, 1, { ...projects.value[index], ...updated })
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
    const status = projectStatusKey(project) === 'completed' ? 'APPROVED' : 'COMPLETED'
    const updated = await storyApi.updateProject(project.id, { status })
    projects.value = projects.value.map(item => item.id === project.id ? { ...item, ...updated } : item)
    window.dispatchEvent(new CustomEvent('story:projects-updated'))
  } catch (requestError) {
    projectError.value = requestError.message || '项目状态更新失败'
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
  quickConversationLoaded.value = false
  user.value = payload.user || storySession()
  const redirect = authRedirect.value
  await closeAuth()
  await load()
  if (homeMode.value === 'quick') await loadQuickMode(true)
  if (redirect && redirect !== '/') await router.push(redirect)
}

async function useInspiration(prompt) {
  if (homeMode.value === 'quick') quickPrompt.value = prompt
  else creativeIdea.value = prompt
  await nextTick()
  if (homeMode.value === 'quick') quickInput.value?.focus()
  else creativeInput.value?.focus()
}

function logout() {
  stopQuickPolling()
  clearStorySession()
  isAuthenticated.value = false
  user.value = {}
  projects.value = []
  characters.value = []
  scenes.value = []
  loadedCreativeLibraries.clear()
  creativeLibraryRequests.clear()
  quickVideo.value = null
  quickConversationVideos.value = []
  quickConversationLoaded.value = true
  quickConversationLoadingOlder.value = false
  quickConversationHasMore.value = false
  quickConversationCursor.value = null
  clearQuickAttachments()
  quickOptions.value = { models: [] }
  quickModeLoaded = false
  clearCreativeResources()
  router.replace({ name: 'home' })
}
</script>

<template>
  <main class="story-home-page" :class="{ 'is-guest': !isAuthenticated, 'is-project-library': isProjectLibrary, 'is-inline-quick': homeMode === 'quick' && !isProjectLibrary, 'is-creation-home': route.name === 'home' }">
    <StoryAppChrome
      :authenticated="isAuthenticated"
      :tenant-name="user.tenant_name"
      :minimal="false"
      @login="openAuth('login')"
      @register="openAuth('register')"
      @logout="logout"
    />

    <section class="story-home-main">
      <section v-if="!isProjectLibrary" class="story-home-hero">
          <header class="creation-ai-heading">
            <h1>今天想创作什么短剧？</h1>
          </header>
          <div class="creation-slate" :class="{ 'is-submode': creationEntry === 'comic' || homeMode === 'quick' }">
            <div v-if="creationEntry === 'comic' || homeMode === 'quick'" class="creation-submode-bar">
              <span>{{ creationEntry === 'comic' ? '漫画转漫剧' : '快速生成' }}</span>
              <button type="button" :disabled="creatingComic || quickGenerating" @click="selectCreationEntry('idea')">返回 AI 对话</button>
            </div>

          <Teleport v-if="creationEntry === 'comic'" defer to="#agent-home-intake" :disabled="!creativeAgentOpen">
            <section v-show="creativeAgentOpen" class="agent-home-intake-card" aria-label="漫画转漫剧">
              <header><strong>漫画转漫剧</strong><button type="button" :disabled="creatingComic" aria-label="收起漫画设置" @click="selectCreationEntry('idea')"><WorkbenchIcon name="close" /></button></header>
              <ComicCreationPanel @busy="creatingComic = $event" @submitted="selectCreationEntry('idea')" />
            </section>
          </Teleport>
          <div v-show="homeMode === 'professional' && creationEntry !== 'comic'" class="story-home-creator">
            <ProjectIdeaComposer
              ref="creativeInput"
              v-model="creativeIdea"
              :busy="creatingFromIdea"
              :target-duration="creativeTargetDuration"
              :segment-duration="creativeSegmentDuration"
              :duration-detected="Boolean(detectedCreativeDuration)"
              show-controls
              :show-video-controls="false"
              :model-name="creativeModelName"
              :models="scriptModels"
              :style-name="styleName(creativeStyleId)"
              :style-image="styleImage(creativeStyleId)"
              :style-picker-open="stylePickerTarget === 'composer'"
              allow-script-import
              allow-mode-actions
              :script-attachment="scriptAttachment"
              :aspect-ratio="creativeAspectRatio"
              :attachments="creativeAttachments"
              :resources="creativeResources"
              :max-attachments="12"
              :submit-label="scriptAttachment ? '导入剧本' : '开始创作'"
              :placeholder="entryPlaceholder"
              @update:model-name="creativeModelName = $event"
              @pick-style="stylePickerTarget = 'composer'"
              @update:aspect-ratio="creativeAspectRatio = $event"
              @update:target-duration="creativeDuration = $event"
              @update:segment-duration="creativeSegmentDuration = $event"
              @files:add="handleHomeFiles"
              @file:remove="removeCreativeFile"
              @script:add="readScriptFiles"
              @script:remove="clearAttachedScript"
              @resource:add="openResourcePicker"
              @resource:remove="removeCreativeResource"
              @mode:select="selectCreationEntry"
              @submit="startHomeCreation"
            >
              <template #submit-icon><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m0 0-6 6m6-6 6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg></template>
              <template #footer-tools><div class="creation-home-specs"><StorySelect v-model="creativeAspectRatio" aria-label="首页画幅" :options="[{value:'16:9',label:'16:9'},{value:'9:16',label:'9:16'}]" /><StorySelect :model-value="homeIsCustomDuration ? '__custom__' : Number(creativeDuration)" aria-label="首页目标时长" :options="[...[30,60,90].map(value=>({value,label:`${value} 秒`})),{value:'__custom__',label:'自定义'}]" @update:model-value="onHomeDurationSelect" /><label v-if="homeIsCustomDuration" class="creative-custom-duration"><input :value="creativeDuration" :disabled="creatingFromIdea" type="number" min="4" max="600" step="1" aria-label="自定义项目时长（秒）" @change="onHomeCustomDurationInput" /><span>秒</span></label></div></template>
            </ProjectIdeaComposer>
            <p v-if="error" class="quick-message error" role="alert">{{ error }}</p>
          </div>
          <div v-show="homeMode === 'quick'" class="creation-inline-quick">
          <section ref="quickConversation" class="story-quick-chat" aria-label="快速生成对话" aria-live="polite" @scroll.passive="onQuickConversationScroll">
            <div v-if="quickConversationVideos.length && quickConversationHasMore" class="story-quick-chat-history-loader">
              <button type="button" :disabled="quickConversationLoadingOlder" @click="loadOlderQuickVideos">
                <i v-if="quickConversationLoadingOlder"></i>
                <span>{{ quickConversationLoadingOlder ? '读取中' : '加载更早记录' }}</span>
              </button>
            </div>
            <article v-if="showQuickWelcome" class="story-quick-chat-message is-assistant is-welcome">
              <div>
                <strong>这一幕，想拍什么？</strong>
              </div>
            </article>

            <template v-for="video in quickConversationVideos" :key="video.id">
              <article class="story-quick-chat-message is-user">
                <div>
                  <section v-if="quickConversationRequestAssets(video).length" class="story-quick-chat-request-assets" aria-label="本次请求参考素材">
                    <header><strong>参考素材</strong><small>{{ quickConversationRequestAssets(video).length }} 项</small></header>
                    <div>
                      <a v-for="(asset, index) in quickConversationRequestAssets(video)" :key="`${asset.id}-${index}`" :href="asset.url" target="_blank" rel="noopener noreferrer" :title="`查看${asset.typeLabel}：${asset.label}`">
                        <img v-if="asset.mediaType === 'image'" :src="asset.url" :alt="asset.label" loading="lazy" decoding="async" />
                        <video v-else-if="asset.mediaType === 'video'" :src="asset.url" muted playsinline preload="metadata"></video>
                        <span v-else class="story-quick-chat-request-assets__audio" aria-hidden="true">
                          <svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13M9 8l11-2" /><ellipse cx="6" cy="18" rx="3" ry="2" /><ellipse cx="17" cy="16" rx="3" ry="2" /></svg>
                        </span>
                        <span><small>{{ asset.typeLabel }}</small><strong>{{ asset.label }}</strong><em v-if="asset.durationSeconds">{{ asset.durationSeconds }} 秒</em></span>
                      </a>
                    </div>
                  </section>
                  <p>{{ quickVideoPrompt(video) }}</p>
                  <span v-if="quickVideoMeta(video).length">{{ quickVideoMeta(video).join(' · ') }}</span>
                </div>
              </article>
              <article class="story-quick-chat-message is-assistant">
                <span class="story-quick-chat-avatar" aria-hidden="true">✦</span>
                <div class="story-quick-chat-reply">
                  <div v-if="['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(String(video.status || ''))" class="story-quick-chat-processing">
                    <header><i></i><strong>{{ quickVideoStatusLabel(video) }}</strong></header>
                    <QuickVideoProgress :video="video" />
                  </div>
                  <QuickConversationVideo v-else-if="video.status === 'SUCCEEDED' && video.output_url" :video="video" :disabled="quickGenerating || quickVideoActive" @reference-tail="referenceQuickVideoTail" />
                  <div v-else class="story-quick-chat-failed">
                    <strong>{{ quickVideoStatusLabel(video) }}</strong>
                    <span>{{ video.error_message || '请调整描述后重试' }}</span>
                  </div>
                </div>
              </article>
            </template>


          </section>

          <Teleport v-if="homeMode === 'quick'" defer to="#agent-home-intake" :disabled="!creativeAgentOpen">
            <section v-show="creativeAgentOpen" class="agent-home-intake-card" aria-label="快速生成">
              <header><strong>快速生成</strong><button type="button" :disabled="quickGenerating" aria-label="收起快速生成设置" @click="selectCreationEntry('idea')"><WorkbenchIcon name="close" /></button></header>
          <form
            class="story-quick-composer"
            :class="{ dragging: quickDragging }"
            @dragenter.prevent="quickDragging = true"
            @dragover.prevent="quickDragging = true"
            @dragleave.self.prevent="quickDragging = false"
            @drop.prevent="onQuickDrop"
            @submit.prevent="generateQuickVideo"
          >
            <div class="story-quick-composer__input">
              <textarea
                ref="quickInput"
                v-model="quickPrompt"
                maxlength="5000"
                :disabled="quickGenerating"
                placeholder="发消息描述你想生成的视频……"
                @keydown.ctrl.enter="generateQuickVideo"
                @keydown.meta.enter="generateQuickVideo"
              ></textarea>
            </div>
            <div v-if="quickAttachments.length" class="story-quick-attachments" aria-label="已添加参考素材">
              <article v-for="(attachment, index) in quickAttachments" :key="attachment.id">
                <img v-if="attachment.mediaType === 'image'" :src="attachment.previewUrl" :alt="attachment.name" />
                <video v-else :src="attachment.previewUrl" muted playsinline preload="metadata"></video>
                <div><small>{{ attachment.mediaType === 'video' ? `视频 ${index + 1}` : `图片 ${index + 1}` }}</small><strong>{{ attachment.name }}</strong><span>{{ attachment.sizeLabel }}</span></div>
                <button type="button" :aria-label="`移除 ${attachment.name}`" :disabled="quickGenerating || quickVideoActive" @click="removeQuickAttachment(index)"><StoryCloseIcon /></button>
              </article>
            </div>
            <AutodlVideoInputs v-if="selectedQuickModel?.provider_key === 'autodl'" v-model:audio-urls="quickAudioUrls" v-model:seed="quickSeed" v-model:editor="quickAutodlEditor" :disabled="quickGenerating || quickVideoActive" />
            <Transition name="quick-advanced">
              <div v-if="quickAdvancedOpen" class="story-quick-advanced" aria-label="高级设置">
                <label class="story-quick-advanced__model">
                  <span>视频模型</span>
                  <StorySelect v-model="quickModelName" aria-label="视频模型" :disabled="quickOptionsLoading || quickGenerating" :menu-min-width="260" :options="quickModelSelectOptions" placeholder="模型" />
                </label>
                <label>
                  <span>分辨率</span>
                  <StorySelect v-model="quickResolution" aria-label="视频分辨率" :disabled="quickOptionsLoading || quickGenerating" :menu-min-width="120" :options="quickResolutionOptions" placeholder="画质" />
                </label>
                <label>
                  <span>画面方向</span>
                  <div class="story-quick-aspect" aria-label="画面方向">
                    <button type="button" :class="{ active: quickAspectRatio === '9:16' }" :disabled="quickGenerating" @click="quickAspectRatio = '9:16'">竖屏</button>
                    <button type="button" :class="{ active: quickAspectRatio === '16:9' }" :disabled="quickGenerating || (selectedQuickModel?.aspect_ratios && !selectedQuickModel.aspect_ratios.includes('16:9'))" @click="quickAspectRatio = '16:9'">横屏</button>
                  </div>
                </label>
                <div class="story-quick-advanced__optimize" v-if="quickVgenv">
                  <span>提示词</span>
                  <strong>vgenv 自动优化</strong>
                </div>
                <label v-else class="story-quick-advanced__optimize">
                  <span>提示词</span>
                  <button v-if="!quickLocalH3" type="button" role="switch" :aria-checked="quickAutoOptimizePrompt" :class="{ active: quickAutoOptimizePrompt }" :disabled="quickGenerating" @click="quickAutoOptimizePrompt = !quickAutoOptimizePrompt">
                    <i></i><b>{{ quickAutoOptimizePrompt ? '自动优化' : '使用原文' }}</b>
                  </button>
                </label>
                <button class="story-quick-advanced__polish" type="button" :disabled="quickGenerating || quickPolishing || quickPrompt.trim().length < 2" @click="polishQuickPrompt">
                  {{ quickPolishing ? '优化中…' : '手动优化' }}
                </button>
                <button class="story-quick-advanced__professional" type="button" :disabled="quickGenerating" @click="setHomeMode('professional')">前往短剧创作</button>
                <button class="story-quick-advanced__close" type="button" aria-label="收起高级设置" @click="quickAdvancedOpen = false"><StoryCloseIcon /></button>
              </div>
            </Transition>
            <footer>
              <div class="story-quick-controls">
                <input ref="quickImageInput" class="creative-file-input" type="file" accept="image/jpeg,image/png,image/webp" multiple @change="onQuickFileChange" />
                <input ref="quickVideoInput" class="creative-file-input" type="file" accept="video/mp4" multiple @change="onQuickFileChange" />
                <div class="story-quick-resource-menu-wrap">
                  <button class="story-quick-resource-trigger" type="button" :class="{ active: quickResourceMenuOpen }" :disabled="quickGenerating || quickVideoActive" title="添加参考素材" aria-label="添加参考素材" :aria-expanded="quickResourceMenuOpen" @click="toggleQuickResourceMenu">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                  </button>
                  <div v-if="quickResourceMenuOpen" class="story-quick-resource-menu" role="menu">
                    <button type="button" :disabled="quickAttachmentCounts.image >= 9" @click="openQuickFilePicker('image')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM7 15l3-3 2 2 2-2 3 3M8 9h.01" /></svg><span>上传图片</span></button>
                    <button type="button" :disabled="quickAttachmentCounts.video >= quickVideoReferenceLimit || selectedQuickModel?.supports_video_reference === false" @click="openQuickFilePicker('video')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h12v12H4zM16 10l4-2v8l-4-2z" /></svg><span>上传视频</span></button>
                    <template v-if="selectedQuickModel?.provider_key === 'autodl'">
                      <button type="button" role="menuitem" @click="openQuickAutodlInput('audio')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l11-2v13M9 8l11-2" /><ellipse cx="6" cy="18" rx="3" ry="2" /><ellipse cx="17" cy="16" rx="3" ry="2" /></svg><span>添加参考音频</span></button>
                      <button type="button" role="menuitem" @click="openQuickAutodlInput('seed')"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 8h.01M16 16h.01M12 12h.01" /></svg><span>设置随机种子</span></button>
                    </template>
                  </div>
                </div>
                <span class="story-quick-duration-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
                </span>
                <StorySelect v-model="quickDuration" class="story-quick-duration" aria-label="视频时长" :disabled="quickOptionsLoading || quickGenerating" :menu-min-width="112" :options="quickDurationOptions" placeholder="时长" />
                <button class="story-quick-advanced-trigger" type="button" :class="{ active: quickAdvancedOpen }" :aria-expanded="quickAdvancedOpen" @click="toggleQuickAdvanced">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6" /></svg>
                  <span>高级设置</span>
                </button>
              </div>
              <button class="story-quick-submit" type="submit" :disabled="!canGenerateQuickVideo">
                <i v-if="quickGenerating"></i>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 14-7-4 14-3-5-7-2Z" /></svg>
                <span>{{ quickGenerating ? '提交中…' : '生成' }}</span>
              </button>
            </footer>
          </form>
            <p v-if="quickError" class="quick-message error" role="alert">{{ quickError }}</p>
            </section>
          </Teleport>


          </div>


          </div>
        <div v-if="homeMode === 'professional' && creationEntry !== 'comic'" class="story-home-inspirations">
          <span>灵感示例</span>
          <button v-for="item in inspirationPrompts" :key="item.label" type="button" :title="item.prompt" @click="useInspiration(item.prompt)">{{ item.label }}</button>
        </div>
      </section>

      <section v-if="isAuthenticated" class="story-home-projects" :class="isProjectLibrary ? 'is-project-library' : 'story-recent-projects'" :aria-label="isProjectLibrary ? '我的项目' : undefined" :aria-labelledby="isProjectLibrary ? undefined : 'home-projects-title'">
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
            <button type="button" @click="openCreate"><b>＋</b>新建项目</button>
          </div>
          <RouterLink v-else class="story-recent-projects__all" :to="{ name: 'projects' }">全部项目</RouterLink>
        </header>
        <div v-if="projectError && !showCreate && !showEditProject && !showDeleteProject" class="library-error"><span>!</span>{{ projectError }}<button type="button" @click="loadProjects">重试</button></div>
        <div v-if="loading || projectLoading" class="home-project-loading" role="status"><i></i><span>正在读取项目</span></div>
        <div v-else-if="listedProjects.length" class="story-home-project-grid">
          <article
            v-for="(project, index) in listedProjects"
            :key="project.id"
            :style="{ '--delay': `${index * 55}ms` }"
          >
            <RouterLink class="story-home-project-card__link" :aria-label="project.title" :to="{ name: 'project-detail', params: { projectId: project.id } }" />
            <div class="story-home-project-card__media">
              <img v-if="projectCoverImage(project)" :src="projectCoverImage(project)" alt="" loading="lazy" @error="markProjectMediaFailed($event.currentTarget.getAttribute('src'))" />
              <video v-else-if="projectCoverVideo(project)" :src="projectCoverVideo(project)" muted playsinline preload="metadata" @error="markProjectMediaFailed(project.cover_video_url)"></video>
              <div v-else class="story-home-project-card__fallback" aria-hidden="true">
                <span v-if="isProjectLibrary">{{ String(index + 1).padStart(2, '0') }}</span>
                <WorkbenchIcon v-else name="file" />
              </div>
              <i>{{ project.title }}</i>
              <b v-if="isProjectLibrary">{{ project.target_duration_seconds }} 秒</b>
              <div v-if="isProjectLibrary" class="story-home-project-card__tools" :class="{ 'is-open': projectMenu === project.id }" data-project-menu @keydown.esc.stop="projectMenu = ''; $event.currentTarget.querySelector('button')?.focus()">
                <button type="button" aria-label="项目操作" aria-haspopup="menu" :aria-expanded="projectMenu === project.id" @click.stop="toggleProjectMenu(project.id, $event)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3" /></svg></button>
                <div v-if="projectMenu === project.id" class="story-project-menu" role="menu" aria-label="项目操作" @keydown="onProjectMenuKeydown">
                  <button type="button" role="menuitem" :aria-disabled="updatingProjectStatus" @click.stop="toggleProjectPin(project, $event)">
                    <svg class="wb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1Z" /></svg>
                    <span>{{ project.pinned ? '取消置顶' : '置顶项目' }}</span>
                  </button>
                  <button type="button" role="menuitem" @click.stop="openEditProject(project, true)"><WorkbenchIcon name="edit" /><span>重命名</span></button>
                  <button type="button" role="menuitem" @click.stop="openEditProject(project)"><WorkbenchIcon name="file" /><span>编辑项目</span></button>
                  <button type="button" role="menuitem" :aria-disabled="updatingProjectStatus" @click.stop="toggleProjectCompletion(project, $event)">
                    <WorkbenchIcon v-if="projectStatusKey(project) === 'completed'" name="reset" />
                    <svg v-else class="wb-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="m8.2 12.1 2.5 2.5 5.3-5.4" /></svg>
                    <span>{{ projectStatusKey(project) === 'completed' ? '恢复制作中' : '标记为已完成' }}</span>
                  </button>
                  <button class="danger" type="button" role="menuitem" @click.stop="projectMenu = ''; openDeleteProject(project)"><WorkbenchIcon name="trash" /><span>删除项目</span></button>
                </div>
              </div>
            </div>
            <div v-if="isProjectLibrary" class="story-project-copy">
              <h3>{{ project.title }}</h3>
              <div class="story-project-card-meta">
                <span><b v-if="project.pinned" class="story-project-card-pin">置顶</b>{{ project.episode_count ?? project.episodes?.length ?? 0 }} 集<span v-if="projectDate(project)"> · {{ projectDate(project) }}</span></span>
                <span class="story-project-card-status" :data-status="projectStatusKey(project)">{{ projectStatusLabels[projectStatusKey(project)] }}</span>
              </div>
              <p v-if="project.summary">{{ project.summary }}</p>
            </div>
          </article>
        </div>
        <section v-else-if="isProjectLibrary" class="home-project-empty"><strong>{{ projects.length || keyword ? '没有匹配的项目' : '还没有项目' }}</strong><button class="primary" type="button" @click="openCreate">新建项目</button></section>
        <p v-else-if="!projectError" class="story-recent-projects__empty">还没有项目</p>
      </section>
    </section>

    <div v-if="resourcePickerType" class="create-project-layer creative-resource-picker-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="creative-resource-picker" role="dialog" aria-modal="true" :aria-labelledby="`creative-resource-${resourcePickerType}`">
        <header>
          <h2 :id="`creative-resource-${resourcePickerType}`">{{ resourcePickerType === 'project' ? '沿用项目' : (resourcePickerType === 'character' ? '添加角色' : '添加场景') }}</h2>
          <button type="button" aria-label="关闭素材选择" :disabled="resourcePickerLoading" @click="closeResourcePicker"><StoryCloseIcon /></button>
        </header>
        <div class="creative-resource-picker__toolbar">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 5 5" /></svg>
          <input v-model="resourcePickerSearch" :placeholder="resourcePickerType === 'project' ? '搜索项目' : (resourcePickerType === 'character' ? '搜索角色' : '搜索场景')" autofocus />
        </div>
        <div v-if="resourcePickerLoading" class="creative-resource-picker__empty">正在读取素材…</div>
        <div v-else-if="resourcePickerItems.length" class="creative-resource-picker__grid">
          <article v-for="item in resourcePickerItems" :key="item.id" :class="{ selected: isResourceSelected(item), candidate: resourceCharacterCandidate?.id === item.id }">
            <div class="creative-resource-picker__media">
              <img v-if="resourceImage(item)" :src="resourceImage(item)" :alt="resourceTitle(item)" />
              <span v-else>{{ resourceTitle(item).slice(0, 1) }}</span>
            </div>
            <div class="creative-resource-picker__copy"><strong>{{ resourceTitle(item) }}</strong><small>{{ resourceMeta(item) }}</small></div>
            <button v-if="resourcePickerType === 'project'" type="button" :disabled="resourcePickerLoading" @click="selectProjectResource(item)">{{ isResourceSelected(item) ? '当前项目' : '沿用' }}</button>
            <button v-else-if="resourcePickerType === 'character'" type="button" @click="beginCharacterResource(item)">{{ isResourceSelected(item) ? '调整' : '选择' }}</button>
            <button v-else type="button" @click="selectSceneResource(item)">{{ isResourceSelected(item) ? '移除' : '添加' }}</button>
          </article>
        </div>
        <div v-else class="creative-resource-picker__empty">暂无可用素材</div>
        <section v-if="resourcePickerType === 'character' && resourceCharacterCandidate" class="creative-character-choice">
          <div><strong>{{ resourceCharacterCandidate.name }}</strong><span>第 {{ usableCharacterVersion(resourceCharacterCandidate)?.version_no }} 版</span></div>
          <div class="creative-character-choice__modes">
            <button type="button" :class="{ active: resourceCharacterMode === 'reuse' }" @click="resourceCharacterMode = 'reuse'">沿用当前形象</button>
            <button type="button" :class="{ active: resourceCharacterMode === 'variant' }" :disabled="resourceCharacterCandidate.identity_source === 'ARK_PRESET'" @click="resourceCharacterMode = 'variant'">创建换装版本</button>
          </div>
          <input v-if="resourceCharacterMode === 'variant'" v-model="resourceCharacterOutfit" maxlength="500" placeholder="描述新服装和造型，人物脸部与身份保持不变" />
          <button class="primary" type="button" :disabled="resourceCharacterMode === 'variant' && !resourceCharacterOutfit.trim()" @click="confirmCharacterResource">确认添加</button>
        </section>
        <footer><button type="button" :disabled="resourcePickerLoading" @click="closeResourcePicker">完成</button></footer>
      </section>
    </div>

    <div v-if="showCreate" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel" role="dialog" aria-modal="true" aria-labelledby="create-project-title">
        <header><div><h2 id="create-project-title">新建短剧项目</h2></div><button type="button" aria-label="关闭新建项目弹窗" @click="showCreate = false"><StoryCloseIcon /></button></header>
        <form @submit.prevent="createProject">
          <label class="wide"><span>项目名称 *</span><input v-model="createForm.title" maxlength="120" placeholder="例如：最后一班地铁" autofocus /></label>
          <label class="wide"><span>项目简介</span><textarea v-model="createForm.summary" maxlength="1000" placeholder="一句话描述故事核心冲突"></textarea></label>
          <div class="wide create-project-style">
            <label for="create-project-style">画面风格</label>
            <button id="create-project-style" type="button" aria-label="选择画面风格" aria-haspopup="dialog" :aria-expanded="stylePickerTarget === 'project'" @click="stylePickerTarget = 'project'">{{ styleName(createStyleId) }}</button>
          </div>
          <label><span>固定画幅</span><div class="segmented-control"><button v-for="item in ['9:16', '16:9']" :key="item" :class="{ active: createForm.aspectRatio === item }" type="button" @click="createForm.aspectRatio = item">{{ item }}</button></div></label>
          <label><span>目标时长</span><div class="segmented-control"><button v-for="item in [30, 60, 90]" :key="item" :class="{ active: createForm.targetDurationSeconds === item }" type="button" @click="createForm.targetDurationSeconds = item">{{ item }} 秒</button></div></label>
          <label class="wide"><span>自定义时长（5 秒倍数）</span><input v-model.number="createForm.targetDurationSeconds" min="5" max="600" step="5" type="number" /></label>
          <p v-if="projectError" class="create-project-error wide">{{ projectError }}</p>
          <footer class="wide"><button type="button" @click="showCreate = false">取消</button><button class="primary" :disabled="!canCreate" type="submit">{{ creating ? '正在创建…' : '创建项目' }}</button></footer>
        </form>
      </section>
    </div>

    <StylePickerDialog
      v-if="stylePickerTarget"
      :versions="styleVersions"
      :selected-id="stylePickerTarget === 'project' ? createStyleId : creativeStyleId"
      :profile="user"
      @select="selectHomeStyle"
      @close="stylePickerTarget = ''"
    />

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

    <AuthOverlay :open="showAuth" :initial-mode="authMode" :expired="authExpired" @close="closeAuth" @authenticated="handleAuthenticated" />
  </main>
</template>
