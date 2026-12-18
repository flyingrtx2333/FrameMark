<script setup>
import AssetFavoriteButton from '@/components/AssetFavoriteButton.vue'
import { isFavorite } from '@/composables/assetFavorites.js'
import StoryTaskStatus from '@/components/StoryTaskStatus.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import CharacterModels from '@/components/CharacterModels.vue'
import CharacterLibraryToolbar from '@/components/CharacterLibraryToolbar.vue'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { authApi, clearStorySession, storyApi, storySession } from '@/api/story.js'
import { waitForJob, waitForJobs, requireCompleted, jobPending } from '@/api/jobs.js'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import ProjectWorkspaceNav from '@/components/ProjectWorkspaceNav.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import StorySelect from '@/components/StorySelect.vue'
import { roleLabel } from '@/utils/labels.js'
import { useLibrarySelection } from '@/composables/useLibrarySelection.js'
import CharacterDuplicateModal from '@/components/CharacterDuplicateModal.vue'

const router = useRouter()
const route = useRoute()
const loading = ref(true)
const creating = ref(false)
const showCreate = ref(false)
const importingPreset = ref(false)
const uploadingPresetPreview = ref(false)
const showPresetImport = ref(false)
const showBatchAssetConfirm = ref(false)
const showDuplicates = ref(false)
const activeLibrary = ref('owned')
const assetScope = ref(['mine','project','preset'].includes(route.query.scope) ? route.query.scope : route.query.project ? 'project' : 'mine')
activeLibrary.value = assetScope.value === 'preset' ? 'preset' : 'owned'
const error = ref('')
const notice = ref('')
const keyword = ref('')
const favoritesOnly = ref(false)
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
const { selecting, selectedIds, selectedCount, isSelected, toggleSelect, toggleSelectAll, toggleSelectGroup, setSelecting, deleteSelected } = useLibrarySelection()
const completedProjectIds = computed(() => new Set(projects.value.filter(p => (p.production_status || p.status) === 'COMPLETED').map(p => p.id)))
const unreferencedCharacterIds = computed(() => characterCards.value.filter(({ character }) => !character.projects?.length).map(({ character }) => character.id))
const completedProjectCharacterIds = computed(() => characterCards.value.filter(({ character }) => character.projects?.length && character.projects.every(p => completedProjectIds.value.has(p.id))).map(({ character }) => character.id))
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
    if (favoritesOnly.value && !isFavorite('character', character.id)) return false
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
const characterCards = computed(() => visibleCharacters.value.map(character => ({
  character,
  version: character.versions?.[0],
  preset: character.identity_source === 'ARK_PRESET',
})))
const ownedCharacterCount = computed(() => characters.value.filter((character) => character.identity_source !== 'ARK_PRESET').length)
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
    storyApi.projectNavigation(),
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
      imageStyle: latest.image_style,
    })
    await reloadCharacters()
    notice.value = `已创建 ${character.name} 的新版本`
  } catch (requestError) {
    error.value = requestError.message
  }
}

function openDeleteCharacter(character) { error.value = ''; deleteCandidate.value = character }
function openBulkDelete() { if (selectedCount.value) { error.value = ''; deleteCandidate.value = { ids: [...selectedIds.value], name: `已选 ${selectedCount.value} 个角色` } } }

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
    imageStyle: latest?.image_style,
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
    imageStyle: draft.imageStyle,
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
    await pollJob(await storyApi.generateCharacterView(version.id, 'turnaround', projectFilter.value === 'all' ? undefined : projectFilter.value))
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
  const target = deleteCandidate.value
  if (!target || deletingCharacterId.value) return
  const ids = target.ids || [target.id]
  deletingCharacterId.value = ids[0] || 'bulk'
  error.value = ''
  notice.value = ''
  try {
    const { deleted, unbound } = await deleteSelected(ids, (id) => storyApi.deleteCharacter(id))
    deleteCandidate.value = null
    if (target.ids) setSelecting(false)
    await reloadCharacters()
    notice.value = target.ids ? `已删除 ${deleted} 个角色${unbound ? `，${unbound} 个项目需要重新选角` : ''}` : (unbound ? `角色已删除，${unbound} 个项目需要重新选角` : '角色已删除')
  } catch (requestError) {
    await reloadCharacters().catch(() => {})
    error.value = requestError.message
  } finally {
    deletingCharacterId.value = ''
  }
}

const lifetime = new AbortController()
onBeforeUnmount(() => lifetime.abort())
async function pollJob(job) {
  const result = await waitForJob(job, {signal:lifetime.signal, onUpdate(next) { activeJob.value = next }})
  if (!result) return
  requireCompleted(result,'图片生成失败')
  await reloadCharacters()
  notice.value = activeJob.value.message || '参考图已生成'
}

