<script setup>
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { clearStorySession } from '@/api/story.js'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import FrameLibraryGrid from '@/components/FrameLibraryGrid.vue'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'

const route = useRoute()
const router = useRouter()
const preview = ref(null)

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
        <FrameLibraryGrid :key="String(route.query.project || '')" :project-id="String(route.query.project || '')" @select="preview = $event" />
      </div>
    </section>
    <ImagePreviewModal v-if="preview" :src="preview.url" :title="preview.title" :meta="preview.project_title" @close="preview = null" />
  </main>
</template>
