<script setup>
import { useRoute, useRouter } from 'vue-router'
import StorySelect from '@/components/StorySelect.vue'

defineProps({ options: { type: Array, required: true } })
const project = defineModel('project', { type: String, required: true })
const keyword = defineModel('keyword', { type: String, required: true })
const favorites = defineModel('favorites', { type: Boolean, required: true })
const route = useRoute()
const router = useRouter()
function switchDimension(dimension) {
  if (dimension === '3d' && project.value === 'unassigned') project.value = 'all'
  router.replace({ query: { ...route.query, dimension } })
}
</script>

<template>
  <header class="library-topbar character-library-topbar">
    <nav class="character-source-tabs" aria-label="角色素材类型">
      <button type="button" :class="{ active: route.query.dimension !== '3d' }" :aria-pressed="route.query.dimension !== '3d'" @click="switchDimension(undefined)">2D 素材</button>
      <button type="button" :class="{ active: route.query.dimension === '3d' }" :aria-pressed="route.query.dimension === '3d'" @click="switchDimension('3d')">3D 素材</button>
    </nav>
    <div class="character-library-topbar-filter">
      <StorySelect v-model="project" aria-label="按项目筛选角色" :options="options" />
    </div>
    <button class="asset-favorite-filter" type="button" :aria-pressed="favorites" @click="favorites = !favorites">收藏</button>
    <form @submit.prevent><span>⌕</span><input v-model="keyword" placeholder="搜索角色名称" /><button type="submit">搜索</button></form>
    <slot />
  </header>
</template>
