<script setup>
import StoryTaskStatus from '@/components/StoryTaskStatus.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { authApi, clearStorySession, storyApi, storySession } from '@/api/story.js'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import ProjectWorkspaceNav from '@/components/ProjectWorkspaceNav.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import StorySelect from '@/components/StorySelect.vue'
import { roleLabel } from '@/utils/labels.js'

const router = useRouter()
const route = useRoute()
const loading = ref(true)
const creating = ref(false)
const showCreate = ref(false)
const importingPreset = ref(false)
const uploadingPresetPreview = ref(false)
const showPresetImport = ref(false)
const showBatchAssetConfirm = ref(false)
const activeLibrary = ref('owned')
const assetScope = ref(['mine','project','preset'].includes(route.query.scope) ? route.query.scope : route.query.project ? 'project' : 'mine')
activeLibrary.value = assetScope.value === 'preset' ? 'preset' : 'owned'
function selectAssetScope(scope) { assetScope.value = scope; activeLibrary.value = scope === 'preset' ? 'preset' : 'owned'; projectFilter.value = 'all'; router.replace({ query: { ...route.query, project: undefined, scope } }) }
const error = ref('')
const notice = ref('')
const keyword = ref('')
const projectFilter = ref(String(route.query.project || 'all'))
const characters = ref([])
const projects = ref([])
const user = ref(storySession())
const creatorProfile = ref(null)
const activeJob = ref(null)
const batchCreatingAssets = ref(false)
const imagePreview = ref(null)
const editCharacterDraft = ref(null)
const editingImageAction = ref('')
const editImageNotice = ref('')
const savingCharacterId = ref('')
const deleteCandidate = ref(null)
const deletingCharacterId = ref('')
const thumbnailFallbackIds = ref([])
const arkAssetDrafts = ref({})
const savingArkAssetVersionId = ref('')
const newCharacter = ref({ name: '', aliases: '', description: '', identityPrompt: '', roleType: 'MAJOR', identitySource: 'VIRTUAL', confirmVirtualRights: false })
const newPreset = ref({ name: '', aliases: '', description: '', roleType: 'MAJOR', assetId: '', previewUrl: '', confirmAvailable: false })

const jobRunning = computed(() => batchCreatingAssets.value || ['PENDING', 'RUNNING'].includes(activeJob.value?.status))
const projectFilterOptions = computed(() => [
  { value: 'all', label: '全部项目' },
  { value: 'unassigned', label: '未关联项目' },
  ...projects.value.map((project) => ({ value: project.id, label: project.title })),
])
const workspaceProject = computed(() => {
  if (projectFilter.value === 'all' || projectFilter.value === 'unassigned') return null
  return projects.value.find((project) => String(project.id) === String(projectFilter.value)) || {
    id: projectFilter.value,
    title: '项目制作',
    first_episode_id: '',
  }
})
const visibleCharacters = computed(() => {
  const query = keyword.value.trim().toLowerCase()
  const sourceList = characters.value.filter((character) => (
    activeLibrary.value === 'preset' ? character.identity_source === 'ARK_PRESET' : character.identity_source !== 'ARK_PRESET'
  )).filter((character) => {
    const usages = Array.isArray(character.projects) ? character.projects : []
    if (projectFilter.value === 'unassigned') return usages.length === 0
    if (projectFilter.value !== 'all') return usages.some((project) => project.id === projectFilter.value)
    return assetScope.value !== 'project' || usages.length > 0
  })
  if (!query) return sourceList
  return sourceList.filter((character) => {
    const aliases = Array.isArray(character.aliases_json) ? character.aliases_json.join(' ') : String(character.aliases_json || '')
    return `${character.name} ${character.description || ''} ${aliases}`.toLowerCase().includes(query)
  })
})
const ownedCharacterCount = computed(() => characters.value.filter((character) => character.identity_source !== 'ARK_PRESET').length)
const presetCharacterCount = computed(() => characters.value.filter((character) => character.identity_source === 'ARK_PRESET').length)
const currentVersionCount = computed(() => characters.value
  .filter((character) => (activeLibrary.value === 'preset' ? character.identity_source === 'ARK_PRESET' : character.identity_source !== 'ARK_PRESET'))
  .reduce((count, character) => count + (character.versions || []).filter((version) => version.status === 'LOCKED').length, 0))
const batchAssetSummary = computed(() => characters.value.reduce((summary, character) => {
  if (character.identity_source !== 'VIRTUAL') return summary
  const version = character.versions?.[0]
  const assetStatus = version?.ark_asset?.status
  if (assetStatus === 'ACTIVE') summary.ready += 1
  else if (assetStatus === 'PROCESSING') summary.processing += 1
  else if (version?.status === 'LOCKED' && version.face_url) summary.eligible += 1
  else summary.notReady += 1
  return summary
}, { eligible: 0, ready: 0, processing: 0, notReady: 0 }))
const credentialStatus = computed(() => creatorProfile.value?.ai_credentials || {})
const currentArkAccountLabel = computed(() => (
  credentialStatus.value.byok_enabled ? '当前方舟账号：自有 API' : '当前方舟账号：平台账号'
))