async function generateCharacterView(version) {
  if (jobRunning.value) return
  error.value = ''
  notice.value = ''
  try {
    await pollJob(await storyApi.generateCharacterView(version.id, 'turnaround', projectFilter.value === 'all' ? undefined : projectFilter.value))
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
  const jobs = await waitForJobs(initialJobs, {
    signal:lifetime.signal, interval:1400,
    onUpdate(rows) {
      const completed = rows.filter(job => !jobPending(job)).length
      activeJob.value = {
        status:'RUNNING', progress:Math.round(completed / rows.length * 100),
        message:`正在创建私域素材 ${completed}/${rows.length}`,
      }
    },
  })
  if (!jobs) return
  const failed = jobs.filter(job => job.status !== 'DONE')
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
    if (failedCount == null) return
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
      <div class="library-content"><AssetLibraryNav />
        <CharacterModels v-if="route.query.dimension === '3d'" v-model:project="projectFilter" :characters="characters" :projects="projects" />
        <template v-else>
        <CharacterLibraryToolbar v-model:project="projectFilter" v-model:keyword="keyword" v-model:favorites="favoritesOnly" :options="projectFilterOptions">
          <button v-if="characterCards.length" class="character-select-toggle" type="button" @click="showDuplicates = true">查重合并</button>
          <button v-if="characterCards.length" class="character-select-toggle" :class="{ active: selecting }" type="button" @click="setSelecting(!selecting)">{{ selecting ? '完成' : '多选' }}</button>
          <button class="new-project-button" type="button" @click="openCreate"><b aria-hidden="true">＋</b><span>新建角色</span></button>
        </CharacterLibraryToolbar>
        <header class="library-heading character-library-heading">
          <div><h1>角色库</h1></div>
          <div class="library-stat"><span>角色</span><strong>{{ ownedCharacterCount }}</strong></div>
          <div class="library-stat"><span>当前版本</span><strong>{{ currentVersionCount }}</strong></div>
        </header>
        <div v-if="error && !showCreate && !showPresetImport && !editCharacterDraft && !deleteCandidate" class="library-error"><span>!</span>{{ error }}<button type="button" @click="load">重试</button></div>
        <div v-else-if="notice" class="library-notice"><span>✓</span>{{ notice }}<button type="button" aria-label="关闭提示" @click="notice = ''"><StoryCloseIcon /></button></div>
        <StoryLoading v-if="loading" compact message="正在读取角色库" />
        <div v-if="selecting && characterCards.length" class="library-bulk-bar"><button type="button" @click="toggleSelectAll(characterCards.map(c => c.character.id))">{{ characterCards.every(c => isSelected(c.character.id)) ? '取消全选' : '全选' }}</button><button type="button" :disabled="!completedProjectCharacterIds.length" @click="toggleSelectGroup(completedProjectCharacterIds)">已完成项目 ({{ completedProjectCharacterIds.length }})</button><button type="button" :disabled="!unreferencedCharacterIds.length" @click="toggleSelectGroup(unreferencedCharacterIds)">未引用角色 ({{ unreferencedCharacterIds.length }})</button><span>已选 {{ selectedCount }} / {{ characterCards.length }} 个</span><button class="danger" type="button" :disabled="!selectedCount || jobRunning || Boolean(deletingCharacterId)" @click="openBulkDelete">删除所选 ({{ selectedCount }})</button></div>
        <section v-if="characterCards.length" class="character-library-grid">
          <article v-for="({ character, version, preset }, index) in characterCards" :key="character.id" class="character-card asset-favorite-card" :class="{ 'is-selected': selecting && isSelected(character.id) }">
            <div class="character-card__stage" @click="selecting && toggleSelect(character.id)">
              <button v-if="version?.face_url" class="character-card__media image-preview-trigger" type="button"
                :aria-label="selecting ? `选择 ${character.name}` : `查看角色图 ${character.name}`"
                @click.stop="selecting ? toggleSelect(character.id) : openImagePreview(version.face_url, character.name, preset ? '方舟预置形象' : '角色标准图', version.version_no)">
                <img :src="characterThumbnailUrl(character, version)" :alt="character.name"
                  :loading="index < 4 ? 'eager' : 'lazy'" :fetchpriority="index < 2 ? 'high' : 'auto'"
                  decoding="async" @error="handleCharacterThumbnailError(character)" />
              </button>
              <label v-else-if="version && !preset && version.status !== 'LOCKED' && !selecting" class="character-card__media character-card__placeholder character-card__upload">
                <WorkbenchIcon name="image" />
                <span>上传角色图</span>
                <input type="file" accept="image/*" :disabled="jobRunning" @change="uploadCharacterView(version, 'face', $event)" />
              </label>
              <div v-else class="character-card__media character-card__placeholder">
                <WorkbenchIcon name="image" />
                <span>暂无角色图</span>
              </div>
              <span v-if="selecting" class="character-card__check" :class="{ checked: isSelected(character.id) }" aria-hidden="true">{{ isSelected(character.id) ? '✓' : '' }}</span>
              <div v-if="version && !selecting" class="character-card__badges"><span>V{{ version.version_no }}</span><span class="character-card__status" :class="{ locked: version.status === 'LOCKED' }">{{ characterVersionStatusLabel(version.status) }}</span></div>
              <div v-if="!selecting" class="character-card__corner-tools"><button type="button" :disabled="jobRunning || savingCharacterId === character.id" aria-label="编辑角色" title="编辑角色" @click="openEditCharacter(character)"><WorkbenchIcon name="edit" /></button><button type="button" class="danger" :disabled="jobRunning || deletingCharacterId === character.id" aria-label="删除角色" title="删除角色" @click="openDeleteCharacter(character)"><WorkbenchIcon name="trash" /></button><AssetFavoriteButton kind="character" :asset-id="character.id" :title="character.name" /></div>
              <div class="character-card__caption"><h3 :title="character.name">{{ character.name }}</h3><span v-if="preset">方舟预置</span><span v-else-if="version?.role_type">{{ roleLabel(version.role_type) }}</span></div>
            </div>

            <div v-if="(preset && version?.ark_asset?.provider_asset_id) || character.projects?.length || (version && !preset && version.status !== 'LOCKED')" class="character-card__content">
              <code v-if="preset && version?.ark_asset?.provider_asset_id" class="character-card__asset-id" :title="version.ark_asset.provider_asset_id">{{ version.ark_asset.provider_asset_id }}</code>
              <div v-if="character.projects?.length" class="character-card__projects">
                <span v-for="project in character.projects.slice(0, 2)" :key="project.id" :title="project.title">{{ project.title }}</span>
                <b v-if="character.projects.length > 2">+{{ character.projects.length - 2 }}</b>
              </div>
              <footer v-if="version && !preset && version.status !== 'LOCKED'" class="character-card__actions">
                <label v-if="version.face_url" class="character-card__upload">
                  更换图<input type="file" accept="image/*" :disabled="jobRunning" @change="uploadCharacterView(version, 'face', $event)" />
                </label>
                <button type="button" :disabled="jobRunning" @click="generateCharacterView(version)">生成三视图</button>
                <button class="character-card__set-current" type="button" :disabled="jobRunning || !version.face_url" @click="lockCharacter(version)">设为当前版本</button>
              </footer>
            </div>
          </article>
        </section>
        <section v-else class="library-empty"><h2>{{ favoritesOnly ? '没有匹配的收藏角色' : keyword || projectFilter !== 'all' ? '没有匹配的角色' : (activeLibrary === 'preset' ? '尚未导入预置角色' : '角色库为空') }}</h2><button v-if="!favoritesOnly && !keyword && projectFilter === 'all'" class="primary" type="button" @click="activeLibrary === 'preset' ? openPresetImport() : openCreate()">{{ activeLibrary === 'preset' ? '导入预置角色' : '新建角色' }}</button></section>
        </template>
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
                <button v-if="editCharacterDraft.identitySource !== 'ARK_PRESET'" type="button" :disabled="savingCharacterId || editingImageAction || !editCharacterDraft.description.trim()" @click="regenerateEditedCharacter">{{ editingImageAction === 'generate' ? '生成中…' : '重做三视图' }}</button>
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
        <header><div><h2 id="delete-character-title">{{ deleteCandidate.ids ? '删除所选角色' : '删除角色' }}</h2></div><button type="button" aria-label="关闭删除角色弹窗" :disabled="Boolean(deletingCharacterId)" @click="deleteCandidate = null"><StoryCloseIcon /></button></header>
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

    <CharacterDuplicateModal v-if="showDuplicates" @close="showDuplicates = false" @merged="async (msg) => { notice = msg; await reloadCharacters() }" />
    <StoryTaskStatus v-if="activeJob && ['PENDING','RUNNING'].includes(activeJob.status) && !error && !notice" :job="activeJob" title="角色任务" />
    <ImagePreviewModal v-if="imagePreview" v-bind="imagePreview" @close="imagePreview = null" />
  </main>
</template>
