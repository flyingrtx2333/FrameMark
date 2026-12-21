import { computed, ref, watch } from 'vue'
import { creativeAgentContext, creativeAgentOpen } from '@/composables/creativeAgent.js'

/** 决定 Agent 面板当前绑定的项目范围：设置页沿用进入前的工作区会话，避免对话被重置。 */
export function useCreativeAgentScope(route) {
  const context = computed(() => {
    const current = creativeAgentContext.value
    if (!current) return null
    if (route.name === 'studio') return route.params.episodeId === current.episodeId ? current : null
    if (route.name === 'profile') return current
    return null
  })
  const pinnedProjectId = ref('')
  const pinnedEpisodeId = ref('')
  const routeProjectId = computed(() => {
    if (route.name === 'studio') {
      if (context.value?.projectId) return context.value.projectId
      return pinnedEpisodeId.value && pinnedProjectId.value && route.params.episodeId === pinnedEpisodeId.value
        ? pinnedProjectId.value : null
    }
    if (route.name === 'project-detail') return String(route.params.projectId || '')
    return undefined
  })
  const activeProjectId = computed(() => {
    if (routeProjectId.value !== undefined) return routeProjectId.value
    return creativeAgentOpen.value ? pinnedProjectId.value : ''
  })
  watch(context, current => {
    if (!current?.projectId) return
    pinnedProjectId.value = current.projectId
    pinnedEpisodeId.value = current.episodeId || ''
  }, { immediate: true })
  watch(() => route.name, name => {
    if (name !== 'studio' && name !== 'profile') creativeAgentContext.value = null
  })
  return { context, activeProjectId }
}
