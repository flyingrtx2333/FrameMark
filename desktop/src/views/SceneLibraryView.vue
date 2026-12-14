<script setup>
import AssetFavoriteButton from '@/components/AssetFavoriteButton.vue'
import { isFavorite } from '@/composables/assetFavorites.js'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { authApi, clearStorySession, storyApi, storySession } from '@/api/story.js'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import ProjectWorkspaceNav from '@/components/ProjectWorkspaceNav.vue'
import SceneGenerationModal from '@/components/SceneGenerationModal.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import StorySelect from '@/components/StorySelect.vue'

const router = useRouter()
const route = useRoute()
const loading = ref(true)
const creating = ref(false)
const showCreate = ref(false)
const showAiCreate = ref(false)
const error = ref('')
const notice = ref('')
const keyword = ref('')
const favoritesOnly = ref(false)
const assetScope = ref(route.query.scope === 'project' || route.query.project ? 'project' : 'mine')
function selectAssetScope(scope) { assetScope.value = scope; projectFilter.value = 'all'; router.replace({ query: { ...route.query, project: undefined, scope } }) }
const projectFilter = ref(String(route.query.project || 'all'))
const scenes = ref([])
const projects = ref([])
const user = ref(storySession())
const imagePreview = ref(null)
const editDraft = ref(null)
const sceneRegenerator = ref(null)
const savingId = ref('')
const deleteCandidate = ref(null)
const deletingId = ref('')
const newScene = ref(defaultScene())
const newSceneFile = ref(null)
const newScenePreviewUrl = ref('')
const newSceneDragging = ref(false)
const editSceneFile = ref(null)
const editScenePreviewUrl = ref('')
const editSceneDragging = ref(false)
const sceneLibraryDragging = ref(false)
const thumbnailFallbackIds = ref([])
let loadRequestId = 0

const canCreate = computed(() => newScene.value.name.trim() && newSceneFile.value && !creating.value)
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
const visibleScenes = computed(() => scenes.value.filter((scene) => {
  if (favoritesOnly.value && !isFavorite('scene', scene.id)) return false
  const usages = Array.isArray(scene.projects) ? scene.projects : []
  if (projectFilter.value === 'unassigned') return usages.length === 0
  if (projectFilter.value !== 'all') return usages.some((project) => project.id === projectFilter.value)
  return assetScope.value !== 'project' || usages.length > 0
}))

onMounted(() => {
  load({ showLoading: true })
  window.addEventListener('dragend', resetSceneLibraryDrag)
  window.addEventListener('drop', resetSceneLibraryDrag)
})
onBeforeUnmount(() => {
  clearNewScenePreview()
  clearEditScenePreview()
  window.removeEventListener('dragend', resetSceneLibraryDrag)
  window.removeEventListener('drop', resetSceneLibraryDrag)
})

function defaultScene() {
  return {
    name: '',
    description: '',
    prompt: '',
    aspectRatio: '9:16',
  }
}

async function load({ showLoading = false } = {}) {
  const requestId = ++loadRequestId
  if (showLoading) loading.value = true
  error.value = ''
  void authApi.me().then((profile) => {
    if (requestId === loadRequestId) user.value = profile
  }).catch(() => {})
  try {
    const [scenesResult, projectsResult] = await Promise.allSettled([
      storyApi.sceneLibrary(keyword.value.trim()),
      storyApi.projectNavigation(),
    ])
    if (requestId !== loadRequestId) return
    if (projectsResult.status === 'fulfilled') projects.value = projectsResult.value
    if (scenesResult.status === 'fulfilled') {
      scenes.value = scenesResult.value
    } else {
      error.value = scenesResult.reason?.message || '读取场景库失败'
    }
  } finally {
    if (showLoading && requestId === loadRequestId) loading.value = false
  }
}

function openCreate() {
  clearNewScenePreview()
  newScene.value = defaultScene()
  newSceneFile.value = null
  newSceneDragging.value = false
  error.value = ''
  showCreate.value = true
}

function openAiCreate() {
  error.value = ''
  notice.value = ''
  showAiCreate.value = true
}

async function handleAiSceneCreated() {
  const regenerated = Boolean(sceneRegenerator.value)
  showAiCreate.value = false
  sceneRegenerator.value = null
  await load()
  notice.value = regenerated ? '场景新版本已确认入库' : '场景图片已确认入库'
}

