<script setup>
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { clearStorySession, storyApi } from '@/api/story.js'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import FrameLibraryGrid from '@/components/FrameLibraryGrid.vue'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'

const route = useRoute()
const router = useRouter()
const preview = ref(null)
const savingTag = ref(false)
const tagError = ref('')

function openPreview(item) {
  tagError.value = ''
  preview.value = item
}

async function toggleWashTag() {
  const item = preview.value
  if (savingTag.value || !item?.media_id) return
  savingTag.value = true
  tagError.value = ''
  try {
    const saved = await storyApi.setFrameWashTag(item.media_id, !item.is_washed)
    if (preview.value?.id === item.id) preview.value = { ...preview.value, is_washed: saved.is_washed }
    window.dispatchEvent(new Event('story:frame-library-updated'))
  } catch (error) {
    if (preview.value?.id === item.id) tagError.value = error.message
  } finally {
    savingTag.value = false
  }
}

function logout() {
  clearStorySession()
  router.replace({ name: 'home' })
}
</script>

<template>
  <main class="library-page app-chrome-page">
    <StoryAppChrome @logout="logout" />
    <section class="library-main">
      <div class="library-content">
        <AssetLibraryNav />
        <header class="library-heading frame-library-heading"><h1>分镜图库</h1></header>
        <FrameLibraryGrid :key="String(route.query.project || '')" :project-id="String(route.query.project || '')" @select="openPreview" />
      </div>
    </section>
    <ImagePreviewModal v-if="preview" :src="preview.url" :title="preview.title" :meta="preview.project_title" @close="preview = null">
      <template #actions>
        <button v-if="preview.media_id" class="image-preview-action" type="button" :disabled="savingTag" @click="toggleWashTag">
          {{ preview.is_washed ? '取消已洗图标记' : '标记为已洗图' }}
        </button>
      </template>
      <template #status><span v-if="tagError" class="wb-error" role="alert">{{ tagError }}</span></template>
    </ImagePreviewModal>
  </main>
</template>
