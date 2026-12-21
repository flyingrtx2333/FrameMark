import { createRouter, createWebHistory } from 'vue-router'

import { hasStorySession } from '@/api/story.js'
import { settingsReturnPath } from '@/composables/settingsNavigation.js'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/login',
      redirect: (to) => ({
        name: 'home',
        query: {
          ...to.query,
          auth: to.query.mode === 'register' ? 'register' : 'login',
        },
      }),
    },
    { path: '/', name: 'home', component: () => import('@/views/QuickHomeView.vue') },
    { path: '/quick-generate', redirect: to => ({ name: 'home', query: { ...to.query, mode: 'quick' } }) },
    { path: '/voice', name: 'voice', component: () => import('@/views/VoiceStudioView.vue'), meta: { requiresAuth: true } },
    { path: '/history', name: 'generation-history', component: () => import('@/views/GenerationHistoryView.vue'), meta: { requiresAuth: true } },
    { path: '/learn/camera', name: 'camera-learning', component: () => import('@/views/CameraLearningView.vue') },
    { path: '/production-rules', name: 'production-rules', component: () => import('@/views/ProductionRulesView.vue'), meta: { requiresAuth: true } },
    { path: '/projects', name: 'projects', component: () => import('@/views/QuickHomeView.vue'), meta: { requiresAuth: true } },
    { path: '/characters', name: 'characters', component: () => import('@/views/CharacterLibraryView.vue'), meta: { requiresAuth: true } },
    { path: '/styles', name: 'styles', component: () => import('@/views/StyleLibraryView.vue'), meta: { requiresAuth: true } },
    { path: '/frames', name: 'frames', component: () => import('@/views/FrameLibraryView.vue'), meta: { requiresAuth: true } },
    { path: '/scenes', name: 'scenes', component: () => import('@/views/SceneLibraryView.vue'), meta: { requiresAuth: true } },
    { path: '/speakers', name: 'speakers', component: () => import('@/views/SpeakerLibraryView.vue'), meta: { requiresAuth: true } },
    { path: '/sounds', name: 'sounds', component: () => import('@/views/SoundLibraryView.vue'), meta: { requiresAuth: true } },
    { path: '/music', name: 'music', component: () => import('@/views/MusicLibraryView.vue'), meta: { requiresAuth: true } },
    { path: '/profile', name: 'profile', component: () => import('@/views/DesktopSettingsView.vue'), meta: { requiresAuth: true } },
    { path: '/projects/:projectId', name: 'project-detail', component: () => import('@/views/ProjectDetailView.vue'), meta: { requiresAuth: true } },
    { path: '/studio/:episodeId', name: 'studio', component: () => import('@/views/StudioView.vue'), meta: { requiresAuth: true } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

router.beforeEach((to) => {
  if (to.meta.requiresAuth && !hasStorySession()) {
    return { name: 'home', query: { auth: 'login', redirect: to.fullPath } }
  }
  return true
})

router.afterEach((to, from) => {
  if (to.name === 'profile' && from.name && from.name !== 'profile') settingsReturnPath.value = from.fullPath
})

export default router