function closeCreate() {
  if (creating.value) return
  showCreate.value = false
  clearNewScenePreview()
  newSceneFile.value = null
  newSceneDragging.value = false
}

function clearNewScenePreview() {
  if (newScenePreviewUrl.value) URL.revokeObjectURL(newScenePreviewUrl.value)
  newScenePreviewUrl.value = ''
}

function clearEditScenePreview() {
  if (editScenePreviewUrl.value) URL.revokeObjectURL(editScenePreviewUrl.value)
  editScenePreviewUrl.value = ''
  editSceneFile.value = null
  editSceneDragging.value = false
}

function sceneImageFileError(file) {
  if (!file?.type?.startsWith('image/')) return '请选择图片文件'
  if (file.size > 10 * 1024 * 1024) return '图片不能超过 10 MB'
  return ''
}

function applyNewSceneImage(file) {
  const fileError = sceneImageFileError(file)
  if (fileError) {
    error.value = fileError
    return
  }

  clearNewScenePreview()
  error.value = ''
  newSceneFile.value = file
  newScenePreviewUrl.value = URL.createObjectURL(file)

  const image = new Image()
  image.onload = () => {
    newScene.value.aspectRatio = image.naturalWidth >= image.naturalHeight ? '16:9' : '9:16'
  }
  image.src = newScenePreviewUrl.value
}

function selectNewSceneImage(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (file) applyNewSceneImage(file)
}

function startNewSceneDrag() {
  if (!creating.value) newSceneDragging.value = true
}

function dropNewSceneImage(event) {
  newSceneDragging.value = false
  if (creating.value) return
  const file = event.dataTransfer?.files?.[0]
  if (file) applyNewSceneImage(file)
}

function leaveNewSceneDropzone(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) newSceneDragging.value = false
}

function sceneLibraryHasFiles(event) {
  return Array.from(event.dataTransfer?.types || []).includes('Files')
}

function startSceneLibraryDrag(event) {
  if (showCreate.value || showAiCreate.value || editDraft.value || !sceneLibraryHasFiles(event)) return
  sceneLibraryDragging.value = true
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function leaveSceneLibraryDropzone(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) sceneLibraryDragging.value = false
}

function resetSceneLibraryDrag() {
  sceneLibraryDragging.value = false
}

function dropSceneOnLibrary(event) {
  sceneLibraryDragging.value = false
  if (showCreate.value || showAiCreate.value || editDraft.value) return
  const file = event.dataTransfer?.files?.[0]
  if (!file) return
  openCreate()
  applyNewSceneImage(file)
}

function formatFileSize(size) {
  return size >= 1024 * 1024
    ? `${(size / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(size / 1024))} KB`
}

function openImagePreview(scene, version) {
  if (!version.reference_url) return
  imagePreview.value = {
    src: version.reference_url,
    title: scene.name,
    meta: '场景参考图',
  }
}

function sceneImage(scene) {
  return (scene.versions || []).filter(version=>version.status==='LOCKED' && version.reference_url)
    .sort((a,b)=>b.version_no-a.version_no)[0] || null
}

function sceneCardRatioClass(scene) {
  const ratio = sceneImage(scene)?.aspect_ratio
  if (ratio === '9:16') return 'ratio-9-16'
  if (ratio === '16:9') return 'ratio-16-9'
  return 'ratio-4-3'
}

function sceneThumbnailUrl(scene, version) {
  const original = String(version?.reference_url || '').trim()
  if (!original || thumbnailFallbackIds.value.includes(scene.id)) return original
  const provided = String(version?.thumbnail_url || '').trim()
  if (provided) return provided
  if (original.includes('imageMogr2/') || /[?&](q-sign-|x-amz-signature|signature=)/i.test(original)) return original
  const rule = 'imageMogr2/thumbnail/720x/format/webp/quality/82/strip/ignore-error/1'
  return `${original}${original.includes('?') ? '&' : '?'}${rule}`
}

function handleSceneThumbnailError(scene) {
  if (!thumbnailFallbackIds.value.includes(scene.id)) {
    thumbnailFallbackIds.value = [...thumbnailFallbackIds.value, scene.id]
  }
}