onMounted(load)

async function load() {
  loading.value = true
  error.value = ''
  void authApi.me().then((profile) => { user.value = profile }).catch(() => {})
  void storyApi.profile().then((profile) => { creatorProfile.value = profile }).catch(() => {})
  const [charactersResult, projectsResult] = await Promise.allSettled([
    storyApi.characters({ latestOnly: true }),
    storyApi.projects(),
  ])
  if (projectsResult.status === 'fulfilled') projects.value = projectsResult.value
  if (charactersResult.status === 'fulfilled') {
    characters.value = charactersResult.value
    syncArkAssetDrafts(charactersResult.value)
  } else {
    error.value = charactersResult.reason?.message || '读取角色库失败'
  }
  loading.value = false
}

async function reloadCharacters() {
  characters.value = await storyApi.characters({ latestOnly: true })
  syncArkAssetDrafts(characters.value)
}

function characterThumbnailUrl(character, version) {
  const original = String(version?.face_url || '').trim()
  if (!original || thumbnailFallbackIds.value.includes(character.id)) return original
  const provided = String(version?.face_thumbnail_url || '').trim()
  if (provided) return provided
  if (original.includes('imageMogr2/') || /[?&](q-sign-|x-amz-signature|signature=)/i.test(original)) return original
  const rule = 'imageMogr2/thumbnail/480x/format/webp/quality/82/strip/ignore-error/1'
  return `${original}${original.includes('?') ? '&' : '?'}${rule}`
}

function handleCharacterThumbnailError(character) {
  if (!thumbnailFallbackIds.value.includes(character.id)) {
    thumbnailFallbackIds.value = [...thumbnailFallbackIds.value, character.id]
  }
}

function syncArkAssetDrafts(characterList) {
  const drafts = { ...arkAssetDrafts.value }
  for (const character of characterList) {
    for (const version of character.versions || []) {
      drafts[version.id] = version.ark_asset?.provider_asset_id || drafts[version.id] || ''
    }
  }
  arkAssetDrafts.value = drafts
}

function openCreate() {
  newCharacter.value = { name: '', aliases: '', description: '', identityPrompt: '', roleType: 'MAJOR', identitySource: 'VIRTUAL', confirmVirtualRights: false }
  error.value = ''
  showCreate.value = true
}

function openPresetImport() {
  newPreset.value = { name: '', aliases: '', description: '', roleType: 'MAJOR', assetId: '', previewUrl: '', confirmAvailable: false }
  error.value = ''
  showPresetImport.value = true
}

async function uploadPresetPreview(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || uploadingPresetPreview.value) return
  uploadingPresetPreview.value = true
  error.value = ''
  try {
    const media = await storyApi.uploadMedia(file, 'ark_preset_preview')
    newPreset.value.previewUrl = media.url
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    uploadingPresetPreview.value = false
  }
}

async function importPresetCharacter() {
  if (importingPreset.value) return
  importingPreset.value = true
  error.value = ''
  try {
    await storyApi.importArkPresetCharacter({
      name: newPreset.value.name.trim(),
      aliases: newPreset.value.aliases.split(/[,，、]/).map((item) => item.trim()).filter(Boolean),
      description: newPreset.value.description.trim(),
      roleType: newPreset.value.roleType,
      assetId: newPreset.value.assetId.trim(),
      previewUrl: newPreset.value.previewUrl,
      confirmAvailable: newPreset.value.confirmAvailable,
    })
    showPresetImport.value = false
    activeLibrary.value = 'preset'
    await reloadCharacters()
    notice.value = '方舟预置角色已加入角色库'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    importingPreset.value = false
  }
}

function openImagePreview(src, characterName, viewLabel, versionNo) {
  if (!src) return
  imagePreview.value = { src, title: `${characterName} · ${viewLabel}`, meta: `第 ${versionNo} 版` }
}

async function createCharacter() {
  if (creating.value) return
  creating.value = true
  error.value = ''
  try {
    const character = await storyApi.createCharacter({
      name: newCharacter.value.name.trim(),
      aliases: newCharacter.value.aliases.split(/[,，、]/).map((item) => item.trim()).filter(Boolean),
      description: newCharacter.value.description.trim(),
      identitySource: newCharacter.value.identitySource,
      confirmVirtualRights: newCharacter.value.identitySource === 'VIRTUAL' && newCharacter.value.confirmVirtualRights,
    })
    await storyApi.createCharacterVersion(character.id, {
      roleType: newCharacter.value.roleType,
      identityPrompt: newCharacter.value.identityPrompt.trim() || newCharacter.value.description.trim(),
    })
    showCreate.value = false
    await reloadCharacters()
    notice.value = '角色已创建，请生成角色图并设为当前版本'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    creating.value = false
  }
}

