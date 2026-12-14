<script setup>
import StoryCloseIcon from './StoryCloseIcon.vue'
import { formatBillingAmount } from '@/utils/billingUnits.js'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { openAiSettings } from '@/composables/aiSettings.js'

import { saveStoryCreatorProfile, storyApi, storyCreatorProfile } from '@/api/story.js'

const props = defineProps({
  tenantName: { type: String, default: '' },
  compact: Boolean,
})
const emit = defineEmits(['logout', 'navigate'])
const route = useRoute()
const router = useRouter()
const accountRoot = ref(null)
const menuOpen = ref(false)
const identityButton = ref(null)
const profile = ref(storyCreatorProfile())
const workspaceName = computed(() => {
  const nickname = String(profile.value.nickname || '').trim()
  if (nickname) return nickname.endsWith('的创作空间') ? nickname : `${nickname}的创作空间`
  const rawName = String(profile.value.tenant_name || props.tenantName || '').trim()
  if (!rawName) return '帧章创作空间'
  if (rawName.endsWith('的创作空间')) return rawName
  if (rawName.endsWith('创作空间')) return `${rawName.slice(0, -4)}的创作空间`
  return `${rawName}的创作空间`
})

function balanceCredits(field) { return formatBillingAmount(profile.value.wallet, field).replace(/\s*积分$/, '') }

function syncProfile(event) {
  profile.value = event?.detail || storyCreatorProfile()
}

function closeMenu() {
  menuOpen.value = false
}

async function toggleMenu() {
  menuOpen.value = !menuOpen.value
  if (menuOpen.value) { await nextTick(); accountRoot.value?.querySelector('[role="menuitem"]')?.focus() }
}

async function openProfile(query = {}) {
  closeMenu()
  emit('navigate')
  await router.push({ name: 'profile', query })
}

function openAccountAiSettings() {
  closeMenu()
  identityButton.value?.focus()
  openAiSettings()
}

function logout() {
  closeMenu()
  emit('logout')
}

function handlePointerDown(event) {
  if (!menuOpen.value || accountRoot.value?.contains(event.target)) return
  closeMenu()
}

function handleKeydown(event) {
  if (!menuOpen.value) return
  if (event.key === 'Escape') { closeMenu(); identityButton.value?.focus(); return }
  const menu = accountRoot.value?.querySelector('[role="menu"]')
  if (!menu?.contains(event.target)) return
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    const items = [...menu.querySelectorAll('[role="menuitem"]')]
    const index = items.indexOf(document.activeElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    event.preventDefault(); items[next]?.focus()
  }
  if (event.key === 'Tab') {
    const items = [...menu.querySelectorAll('button:not(:disabled)')]
    if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus() }
    else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus() }
  }
}

onMounted(async () => {
  window.addEventListener('story:profile-updated', syncProfile)
  document.addEventListener('pointerdown', handlePointerDown)
  document.addEventListener('keydown', handleKeydown)
  try {
    profile.value = await storyApi.profile()
    saveStoryCreatorProfile(profile.value)
  } catch {
    // 登录状态和错误反馈由当前页面统一处理。
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('story:profile-updated', syncProfile)
  document.removeEventListener('pointerdown', handlePointerDown)
  document.removeEventListener('keydown', handleKeydown)
})

watch(() => route.fullPath, closeMenu)
</script>

<template>
  <div ref="accountRoot" class="library-account" :class="{ 'is-menu-open': menuOpen, 'is-compact': compact }">
    <button
      ref="identityButton"
      class="library-account__identity"
      type="button"
      :aria-label="compact ? '账户菜单' : undefined"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      aria-controls="creator-account-menu"
      @click="toggleMenu"
    >
      <img v-if="profile.avatar_url" :src="profile.avatar_url" alt="" />
      <b v-else>{{ (profile.nickname || '创').slice(0, 1) }}</b>
      <span><strong>{{ workspaceName }}</strong></span>
      <svg class="library-account__chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m8 10 4 4 4-4" /></svg>
    </button>
    <Transition name="account-menu">
      <div v-if="menuOpen" id="creator-account-menu" class="library-account-menu" role="menu" aria-label="账户菜单">
        <header class="library-account-menu__header">
          <img v-if="profile.avatar_url" :src="profile.avatar_url" alt="" /><b v-else>{{ (profile.nickname || '创').slice(0, 1) }}</b>
          <div><strong>{{ profile.nickname || workspaceName }}</strong><span v-if="profile.creator_id || profile.id">ID: {{ profile.creator_id || profile.id }}</span><span v-if="profile.user_name">{{ profile.user_name }}</span></div>
          <button type="button" aria-label="关闭账户菜单" @click="closeMenu(); identityButton?.focus()"><StoryCloseIcon /></button>
        </header>
        <nav class="library-account-menu__links" aria-label="本机功能">
          <button type="button" role="menuitem" @click="openProfile()">本机总览</button>
          <button type="button" role="menuitem" @click="openAccountAiSettings">AI 接口</button>
          <button type="button" role="menuitem" @click="openProfile({ section: 'storage' })">存储管理中心</button>
          <button type="button" role="menuitem" @click="openProfile({ section: 'settings' })">个人设置</button>
        </nav>
      </div>
    </Transition>
  </div>
</template>
