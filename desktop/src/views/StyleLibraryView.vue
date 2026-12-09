<script setup>
import AssetFavoriteButton from '@/components/AssetFavoriteButton.vue'
import { isFavorite } from '@/composables/assetFavorites.js'
import StoryLoading from '@/components/StoryLoading.vue'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import { authApi, clearStorySession, storyApi, storySession } from '@/api/story.js'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'

const router = useRouter()
const loading = ref(true)
const error = ref('')
const keyword = ref('')
const category = ref('all')
const styles = ref([])
const user = ref(storySession())
const imagePreview = ref(null)

const categories = [
  { value: 'all', label: '全部' },
  { value: 'favorites', label: '收藏' },
  { value: 'real', label: '真人' },
  { value: '2d', label: '2D' },
  { value: '3d', label: '3D' },
  { value: 'anime', label: '日漫' },
]

const visibleStyles = computed(() => {
  const query = keyword.value.trim().toLowerCase()
  return styles.value.filter((style) => {
    if (category.value === 'favorites') {
      if (!isFavorite('style', style.preset_key || style.id, (style.versions || []).map(item => item.id))) return false
    } else if (category.value === 'anime') {
      if (style.family !== 'anime') return false
    } else if (category.value !== 'all' && style.preset_category !== category.value) return false
    if (!query) return true
    const version = style.versions?.[0]
    return `${style.name || ''} ${style.description || ''} ${version?.prompt || ''} ${style.family === 'anime' ? '日漫 日系动画 日本动画 anime' : ''}`.toLowerCase().includes(query)
  })
})

onMounted(() => load())

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [profile, styleList] = await Promise.all([authApi.me(), storyApi.styleLibrary()])
    user.value = profile
    styles.value = styleList
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    loading.value = false
  }
}

function previewStyle(style) {
  const previewUrl = style.preview_url || style.versions?.[0]?.reference_url
  if (!previewUrl) return
  imagePreview.value = { src: previewUrl, title: style.name, meta: style.description }
}

function paletteStyle(style) {
  const palette = style.preset_palette?.length >= 3
    ? style.preset_palette
    : ['#28231d', '#a8772d', '#f4ead7']
  return {
    '--style-tone-a': palette[0],
    '--style-tone-b': palette[1],
    '--style-tone-c': palette[2],
  }
}

function categoryLabel(value) {
  return categories.find((item) => item.value === value)?.label || '预设'
}

function logout() {
  clearStorySession()
  router.replace({ name: 'home' })
}
</script>

<template>
  <main class="library-page style-library-page preset-style-library-page app-chrome-page">
    <StoryAppChrome :tenant-name="user.tenant_name" @logout="logout" />

    <section class="library-main">
      <div class="library-content preset-style-content"><AssetLibraryNav />
        <header class="library-topbar preset-style-toolbar">
          <div><span>风格库</span><i>/</i><strong>{{ user.tenant_name || '帧章创作空间' }}</strong></div>
          <nav aria-label="风格分类">
            <button v-for="item in categories" :key="item.value" :class="{ active: category === item.value }" type="button" @click="category = item.value">{{ item.label }}</button>
          </nav>
          <label>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 5 5" /></svg>
            <input v-model="keyword" type="search" placeholder="搜索预设风格" />
          </label>
        </header>
        <header class="preset-style-heading">
          <h1>风格预设</h1>
          <span>{{ visibleStyles.length }} 种</span>
        </header>

        <div v-if="error" class="library-error"><span>!</span>{{ error }}<button type="button" @click="load">重试</button></div>
        <StoryLoading v-if="loading" compact message="正在读取风格预设" />
        <section v-else-if="visibleStyles.length" class="preset-style-grid">
          <article v-for="style in visibleStyles" :key="style.id" class="preset-style-card asset-favorite-card" :style="paletteStyle(style)">
            <AssetFavoriteButton kind="style" :asset-id="style.preset_key || style.id" :title="style.name"
              :aliases="(style.versions || []).map(item => item.id)" />
            <button class="preset-style-visual" type="button" @click="previewStyle(style)">
              <img v-if="style.preview_url || style.versions?.[0]?.reference_url" :src="style.preview_url || style.versions[0].reference_url" :alt="style.name" loading="lazy" decoding="async" />
              <span v-else class="preset-style-mood" aria-hidden="true"><i></i><b></b><em></em></span>
              <small>{{ categoryLabel(style.preset_category) }}</small>
              <strong>{{ style.name }}</strong>
            </button>
            <div>
              <p>{{ style.description }}</p>
              <span>{{ style.versions?.[0]?.prompt }}</span>
            </div>
          </article>
        </section>
        <section v-else class="library-empty"><h2>{{ category === 'favorites' ? '没有匹配的收藏风格' : '没有匹配的预设风格' }}</h2></section>
      </div>
    </section>

    <ImagePreviewModal v-if="imagePreview" v-bind="imagePreview" @close="imagePreview = null" />
  </main>
</template>
