<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { storyApi } from '@/api/story.js'
import { isFavorite } from '@/composables/assetFavorites.js'
import AssetFavoriteButton from '@/components/AssetFavoriteButton.vue'
import CharacterLibraryToolbar from '@/components/CharacterLibraryToolbar.vue'
import ModelInspector from '@/components/ModelInspector.vue'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import StorySelect from '@/components/StorySelect.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'

const props = defineProps({
  projects: { type: Array, required: true },
  characters: { type: Array, required: true },
})
const project = defineModel('project', { type: String, required: true })
const keyword = ref('')
const favorites = ref(false)
const models = ref([])
const loading = ref(true)
const busy = ref(false)
const notice = ref('')
const error = ref('')
const preview = ref(null)
const inspection = ref(null)
const siblings = computed(() => {
  const m = inspection.value
  if (!m?.characterId) return []
  return models.value.filter(x => x.projectId === m.projectId && x.characterId === m.characterId && x.id !== m.id)
})
const picker = ref(null)
const target = ref('')
const fileInput = ref(null)
const actions = ref(null)
const projectsById = computed(() => new Map(props.projects.map(p => [p.id, p.title])))
const originals = computed(() => new Map(props.characters.map(c => [c.id, c.versions?.[0]?.face_url])))
const destinations = computed(() => props.projects.map(p => ({ label: p.title, value: p.id })))
const options = computed(() => [{ label: '全部项目', value: 'all' }, ...destinations.value])
const cards = computed(() => {
  const result = new Map()
  const query = keyword.value.trim().toLowerCase()
  for (const m of models.value) {
    if (project.value !== 'all' && m.projectId !== project.value) continue
    if (favorites.value && !isFavorite('character-model', m.key)) continue
    if (query && !m.name.toLowerCase().includes(query)) continue
    if (!result.has(m.key)) result.set(m.key, { ...m, projects: [] })
    result.get(m.key).projects.push(m.projectId)
  }
  return [...result.values()]
})
const targets = computed(() => destinations.value.filter(p => !picker.value?.projects?.includes(p.value)))

