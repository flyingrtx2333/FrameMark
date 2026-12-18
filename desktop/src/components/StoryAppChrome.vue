<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'

import { hasStorySession } from '@/api/story.js'
import BrandMark from '@/components/BrandMark.vue'
import CreativeAgentTrigger from '@/components/CreativeAgentTrigger.vue'
import CreatorAccount from '@/components/CreatorAccount.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'
import { openAiSettings } from '@/composables/aiSettings.js'

const props = defineProps({
  authenticated: { type: Boolean, default: true },
  tenantName: { type: String, default: '' },
  showRail: { type: Boolean, default: false },
  minimal: { type: Boolean, default: false },
  currentProjectId: { type: String, default: '' },
})
const emit = defineEmits(['login', 'register', 'logout'])
const route = useRoute()
const signedIn = computed(() => props.authenticated && hasStorySession())
</script>

<template>
  <header class="story-platform-header" aria-label="平台导航">
    <RouterLink class="story-platform-brand" to="/" aria-label="帧章首页"><BrandMark /></RouterLink>
    <nav aria-label="主导航">
      <RouterLink to="/" :class="{active:route.name==='home' && route.query.mode!=='quick'}">开始创作</RouterLink>
      <RouterLink to="/projects" :class="{active:route.name==='projects'||route.name==='project-detail'}">我的项目</RouterLink>
      <RouterLink to="/voice" :class="{active:route.name==='voice'}">音声</RouterLink>
      <RouterLink to="/characters" :class="{active:['characters','scenes','frames','styles','music','sounds','speakers'].includes(route.name)}">资产库</RouterLink>
      <RouterLink to="/history" :class="{active:route.name==='generation-history'}">生成记录</RouterLink>
    </nav>
    <div class="story-platform-account">
      <CreativeAgentTrigger />
      <button v-if="signedIn" type="button" class="story-platform-recharge" @click="openAiSettings">AI 接口</button>
      <ThemeToggle />
      <CreatorAccount v-if="signedIn" compact :tenant-name="tenantName" @logout="emit('logout')" />
      <button v-else type="button" @click="emit('login')">登录</button>
    </div>
  </header>
</template>