async function createScene() {
  if (!canCreate.value) return
  creating.value = true
  error.value = ''
  try {
    const media = await storyApi.uploadMedia(newSceneFile.value, 'scene_reference')
    const scenePrompt = newScene.value.prompt.trim()
      || '以已上传的场景参考图为准，保持空间布局、陈设、光线、色调和材质一致。'
    await storyApi.createLibraryScene({
      ...newScene.value,
      name: newScene.value.name.trim(),
      description: newScene.value.description.trim(),
      prompt: scenePrompt,
      referenceUrl: media.url,
      source: 'UPLOAD',
    })
    showCreate.value = false
    clearNewScenePreview()
    newSceneFile.value = null
    await load()
    notice.value = '场景图片已上传'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    creating.value = false
  }
}

function openEdit(scene) {
  error.value = ''
  clearEditScenePreview()
  const version = sceneImage(scene)
  editDraft.value = {
    id: scene.id,
    name: scene.name,
    description: scene.description || '',
    prompt: version?.prompt || '',
    aspectRatio: version?.aspect_ratio || '9:16',
    imageUrl: version?.reference_url || '',
    versionNo: version?.version_no || 1,
  }
}

function closeEdit() {
  editDraft.value = null
  clearEditScenePreview()
}

function applyEditSceneImage(file) {
  const fileError = sceneImageFileError(file)
  if (fileError) {
    error.value = fileError
    return
  }
  if (!editDraft.value) return

  clearEditScenePreview()
  error.value = ''
  editSceneFile.value = file
  editScenePreviewUrl.value = URL.createObjectURL(file)
  editDraft.value.imageUrl = editScenePreviewUrl.value

  const image = new Image()
  image.onload = () => {
    if (editDraft.value) editDraft.value.aspectRatio = image.naturalWidth >= image.naturalHeight ? '16:9' : '9:16'
  }
  image.src = editScenePreviewUrl.value
}

function selectEditSceneImage(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (file) applyEditSceneImage(file)
}

function dropEditSceneImage(event) {
  editSceneDragging.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) applyEditSceneImage(file)
}

function leaveEditSceneDropzone(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) editSceneDragging.value = false
}

async function saveScene() {
  const draft = editDraft.value
  if (!draft || savingId.value || !draft.name.trim()) return
  savingId.value = draft.id
  error.value = ''
  try {
    if (editSceneFile.value) {
      const media = await storyApi.uploadMedia(editSceneFile.value, 'scene_reference')
      const version = await storyApi.createSceneVersion(draft.id, {
        prompt: draft.prompt.trim() || '以已上传的场景参考图为准，保持空间布局、陈设、光线、色调和材质一致。',
        referenceUrl: media.url,
        aspectRatio: draft.aspectRatio,
        source: 'UPLOAD',
      })
      await storyApi.lockScene(version.id)
    }
    await storyApi.updateLibraryScene(draft.id, {
      name: draft.name.trim(),
      description: draft.description.trim(),
    })
    editDraft.value = null
    const imageReplaced = Boolean(editSceneFile.value)
    clearEditScenePreview()
    await load()
    notice.value = imageReplaced ? '场景图片和资料已更新' : '场景资料已保存'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    savingId.value = ''
  }
}

async function regenerateScene() {
  const draft = editDraft.value
  if (!draft || savingId.value || !draft.name.trim() || !draft.prompt.trim()) return
  savingId.value = draft.id
  error.value = ''
  try {
    await storyApi.updateLibraryScene(draft.id, {
      name: draft.name.trim(),
      description: draft.description.trim(),
    })
    sceneRegenerator.value = { ...draft }
    editDraft.value = null
    clearEditScenePreview()
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    savingId.value = ''
  }
}

async function deleteScene() {
  const scene = deleteCandidate.value
  if (!scene || deletingId.value) return
  deletingId.value = scene.id
  error.value = ''
  try {
    const result = await storyApi.deleteLibraryScene(scene.id)
    deleteCandidate.value = null
    await load()
    notice.value = Number(result.unboundSegmentCount || 0)
      ? `场景已删除，${result.unboundSegmentCount} 个分镜已解除绑定`
      : '场景已删除'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    deletingId.value = ''
  }
}

function logout() {
  clearStorySession()
  router.replace({ name: 'home' })
}
</script>