async function load() {
  loading.value = true
  error.value = ''
  try {
    models.value = await storyApi.characterModels()
  } catch (e) {
    error.value = e.message || '读取模型失败'
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function keepVersion() {
  const { id, name, projectId, characterId } = inspection.value
  const removeIds = siblings.value.map(m => m.id)
  if (busy.value || !removeIds.length || !window.confirm(
    '「' + projectsById.value.get(projectId) + '」只保留「' + name + '」？将移除同一角色的其他 ' + removeIds.length + ' 个模型，未引用的 GLB 移到系统回收站。'
  )) return
  busy.value = true
  inspection.value = picker.value = null
  notice.value = error.value = ''
  try {
    const result = await storyApi.consolidateCharacterModels(id, { projectId, characterId, removeIds })
    notice.value = '已保留「' + name + '」，移除 ' + result.removed + ' 个模型'
    await load()
  } catch (e) {
    error.value = e.message || '清理失败'
  } finally {
    busy.value = false
  }
}
function choose(model = null) {
  const projects = model ? models.value.filter(m => m.key === model.key).map(m => m.projectId) : []
  picker.value = { model, projects }
  target.value = targets.value.find(p => p.value === project.value)?.value || targets.value[0]?.value || ''
  error.value = ''
  notice.value = ''
  nextTick(() => actions.value?.scrollIntoView({ block: 'nearest' }))
}
async function save(file) {
  if (!target.value || busy.value) return
  busy.value = true
  error.value = ''
  const id = target.value
  try {
    const model = picker.value.model
    if (model) {
      const { episodes } = await storyApi.project(id)
      if (!episodes?.length) throw new Error('目标项目还没有剧集')
      await storyApi.copyStageAsset(episodes[0].id, model.projectId, model.id)
    } else {
      if (!file) return
      if (!file.name.toLowerCase().endsWith('.glb')) throw new Error('请选择 GLB 模型')
      const uploaded = await storyApi.uploadCharacterModel(id, file)
      if (uploaded.motionOnly) throw new Error('该文件仅包含动作，已存入项目动作库')
    }
    if (!model) {
      favorites.value = false
      keyword.value = ''
      if (project.value !== 'all') project.value = id
    }
    picker.value = null
    notice.value = '已添加到「' + projectsById.value.get(id) + '」'
    await load()
  } catch (e) {
    error.value = e.message || '添加模型失败'
  } finally {
    busy.value = false
    if (fileInput.value) fileInput.value.value = ''
  }
}
</script>

<template>
  <CharacterLibraryToolbar v-model:project="project" v-model:keyword="keyword" v-model:favorites="favorites" :options="options">
    <button type="button" class="new-project-button" :disabled="busy" @click="choose()"><b aria-hidden="true">＋</b><span>导入模型</span></button>
  </CharacterLibraryToolbar>
  <header class="library-heading character-library-heading">
    <div><h1>角色库</h1></div>
    <div class="library-stat"><span>模型</span><strong>{{ cards.length }}</strong></div>
  </header>
  <div v-if="picker" ref="actions" class="library-notice">
    <span>{{ picker.model?.name || '导入 GLB' }}</span>
    <StorySelect v-if="targets.length" v-model="target" aria-label="目标项目" :options="targets" :disabled="busy" />
    <span v-else>{{ projects.length ? '所有项目已有该模型' : '请先创建项目' }}</span>
    <input ref="fileInput" hidden type="file" accept=".glb" @change="save($event.target.files[0])" />
    <button v-if="target" type="button" :disabled="busy" @click="picker.model ? save() : fileInput.click()">
      {{ busy ? '正在添加' : picker.model ? '确认添加' : '选择文件' }}
    </button>
    <button type="button" :disabled="busy" aria-label="取消" @click="picker = null; error = ''"><StoryCloseIcon /></button>
  </div>
  <div v-if="error" class="library-error" role="alert">{{ error }}<button v-if="!picker" type="button" @click="load">重试</button></div>
  <div v-else-if="notice" class="library-notice" role="status">{{ notice }}<button type="button" aria-label="关闭提示" @click="notice = ''"><StoryCloseIcon /></button></div>
  <StoryLoading v-if="loading" compact message="正在读取角色模型" />
  <section v-else-if="cards.length" class="character-library-grid">
    <article v-for="model in cards" :key="model.key" class="character-card asset-favorite-card">
      <AssetFavoriteButton kind="character-model" :asset-id="model.key" :title="model.name" />
      <button type="button" class="character-card__media" :class="{ 'character-card__placeholder': !model.poster }"
        :aria-label="'检视 ' + model.name" @click="inspection = model">
        <img v-if="model.poster" :src="model.poster" :alt="model.name" loading="lazy" />
        <template v-else><WorkbenchIcon name="image" /><span>GLB</span></template>
      </button>
      <div class="character-card__content">
        <header class="character-card__identity"><h3 :title="model.name">{{ model.name }}</h3></header>
        <div class="character-card__metadata">
          <span>骨骼 {{ model.joints }}</span><span>形态键 {{ model.shapes }}</span>
          <span :title="model.clips.join(' · ')">动作 {{ model.clips.length }}</span>
        </div>
        <div class="character-card__projects">
          <span v-for="id in model.projects.slice(0, 2)" :key="id">{{ projectsById.get(id) }}</span>
          <b v-if="model.projects.length > 2">+{{ model.projects.length - 2 }}</b>
        </div>
        <footer class="character-card__actions">
          <button type="button" @click="inspection = model">检视</button>
          <button v-if="originals.get(model.characterId)" type="button" @click="preview = { src: originals.get(model.characterId), title: '2D 原图' }">原图</button>
          <a :href="model.url" :download="model.name">下载</a>
          <button type="button" class="character-card__set-current" :disabled="busy" @click="choose(model)">添加到项目</button>
        </footer>
      </div>
    </article>
  </section>
  <section v-else-if="!error" class="library-empty"><h2>没有匹配的角色模型</h2></section>
  <ModelInspector v-if="inspection" :model="inspection" @close="inspection = null">
    <button v-if="siblings.length" type="button" :disabled="busy" @click="keepVersion">仅留此版</button>
    <button v-if="inspection.poster" type="button" @click="preview = {src: inspection.poster, title: inspection.name}; inspection = null">封面</button>
  </ModelInspector>
  <ImagePreviewModal v-if="preview" v-bind="preview" @close="preview = null" />
</template>
