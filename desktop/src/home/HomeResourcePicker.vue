<script setup>
import { computed, ref, toRef, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { formatSeconds } from '@/utils/labels.js'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { useProjectCover } from './useProjectCover.js'

const props = defineProps({ projects:Array })
const emit = defineEmits(['error'])
const projects = toRef(props, 'projects')
const creativeSourceProject = defineModel('source')
const creativeCharacters = defineModel('characters', { type:Array, required:true })
const creativeScenes = defineModel('scenes', { type:Array, required:true })
const resourcePickerType = defineModel('type', { type:String, required:true })
const { projectCoverImage } = useProjectCover()
const characters = ref([])
const scenes = ref([])
const resourcePickerSearch = ref('')
const resourcePickerLoading = ref(false)
const resourceCharacterCandidate = ref(null)
const resourceCharacterMode = ref('reuse')
const resourceCharacterOutfit = ref('')
const loadedCreativeLibraries = new Set()
const creativeLibraryRequests = new Map()
const resourcePickerItems = computed(() => {
  const query = resourcePickerSearch.value.trim().toLowerCase()
  let items = []
  if (resourcePickerType.value === 'project') items = projects.value
  if (resourcePickerType.value === 'character') items = characters.value.filter((character) => usableCharacterVersion(character))
  if (resourcePickerType.value === 'scene') items = scenes.value.filter((scene) => usableSceneVersion(scene))
  if (!query) return items
  return items.filter((item) => `${item.title || item.name || ''} ${item.summary || item.description || ''}`.toLowerCase().includes(query))
})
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
    .catch(reason => {
      emit('error', reason.message)
      resourcePickerType.value = ''
    })
    .finally(() => creativeLibraryRequests.delete(type))
  creativeLibraryRequests.set(type, pending)
  return pending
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
  if (resourcePickerType.value === 'project') return `${formatSeconds(item.target_duration_seconds || 0)} 秒 · ${item.segment_count || 0} 个分镜`
  const version = resourcePickerType.value === 'character' ? usableCharacterVersion(item) : usableSceneVersion(item)
  return version ? `第 ${version.version_no} 版` : '暂无可用版本'
}

function isResourceSelected(item) {
  if (resourcePickerType.value === 'project') return creativeSourceProject.value?.id === item.id
  if (resourcePickerType.value === 'character') return creativeCharacters.value.some((entry) => entry.character.id === item.id)
  if (resourcePickerType.value === 'scene') return creativeScenes.value.some((entry) => entry.scene.id === item.id)
  return false
}

watch(resourcePickerType, async type => {
  if (!type) return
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
}, { immediate:true })

function closeResourcePicker() {
  if (resourcePickerLoading.value) return
  resourcePickerType.value = ''
  resourceCharacterCandidate.value = null
  resourceCharacterOutfit.value = ''
}

async function selectProjectResource(project) {
  if (resourcePickerLoading.value) return
  resourcePickerLoading.value = true
  try {
    const episode = project.first_episode_id ? await storyApi.episode(project.first_episode_id) : null
    const detail = episode?.project ?? await storyApi.project(project.id)
    creativeSourceProject.value = { ...project, detail, episode }
  } catch (requestError) {
    emit('error',requestError.message)
  } finally {
    resourcePickerLoading.value = false
    resourcePickerType.value = ''
  }
}

function selectSceneResource(scene) {
  const version = usableSceneVersion(scene)
  if (!version) return
  const existing = creativeScenes.value.findIndex((item) => item.scene.id === scene.id)
  creativeScenes.value = existing >= 0
    ? creativeScenes.value.filter(item => item.scene.id !== scene.id)
    : [...creativeScenes.value, {scene,version}]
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
  creativeCharacters.value = existing >= 0
    ? creativeCharacters.value.map((item,index) => index === existing ? next : item)
    : [...creativeCharacters.value, next]
  resourceCharacterCandidate.value = null
  resourceCharacterMode.value = 'reuse'
  resourceCharacterOutfit.value = ''
}
</script>

<template>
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
</template>