async function createNextCharacterVersion(character) {
  const latest = character.versions?.[0]
  if (!latest) return
  error.value = ''
  try {
    await storyApi.createCharacterVersion(character.id, {
      roleType: latest.role_type,
      identityPrompt: latest.identity_prompt || character.description,
    })
    await reloadCharacters()
    notice.value = `已创建 ${character.name} 的新版本`
  } catch (requestError) {
    error.value = requestError.message
  }
}

function openDeleteCharacter(character) {
  error.value = ''
  deleteCandidate.value = character
}

function openEditCharacter(character) {
  error.value = ''
  editImageNotice.value = ''
  const latest = character.versions?.[0] || null
  editCharacterDraft.value = {
    id: character.id,
    name: character.name,
    aliases: Array.isArray(character.aliases_json) ? character.aliases_json.join('，') : '',
    description: character.description || '',
    identitySource: character.identity_source,
    roleType: latest?.role_type || 'MAJOR',
    identityPrompt: latest?.identity_prompt || character.description || '',
    currentImageUrl: latest?.face_url || '',
    currentVersionNo: latest?.version_no || 0,
  }
}

function closeEditCharacter() {
  editCharacterDraft.value = null
  editImageNotice.value = ''
  error.value = ''
}

async function saveCharacterProfile(draft) {
  await storyApi.updateCharacter(draft.id, {
    name: draft.name.trim(),
    aliases: draft.aliases.split(/[,，、]/).map((item) => item.trim()).filter(Boolean),
    description: draft.description.trim(),
  })
}

async function saveCharacter() {
  const draft = editCharacterDraft.value
  if (!draft || savingCharacterId.value || editingImageAction.value || !draft.name.trim() || !draft.description.trim()) return
  savingCharacterId.value = draft.id
  error.value = ''
  notice.value = ''
  try {
    await saveCharacterProfile(draft)
    editCharacterDraft.value = null
    await reloadCharacters()
    notice.value = '角色资料已保存'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    savingCharacterId.value = ''
  }
}

async function createEditedCharacterVersion(draft) {
  await saveCharacterProfile(draft)
  return storyApi.createCharacterVersion(draft.id, {
    roleType: draft.roleType,
    identityPrompt: draft.identityPrompt.trim() || draft.description.trim(),
  })
}

async function regenerateEditedCharacter() {
  const draft = editCharacterDraft.value
  if (!draft || editingImageAction.value || draft.identitySource === 'ARK_PRESET') return
  editingImageAction.value = 'generate'
  error.value = ''
  notice.value = ''
  editImageNotice.value = ''
  try {
    const version = await createEditedCharacterVersion(draft)
    await pollJob(await storyApi.generateCharacterView(version.id, 'face'))
    const latest = characters.value.find((item) => item.id === draft.id)?.versions?.[0]
    if (editCharacterDraft.value && latest) {
      editCharacterDraft.value.currentImageUrl = latest.face_url || ''
      editCharacterDraft.value.currentVersionNo = latest.version_no
    }
    notice.value = ''
    editImageNotice.value = `已生成第 ${version.version_no} 版`
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    editingImageAction.value = ''
  }
}

async function uploadEditedCharacter(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  await uploadEditedCharacterFile(file)
}

async function dropEditedCharacterImage(event) {
  await uploadEditedCharacterFile(event.dataTransfer?.files?.[0])
}

async function uploadEditedCharacterFile(file) {
  const draft = editCharacterDraft.value
  if (!file || !draft || editingImageAction.value) return
  editingImageAction.value = 'upload'
  error.value = ''
  notice.value = ''
  editImageNotice.value = ''
  try {
    const media = await storyApi.uploadMedia(file, 'character_face')
    if (draft.identitySource === 'ARK_PRESET') {
      await saveCharacterProfile(draft)
      const result = await storyApi.updateArkPresetPreview(draft.id, { previewUrl: media.url })
      await reloadCharacters()
      if (editCharacterDraft.value) {
        editCharacterDraft.value.currentImageUrl = media.url
        editCharacterDraft.value.currentVersionNo = result.versionNo
      }
      editImageNotice.value = '预览图已更新'
      return
    }
    const version = await createEditedCharacterVersion(draft)
    await storyApi.updateCharacterVersion(version.id, { faceUrl: media.url })
    await reloadCharacters()
    if (editCharacterDraft.value) {
      editCharacterDraft.value.currentImageUrl = media.url
      editCharacterDraft.value.currentVersionNo = version.version_no
    }
    editImageNotice.value = `已上传为第 ${version.version_no} 版`
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    editingImageAction.value = ''
  }
}

async function deleteCharacter() {
  const character = deleteCandidate.value
  if (!character || deletingCharacterId.value) return
  deletingCharacterId.value = character.id
  error.value = ''
  notice.value = ''
  try {
    const result = await storyApi.deleteCharacter(character.id)
    deleteCandidate.value = null
    await reloadCharacters()
    const projectCount = Number(result.unboundProjectCount || 0)
    notice.value = projectCount
      ? `角色已删除，${projectCount} 个项目需要重新选角`
      : '角色已删除'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    deletingCharacterId.value = ''
  }
}

