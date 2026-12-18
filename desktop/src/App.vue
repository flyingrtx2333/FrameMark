<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, provide, shallowRef } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import CreativeAgent from '@/components/CreativeAgent.vue'
import CreativeAgentTrigger from '@/components/CreativeAgentTrigger.vue'
import { aiSettingsOpen } from '@/composables/aiSettings.js'

const AiSettingsDialog = defineAsyncComponent(() => import('@/components/AiSettingsDialog.vue'))
const route = useRoute()
const agentPanel = shallowRef(null)
provide('creativeAgentPanel', agentPanel)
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
  <RouterView :key="route.name === 'studio' ? route.params.episodeId : undefined" />
  <CreativeAgent ref="agentPanel" />
  <CreativeAgentTrigger />
  <AiSettingsDialog v-if="aiSettingsOpen || legacyAiSettings" @close="closeAiSettings" />
</template>
