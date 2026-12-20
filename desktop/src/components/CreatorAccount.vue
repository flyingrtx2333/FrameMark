<script setup>
import StoryCloseIcon from './StoryCloseIcon.vue'
import { creatorSections } from './creatorSections.js'
import WorkbenchIcon from './WorkbenchIcon.vue'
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
const creatorId = computed(() => profile.value.creator_id || profile.value.id)
const currentSection = computed(() => route.name === 'profile' ? route.query.section || 'overview' : null)
const workspaceName = computed(() => {
  const nickname = String(profile.value.nickname || '').trim()
  if (nickname) return nickname.endsWith('的创作空间') ? nickname : `${nickname}的创作空间`
  const rawName = String(profile.value.tenant_name || props.tenantName || '').trim()
  if (!rawName) return '帧章创作空间'
  if (rawName.endsWith('的创作空间')) return rawName
  if (rawName.endsWith('创作空间')) return `${rawName.slice(0, -4)}的创作空间`
  return `${rawName}的创作空间`
})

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

function openSection(section) {
  closeMenu()
  if (section === 'ai') {
    identityButton.value?.focus()
    openAiSettings()
    return
  }
  emit('navigate')
  router.push({ name: 'profile', query: section === 'overview' ? {} : { section } })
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
          <div class="library-account-menu__person">
            <strong :title="profile.nickname || workspaceName">{{ profile.nickname || workspaceName }}</strong>
            <span v-if="profile.user_name || creatorId" :title="creatorId ? 'ID ' + creatorId : undefined">
              {{ profile.user_name || 'ID ' + creatorId }}
            </span>
          </div>
          <button type="button" aria-label="关闭账户菜单" @click="closeMenu(); identityButton?.focus()"><StoryCloseIcon /></button>
        </header>
        <nav class="library-account-menu__links" aria-label="本机功能">
          <button v-for="item in creatorSections" :key="item.id" type="button" role="menuitem"
            :aria-current="item.id === currentSection ? 'page' : undefined" @click="openSection(item.id)">
            <WorkbenchIcon :name="item.icon" />
            {{ item.label }}
            <WorkbenchIcon name="chevron" class="library-account-menu__arrow" />
          </button>
        </nav>
      </div>
    </Transition>
  </div>
</template>
