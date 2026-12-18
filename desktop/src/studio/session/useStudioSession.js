// @ts-check
/** @import * as T from '@/studio/ports' */
import { useWorkbench } from '@/composables/useWorkbench.js'
import { computed, inject, nextTick, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { clearStorySession, saveStoryCreatorProfile, storyApi, storyCreatorProfile } from '@/api/story.js'

/** @param {{callbacks:{load:T.Ports['session']['load']} & Pick<import('../workbench/types').Context,'refreshCast'|'applyChanges'|'invalidateScenes'>}} deps */
export function useStudioSession({ callbacks }) {
  const { load } = callbacks

  const lifetime = new AbortController()
  const { signal } = lifetime
  onBeforeUnmount(() => lifetime.abort())
  const route = useRoute()
  const router = useRouter()
  const loading = ref(true)
  const error = ref('')
  const notice = ref('')

  const creatorProfile = ref(storyCreatorProfile())
  /** @type {import('vue').Ref<T.EpisodeView>} */
  const episode = ref(null)

  const wb = useWorkbench({
    signal,
    episode: () => episode.value,
    /** @param {string} value */
    error(value) { error.value = value },
    /** @param {string} value */
    notice(value) { notice.value = value },
    ...callbacks,
    reload: () => load(),
    /** @param {string} id */
    openEpisode(id) { return router.push({ name: 'studio', params: { episodeId: id } }) },
    /** @param {string} id */
    selectShot(id) { selectedShotId.value = id },
  })
  const studioStepKeys = new Set(['script', 'assets', 'shots', 'stage3d', 'film'])
  const activeStep = ref(studioStepKeys.has(String(route.query.step)) ? String(route.query.step) : 'script')

  /** @type {import('vue').Ref<T.Job>} */
  const activeJob = ref(null)

  /** @type {import('vue').Ref<T.Job>} */
  const comicPreparation = ref(null)
  const comicPreparationPending = computed(() => ['PENDING', 'RUNNING'].includes(comicPreparation.value?.status))

  const preparingJob = ref(false)
  const backgroundJobId = ref('')
  const loadingJobKey = computed(() => {
    if (preparingJob.value) return 'preparing'
    return activeJob.value?.id || ''
  })
  const showCreativeLoading = computed(() => !error.value && (preparingJob.value || ['PENDING', 'RUNNING'].includes(activeJob.value?.status)) && backgroundJobId.value !== loadingJobKey.value)

  /** @type {T.Ports['session']['agentPanel']} */
  const agentPanel = inject('creativeAgentPanel')

  const imagePreview = ref(null)

  const creatingAllCharacterAssets = ref(false)

  watch(
    () => route.query.step,
    (step) => {
      if (typeof step === 'string' && studioStepKeys.has(step)) activeStep.value = step
    },
  )

  watch(
    () => route.query.segment,
    (segmentId) => {
      if (activeStep.value !== 'shots' || !segmentId || !episode.value) return
      nextTick(() => scrollToRequestedShot(String(segmentId)))
    },
  )

  /** @type {import('vue').ComputedRef<Partial<T.ProjectRecord>>} */
  const project = computed(() => episode.value?.project || {})

  const projectVideoStats = computed(() => {
    const stats = project.value?.video_generation_stats
    if (stats) {
      return {
        count: Number(stats.count || 0),
        durationSeconds: Number(stats.duration_seconds || 0),
      }
    }
    const videos = segments.value
      .map((segment) => segment.video)
      .filter((video) => video && !video.copied_from_video_id && !video.upscale && !video.edit
        && video.model_name !== '本机导入' && video.output_url && video.status !== 'FAILED')
    return {
      count: videos.length,
      durationSeconds: Math.round(videos.reduce((sum, video) => sum + (Number(video.duration_seconds) || 0), 0) * 10) / 10,
    }
  })

  const segments = computed(() => episode.value?.segments || [])
  const storyboardPreviewOpen = ref(false)
  /** @param {string} id */
  function editPreviewShot(id) {
    storyboardPreviewOpen.value = false
    sceneFilter.value = ''
    scrollToRequestedShot(id)
  }
  const selectedShotId = ref(String(route.query.segment || ''))
  const sceneFilter = ref('')

  const filteredSegments = computed(() => sceneFilter.value ? segments.value.filter(item => String(item.scene_key || item.location) === sceneFilter.value) : segments.value)
  const currentShot = computed(() => {
    const items = sceneFilter.value && filteredSegments.value.length ? filteredSegments.value : segments.value
    return items.find(item => item.id === selectedShotId.value) || items[0] || null
  })

  const visibleShots = computed(() => currentShot.value ? [currentShot.value] : [])

  const workbenchSteps = [{ key: 'script', label: '项目设置', icon: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6' }, { key: 'assets', label: '资料库', icon: 'M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z' }, { key: 'shots', label: '分镜', icon: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z' }, { key: 'stage3d', label: '三维演播厅', icon: 'M12 2 2.5 7.5v10L12 23l9.5-5.5v-10zM2.5 7.5 12 13l9.5-5.5M12 13v10' }, { key: 'film', label: '短片', icon: 'M4 8h16v13H4zM4 3h16v5H4zM8 3l3 5M15 3l3 5M10 12l5 3-5 3z' }]
  /** @param {string} step */
  function openWorkbenchStep(step) {
    activeStep.value = step
    router.replace({ query: { ...route.query, step, segment: step === 'stage3d' || step === 'shots' ? selectedShotId.value : undefined, view: step === 'script' ? route.query.view : undefined } })
  }
  /** @param {T.Shot} segment */
  function selectWorkbenchShot(segment) {
    selectedShotId.value = segment.id
  }

  const projectCast = computed(() => episode.value?.cast || [])
  const projectAspectOptions = [{ value: '16:9', label: '16:9 横屏' }, { value: '9:16', label: '9:16 竖屏' }, { value: '1:1', label: '1:1 方屏' }]

  const splittingScript = computed(() => [activeJob.value, ...(episode.value?.jobs || [])].some(job =>
    job && ['STORYBOARD_GENERATE', 'SCRIPT_GENERATE'].includes(job.job_type) && ['PENDING', 'RUNNING'].includes(job.status)))
  const jobRunning = computed(() => comicPreparationPending.value || preparingJob.value || creatingAllCharacterAssets.value || ['PENDING', 'RUNNING'].includes(activeJob.value?.status))

  /** @param {CustomEvent} event */
  function syncCreatorProfile(event) {
    creatorProfile.value = event?.detail || storyCreatorProfile()
  }

  /** @param {CustomEvent} event */
  function syncProjectUpdate(event) {
    const updated = event?.detail?.project
    if (!updated || String(updated.id) !== String(project.value?.id || '')) return
    episode.value = { ...episode.value, project: { ...project.value, ...updated } }
  }

  /** @param {string} segmentId */
  function scrollToRequestedShot(segmentId) {
    if (segmentId === 'export') { openWorkbenchStep('film'); return }
    selectedShotId.value = segmentId
    nextTick(() => document.getElementById(`shot-${segmentId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  /** @param {T.Shot} segment */
  function scrollToSegment(segment) {
    selectedShotId.value = segment.id
  }

  async function refreshCreatorProfile() {
    const profile = await storyApi.profile()
    creatorProfile.value = profile
    saveStoryCreatorProfile(profile)
  }

  /** @param {PointerEvent} event */
  function closeWorkbenchMenus(event) {
    if (event.target instanceof Element && !event.target.closest('[data-wb-menu],.wb-prop-picker,.story-select__menu.is-workbench')) wb.menu = ''
  }
  onMounted(() => document.addEventListener('pointerdown', closeWorkbenchMenus, { signal }))

  function logout() {
    clearStorySession()
    router.replace({ name: 'home' })
  }

  return {
    episode, segments, project, projectVideoStats, wb, sceneFilter, projectCast, filteredSegments,
    route, router, signal, error, splittingScript, jobRunning, agentPanel, notice, activeJob,
    refreshCreatorProfile, load, currentShot, comicPreparation, activeStep, preparingJob,
    backgroundJobId, imagePreview, selectedShotId, selectWorkbenchShot, syncCreatorProfile,
    syncProjectUpdate, loading, creatorProfile, studioStepKeys, comicPreparationPending,
    scrollToRequestedShot, scrollToSegment, openWorkbenchStep,
    creatingAllCharacterAssets, projectAspectOptions, visibleShots, storyboardPreviewOpen,
    editPreviewShot, showCreativeLoading, loadingJobKey, workbenchSteps, logout,
  }
}
