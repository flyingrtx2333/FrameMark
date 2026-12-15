<script setup>
import { useRouter } from 'vue-router'
import { clearStorySession } from '@/api/story.js'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import SoundLibrary from '@/components/SoundLibrary.vue'

const router = useRouter()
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
        <SoundLibrary />
      </div>
    </section>
  </main>
</template>
