<script setup>
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

const props = defineProps({
  projectId: { type: String, required: true },
  projectTitle: { type: String, default: '短剧项目' },
  episodeId: { type: String, default: '' },
})

const route = useRoute()
const router = useRouter()

const tabs = [
  { key: 'script', label: '剧本', step: 'script' },
  { key: 'assets', label: '资料库', step: 'assets' },
  { key: 'shots', label: '分镜', step: 'shots' },
  { key: 'characters', label: '角色库', routeName: 'characters' },
  { key: 'scenes', label: '场景库', routeName: 'scenes' },
  { key: 'film', label: '短片', step: 'film' },
]

const activeKey = computed(() => {
  if (route.name === 'project-detail') return 'script'
  if (route.name === 'characters') return 'characters'
  if (route.name === 'scenes') return 'scenes'
  if (route.name !== 'studio') return ''
  if (String(route.query.step || 'script') === 'shots' && route.query.segment === 'export') return 'film'
  const step = String(route.query.step || 'script')
  return ['script', 'assets', 'shots', 'film'].includes(step) ? step : 'script'
})

function tabDisabled(tab) {
  return Boolean(tab.step && !props.episodeId)
}

function openTab(tab) {
  if (tabDisabled(tab)) return
  if (tab.routeName) {
    router.push({ name: tab.routeName, query: { project: props.projectId } })
    return
  }
  const query = { step: tab.step }
  if (tab.segment) query.segment = tab.segment
  router.push({ name: 'studio', params: { episodeId: props.episodeId }, query })
}
</script>

<template>
  <div class="project-workspace-nav">
    <div class="project-workspace-breadcrumb">
      <span>当前项目</span><strong :title="projectTitle">{{ projectTitle }}</strong>
    </div>
    <nav class="project-workspace-tabs" aria-label="项目制作导航">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        :class="{ active: activeKey === tab.key }"
        :disabled="tabDisabled(tab)"
        :aria-current="activeKey === tab.key ? 'page' : undefined"
        :data-workspace-tab="tab.key"
        type="button"
        @click="openTab(tab)"
      >{{ tab.label }}</button>
    </nav>
  </div>
</template>