async function pollJob(job) {
  activeJob.value = job
  while (['PENDING', 'RUNNING'].includes(activeJob.value.status)) {
    await new Promise((resolve) => window.setTimeout(resolve, 1200))
    activeJob.value = await storyApi.job(activeJob.value.id)
  }
  if (activeJob.value.status === 'FAILED') throw new Error(activeJob.value.error_message || '图片生成失败')
  await reloadCharacters()
  notice.value = activeJob.value.message || '参考图已生成'
}

async function generateCharacterView(version, view) {
  if (jobRunning.value) return
  error.value = ''
  notice.value = ''
  try {
    await pollJob(await storyApi.generateCharacterView(version.id, view))
  } catch (requestError) {
    error.value = requestError.message
  }
}

async function uploadCharacterView(version, field, event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  error.value = ''
  try {
    const media = await storyApi.uploadMedia(file, `character_${field}`)
    await storyApi.updateCharacterVersion(version.id, { faceUrl: media.url })
    await reloadCharacters()
    notice.value = '参考图已上传'
  } catch (requestError) {
    error.value = requestError.message
  }
}

async function lockCharacter(version) {
  error.value = ''
  try {
    const result = await storyApi.lockCharacterVersion(version.id)
    await reloadCharacters()
    notice.value = result.virtual_asset_job ? '已设为当前版本，正在自动入库' : '已设为当前版本'
  } catch (requestError) {
    error.value = requestError.message
  }
}

async function createVirtualAsset(version, characterName) {
  if (jobRunning.value) return
  if (!window.confirm(`确认将“${characterName}”当前版本的角色标准图提交到方舟私域虚拟人像库？`)) return
  error.value = ''
  notice.value = ''
  try {
    await pollJob(await storyApi.createCharacterVirtualAsset(version.id))
  } catch (requestError) {
    error.value = requestError.message
    await reloadCharacters().catch(() => {})
  }
}

function openBatchAssetConfirm() {
  error.value = ''
  notice.value = ''
  showBatchAssetConfirm.value = true
}

async function pollBatchAssetJobs(initialJobs) {
  let jobs = initialJobs
  while (jobs.some((job) => ['PENDING', 'RUNNING'].includes(job.status))) {
    const completed = jobs.filter((job) => !['PENDING', 'RUNNING'].includes(job.status)).length
    activeJob.value = {
      status: 'RUNNING',
      progress: Math.round((completed / jobs.length) * 100),
      message: `正在创建私域素材 ${completed}/${jobs.length}`,
    }
    await new Promise((resolve) => window.setTimeout(resolve, 1400))
    jobs = await Promise.all(jobs.map((job) => (
      ['PENDING', 'RUNNING'].includes(job.status) ? storyApi.job(job.id) : job
    )))
  }
  const failed = jobs.filter((job) => job.status === 'FAILED')
  activeJob.value = {
    status: failed.length ? 'FAILED' : 'DONE',
    progress: 100,
    message: failed.length
      ? `${jobs.length - failed.length} 个已完成，${failed.length} 个失败`
      : `${jobs.length} 个私域素材已可用`,
  }
  return failed.length
}

async function createAllVirtualAssets() {
  if (batchCreatingAssets.value || !batchAssetSummary.value.eligible) return
  showBatchAssetConfirm.value = false
  batchCreatingAssets.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = credentialStatus.value.byok_enabled
      ? await storyApi.migrateCharacterVirtualAssets()
      : await storyApi.createAllCharacterVirtualAssets()
    const jobs = Array.isArray(result.jobs) ? result.jobs : []
    if (!jobs.length) {
      await reloadCharacters()
      notice.value = '没有需要创建的私域素材'
      return
    }
    const failedCount = await pollBatchAssetJobs(jobs)
    await reloadCharacters()
    notice.value = failedCount
      ? `批量任务完成：${jobs.length - failedCount} 个成功，${failedCount} 个失败`
      : `已创建 ${jobs.length} 个私域素材`
  } catch (requestError) {
    error.value = requestError.message
    await reloadCharacters().catch(() => {})
  } finally {
    batchCreatingAssets.value = false
  }
}

function characterVersionStatusLabel(status) {
  return status === 'LOCKED' ? '当前版本' : '编辑中'
}

async function saveArkAsset(version, characterName) {
  if (savingArkAssetVersionId.value) return
  const assetId = String(arkAssetDrafts.value[version.id] || '').trim()
  if (!assetId) {
    error.value = '请输入方舟真人素材 Asset ID'
    return
  }
  if (!window.confirm(`请确认“${characterName}”的素材已在方舟详情页显示可用，并已由真人完成授权。`)) return
  savingArkAssetVersionId.value = version.id
  error.value = ''
  notice.value = ''
  try {
    await storyApi.setCharacterArkAsset(version.id, { assetId, confirmAvailable: true })
    await reloadCharacters()
    notice.value = '方舟真人素材已录入'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    savingArkAssetVersionId.value = ''
  }
}

