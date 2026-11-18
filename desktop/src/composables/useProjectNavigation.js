import { ref } from 'vue'

import { storyApi } from '@/api/story.js'

const projects = ref([])
const projectsLoading = ref(false)
const projectsError = ref(false)
const quickVideos = ref([])
const quickVideosLoading = ref(false)
const quickVideosError = ref(false)

let projectsLoaded = false
let projectsRequest = null
let quickVideosLoaded = false
let quickVideosRequest = null

async function loadProjectNavigation({ force = false } = {}) {
  if (projectsLoaded && !force) return projects.value
  if (projectsRequest) return projectsRequest

  projectsLoading.value = true
  projectsError.value = false
  projectsRequest = storyApi.projectNavigation()
    .then((items) => {
      projects.value = Array.isArray(items) ? items : []
      projectsLoaded = true
      return projects.value
    })
    .catch(() => {
      projectsError.value = true
      return projects.value
    })
    .finally(() => {
      projectsLoading.value = false
      projectsRequest = null
    })

  return projectsRequest
}

function clearProjectNavigation() {
  projects.value = []
  projectsError.value = false
  projectsLoaded = false
}

async function loadQuickVideoNavigation({ force = false, limit = 6 } = {}) {
  if (quickVideosLoaded && !force) return quickVideos.value
  if (quickVideosRequest) return quickVideosRequest

  quickVideosLoading.value = true
  quickVideosError.value = false
  quickVideosRequest = storyApi.quickVideos(limit)
    .then((items) => {
      quickVideos.value = Array.isArray(items) ? items : []
      quickVideosLoaded = true
      return quickVideos.value
    })
    .catch(() => {
      quickVideosError.value = true
      return quickVideos.value
    })
    .finally(() => {
      quickVideosLoading.value = false
      quickVideosRequest = null
    })

  return quickVideosRequest
}

function clearQuickVideoNavigation() {
  quickVideos.value = []
  quickVideosError.value = false
  quickVideosLoaded = false
}

export function useProjectNavigation() {
  return {
    projects,
    projectsLoading,
    projectsError,
    loadProjectNavigation,
    clearProjectNavigation,
    quickVideos,
    quickVideosLoading,
    quickVideosError,
    loadQuickVideoNavigation,
    clearQuickVideoNavigation,
  }
}