<template>
  <main class="library-page style-library-page scene-library-page app-chrome-page" :class="{ 'has-project-workspace-nav': workspaceProject }">
    <StoryAppChrome :tenant-name="user.tenant_name" :current-project-id="workspaceProject?.id || ''" @logout="logout">
      <template v-if="workspaceProject" #center>
        <ProjectWorkspaceNav
          :project-id="String(workspaceProject.id)"
          :project-title="workspaceProject.title"
          :episode-id="String(workspaceProject.first_episode_id || '')"
        />
      </template>
    </StoryAppChrome>

    <section
      class="library-main"
      :class="{ 'is-scene-file-dragging': sceneLibraryDragging }"
      @dragenter.prevent="startSceneLibraryDrag"
      @dragover.prevent="startSceneLibraryDrag"
      @dragleave.prevent="leaveSceneLibraryDropzone"
      @drop.prevent="dropSceneOnLibrary"
    >
      <div v-if="sceneLibraryDragging" class="scene-library-page-drop" aria-hidden="true"><b>＋</b><strong>松开即可上传场景图片</strong><span>支持 JPG、PNG、WebP，最大 10 MB</span></div>
      <div class="library-content"><AssetLibraryNav />
        <header class="library-topbar">
          <div class="scene-library-topbar-filter">
            <StorySelect class="scene-library-desktop-filter" v-model="projectFilter" aria-label="按项目筛选场景" :options="projectFilterOptions" />
            <div class="scene-library-mobile-filter" :class="{ active: projectFilter !== 'all' }">
              <StorySelect class="scene-library-mobile-filter-select" v-model="projectFilter" aria-label="按项目筛选场景" :menu-min-width="240" :options="projectFilterOptions" />
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
              <i v-if="projectFilter !== 'all'" aria-hidden="true"></i>
            </div>
          </div>
          <button class="asset-favorite-filter" type="button" :aria-pressed="favoritesOnly" @click="favoritesOnly = !favoritesOnly">收藏</button>
          <form @submit.prevent="load"><span>⌕</span><input v-model="keyword" placeholder="搜索场景名称" /><button type="submit">搜索</button></form>
          <div class="library-topbar-actions"><button type="button" @click="openCreate"><span>上传场景</span></button><button class="new-project-button" type="button" @click="openAiCreate"><b aria-hidden="true">＋</b><span>AI 生成场景</span></button></div>
        </header>
        <header class="library-heading style-library-heading">
          <div><h1>场景库</h1></div>
          <div class="library-stat"><span>场景</span><strong>{{ scenes.length }}</strong></div>
        </header>

        <div v-if="error && !showCreate && !showAiCreate && !sceneRegenerator && !editDraft && !deleteCandidate" class="library-error"><span>!</span>{{ error }}<button type="button" @click="load({ showLoading: true })">重试</button></div>
        <div v-else-if="notice" class="library-notice"><span>✓</span>{{ notice }}<button type="button" aria-label="关闭提示" @click="notice = ''"><StoryCloseIcon /></button></div>
        <StoryLoading v-if="loading" compact message="正在读取场景库" />
        <section v-else-if="visibleScenes.length" class="style-library-grid">
          <article v-for="(scene, sceneIndex) in visibleScenes" :key="scene.id" class="style-library-card scene-library-card asset-favorite-card" :class="sceneCardRatioClass(scene)">
              <AssetFavoriteButton kind="scene" :asset-id="scene.id" :title="scene.name" />
              <button class="style-library-preview image-preview-trigger" type="button" :disabled="!sceneImage(scene)" @click="openImagePreview(scene, sceneImage(scene))">
                <img v-if="sceneImage(scene)" :src="sceneThumbnailUrl(scene, sceneImage(scene))" :alt="scene.name" :loading="sceneIndex < 6 ? 'eager' : 'lazy'" :fetchpriority="sceneIndex < 3 ? 'high' : 'auto'" decoding="async" @error="handleSceneThumbnailError(scene)" />
                <span v-if="!sceneImage(scene)">场景图尚未生成</span>
              </button>
              <div class="scene-library-overlay">
                <div class="scene-library-overlay__title"><h3>{{ scene.name }}</h3></div>
                <p v-if="scene.description" class="scene-library-overlay__description">{{ scene.description }}</p>
                <div v-if="scene.projects?.length" class="scene-library-overlay__projects"><span v-for="project in scene.projects.slice(0, 2)" :key="project.id">{{ project.title }}</span><b v-if="scene.projects.length > 2">+{{ scene.projects.length - 2 }}</b></div>
              </div>
              <div class="scene-library-overlay__actions"><button type="button" aria-label="编辑场景" title="编辑场景" @click.stop="openEdit(scene)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 4.2-1 10.5-10.5a2.1 2.1 0 0 0-3-3L5.2 16 4 20Z" /><path d="m14.5 6.5 3 3" /></svg><span>编辑</span></button><button class="danger" type="button" aria-label="删除场景" title="删除场景" @click.stop="deleteCandidate = scene"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5" /></svg><span>删除</span></button></div>
          </article>
        </section>
        <section v-else class="library-empty"><h2>{{ favoritesOnly ? '没有匹配的收藏场景' : keyword || projectFilter !== 'all' ? '没有匹配的场景' : '场景库为空' }}</h2><div v-if="!favoritesOnly && !keyword && projectFilter === 'all'" class="library-empty-actions"><button type="button" @click="openCreate">上传场景</button><button class="primary" type="button" @click="openAiCreate">AI 生成场景</button></div></section>
      </div>
    </section>

    <div v-if="showCreate" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel create-style-panel create-scene-panel" role="dialog" aria-modal="true" aria-labelledby="create-scene-title">
        <header><div><h2 id="create-scene-title">上传场景</h2></div><button type="button" aria-label="关闭上传场景弹窗" :disabled="creating" @click="closeCreate"><StoryCloseIcon /></button></header>
        <form @submit.prevent="createScene">
          <label
            class="scene-upload-field wide"
            :class="{ 'is-dragging': newSceneDragging, 'has-pending-file': newSceneFile }"
            @dragenter.prevent="startNewSceneDrag"
            @dragover.prevent="startNewSceneDrag"
            @dragleave.prevent="leaveNewSceneDropzone"
            @drop.prevent="dropNewSceneImage"
          >
            <span>场景图片 *</span>
            <input type="file" accept="image/*" :disabled="creating" @change="selectNewSceneImage" />
            <span v-if="newScenePreviewUrl" class="scene-upload-preview">
              <img :src="newScenePreviewUrl" alt="待上传场景预览" />
              <b>{{ newSceneDragging ? '松开即可更换' : '点击或拖入图片更换' }}</b>
            </span>
            <span v-else class="scene-upload-empty"><b>＋</b><strong>{{ newSceneDragging ? '松开即可添加' : '点击选择或拖入图片' }}</strong><small>支持 JPG、PNG、WebP，最大 10 MB</small></span>
            <small v-if="newSceneFile" class="scene-upload-file">{{ newSceneFile.name }} · {{ formatFileSize(newSceneFile.size) }}</small>
          </label>
          <label><span>场景名称 *</span><input v-model="newScene.name" maxlength="120" placeholder="例如：雨夜地铁站台" autofocus /></label>
          <label><span>场景简介（选填）</span><input v-model="newScene.description" maxlength="1000" placeholder="地点、时间或用途" /></label>
          <p v-if="error" class="create-project-error wide">{{ error }}</p>
          <footer class="wide"><button type="button" :disabled="creating" @click="closeCreate">取消</button><button class="primary" :disabled="!canCreate" type="submit">{{ creating ? '正在上传…' : '上传并创建' }}</button></footer>
        </form>
      </section>
    </div>

    <div v-if="editDraft" class="create-project-layer" tabindex="-1" @keydown.esc="closeEdit">
      <div class="create-project-backdrop" aria-hidden="true" @click="closeEdit"></div>
      <section class="create-project-panel library-edit-panel scene-edit-panel" role="dialog" aria-modal="true" aria-labelledby="edit-scene-title">
        <header><div><h2 id="edit-scene-title">编辑场景</h2></div><button type="button" aria-label="关闭编辑场景弹窗" @click="closeEdit"><StoryCloseIcon /></button></header>
        <form @submit.prevent="saveScene">
          <div
            class="scene-edit-upload-field wide"
            :class="{ 'is-dragging': editSceneDragging, 'has-pending-file': editSceneFile }"
            @dragenter.prevent="editSceneDragging = true"
            @dragover.prevent="editSceneDragging = true"
            @dragleave.prevent="leaveEditSceneDropzone"
            @drop.prevent="dropEditSceneImage"
          >
            <div class="scene-edit-upload-heading">
              <span>场景图片</span>
              <button v-if="editDraft.imageUrl" type="button" @click="imagePreview = { src: editDraft.imageUrl, title: editDraft.name, meta: editSceneFile ? '待替换图片' : `第 ${editDraft.versionNo} 版` }">查看大图</button>
            </div>
            <label class="scene-edit-dropzone" :class="`ratio-${editDraft.aspectRatio.replace(':', '-')}`">
              <input type="file" accept="image/*" :disabled="Boolean(savingId)" @change="selectEditSceneImage" />
              <img v-if="editDraft.imageUrl" :src="editDraft.imageUrl" :alt="`${editDraft.name}场景图预览`" />
              <span v-else class="scene-edit-dropzone-empty"><b>＋</b><strong>选择场景图片</strong></span>
              <span class="scene-edit-dropzone-action">{{ editSceneDragging ? '松开即可替换' : (editSceneFile ? '已选择新图片，再次点击可更换' : '点击选择或拖入图片替换') }}</span>
            </label>
            <small v-if="editSceneFile" class="scene-edit-upload-file">{{ editSceneFile.name }} · {{ formatFileSize(editSceneFile.size) }}</small>
            <small v-else class="scene-edit-upload-file">支持 JPG、PNG、WebP，最大 10 MB</small>
          </div>
          <label class="wide"><span>场景名称 *</span><input v-model="editDraft.name" required maxlength="120" autofocus /></label>
          <label class="wide"><span>场景简介</span><textarea v-model="editDraft.description" maxlength="1000" placeholder="地点、时间、空间用途和环境特点"></textarea></label>
          <label class="wide"><span>图片生成提示词</span><textarea v-model="editDraft.prompt" maxlength="3000" placeholder="用于重新生成场景图片"></textarea></label>
          <p v-if="error" class="create-project-error wide">{{ error }}</p>
          <footer class="wide"><button type="button" @click="closeEdit">取消</button><button type="button" :disabled="savingId || !editDraft.name.trim() || !editDraft.prompt.trim()" @click="regenerateScene">AI 重新生成</button><button class="primary" :disabled="savingId || !editDraft.name.trim()" type="submit">{{ savingId ? '正在保存…' : '保存资料' }}</button></footer>
        </form>
      </section>
    </div>

    <div v-if="deleteCandidate" class="create-project-layer">
      <div class="create-project-backdrop" aria-hidden="true"></div>
      <section class="create-project-panel character-delete-panel" role="dialog" aria-modal="true" aria-labelledby="delete-scene-title">
        <header><div><h2 id="delete-scene-title">删除场景</h2></div><button type="button" aria-label="关闭删除场景弹窗" :disabled="Boolean(deletingId)" @click="deleteCandidate = null"><StoryCloseIcon /></button></header>
        <div class="character-delete-content"><strong>{{ deleteCandidate.name }}</strong><p>删除后，已绑定该场景的分镜会解除绑定，历史视频记录保留。</p></div>
        <p v-if="error" class="library-dialog-error">{{ error }}</p>
        <footer><button type="button" aria-label="关闭删除场景弹窗" :disabled="Boolean(deletingId)" @click="deleteCandidate = null">取消</button><button class="danger" type="button" :disabled="Boolean(deletingId)" @click="deleteScene">{{ deletingId ? '正在删除…' : '确认删除' }}</button></footer>
      </section>
    </div>

    <ImagePreviewModal v-if="imagePreview" v-bind="imagePreview" @close="imagePreview = null" />
    <SceneGenerationModal v-if="showAiCreate" @close="showAiCreate = false" @created="handleAiSceneCreated" />
    <SceneGenerationModal v-if="sceneRegenerator" :scene-id="sceneRegenerator.id" :aspect-ratio="sceneRegenerator.aspectRatio" :initial-name="sceneRegenerator.name" :initial-description="sceneRegenerator.description" :initial-prompt="sceneRegenerator.prompt" @close="sceneRegenerator = null" @created="handleAiSceneCreated" />
  </main>
</template>