async function removeArkAsset(version, characterName) {
  if (savingArkAssetVersionId.value) return
  if (!window.confirm(`确认移除“${characterName}”当前版本的方舟真人素材？`)) return
  savingArkAssetVersionId.value = version.id
  error.value = ''
  try {
    await storyApi.removeCharacterArkAsset(version.id)
    arkAssetDrafts.value[version.id] = ''
    await reloadCharacters()
    notice.value = '方舟真人素材已移除'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    savingArkAssetVersionId.value = ''
  }
}

function logout() {
  clearStorySession()
  router.replace({ name: 'home' })
}
</script>

<template>
  <main class="library-page character-library-page app-chrome-page" :class="{ 'has-project-workspace-nav': workspaceProject }">
    <StoryAppChrome :tenant-name="user.tenant_name" :current-project-id="workspaceProject?.id || ''" @logout="logout">
      <template v-if="workspaceProject" #center>
        <ProjectWorkspaceNav
          :project-id="String(workspaceProject.id)"
          :project-title="workspaceProject.title"
          :episode-id="String(workspaceProject.first_episode_id || '')"
        />
      </template>
    </StoryAppChrome>

    <section class="library-main">
      <header class="library-topbar character-library-topbar">
        <nav class="character-source-tabs asset-source-tabs" aria-label="角色来源">
          <button v-for="item in [{key:'mine',label:'我的素材'},{key:'project',label:'项目素材'},{key:'preset',label:'方舟预置'}]" :key="item.key" :class="{active:assetScope===item.key}" type="button" @click="selectAssetScope(item.key)">{{ item.label }}</button>
        </nav>
        <div v-if="assetScope === 'project'" class="character-library-topbar-filter">
          <StorySelect v-model="projectFilter" aria-label="按项目筛选角色" :options="projectFilterOptions" />
        </div>
        <form @submit.prevent><span>⌕</span><input v-model="keyword" placeholder="搜索角色名称" /><button type="submit">搜索</button></form>
        <button v-if="activeLibrary === 'owned'" class="new-project-button" type="button" @click="openCreate"><b aria-hidden="true">＋</b><span>新建角色</span></button>
        <button v-else class="new-project-button" type="button" @click="openPresetImport"><b aria-hidden="true">＋</b><span>导入预置角色</span></button>
      </header>

      <div class="library-content"><AssetLibraryNav />
        <header class="library-heading character-library-heading" :class="{ 'has-bulk-action': activeLibrary === 'owned' }">
          <div><h1>角色库</h1></div>
          <button v-if="activeLibrary === 'owned'" class="character-bulk-asset-button" type="button" :disabled="jobRunning" @click="openBatchAssetConfirm"><span aria-hidden="true">✦</span><strong>一键创建所有私域素材</strong><b>{{ batchAssetSummary.eligible }}</b></button>
          <div class="library-stat"><span>角色</span><strong>{{ activeLibrary === 'preset' ? presetCharacterCount : ownedCharacterCount }}</strong></div>
          <div class="library-stat"><span>当前版本</span><strong>{{ currentVersionCount }}</strong></div>
        <div v-if="activeLibrary === 'owned'" class="character-account-scope" :class="{ byok: credentialStatus.byok_enabled }">
          <span>{{ currentArkAccountLabel }}</span>

        </div>
        </header>



        <div v-if="error && !showCreate && !showPresetImport && !editCharacterDraft && !deleteCandidate" class="library-error"><span>!</span>{{ error }}<button type="button" @click="load">重试</button></div>
        <div v-else-if="notice" class="library-notice"><span>✓</span>{{ notice }}<button type="button" aria-label="关闭提示" @click="notice = ''"><StoryCloseIcon /></button></div>
        <StoryLoading v-if="loading" compact message="正在读取角色库" />
        <section v-else-if="visibleCharacters.length" class="character-library-grid">
          <article v-for="(character, characterIndex) in visibleCharacters" :key="character.id" class="character-card" :class="{ 'preset-character-card': character.identity_source === 'ARK_PRESET' }">
            <div v-if="character.versions?.[0]" class="character-version">
              <div class="version-line"><strong>第 {{ character.versions[0].version_no }} 版</strong><button v-if="character.identity_source !== 'ARK_PRESET' && character.versions[0].status === 'LOCKED'" class="version-line__create" type="button" :disabled="jobRunning" @click="createNextCharacterVersion(character)"><span aria-hidden="true">＋</span>新建版本</button><span>{{ roleLabel(character.versions[0].role_type) }}</span><i :class="{ locked: character.versions[0].status === 'LOCKED' }">{{ characterVersionStatusLabel(character.versions[0].status) }}</i></div>
              <div class="character-card__visual">
              <template v-if="character.identity_source === 'ARK_PRESET'">
                <button v-if="character.versions[0].face_url" class="preset-character-preview image-preview-trigger" type="button" @click="openImagePreview(character.versions[0].face_url, character.name, '方舟预置形象', character.versions[0].version_no)"><img :src="characterThumbnailUrl(character, character.versions[0])" :alt="character.name" :loading="characterIndex < 4 ? 'eager' : 'lazy'" :fetchpriority="characterIndex < 2 ? 'high' : 'auto'" decoding="async" @error="handleCharacterThumbnailError(character)" /></button>
                <div v-else class="preset-character-preview preset-character-preview-empty"><span>未上传人物预览图</span><code>{{ character.versions[0].ark_asset?.provider_asset_id }}</code><small>视频仍使用方舟 Asset ID</small></div>
              </template>
              <div v-else class="reference-strip single-character-reference">
                <div class="reference-view">
                  <button v-if="character.versions[0].face_url" class="image-preview-trigger" type="button" @click="openImagePreview(character.versions[0].face_url, character.name, '角色标准图', character.versions[0].version_no)"><img :src="characterThumbnailUrl(character, character.versions[0])" alt="角色标准图" :loading="characterIndex < 4 ? 'eager' : 'lazy'" :fetchpriority="characterIndex < 2 ? 'high' : 'auto'" decoding="async" @error="handleCharacterThumbnailError(character)" /></button>
                  <label v-else><span>上传角色图</span><input v-if="character.versions[0].status !== 'LOCKED'" type="file" accept="image/*" @change="uploadCharacterView(character.versions[0], 'face', $event)" /></label>
                  <label v-if="character.versions[0].face_url && character.versions[0].status !== 'LOCKED'" class="reference-replace">更换<input type="file" accept="image/*" @change="uploadCharacterView(character.versions[0], 'face', $event)" /></label>
                </div>
              </div>
                <div class="character-card__visual-overlay">
                  <div class="character-card__visual-title"><h3>{{ character.name }}</h3></div>
                  <div class="character-card__visual-actions"><button type="button" :disabled="jobRunning || savingCharacterId === character.id" aria-label="编辑角色" title="编辑角色" @click="openEditCharacter(character)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4l10.8-10.8a2.8 2.8 0 0 0-4-4L4 16v4Z" /><path d="m13.5 6.5 4 4" /></svg></button><button class="danger" type="button" :disabled="jobRunning || deletingCharacterId === character.id" aria-label="删除角色" title="删除角色" @click="openDeleteCharacter(character)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M18 7l-1 13H7L6 7M10 11v5M14 11v5" /></svg></button></div>
                  <div v-if="character.projects?.length" class="character-card__visual-projects"><span v-for="project in character.projects.slice(0, 2)" :key="project.id">{{ project.title }}</span><b v-if="character.projects.length > 2">+{{ character.projects.length - 2 }}</b></div>
                  <button v-if="character.identity_source !== 'ARK_PRESET' && character.identity_source !== 'REAL_PERSON' && character.versions[0].status === 'LOCKED' && character.versions[0].ark_asset?.status !== 'ACTIVE' && character.versions[0].ark_asset?.status !== 'PROCESSING'" class="character-card__visual-create-asset" :disabled="jobRunning" type="button" @click="createVirtualAsset(character.versions[0], character.name)">{{ character.versions[0].ark_asset ? '重新创建素材' : '创建素材' }}</button>
                </div>
              </div>
              <div v-if="character.identity_source === 'ARK_PRESET'" class="preset-character-meta"><span>方舟公共虚拟人像</span><code>{{ character.versions[0].ark_asset?.provider_asset_id }}</code><b>可用于视频</b></div>
              <div v-if="character.identity_source !== 'ARK_PRESET' && character.versions[0].status !== 'LOCKED'" class="reference-actions single-character-actions"><button type="button" :disabled="jobRunning" @click="generateCharacterView(character.versions[0], 'face')">生成角色图</button><button class="lock" type="button" :disabled="!character.versions[0].face_url" @click="lockCharacter(character.versions[0])">设为当前版本</button></div>
            </div>
          </article>
        </section>
        <section v-else class="library-empty"><h2>{{ keyword || projectFilter !== 'all' ? '没有匹配的角色' : (activeLibrary === 'preset' ? '尚未导入预置角色' : '角色库为空') }}</h2><button v-if="!keyword && projectFilter === 'all'" class="primary" type="button" @click="activeLibrary === 'preset' ? openPresetImport() : openCreate()">{{ activeLibrary === 'preset' ? '导入预置角色' : '新建角色' }}</button></section>
      </div>
    </section>

    <div v-if="showCreate" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel create-character-panel" role="dialog" aria-modal="true" aria-labelledby="create-character-title">
        <header><div><h2 id="create-character-title">新建角色</h2></div><button type="button" aria-label="关闭新建角色弹窗" @click="showCreate = false"><StoryCloseIcon /></button></header>
        <form class="character-create-form" @submit.prevent="createCharacter">
          <label><span>角色名 *</span><input v-model="newCharacter.name" required maxlength="80" placeholder="例如：林雾" autofocus /></label>
          <label><span>角色级别</span><StorySelect v-model="newCharacter.roleType" aria-label="选择角色级别" :options="[{ value: 'MAJOR', label: '主要角色' }, { value: 'SUPPORTING', label: '次要角色' }]" /></label>
          <label><span>形象来源</span><StorySelect v-model="newCharacter.identitySource" aria-label="选择形象来源" :options="[{ value: 'VIRTUAL', label: 'AI 虚构角色' }, { value: 'REAL_PERSON', label: '真人演员' }]" /></label>
          <label class="wide"><span>别名</span><input v-model="newCharacter.aliases" maxlength="500" placeholder="使用逗号分隔" /></label>
          <label class="wide"><span>角色简介 *</span><textarea v-model="newCharacter.description" required maxlength="2000" placeholder="年龄、职业、性格和服装"></textarea></label>
          <label class="wide"><span>形象描述</span><textarea v-model="newCharacter.identityPrompt" maxlength="4000" placeholder="脸型、发型、五官、服装材质和配色"></textarea></label>
          <label v-if="newCharacter.identitySource === 'VIRTUAL'" class="wide character-rights-check"><input v-model="newCharacter.confirmVirtualRights" type="checkbox" /><span>确认该形象为自有 AI 虚构形象，不与任何自然人形象雷同</span></label>
          <p v-if="error" class="create-project-error wide">{{ error }}</p>
          <footer class="wide"><button type="button" @click="showCreate = false">取消</button><button class="primary" :disabled="creating || !newCharacter.name.trim() || !newCharacter.description.trim() || (newCharacter.identitySource === 'VIRTUAL' && !newCharacter.confirmVirtualRights)" type="submit">{{ creating ? '正在创建…' : '创建角色' }}</button></footer>
        </form>
      </section>
    </div>

    <div v-if="showPresetImport" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel create-preset-panel" role="dialog" aria-modal="true" aria-labelledby="import-preset-title">
        <header><div><h2 id="import-preset-title">导入方舟预置角色</h2></div><button type="button" aria-label="关闭导入方舟预置角色弹窗" @click="showPresetImport = false"><StoryCloseIcon /></button></header>
        <form class="character-create-form preset-import-form" @submit.prevent="importPresetCharacter">
          <label><span>角色名 *</span><input v-model="newPreset.name" required maxlength="80" placeholder="角色在剧本中的名字" autofocus /></label>
          <label><span>角色级别</span><StorySelect v-model="newPreset.roleType" aria-label="选择角色级别" :options="[{ value: 'MAJOR', label: '主要角色' }, { value: 'SUPPORTING', label: '次要角色' }]" /></label>
          <label><span>Asset ID *</span><input v-model="newPreset.assetId" required maxlength="160" placeholder="asset-... 或 asset://asset-..." /></label>
          <label class="wide"><span>别名</span><input v-model="newPreset.aliases" maxlength="500" placeholder="使用逗号分隔" /></label>
          <label class="wide"><span>角色简介 *</span><textarea v-model="newPreset.description" required maxlength="2000" placeholder="年龄、职业、性格和服装"></textarea></label>
          <label class="wide preset-preview-upload">
            <span>角色预览（可选）</span>
            <input type="file" accept="image/*" @change="uploadPresetPreview" />
            <span v-if="!newPreset.previewUrl" class="preset-preview-empty">{{ uploadingPresetPreview ? '正在上传…' : 'Asset ID 不包含图片，请上传体验中心的人物预览图；也可先导入后仅用于视频' }}</span>
            <span v-else class="preset-preview-ready"><img :src="newPreset.previewUrl" alt="预置角色预览" /><b>点击更换</b></span>
          </label>
          <label class="wide character-rights-check"><input v-model="newPreset.confirmAvailable" type="checkbox" /><span>确认已在方舟开通虚拟人像库并同意相关规则</span></label>
          <p v-if="error" class="create-project-error wide">{{ error }}</p>
          <footer class="wide"><a href="https://console.volcengine.com/ark/region:ark+cn-beijing/experience/vision?modelId=doubao-seedance-2-0-260128&tab=GenVideo" target="_blank" rel="noopener noreferrer">打开方舟体验中心 ↗</a><button type="button" @click="showPresetImport = false">取消</button><button class="primary" :disabled="importingPreset || uploadingPresetPreview || !newPreset.name.trim() || !newPreset.assetId.trim() || !newPreset.description.trim() || !newPreset.confirmAvailable" type="submit">{{ importingPreset ? '正在导入…' : '导入角色' }}</button></footer>
        </form>
      </section>
    </div>

    <div v-if="editCharacterDraft" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel library-edit-panel character-edit-panel" role="dialog" aria-modal="true" aria-labelledby="edit-character-title">
        <header><div><h2 id="edit-character-title">编辑角色</h2></div><button type="button" aria-label="关闭编辑角色弹窗" @click="closeEditCharacter"><StoryCloseIcon /></button></header>
        <form class="character-edit-form" @submit.prevent="saveCharacter">
          <div class="character-edit-image wide" @dragover.prevent @drop.prevent="dropEditedCharacterImage">
            <button v-if="editCharacterDraft.currentImageUrl" type="button" @click="openImagePreview(editCharacterDraft.currentImageUrl, editCharacterDraft.name, '角色标准图', editCharacterDraft.currentVersionNo)"><img :src="editCharacterDraft.currentImageUrl" :alt="editCharacterDraft.name" /></button>
            <div v-else><span>暂无角色图</span></div>
            <section>
              <strong>角色图片</strong>
              <small v-if="editCharacterDraft.currentVersionNo">当前第 {{ editCharacterDraft.currentVersionNo }} 版</small>
              <small v-else>尚未创建版本</small>
              <div>
                <button v-if="editCharacterDraft.identitySource !== 'ARK_PRESET'" type="button" :disabled="savingCharacterId || editingImageAction || !editCharacterDraft.description.trim()" @click="regenerateEditedCharacter">{{ editingImageAction === 'generate' ? '生成中…' : '重新生成图片' }}</button>
                <label class="character-edit-upload-control" :class="{ disabled: savingCharacterId || editingImageAction }">
                  <span>{{ editingImageAction === 'upload' ? '上传中…' : '上传图片' }}</span>
                  <input type="file" accept="image/jpeg,image/png,image/webp" :disabled="savingCharacterId || editingImageAction" @change="uploadEditedCharacter" />
                </label>
              </div>
              <em v-if="editImageNotice">{{ editImageNotice }}</em>
              <p v-if="editCharacterDraft.identitySource === 'ARK_PRESET'">上传仅更新预览图，视频仍使用方舟 Asset ID。</p>
            </section>
          </div>
          <label><span>角色名 *</span><input v-model="editCharacterDraft.name" required maxlength="100" autofocus /></label>
          <label><span>别名</span><input v-model="editCharacterDraft.aliases" maxlength="500" placeholder="使用逗号分隔" /></label>
          <label class="wide"><span>角色简介 *</span><textarea v-model="editCharacterDraft.description" required maxlength="3000"></textarea></label>
          <label v-if="editCharacterDraft.identitySource !== 'ARK_PRESET'" class="wide"><span>形象描述</span><textarea v-model="editCharacterDraft.identityPrompt" maxlength="3000"></textarea></label>
          <p v-if="error" class="create-project-error wide">{{ error }}</p>
          <footer class="wide"><button type="button" @click="closeEditCharacter">取消</button><button class="primary" :disabled="savingCharacterId || editingImageAction || !editCharacterDraft.name.trim() || !editCharacterDraft.description.trim()" type="submit">{{ savingCharacterId ? '正在保存…' : '保存' }}</button></footer>
        </form>
      </section>
    </div>

    <div v-if="deleteCandidate" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel character-delete-panel" role="dialog" aria-modal="true" aria-labelledby="delete-character-title">
        <header><div><h2 id="delete-character-title">删除角色</h2></div><button type="button" aria-label="关闭删除角色弹窗" :disabled="Boolean(deletingCharacterId)" @click="deleteCandidate = null"><StoryCloseIcon /></button></header>
        <div class="character-delete-content"><strong>{{ deleteCandidate.name }}</strong><p>删除后，使用该角色的项目需要重新选角。角色版本和本地素材记录将一并删除。</p></div>
        <footer><button type="button" :disabled="Boolean(deletingCharacterId)" @click="deleteCandidate = null">取消</button><button class="danger" type="button" :disabled="Boolean(deletingCharacterId)" @click="deleteCharacter">{{ deletingCharacterId ? '正在删除…' : '确认删除' }}</button></footer>
      </section>
    </div>

    <div v-if="showBatchAssetConfirm" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel batch-asset-panel" role="dialog" aria-modal="true" aria-labelledby="batch-asset-title">
        <header><div><h2 id="batch-asset-title">创建所有私域素材</h2></div><button type="button" aria-label="关闭批量创建弹窗" @click="showBatchAssetConfirm = false"><StoryCloseIcon /></button></header>
        <div class="batch-asset-content">
          <p>将为所有已设为当前版本且具备角色图的 AI 虚构角色创建方舟私域素材。</p>
          <strong class="batch-asset-account">{{ currentArkAccountLabel }}</strong>
          <dl>
            <div class="primary"><dt>本次创建</dt><dd>{{ batchAssetSummary.eligible }}</dd></div>
            <div><dt>已可用</dt><dd>{{ batchAssetSummary.ready }}</dd></div>
            <div><dt>审核中</dt><dd>{{ batchAssetSummary.processing }}</dd></div>
            <div><dt>未准备好</dt><dd>{{ batchAssetSummary.notReady }}</dd></div>
          </dl>
          <small>真人角色、方舟预置角色、当前账号已有素材及审核中的角色不会重复提交。</small>
        </div>
        <footer><button type="button" @click="showBatchAssetConfirm = false">取消</button><button class="primary" type="button" :disabled="!batchAssetSummary.eligible" @click="createAllVirtualAssets">{{ batchAssetSummary.eligible ? `确认创建 ${batchAssetSummary.eligible} 个` : '暂无可创建角色' }}</button></footer>
      </section>
    </div>

    <StoryTaskStatus v-if="activeJob && ['PENDING','RUNNING'].includes(activeJob.status) && !error && !notice" :job="activeJob" title="角色任务" />
    <ImagePreviewModal v-if="imagePreview" v-bind="imagePreview" @close="imagePreview = null" />
  </main>
</template>
