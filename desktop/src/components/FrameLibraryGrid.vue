<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { storyApi } from '@/api/story.js'
import AssetFavoriteButton from '@/components/AssetFavoriteButton.vue'
import { isFavorite, libraryFavoriteId } from '@/composables/assetFavorites.js'

const props = defineProps({
  projectId: { type: String, default: '' },
  selectedId: { type: String, default: '' },
  selectedUrl: { type: String, default: '' },
  pickerCategory: { type: String, default: '' },
  busy: Boolean,
})
const emit = defineEmits(['select'])
const categories = { scene: '场景图', frame: '分镜图' }
const category = ref(props.pickerCategory || 'frame')
const items = ref([])
const keyword = ref('')
const favoritesOnly = ref(false)
const projectOnly = ref(Boolean(props.projectId))
const loading = ref(true)
const error = ref('')
const visible = computed(() => {
  const query = keyword.value.trim().toLocaleLowerCase('zh-CN')
  return items.value.filter(item => (!favoritesOnly.value || isFavorite(item.category, libraryFavoriteId(item)))
    && (!props.pickerCategory || item.category === category.value)
    && (!projectOnly.value || (item.project_ids || [item.project_id]).includes(props.projectId))
    && (!query || [item.title, item.description, item.prompt, item.project_title].some(value =>
      String(value || '').toLocaleLowerCase('zh-CN').includes(query))))
})
const searchLabel = computed(() => props.pickerCategory ? '搜索素材或项目' : '搜索分镜或项目')

function selected(item) {
  return item.category === 'scene' && props.selectedId ? item.id === props.selectedId : item.url === props.selectedUrl
}

async function load() {
  loading.value = true
  error.value = ''
  try { items.value = (await storyApi.assets({ category: props.pickerCategory ? 'shot-image' : 'frame' })).items || [] }
  catch (reason) { error.value = reason.message }
  finally { loading.value = false }
}

function refresh(event) {
  if (event.detail?.tool === 'shot_image') void load()
}

onMounted(() => {
  void load()
  window.addEventListener('story:agent-updated', refresh)
  window.addEventListener('story:frame-library-updated', load)
})
onBeforeUnmount(() => {
  window.removeEventListener('story:agent-updated', refresh)
  window.removeEventListener('story:frame-library-updated', load)
})
</script>

<template>
  <div class="frame-library" :class="{ 'is-picker': pickerCategory }">
    <div class="frame-library-toolbar">
      <nav v-if="pickerCategory" class="wb-tabs" aria-label="素材类型">
        <button v-for="(label, value) in categories" :key="value" type="button" :class="{ active: category === value }"
          :aria-pressed="category === value" @click="category = value">{{ label }}</button>
      </nav>
      <nav v-if="projectId" class="wb-tabs" :aria-label="pickerCategory ? '素材范围' : '分镜图范围'">
        <button type="button" :class="{ active: projectOnly }" :aria-pressed="projectOnly" @click="projectOnly = true">本项目</button>
        <button type="button" :class="{ active: !projectOnly }" :aria-pressed="!projectOnly" @click="projectOnly = false">全部</button>
      </nav>
      <button class="asset-favorite-filter" type="button" :aria-pressed="favoritesOnly" @click="favoritesOnly = !favoritesOnly">收藏</button>
      <input v-model="keyword" type="search" :placeholder="searchLabel" :aria-label="searchLabel" />
    </div>
    <div v-if="error" class="library-error" role="alert">{{ error }}<button type="button" @click="load()">重试</button></div>
    <p v-else-if="loading" class="frame-library-empty" role="status">正在读取{{ pickerCategory ? '素材' : '分镜图' }}…</p>
    <div v-else-if="visible.length" class="frame-library-grid">
      <article v-for="item in visible" :key="item.id" class="asset-favorite-card">
        <button type="button"
        :disabled="busy || (pickerCategory === 'frame' && !item.media_id)"
        :title="pickerCategory === 'frame' && !item.media_id ? '图片没有本地文件' : item.description"
        :class="{ active: selected(item) }" :aria-pressed="pickerCategory ? selected(item) : undefined"
        @click="emit('select', item)">
        <img :src="item.url" alt="" loading="lazy" />
        <span v-if="item.is_washed" class="frame-library-wash-tag">已洗图</span>
        <strong>{{ item.title }}{{ item.version_no ? ` · V${item.version_no}` : '' }}</strong>
        <span v-if="item.project_title" :title="item.project_title">{{ item.project_title }}</span>
        </button>
        <AssetFavoriteButton :kind="item.category" :asset-id="libraryFavoriteId(item)" :title="item.title" />
      </article>
    </div>
    <p v-else class="frame-library-empty">{{ favoritesOnly && !keyword.trim() ? '暂无收藏' : `${keyword.trim() ? '没有匹配的' : '暂无'}${categories[category]}` }}</p>
  </div>
</template>
