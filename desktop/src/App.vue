<script setup>
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import AiSettingsDialog from '@/components/AiSettingsDialog.vue'
import CreativeAgent from '@/components/CreativeAgent.vue'
import { aiSettingsOpen } from '@/composables/aiSettings.js'

const route = useRoute()
const router = useRouter()
const legacyAiSettings = computed(() => route.name === 'profile' && route.query.section === 'ai')

function closeAiSettings() {
  aiSettingsOpen.value = false
  if (legacyAiSettings.value) {
    const query = { ...route.query }
    delete query.section
    router.replace({ query })
  }
}

function handleUnauthorized() {
  const redirect = router.currentRoute.value.fullPath
  router.replace({ name: 'home', query: { auth: 'login', expired: '1', redirect } })
}

onMounted(() => window.addEventListener('story:unauthorized', handleUnauthorized))
onBeforeUnmount(() => window.removeEventListener('story:unauthorized', handleUnauthorized))
</script>

<template>
  <RouterView />
  <CreativeAgent />
  <AiSettingsDialog v-if="aiSettingsOpen || legacyAiSettings" @close="closeAiSettings" />
</template>
