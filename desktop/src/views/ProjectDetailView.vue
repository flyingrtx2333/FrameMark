<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { clearStorySession, storyApi } from '@/api/story.js'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import StoryLoading from '@/components/StoryLoading.vue'

const route = useRoute()
const router = useRouter()
const loading = ref(true)
const creating = ref(false)
const error = ref('')
const project = ref(null)
const projectId = computed(() => String(route.params.projectId || ''))
let loadSequence = 0

function defaultStepFor(result, episode) {
  const hasShots = Number(episode?.segment_count ?? episode?.segments?.length ?? 0) > 0
  if (hasShots) return 'shots'
  if (['shots', 'storyboard', 'segments', 'video'].includes(result?.active_step)) return 'shots'
  return 'script'
}

function studioLocation(episodeId, defaultStep = 'script') {
  const { episode: _episode, ...query } = route.query
  const step = query.segment === 'export' ? 'film' : String(query.step || defaultStep)
  return { name: 'studio', params: { episodeId }, query: { ...query, step: ['script','assets','shots','stage3d','film'].includes(step) ? step : defaultStep } }
}

async function load() {
  const sequence = ++loadSequence
  const id = projectId.value
  loading.value = true
  error.value = ''
  project.value = null
  try {
    // Fetch only routing data while the editor bundle loads.
    void import('./StudioView.vue').catch(() => {})
    const result = await storyApi.projectEntry(id)
    if (sequence !== loadSequence || id !== projectId.value) return
    project.value = result
    const episodes = result.episodes || []
    const selected = episodes.find(item => item.id === route.query.episode)
    const episode = selected || episodes.find(item => item.id === result.resume_episode_id) || episodes[0]
    if (episode) {
      const step = !selected && episode.id === result.resume_episode_id && result.resume_step
      await router.replace(studioLocation(episode.id, step || defaultStepFor(result, episode)))
    }
  } catch (requestError) {
    if (sequence === loadSequence) error.value = requestError.message || '无法读取项目'
  } finally {
    if (sequence === loadSequence) loading.value = false
  }
}

async function createFirstEpisode() {
  if (creating.value || !project.value) return
  creating.value = true
  error.value = ''
  const id = projectId.value
  try {
    const episode = await storyApi.createEpisode(id, '第1集')
    if (id === projectId.value) await router.replace(studioLocation(episode.id))
  } catch (requestError) {
    if (id === projectId.value) error.value = requestError.message || '新建剧集失败'
  } finally {
    creating.value = false
  }
}
function logout() { clearStorySession(); router.replace({ name: 'home' }) }
watch(() => route.fullPath, () => {
  if (route.name === 'project-detail') load()
  else loadSequence += 1
}, { immediate: true })
onBeforeUnmount(() => { loadSequence += 1 })
</script>

<template>
  <main class="library-page app-chrome-page project-entry-page">
    <StoryAppChrome v-if="!loading" :current-project-id="projectId" @logout="logout" />
    <section class="library-main">
      <StoryLoading v-if="loading" compact class="project-entry-loading" message="正在打开工作台" />
      <section v-else class="project-entry-state">
        <h1>{{ project?.title || '无法打开项目' }}</h1>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-else>项目暂无剧集</p>
        <div><RouterLink to="/projects">返回我的项目</RouterLink><button v-if="project && !project.episodes?.length" class="primary" type="button" :disabled="creating" @click="createFirstEpisode">{{ creating ? '正在新建…' : '新建第1集' }}</button><button v-else type="button" @click="load">重试</button></div>
      </section>
    </section>
  </main>
</template>
