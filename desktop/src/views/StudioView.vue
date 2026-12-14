<script setup>
import StoryVideoPlayer from '@/components/StoryVideoPlayer.vue'
import StoryPromptEditor from '@/components/StoryPromptEditor.vue'
import { recognizePromptMentions } from '../../desktop/prompt-mentions.mjs'
import { formatShotFrameMentions, formatShotImageMention, hasShotImageMention, nextShotImageNumber, normalizeShotImageMention, removeShotImageMention,
  shotImageMention, shotImageMentionNameFor } from '../../desktop/shot-image-mention.mjs'
import { characterReferenceUrl } from '../../desktop/character-reference.mjs'
import { bypassedFilmShotIds, filmBypassKey, isFilmClipIncluded } from '../../desktop/film-shot-participation.mjs'
import StoryTaskStatus from '@/components/StoryTaskStatus.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import WorkbenchVideoRegion from '@/components/WorkbenchVideoRegion.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import WorkbenchDialogs from '@/components/WorkbenchDialogs.vue'
import WorkbenchAssetGrid from '@/components/WorkbenchAssetGrid.vue'
import { isFavorite, libraryFavoriteId } from '@/composables/assetFavorites.js'
import WorkbenchMediaLibraryGrid from '@/components/WorkbenchMediaLibraryGrid.vue'
import WorkbenchImageEditor from '@/components/WorkbenchImageEditor.vue'
import WorkbenchVoice from '@/components/WorkbenchVoice.vue'
import FilmExportDialog from '@/components/FilmExportDialog.vue'
import FilmUpscaleButton from '@/components/FilmUpscaleButton.vue'
import FilmClipPicker from '@/components/FilmClipPicker.vue'
import { blackFilmMedia, filmMediaKey, filmShotMedia } from '@/utils/filmMedia.js'
import WorkbenchFilmEditor from '@/components/WorkbenchFilmEditor.vue'
import MasterPanel from '@/stage/MasterPanel.vue'
import FilmTimelineTracks from '@/components/FilmTimelineTracks.vue'
import FilmPreviewCaptions from '@/components/FilmPreviewCaptions.vue'
import FilmTimelineRuler from '@/components/FilmTimelineRuler.vue'
import FilmSourceInfo from '@/components/FilmSourceInfo.vue'
import VideoVersionDetails from '@/components/VideoVersionDetails.vue'
import FilmClipTrimHandles from '@/components/FilmClipTrimHandles.vue'
import { filmClipTrim } from '@/utils/filmClipTrim.js'
import FilmLookFields from '@/components/FilmLookFields.vue'
import FilmPostFields from '@/components/FilmPostFields.vue'
import FilmTransitionFields from '@/components/FilmTransitionFields.vue'
import { retainFilmTransitions, filmClipDuration, filmSpeed, filmSpeedPresets, filmTransitionFrame, filmTransitionInfo, filmDissolveLayer, isMissingShotFilmClip, storyboardFilmClips, syncFilmWhipSound, retimeFilmSubtitles } from '@/utils/filmTimeline.js'
import StoryboardPreview from '@/components/StoryboardPreview.vue'
import StylePickerDialog from '@/components/StylePickerDialog.vue'
import WorkbenchProjectOptions from '@/components/WorkbenchProjectOptions.vue'
import FrameLibraryGrid from '@/components/FrameLibraryGrid.vue'
import { creativeAgentContext, creativeAgentTaskChat, draggedFilmstripPreview, filmstripReferenceMime as filmstripMime, openCreativeAgent } from '@/composables/creativeAgent.js'
import { useWorkbench } from '@/composables/useWorkbench.js'
import { useFilmSourceDurations } from '@/composables/useFilmSourceDurations.js'
import { aiSettingsRevision, openAiSettings } from '@/composables/aiSettings.js'
import { usesArkCharacterAssets, characterImageReferenceCount } from '@/utils/videoCharacterReferences.js'
import { formatBillingAmount } from '@/utils/billingUnits.js'
import { copyPlainText, formatStoryboardTable } from '@/utils/clipboard.js'
import { localH3ProgressLabel } from '@/utils/videoProgress.js'
import { localVideoThumbnailUrl } from '@/utils/videoThumbnail.js'
import { lockedStyleVersions } from '@/utils/styleVersions.js'
import { defineAsyncComponent, computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { clearStorySession, isCompshareH3Enabled, saveStoryCreatorProfile, storyApi, storyCreatorProfile } from '@/api/story.js'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import CreatorAccount from '@/components/CreatorAccount.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'
import SceneGenerationModal from '@/components/SceneGenerationModal.vue'
import StorySelect from '@/components/StorySelect.vue'
import WorkbenchCoverPanel from '@/components/WorkbenchCoverPanel.vue'
import AutodlVideoInputs from '@/components/AutodlVideoInputs.vue'
import { jobLabel, roleLabel, statusLabel, styleLabel } from '@/utils/labels.js'
import VideoModelMark from '@/components/VideoModelMark.vue'
import { normalizeVideoModelName, vgenvTiers } from '../../desktop/vgenv-model.mjs'
import { appendVideoStyle } from '../../desktop/video-style.mjs'

const route = useRoute()
const router = useRouter()
const loading = ref(true)
const error = ref('')
const notice = ref('')
const failedShotPosters = ref(new Set())
const filmstripCanvases = new Map()
const filmstripShotMime = 'application/x-framemark-filmstrip-shot'
const shotImageMime = 'application/x-framemark-shot-image'
const filmstripDrag = shallowRef(null)
const filmstripDropIndex = ref(-1)
const savingFilmstripOrder = ref(false)
const draggingShotImage = ref(false)
const addingFilmstripFrame = ref('')
const savingShotImageReference = ref('')
let filmstripDragX = 0
let filmstripScrollFrame = 0
const creatorProfile = ref(storyCreatorProfile())
const workbenchBalance = computed(() => {
  const value=formatBillingAmount(creatorProfile.value.wallet,'available_cny').replace(/\s*积分$/, '')
  const [whole,fraction]=value.split('.')
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')+(fraction?'.'+fraction:'')
})
const episode = ref(null)
const characters = ref([])
const localVideoInput = ref(null)
async function importLocalVideo(event) {
  const file=event.target.files[0];event.target.value=''
  if(!file||!currentShot.value)return
  const target=currentShot.value
  try {
    const probe=document.createElement('video'),url=URL.createObjectURL(file)
    probe.src=url
    const duration=await new Promise((resolve,reject)=>{probe.onloadedmetadata=()=>resolve(probe.duration);probe.onerror=()=>reject(new Error('无法读取此视频，请使用 MP4 或 WebM'))})
    URL.revokeObjectURL(url)
    const media=await storyApi.uploadMedia(file,'segment_video',project.value.id)
    const response=await fetch(`/api/story/segments/${target.id}/external-videos`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({outputUrl:media.url,durationSeconds:duration})})
    const result=await response.json();if(!response.ok)throw new Error(result.detail||'视频导入失败')
    await refreshEpisodeInPlace();notice.value='本机视频已导入'
  }catch(reason){error.value=reason.message}
}
const wb = useWorkbench({ episode: () => episode.value, error: value => { error.value = value }, notice: value => { notice.value = value }, reload: () => load(), openEpisode: id => router.push({ name: 'studio', params: { episodeId: id } }), selectShot: id => { selectedShotId.value = id } })
const requestedStep = ['script', 'assets', 'shots', 'stage3d', 'film'].includes(String(route.query.step || '')) ? String(route.query.step) : ''
const activeStep = ref(requestedStep || 'script')
const scriptMode = ref('IMPORT')
const scriptDraft = ref('')
const storyBrief = ref('')
const targetDuration = ref(60)
const segmentDuration = ref(8)
const requestedSegmentCount = ref(null)
const selectedVersionIds = ref([])
const activeJob = ref(null)
const batchUpscaling = ref(null)
const comicPreparation = ref(null)
const comicPreparationPending = computed(() => ['PENDING', 'RUNNING'].includes(comicPreparation.value?.status))
let comicPollId = ''
onBeforeUnmount(() => { comicPollId = '' })
const preparingJob = ref(false)
const backgroundJobId = ref('')
const loadingJobKey = computed(() => {
  if (preparingJob.value) return 'preparing'
  return activeJob.value?.id || ''
})
const showCreativeLoading = computed(() => !error.value && (preparingJob.value || ['PENDING', 'RUNNING'].includes(activeJob.value?.status)) && backgroundJobId.value !== loadingJobKey.value)
const segmentDrafts = ref({})
const shotPromptEditor = ref(null)
const agentPanel = inject('creativeAgentPanel')
const segmentSettings = ref({})
const savingSegmentId = ref('')
const savingSegmentDurationId = ref('')
const savingFilmParticipation = ref(new Set())
const DEFAULT_AI_INSTRUCTION = '关闭后期字幕、标题和水印，保留画面中明确指定的招牌、服装字样与标识。对白只通过声音表达。'
const aiInstruction = ref(DEFAULT_AI_INSTRUCTION)
const aiWritingScope = ref('')
const savingVideoModelId = ref('')
const recentlyAiWritten = ref([])
const aiPromptProposalDialog = ref(null)
const aiPromptHistory = computed(() => Object.fromEntries((episode.value?.jobs || [])
  .filter(job => job.job_type === 'SEGMENT_AI_WRITE' && job.status === 'DONE')
  .flatMap(job => (job.result_json?.proposals || []).map(proposal => [proposal.segment_id, proposal]))))
const promptOptimizationErrors = ref({})
const imageOptions = ref({ models: [], default_model: '' })
const frameSettings = ref({})
const frameConfirmation = ref(null)
const videoOptions = ref({ models: [], default_model: '', default_resolution: '480p', duration_seconds: 5 })
const videoConfirmation = ref(null)
const continuityFramePicker = ref(null)
const continuityFrameVideo = ref(null)
let continuityFrameSearchTimer = 0
const videoReferencePicker = ref(null)
const videoReferenceDialog = ref(null)
const videoReferencePlayer = ref(null)
const videoReferenceFileInput = ref(null)
let videoReferenceSearchTimer = 0
const customReferenceUploader = ref(null)
const customReferenceFileInput = ref(null)
const customReferenceDragSegmentId = ref('')
const videoHistory = ref(null)
const videoHistoryLoading = ref(false)
const videoHistoryPlayer = ref(null)
const videoHistoryList = ref(null)
const videoEdit = ref(null)
const videoUpscaleTarget = ref(null)
const videoEditTrack = ref(null)
const videoEditDragging = ref('')
const videoEditActiveHandle = ref('end')
let videoEditDragCleanup = null
const selectingVideoId = ref('')
const pollingVideoIds = ref([])
const persistingCompshareVideoIds = ref([])
const pollingExportJobId = ref('')
const subtitleBurning = ref(false)
const subtitleBurnError = ref('')
const addingSegmentAfterId = ref('')
const segmentRemoval = ref(null)
const segmentMerge = ref(null)
const exportConfirmation = ref(null)
const exportScreen = ref(null)
const productionPreview = ref(null)
const productionPreviewRequestId = ref(0)
const coverDesigner = ref(null)
const coverDesignerVideo = ref(null)
const pollingCoverJobId = ref('')
const imagePreview = ref(null)
const styleLibrary = ref([])
const stylePicker = ref(false)
const bindingStyleVersionId = ref(null)
const sceneLibrary = ref([])
const sceneSelections = ref({})
const bindingSceneId = ref('')
const sceneGenerator = ref(null)
const scenePicker = ref(null)
const referenceActionMenuSegmentId = ref('')
const shotImageTask = ref(null)
const creatingCastAssetId = ref('')
const creatingAllCharacterAssets = ref(false)
const castPicker = ref(null)
const castSearch = ref('')
const castFavoritesOnly = ref(false)
const bindingCastId = ref('')
const segmentCharacterPicker = ref(null)
const segmentCharacterSearch = ref('')
const segmentCharacterFavoritesOnly = ref(false)
const savingSegmentCharacterId = ref('')
const DEFAULT_VIDEO_DURATIONS = Array.from({ length: 12 }, (_, index) => index + 4)
const COMPSHARE_H3_MODEL = {
  model_name: 'MiniMax-H3',
  display_name: '优云智算 MiniMax H3',
  resolutions: ['768P', '1080P', '2K'],
  default_resolution: '768P',
  duration_seconds: DEFAULT_VIDEO_DURATIONS,
  supports_audio: false,
}

function withCompshareH3VideoOption(options) {
  if (!isCompshareH3Enabled()) return options
  return {
    ...options,
    default_model: COMPSHARE_H3_MODEL.model_name,
    default_resolution: COMPSHARE_H3_MODEL.default_resolution,
    models: [COMPSHARE_H3_MODEL, ...(options.models || []).filter((model) => model.provider_key === 'autodl')],
  }
}

async function syncCompshareH3Mode() {
  if (!isCompshareH3Enabled()) {
    videoOptions.value = await storyApi.videoOptions().catch(() => videoOptions.value)
    return
  }
  const options = withCompshareH3VideoOption(videoOptions.value)
  videoOptions.value = options
  for (const settings of Object.values(segmentSettings.value)) {
    settings.modelName = COMPSHARE_H3_MODEL.model_name
    if (!COMPSHARE_H3_MODEL.resolutions.includes(settings.resolution)) {
      settings.resolution = COMPSHARE_H3_MODEL.default_resolution
    }
    if (!COMPSHARE_H3_MODEL.duration_seconds.includes(Number(settings.durationSeconds))) {
      settings.durationSeconds = 5
    }
  }
}

function usesCompshareH3Direct(settings) {
  return settings?.modelName === 'MiniMax-H3' && isCompshareH3Enabled()
}

function usesCloudVideo(settings) {
  return videoOptions.value.models.some(model => model.model_name === settings?.modelName
    && ['compshare', 'autodl', 'vgenv'].includes(model.provider_key))
}

function supportsVideoReference(settings) {
  return settings?.modelName === 'MiniMax-H3' || videoOptions.value.models.some(
    model => model.model_name === settings?.modelName && model.supports_video_reference,
  )
}

function supportsFrameInputs(settings) {
  return usesCompshareH3Direct(settings) || Boolean(videoOptions.value.models?.find(
    (model) => model.model_name === settings?.modelName && model.supports_first_last_frame,
  ))
}

function supportedVideoDurations(model) {
  if (!model?.duration_seconds?.length) return DEFAULT_VIDEO_DURATIONS
  return [...new Set(model.duration_seconds.map(Number))]
    .filter((duration) => Number.isInteger(duration))
    .sort((left, right) => left - right)
}

watch(() => route.params.episodeId, (id, previous) => {
  if (!id || id === previous) return
  selectedShotId.value = ''
  sceneFilter.value = ''
  subtitleBurnError.value = ''
  load({ showLoading: true })
})

const StageEditor = defineAsyncComponent(() => import('@/stage/StageEditor.vue'))
const studioStepKeys = new Set(['script', 'assets', 'shots', 'stage3d', 'film'])

watch(
  () => route.query.step,
  (step) => {
    if (studioStepKeys.has(step)) activeStep.value = step
  },
)

watch(
  () => route.query.segment,
  (segmentId) => {
    if (activeStep.value !== 'shots' || !segmentId || !episode.value) return
    nextTick(() => scrollToRequestedShot(String(segmentId)))
  },
)

const project = computed(() => episode.value?.project || {})
const savingProjectAspect = ref(false)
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
const originalIdea = computed(() => project.value.idea || episode.value?.script_record?.story_brief || '')
const segments = computed(() => episode.value?.segments || [])
const storyboardPreviewOpen = ref(false)
function editPreviewShot(id) {
  storyboardPreviewOpen.value = false
  sceneFilter.value = ''
  scrollToRequestedShot(id)
}
const selectedShotId = ref(String(route.query.segment || ''))
const sceneFilter = ref('')
const assetTab = ref('characters')
const scriptOverview = computed(() => route.query.view === 'overview')
const filteredCast = computed(() => {
  if (!sceneFilter.value) return projectCast.value
  const ids = new Set(filteredSegments.value.flatMap(segment => (segment.characters || []).map(character => character.id)))
  return projectCast.value.filter(character => ids.has(character.id))
})
const filteredSceneGroups = computed(() => sceneFilter.value ? sceneGroups.value.filter(group => String(group.segments[0]?.scene_key || group.location) === sceneFilter.value) : sceneGroups.value)
const showPlan = ref(false)
const filteredSegments = computed(() => sceneFilter.value ? segments.value.filter(item => String(item.scene_key || item.location) === sceneFilter.value) : segments.value)
const currentShot = computed(() => {
  const items = segments.value
  return items.find(item => item.id === selectedShotId.value) || items[0] || null
})
const shotStrip = ref(null)
const canSortFilmstrip = computed(() => segments.value.length > 1 && !savingFilmstripOrder.value && !jobRunning.value)
watch([shotStrip, () => currentShot.value?.id], ([track]) => {
  track?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' })
}, { flush: 'post' })
function shotDurationLabel(segment) {
  return `${formatVideoEditSecond(segmentSettings.value[segment.id]?.durationSeconds ?? segment.duration_seconds)} 秒`
}
const shotImageTab = ref('frame')
const selectedShotImageNumber = ref(0)
const currentShotImages = computed(() => shotImages(currentShot.value))
const selectedShotImage = computed(() => currentShotImages.value.find(image => image.number === selectedShotImageNumber.value)
  || currentShotImages.value[0] || null)
watch(() => currentShot.value?.id, () => { selectedShotImageNumber.value = 0 })
const shotImageTabLabel = computed(() => shotImageTab.value === 'frame' ? '分镜图' : '站位图')
const shotImageGenerateLabel = computed(() => shotImageTab.value === 'frame'
  ? (selectedShotImage.value?.url ? '洗图（高清重绘）' : 'AI 生成分镜图')
  : `生成${shotImageTabLabel.value}`)
const shotImageUrl = computed(() => shotImageTab.value === 'frame' ? selectedShotImage.value?.url : wb.data.images?.[`position:${currentShot.value?.id}`]?.url || '')
const shotImageUsageLabels = {
  reference: '参与生成',
  preview: '仅预览',
  shared: '同图已引用',
  first: '视频首帧',
  last: '视频尾帧',
}
const shotImageUsage = computed(() => {
  const shot = currentShot.value
  const settings = shot && segmentSettings.value[shot.id]
  const model = settings && modelForSegment(shot.id)
  if (!model) return {}
  if (supportsFrameInputs(settings) && settings.continuityMode === 'STRICT_FIRST_FRAME' && settings.firstFrameUrl) {
    const role = key => settings.firstFrameKey === key ? 'first'
      : settings.lastFrameKey === key && settings.lastFrameUrl ? 'last' : 'preview'
    return { scene: role('scene'), frame: role('current') }
  }
  const request = videoRequestSettings(shot, settings)
  const sceneUrl = shot.scene?.reference_url
  if (['local-h3','compshare','autodl','vgenv'].includes(model.provider_key) && !usesCompshareH3Direct(settings) && sceneUrl && sceneUrl === shot.frame_url
    && !shot.comic_source_asset_id) {
    return { scene: request.useCurrentFrame && request.useSceneReference ? 'shared' : 'preview',
      frame: request.useCurrentFrame ? 'reference' : 'preview' }
  }
  const directUrls = usesCompshareH3Direct(settings) ? directReferenceImageUrls(shot, settings) : null
  const usage = (enabled, url) => enabled && (!directUrls || directUrls.includes(url)) ? 'reference' : 'preview'
  return {
    scene: usage(request.useSceneReference, sceneUrl),
    frame: usage(request.useCurrentFrame, shot.frame_url),
  }
})
const shotImageBusy = computed(() => wb.busy || jobRunning.value || Boolean(shotImageTask.value))
const currentShotImageTask = computed(() => shotImageTask.value?.segmentId === currentShot.value?.id ? shotImageTask.value : null)
const pendingAddedShotImage = computed(() => {
  const task = currentShotImageTask.value
  return task?.operation === 'generate' && !currentShotImages.value.some(image => image.number === task.number) ? task : null
})
function isWashingShotImage(number) {
  return currentShotImageTask.value?.operation === 'wash' && currentShotImageTask.value.number === number
}
const shotFrameReferenced = computed(() => ['reference','first','last'].includes(shotImageUsage.value.frame))
const showingShotFrameChoices = computed(() => {
  const settings = segmentSettings.value[currentShot.value?.id]
  return supportsFrameInputs(settings) && settings?.continuityMode === 'STRICT_FIRST_FRAME' && Boolean(settings.firstFrameUrl)
})
const promptExtraImageCards = computed(() => {
  const shot = currentShot.value
  const settings = segmentSettings.value[shot?.id]
  if (!showingShotFrameChoices.value) return extraShotImageReferences(shot)
  return (shot?.shot_images || []).filter(image => settings.shotImageReferenceIds?.includes(image.media_id)
    || [settings.firstFrameKey, settings.lastFrameKey].includes(shotImageKey(image)))
})
const shotSceneReferenced = computed(() => Boolean(currentShot.value?.scene?.reference_url)
  && (segmentSettings.value[currentShot.value.id]?.useSceneReference
    || ['reference', 'shared', 'first', 'last'].includes(shotImageUsage.value.scene)))
const shotCharacterReferences = computed(() => {
  const shot = currentShot.value
  // Keep selected assets visible when frame mode temporarily excludes them from the request.
  return shot ? promptReferenceCharacters(shot, { ...segmentSettings.value[shot.id], continuityMode: 'REFERENCE' }) : []
})
const selectedShotImageUsage = computed(() => {
  const image = selectedShotImage.value
  if (!image) return ''
  if (image.number === 1) return shotImageUsage.value.frame || 'preview'
  if (showingShotFrameChoices.value) {
    return frameRoleActive(currentShot.value, shotImageKey(image), 'first_frame') ? 'first'
      : frameRoleActive(currentShot.value, shotImageKey(image), 'last_frame') ? 'last' : 'preview'
  }
  return extraShotImageReferences(currentShot.value).some(item => item.media_id === image.media_id) ? 'reference' : 'preview'
})
async function washWorkbenchShotImage(segment, image, skipConfirm = false) {
  if (!segment || !image?.url || shotImageTask.value) return
  const execute = async () => {
    shotImageTask.value = { segmentId: segment.id, number: image.number, operation: 'wash' }
    error.value = ''
    notice.value = `正在后台对镜头 ${wb.shotLabel(segment)} 的分镜图 ${image.number} 进行高清洗图…`
    try {
      const { media } = await storyApi.washShotFrame(segment.id, image.url)
      if (!media?.id) throw new Error('洗图未返回有效图片')
      const target = shotImageTarget(segment, 'frame')
      const settings = segmentSettings.value[segment.id]
      const payload = image.number === 1
        ? { kind: 'frame', mediaId: media.id, useCurrentFrame: Boolean(settings?.useCurrentFrame ?? true) }
        : { kind: 'frame', mediaId: media.id, replaceImageId: image.media_id }
      const updated = await storyApi.bindWorkbenchImage(target.episodeId, target.segmentId, payload)
      const current = segments.value.find(item => item.id === segment.id)
      if (current) applyWorkbenchShotFrameUpdate(current, updated)
      if (currentShot.value?.id === segment.id) {
        shotImageTab.value = 'frame'
        selectedShotImageNumber.value = image.number
      }
      notice.value = `已完成镜头 ${wb.shotLabel(segment)} 分镜图 ${image.number} 高清洗图`
      window.dispatchEvent(new Event('story:frame-library-updated'))
    } catch (requestError) {
      error.value = requestError.message || '洗图失败'
    } finally {
      shotImageTask.value = null
    }
  }
  if (skipConfirm) {
    void execute()
    return
  }
  wb.ask('高清洗图', `对镜头 ${wb.shotLabel(segment)} 的分镜图 ${image.number} 进行高清重绘并替换原图？将在后台处理。`, () => { void execute() })
}

function createWorkbenchShotImage() {
  if (!currentShot.value) return
  if (shotImageTab.value === 'frame') {
    if (selectedShotImage.value?.url) washWorkbenchShotImage(currentShot.value, selectedShotImage.value)
    else openFrameConfirmation(currentShot.value)
  } else {
    wb.openBatch(shotImageTab.value)
    wb.selected = [currentShot.value.id]
  }
}
const shotSettingsOpen = ref(false)
watch(() => currentShot.value?.id, () => { shotSettingsOpen.value = false })
const visibleShots = computed(() => currentShot.value ? [currentShot.value] : [])
const sceneFilterOptions = computed(() => [{ value: '', label: '全部场次' }, ...sceneGroups.value.map(group => ({ value: String(group.segments[0]?.scene_key || group.location), label: `第 ${group.sceneOrder} 场 · ${group.location}` }))])
const workbenchSteps = [{ key: 'script', label: '项目设置', icon: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6' }, { key: 'assets', label: '资料库', icon: 'M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z' }, { key: 'shots', label: '分镜', icon: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z' }, { key: 'stage3d', label: '三维演播厅', icon: 'M12 2 2.5 7.5v10L12 23l9.5-5.5v-10zM2.5 7.5 12 13l9.5-5.5M12 13v10' }, { key: 'film', label: '短片', icon: 'M4 8h16v13H4zM4 3h16v5H4zM8 3l3 5M15 3l3 5M10 12l5 3-5 3z' }]
function openWorkbenchStep(step) {
  activeStep.value = step
  router.replace({ query: { ...route.query, step, segment: step === 'stage3d' || step === 'shots' ? selectedShotId.value : undefined, view: step === 'script' ? route.query.view : undefined } })
}
function selectWorkbenchShot(segment) {
  selectedShotId.value = segment.id
}
async function focusScriptScene(group) {
  if (scriptOverview.value) { await router.replace({query:{...route.query,view:undefined}}); await nextTick() }
  const editor = document.querySelector('.script-editor-panel > textarea')
  if (!editor) return
  const index = scriptDraft.value.indexOf(group.location)
  editor.focus()
  if (index >= 0) { editor.setSelectionRange(index, index); editor.scrollTop = Math.max(0, scriptDraft.value.slice(0, index).split('\n').length * 30 - 60) }
}
const videoReferenceProjectOptions = computed(() => {
  const picker = videoReferencePicker.value
  if (!picker) return []
  const currentProjectId = String(project.value.id || '')
  return [
    { value: currentProjectId, label: `当前项目 · ${project.value.title || '未命名项目'}` },
    { value: '__all__', label: '所有项目' },
    ...(picker.projects || [])
      .filter((item) => String(item.id) !== currentProjectId)
      .map((item) => ({ value: String(item.id), label: item.title })),
  ]
})
const continuityFrameProjectOptions = computed(() => {
  const picker = continuityFramePicker.value
  if (!picker) return []
  const currentProjectId = String(project.value.id || '')
  return [
    { value: currentProjectId, label: `当前项目 · ${project.value.title || '未命名项目'}` },
    { value: '__all__', label: '所有项目' },
    ...(picker.projects || [])
      .filter((item) => String(item.id) !== currentProjectId)
      .map((item) => ({ value: String(item.id), label: item.title })),
  ]
})
const segmentTimeline = computed(() => {
  let elapsedSeconds = 0
  return Object.fromEntries(segments.value.map((segment) => {
    const configuredDuration = Number(segmentSettings.value[segment.id]?.durationSeconds || 0)
    const durationSeconds = configuredDuration > 0
      ? configuredDuration
      : Number(segment.video?.duration_seconds || segment.duration_seconds || 5)
    const startSeconds = elapsedSeconds
    elapsedSeconds += durationSeconds
    return [segment.id, {
      durationSeconds,
      timecode: `${formatExportTimecode(startSeconds)}–${formatExportTimecode(elapsedSeconds)}`,
    }]
  }))
})
function storyboardPromptText(segment) {
  return String(segmentDrafts.value[segment.id]?.videoPrompt ?? segment.video_prompt ?? '').trim()
}
function adjustShotPrompt(segment) {
  const text = `请调优分镜 ${wb.shotLabel(segment)} 的提示词。结合项目原稿、当前剧本和已有成片，保留原对白、素材引用及原稿指定的调度。按本镜时长重新设计看不清的动作、景别和剪接，把新提示词应用到这一镜。`
  return agentPanel.value.sendShotRequest(text, {
    episodeId: segment.episode_id, segmentId: segment.id,
    scriptDraft: scriptDraft.value, sourcePrompt: storyboardPromptText(segment),
    shotSettings: segmentSettings.value[segment.id] && aiWriterSegmentContext(segment),
  })
}
const storyboardTextItems = computed(() => segments.value.map(storyboardPromptText).filter(Boolean))
const exportableStoryboardText = computed(() => storyboardTextItems.value.join('\r\n\r\n'))
const projectCast = computed(() => episode.value?.cast || [])
const projectAspectOptions = [{ value: '16:9', label: '16:9 横屏' }, { value: '9:16', label: '9:16 竖屏' }, { value: '1:1', label: '1:1 方屏' }]
const currentStyle = computed(() => (episode.value?.styles || []).find((item) => item.id === project.value.active_style_version_id) || null)
const styleVersions = computed(() => lockedStyleVersions(styleLibrary.value))
const videoStyleOptions = computed(() => [
  { value: '', label: currentStyle.value?.style_name ? `项目默认 · ${currentStyle.value.style_name}` : '项目默认' },
  ...styleVersions.value.filter(version => version.id !== currentStyle.value?.id).map(version => ({
    value: version.id,
    label: version.version_no > 1 ? `${version.styleName} · V${version.version_no}` : version.styleName,
  })),
])
const availableScenes = computed(() => sceneLibrary.value.flatMap((scene) =>
  (scene.versions || []).filter(version=>version.status==='LOCKED' && version.reference_url)
    .sort((a,b)=>b.version_no-a.version_no)
    .map(version=>({...version,sceneId:scene.id,sceneName:scene.name,sceneDescription:version.description || scene.description || ''}))
))

const plannedScenesByKey = computed(() => {
  const scenes = episode.value?.script_record?.ai_metadata_json?.scenes
  const byKey = new Map()
  for (const scene of Array.isArray(scenes) ? scenes : []) {
    const key = String(scene?.scene_id || scene?.scene_key || '').replace(/\s+/g, '').toLocaleLowerCase('zh-CN')
    if (key) byKey.set(key, scene)
  }
  return byKey
})

const sceneGroups = computed(() => {
  const groupsByKey = new Map()
  for (const segment of segments.value) {
    const sceneKey = String(segment.scene_key || '').trim() || `scene-order:${segment.scene_order || segment.segment_index}`
    if (!groupsByKey.has(sceneKey)) {
      groupsByKey.set(sceneKey, {
        sceneKey,
        sceneOrder: groupsByKey.size + 1,
        location: segment.location || '未命名场景',
        timeOfDay: segment.time_of_day || '',
        segments: [],
      })
    }
    groupsByKey.get(sceneKey).segments.push(segment)
  }
  return [...groupsByKey.values()].map((group) => {
    const plannedScene = plannedScenesByKey.value.get(
      String(group.sceneKey || '').replace(/\s+/g, '').toLocaleLowerCase('zh-CN'),
    ) || {}
    const ids = [...new Set(group.segments.map((segment) => segment.scene_version_id).filter(Boolean))]
    const versionId = ids.length === 1 ? ids[0] : ''
    return {
      ...group,
      sceneDescription: String(plannedScene.description || '').trim(),
      sceneImagePrompt: String(plannedScene.image_prompt || plannedScene.visual_prompt || '').trim(),
      versionId,
      mixed: ids.length > 1,
      selectedScene: availableScenes.value.find((scene) => scene.id === versionId) || null,
    }
  })
})
watch(sceneFilterOptions, (options) => {
  if (sceneFilter.value && (options.length < 3 || !options.some(option => option.value === sceneFilter.value))) {
    sceneFilter.value = ''
  }
})
const lockedVersions = computed(() =>
  characters.value.flatMap((character) =>
    (character.versions || [])
      .filter((version) => version.status === 'LOCKED')
      .map((version) => ({ ...version, characterId: character.id, characterName: character.name, description: character.description })),
  ),
)
const filteredCastVersions = computed(() => {
  const query = castSearch.value.trim().toLocaleLowerCase('zh-CN')
  return lockedVersions.value
    .filter(version => !castFavoritesOnly.value || isFavorite('character', version.characterId))
    .filter((version) => !query || [
    version.characterName,
    version.description,
    roleLabel(version.role_type),
    `第 ${version.version_no} 版`,
  ].some((value) => String(value || '').toLocaleLowerCase('zh-CN').includes(query)))
})
const plannedSegmentCount = computed(() => {
  const total = Number(targetDuration.value || 0)
  const preferred = Number(segmentDuration.value || 8)
  if (total < 4 || total > 600 || preferred < 4 || preferred > 15) return 0
  const minimum = Math.ceil(total / 15)
  const maximum = Math.floor(total / 4)
  if (requestedSegmentCount.value) {
    return Math.max(minimum, Math.min(maximum, Number(requestedSegmentCount.value)))
  }
  return Math.max(minimum, Math.min(maximum, Math.round(total / preferred)))
})
const segmentPlanTotalSeconds = computed(() => segments.value.reduce(
  (total, segment) => total + Number(segment.duration_seconds || 0),
  0,
))
const projectPlannedSeconds = computed(() => (project.value.episodes || []).reduce(
  (sum, item) => item.id === episode.value?.id ? sum : sum + Number(item.planned_duration_seconds || 0),
  segmentPlanTotalSeconds.value,
))
const minCustomSegmentCount = computed(() => Math.ceil(Number(targetDuration.value || 0) / 15))
const maxCustomSegmentCount = computed(() => Math.min(120, Math.floor(Number(targetDuration.value || 0) / 4)))
const customSegmentCount = computed({
  get: () => requestedSegmentCount.value || '',
  set: (value) => {
    const requested = Math.trunc(Number(value))
    if (!Number.isFinite(requested) || requested < 1) {
      requestedSegmentCount.value = null
      return
    }
    requestedSegmentCount.value = Math.max(
      minCustomSegmentCount.value,
      Math.min(requested, maxCustomSegmentCount.value),
    )
  },
})
const expectedSegments = computed(() => plannedSegmentCount.value)
const durationPlanValid = computed(() => (
  plannedSegmentCount.value > 0
  && Number(targetDuration.value) >= 4
  && Number(targetDuration.value) <= 600
  && Number(segmentDuration.value) >= 4
  && Number(segmentDuration.value) <= 15
))
const completedVideoSegments = computed(() => segments.value.filter((item) => videoHasPlayableOutput(item.video)))
const bypassedFilmShots = computed(() => bypassedFilmShotIds(segments.value))
const completedFilmVideoSegments = computed(() => completedVideoSegments.value.filter(shot => !bypassedFilmShots.value.has(shot.id)))
const projectYieldLabel = computed(() => {
  const generated = projectVideoStats.value.durationSeconds
  if (!generated) return '—'
  const current = completedVideoSegments.value.reduce((sum, shot) => sum + Number(shot.duration_seconds || 0), 0)
  const produced = (project.value.episodes || []).reduce((sum, item) =>
    item.id === episode.value?.id ? sum : sum + Number(item.produced_design_seconds || 0), current)
  return `${Number((100 * produced / generated).toFixed(1))}%`
})
const completedVideos = computed(() => completedVideoSegments.value.length)
const completedVideoDuration = computed(() => completedVideoSegments.value.reduce(
  (total, segment) => total + Number(segment.video?.duration_seconds || 0),
  0,
).toFixed(1))
const latestExport = computed(() => episode.value?.latest_export || null)
const isSavedExport = (job) => job?.status === 'DONE' && Boolean(job.result_json?.output_url)
const savedExport = computed(() => isSavedExport(latestExport.value)
  ? latestExport.value
  : episode.value?.jobs?.findLast(job => job.job_type === 'VIDEO_EXPORT' && isSavedExport(job)))
const completedExport = computed(() => savedExport.value?.result_json || null)
const canAddFilmSubtitles = computed(() => {
  const film = completedExport.value
  return film && (!['audio', 'edited'].includes(film.subtitle_source)
    || !film.burned_subtitle_url || film.burned_subtitle_url !== film.subtitle_url)
})
const addFilmSubtitlesLabel = computed(() => {
  if (subtitleBurning.value) {
    const task = activeJob.value
    return (task?.payload_json?.subtitleSourceId && ['PENDING', 'RUNNING'].includes(task.status) && task.message) || '正在添加字幕…'
  }
  return completedExport.value?.burned_subtitle_url ? '重新生成字幕' : '添加字幕'
})
const completedExportMatchesCurrentVideos = computed(() => {
  if (!completedExport.value) return false
  if ((savedExport.value.payload_json?.film_bypass_key || '') !== filmBypassKey(segments.value)) return false
  const exported = savedExport.value.payload_json?.videos
  const production = savedExport.value.production_shots?.filter(row => !bypassedFilmShots.value.has(row.id))
  if (production?.length) {
    const ids = new Set(production.map(row => row.id))
    const shots = segments.value.filter(shot => ids.has(shot.id))
    return shots.length === production.length && shots.every((shot,index) =>
      shot.id === production[index].id && shot.video?.id === production[index].accepted && videoHasPlayableOutput(shot.video))
  }
  const current = completedFilmVideoSegments.value
  if (!Array.isArray(exported)) return current.length === 0
  return exported.length === current.length && exported.every((item, index) => item.video_id === current[index].video.id)
})
const filmTrim = ref(null)
const quickFilmLook = ref(false)
const filmFocusMonitor = ref(null)
const previewExport = computed(() => {
  if (filmTrim.value || quickFilmLook.value || exportConfirmation.value?.film) return null
  if (missingFilmClipIds.value.size) return null
  if (baseFilmClips.value.length !== (wb.data.film?.clips?.length ?? completedVideoSegments.value.length)) return null
  const payload = savedExport.value?.payload_json
  const revision = wb.data.film?.revision
  const exportedRevision = payload?.film_revision
  if ((revision || exportedRevision) && revision !== exportedRevision) return null
  if (!exportedRevision && !payload?.production && wb.data.film?.clips?.length && inlineFilmEnabled.value) return null
  return completedExportMatchesCurrentVideos.value ? completedExport.value : null
})
const filmExportInfo = computed(() => {
  const output = previewExport.value
  return output ? `${output.burned_subtitle_url ? '带字幕成片' : '合并成片'} · ${formatVideoEditSecond(output.duration_seconds)} 秒 · ${output.width} × ${output.height}` : ''
})
const filmPlayer = ref(null)
const filmTrack = ref(null)
const filmPlayhead = ref(0)
const filmExportTime = ref(0)
const filmSelectedClipId = ref('')
const filmSourceTime = ref(0)
const filmPlayback = ref({ playing: false, muted: false })
const filmSeekRevision = ref(0)
const filmSound = ref(null)
const filmScrubbing = ref(false)
const filmScrubTime = ref(null)
let resumeAfterScrub = false
const quickFilmSpeed = ref(false)
const quickFilmCutId = ref('')
const quickFilmSaving = ref(false)
const quickFilmBackup = ref('')
const quickFilmError = ref('')
const { sourceDuration: filmSegmentDuration, recordDuration: recordFilmSourceDuration, hasSourceDuration: hasFilmSourceDuration, dimensions: filmDimensions } = useFilmSourceDurations(
  () => activeStep.value === 'film' ? completedVideoSegments.value.map(segment => segment.video.output_url) : [],
)
const filmInsert = ref(null)
const filmAssets = ref([])
const referencedFilms = ref([])
const filmLibraryLoading = ref(false)
const filmLibraryError = ref('')
const shotMedia = computed(() => filmShotMedia(segments.value, wb.shotLabel, filmSegmentDuration, timelinePreview))
const filmSources = computed(() => new Map([blackFilmMedia, ...shotMedia.value, ...filmAssets.value, ...referencedFilms.value]
  .map(item => [item.id, item])))
watch([() => episode.value?.id, activeStep, () => wb.filmEditor && !exportConfirmation.value,
  () => wb.data.film?.clips?.some(clip => clip.exportId)], async ([id, step, editing, needsExports], previous, cleanup) => {
  if (step !== 'film') filmInsert.value = null
  if (previous?.[0] !== id) {
    filmAssets.value = []
    referencedFilms.value = []
    filmInsert.value = null
  }
  if (!id || step !== 'film' || editing) return
  let current = true
  cleanup(() => { current = false })
  filmLibraryLoading.value = true
  filmLibraryError.value = ''
  try {
    const [assets, exports] = await Promise.all([storyApi.workbenchFilmAssets(id), needsExports && storyApi.workbenchFilmExports(id)])
    if (!current) return
    filmAssets.value = (assets.items || []).filter(item => ['video','image'].includes(item.kind)).reverse()
    referencedFilms.value = exports?.items || []
  } catch (reason) {
    if (current) filmLibraryError.value = reason.message
  } finally {
    if (current) filmLibraryLoading.value = false
  }
}, { immediate: true })
const baseFilmClips = computed(() => storyboardFilmClips(segments.value, wb.data.film, filmSegmentDuration)
  .map((clip, index) => ({ ...clip, id: clip.id || `${clip.segmentId}-${index}` })))
const filmShotIds = computed(() => new Set(segments.value.map(shot => shot.id)))
function missingFilmSource(clip) {
  if (clip.mediaId || clip.exportId) return !wb.filmEditor && !filmLibraryLoading.value && !filmLibraryError.value && !filmSources.value.has(filmMediaKey(clip))
  if (clip.kind === 'image') return !segments.value.some(shot => shot.id === clip.segmentId && shot.frame_url)
  return isMissingShotFilmClip(clip, filmShotIds.value)
}
const missingFilmClipIds = computed(() => new Set(baseFilmClips.value.filter(missingFilmSource).map(clip => clip.id)))
const activeFilmDraftClips = computed(() => baseFilmClips.value.filter(clip => isFilmClipIncluded(clip, bypassedFilmShots.value)))
const inlineFilmClips = computed(() => {
  const byId = new Map(segments.value.map(segment => [segment.id, segment]))
  return activeFilmDraftClips.value.map(clip => {
    const segment = byId.get(clip.segmentId)
    const source = filmSources.value.get(filmMediaKey(clip))
    const videoUrl = source?.kind === 'video' ? source.url : ''
    const limit = videoUrl ? Number(source.duration || clip.end) : 900
    const end = !clip.planned && videoUrl ? Math.min(clip.end, limit) : clip.end
    const range = filmTrim.value?.id === clip.id ? filmTrim.value.range : null
    return { ...clip, end, ...range, segment, source, videoUrl, limit }
  }).filter(clip => clip.end > clip.start)
})
const inlineFilmEnabled = computed(() => inlineFilmClips.value.length > 0
  && inlineFilmClips.value.length === activeFilmDraftClips.value.length)

const filmExportClips = computed(() => {
  const output = previewExport.value
  if (!output) return []
  if (output.timeline?.length) {
    const byId = new Map(segments.value.map(segment => [segment.id, segment]))
    return output.timeline.map((clip, index) => ({
      segment: byId.get(clip.segment_id),
      label: clip.label || `片段 ${index + 1}`,
      duration: Number(clip.duration_seconds),
    }))
  }
  // Earlier exports only saved the total. Reuse shot boundaries when the durations agree.
  const clips = completedFilmVideoSegments.value.map(segment => ({ segment, duration: filmSegmentDuration(segment) }))
  const total = clips.reduce((sum, clip) => sum + clip.duration, 0)
  const duration = Number(output.duration_seconds)
  return clips.length && Math.abs(duration - total) <= 0.05 ? clips : [{ label: '合并成片', duration }]
})
const filmTimeline = computed(() => {
  let duration = 0
  const inline = !inlineFilmEnabled.value ? [] : sceneFilter.value && !wb.data.film?.clips && !previewExport.value && !exportConfirmation.value
    ? inlineFilmClips.value.filter(clip => filteredSegments.value.some(segment => segment.id === clip.segmentId))
    : inlineFilmClips.value
  const source = inlineFilmEnabled.value || (wb.data.film?.clips && !activeFilmDraftClips.value.length)
    ? inline.map(clip => ({ ...clip, trimStart: clip.start, duration: filmClipDuration(clip) }))
    : previewExport.value ? filmExportClips.value
      : filteredSegments.value.filter(segment => !bypassedFilmShots.value.has(segment.id) && videoHasPlayableOutput(segment.video))
        .map(segment => ({ id: segment.id, segment, duration: filmSegmentDuration(segment) }))
  const clips = source.map((clip, index) => {
    const start = duration
    duration += clip.duration
    return { ...clip, id: clip.id || `export-${index}`, index, start }
  })
  return { clips, duration }
})
const visibleFilmClips = computed(() => {
  if (!sceneFilter.value) return filmTimeline.value.clips
  const visibleIds = new Set(filteredSegments.value.map(segment => segment.id))
  return filmTimeline.value.clips.filter(clip => !clip.segment || visibleIds.has(clip.segment.id))
})
const currentFilmClip = computed(() => {
  const { clips } = filmTimeline.value
  if (previewExport.value) return clips.findLast(clip => clip.start <= filmExportTime.value + .000001)
  return clips.find(clip => clip.id === filmSelectedClipId.value)
    || visibleFilmClips.value.find(clip => clip.segment?.id === selectedShotId.value)
    || visibleFilmClips.value[0] || clips[0]
})
const filmShotVideoId = computed(() => {
  const clip = currentFilmClip.value
  if (!clip?.videoUrl || clip.mediaId || clip.exportId || clip.videoUrl !== clip.segment?.video?.output_url) return ''
  return clip.segment.video.id
})
const rifeTask = shallowRef(null)
const startingRife = ref(false)
const rifeBusy = computed(() => startingRife.value || !!rifeTask.value)

async function syncRifeVideos(task) {
  const payload = await storyApi.episode(task.episode_id)
  if (rifeTask.value?.id !== task.id) return
  const current = currentFilmClip.value
  const updated = payload.segments.find(shot => shot.id === current?.segmentId)
  const resume = activeStep.value === 'film' && filmShotVideoId.value && updated?.video?.id !== filmShotVideoId.value
  const position = filmPlayheadOffset.value
  const playing = filmPlayer.value?.playing
  applyEpisodePayloadInPlace(payload)
  if (resume && currentFilmClip.value?.id === current.id) await seekFilmPreview(position,playing)
}

async function followRife(task) {
  const id = task.id
  rifeTask.value = task
  try {
    while (['PENDING','RUNNING'].includes(task.status)) {
      await new Promise(resolve => window.setTimeout(resolve,1500))
      if (rifeTask.value?.id !== id) return
      const next = await storyApi.job(id)
      if (rifeTask.value?.id !== id) return
      rifeTask.value = next
      if (next.completed_count > (task.completed_count || 0) || next.status === 'DONE') await syncRifeVideos(next)
      task = next
    }
    if (rifeTask.value?.id !== id) return
    if (task.status !== 'DONE') throw new Error(task.error_message || '补帧失败')
    const {results,failures,skipped,adopted,fps,version} = task.result_json
    if (results) {
      const count = results.filter(item => item.adopted).length
      notice.value = [`已采用 ${count} 镜 · ${fps} FPS`, skipped && `跳过 ${skipped} 镜`,
        results.length > count && `${results.length-count} 镜已存入历史`].filter(Boolean).join('，')
      if (failures.length) {
        const labels = failures.map(item => segments.value.find(shot => shot.id === item.segmentId)).filter(Boolean).map(shot => wb.shotLabel(shot))
        error.value = `${labels.join('、') || failures.length+' 镜'} 补帧失败，${failures[0].error}`
      }
    } else {
      const shot = segments.value.find(item => item.id === task.payload_json.targets[0].segmentId)
      const name = shot ? `镜头 ${wb.shotLabel(shot)}` : '分镜'
      notice.value = adopted ? `${name} 已采用 ${fps} FPS · V${version}` : `${name} ${fps} FPS · V${version} 已存入历史`
    }
    await refreshRifeHistory(task)
  } catch (reason) {
    if (rifeTask.value?.id === id) showRifeError(task.payload_json.targets,reason)
  } finally {
    if (rifeTask.value?.id === id) rifeTask.value = null
  }
}
function showRifeError(targets,reason) {
  const history = videoHistory.value
  if (history && targets.some(target => target.segmentId === history.segment.id)) {
    history.upscaleStatus = { message: reason.message, failed: true }
  } else error.value = reason.message
}
async function startRife(targets,fps) {
  const id = episode.value?.id
  if (!id || !targets.length || rifeBusy.value) return
  startingRife.value = true
  error.value = ''
  try {
    const task = await storyApi.interpolateSegmentVideo(targets[0].segmentId,targets[0].videoId,fps,targets[0].historyOnly)
    if (episode.value?.id === id) void followRife(task)
  } catch (reason) {
    if (episode.value?.id === id) showRifeError(targets,reason)
  } finally {
    startingRife.value = false
  }
}
watch(() => episode.value?.id, (id, _, cleanup) => {
  cleanup(() => { rifeTask.value = null })
  const task = episode.value?.jobs?.find(item => item.job_type === 'VIDEO_EDIT'
    && item.payload_json?.mode === 'RIFE' && ['PENDING','RUNNING'].includes(item.status))
  if (task) void followRife(task)
})
const nextFilmVideo = computed(() => {
  if (previewExport.value) return null
  const next = filmTimeline.value.clips[(currentFilmClip.value?.index ?? -1) + 1]
  return next ? {
    src: next.videoUrl || '', start: next.trimStart || 0, speed: next.speed || 1,
  } : null
})
const filmCuts = computed(() => {
  if (!inlineFilmEnabled.value) return []
  const clips = filmTimeline.value.clips
  const nextId = new Map(inlineFilmClips.value.slice(0, -1).map((clip, index) => [clip.id, inlineFilmClips.value[index + 1].id]))
  const effects = wb.data.film?.transitions || []
  return clips.slice(0, -1).flatMap((left, index) => {
    const right = clips[index + 1]
    if (nextId.get(left.id) !== right.id) return []
    const effect = effects.find(saved => saved.fromClipId === left.id && saved.toClipId === right.id) || null
    const half = effect ? Math.min(effect.duration, left.duration, right.duration) / 2 : 0
    return [{ left, right, time: right.start, effect, half }]
  })
})
const visibleFilmCuts = computed(() => {
  const ids = new Set(visibleFilmClips.value.map(clip => clip.id))
  return filmCuts.value.filter(cut => ids.has(cut.left.id) && ids.has(cut.right.id))
})
const quickFilmCut = computed(() => filmCuts.value.find(cut => cut.left.id === quickFilmCutId.value))
const activeFilmCut = computed(() => !previewExport.value && filmCuts.value.find(cut =>
  cut.effect && cut.half >= .05 && Math.abs(cut.time - filmPlayheadOffset.value) < cut.half))
const lookPreview = ref(null)
const displayLook = computed(() => lookPreview.value || currentFilmClip.value?.look)
async function toggleFilmLookPanel(panel) {
  const time = filmPlayheadOffset.value
  const wasExport = Boolean(previewExport.value)
  const playing = filmPlayer.value?.playing
  quickFilmLook.value = quickFilmLook.value === panel ? false : panel
  quickFilmSpeed.value = false
  quickFilmCutId.value = ''
  lookPreview.value = null
  if (wasExport !== Boolean(previewExport.value)) {
    await nextTick()
    await seekFilmPreview(time, playing)
  }
}
const filmDissolve = computed(() => {
  if (previewExport.value) return null
  const cut = filmCuts.value.find(cut => cut.effect?.type === 'dissolve' && Math.abs(cut.time - filmPlayheadOffset.value) < cut.half + .5)
  return filmDissolveLayer(cut, filmPlayheadOffset.value, clip => clip.source)
})
async function editInlineFilmLook(look) {
  const id = currentFilmClip.value?.id
  if (!id) return
  await saveQuickFilm(draft => {
    const clip = draft.clips.find(item => item.id === id)
    if (clip) clip.look = look
  })
  lookPreview.value = null
}
async function toggleInlineFilmMirror() {
  const clip = currentFilmClip.value
  if (!clip?.videoUrl || filmTrim.value) return
  const exported = Boolean(previewExport.value)
  const time = filmPlayheadOffset.value
  const playing = filmPlayer.value?.playing
  if (await saveQuickFilm(draft => {
    const target = draft.clips.find(item => item.id === clip.id)
    if (target) target.mirrorX = target.mirrorX !== true
  }) && exported) await seekFilmPreview(time, playing)
}
const filmMotion = computed(() => filmTransitionFrame(activeFilmCut.value, filmPlayheadOffset.value))
function syncFilmSound() {
  syncFilmWhipSound(filmSound.value, activeFilmCut.value, filmPlayheadOffset.value,
    activeStep.value === 'film' && filmPlayback.value.playing && !filmPlayback.value.muted)
}
watch(activeStep, step => { if (step !== 'film') filmPlayback.value = { playing: false, muted: false } })
const filmPlayheadOffset = computed(() => {
  if (filmScrubTime.value !== null) return filmScrubTime.value
  if (previewExport.value) return Math.min(filmExportTime.value, filmTimeline.value.duration)
  const clip = currentFilmClip.value
  return clip ? clip.start + Math.min(filmPlayhead.value, clip.duration) : 0
})
watch([activeFilmCut, filmPlayheadOffset, filmPlayback, activeStep], syncFilmSound)
const filmTrackEditDuration = computed(() => inlineFilmEnabled.value
  ? inlineFilmClips.value.reduce((duration, clip) => duration + filmClipDuration(clip), 0)
  : filmTimeline.value.duration)
const filmTrackEditPosition = computed(() => {
  const current = currentFilmClip.value
  if (!current || previewExport.value || !sceneFilter.value || wb.data.film?.clips) return filmPlayheadOffset.value
  let time = filmPlayheadOffset.value - current.start
  for (const clip of inlineFilmClips.value) {
    if (clip.id === current.id) break
    time += filmClipDuration(clip)
  }
  return time
})
const filmActiveCaptions = computed(() => filmTrack.value?.activeCaptions || [])

function filmClipTitle(clip) {
  if (missingFilmClipIds.value.has(clip.id)) return '素材缺失'
  if (clip.source) return clip.source.name
  return clip.segment ? `镜头 ${wb.shotLabel(clip.segment)}` : clip.label || '素材缺失'
}
function selectFilmClip(clip) {
  filmPlayer.value?.pause()
  quickFilmCutId.value = ''
  void seekFilmPreview(clip.start)
}
function filmKeyboard(event) {
  if (activeStep.value !== 'film' || wb.filmEditor || exportConfirmation.value || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  if (!event.target.closest('.episode-production-timeline, .workbench-film-preview, .episode-export-result')
    || event.target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return
  if (event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) {
      if (filmPlayer.value?.playing) filmPlayer.value.pause()
      else void filmPlayer.value?.play()
    }
  } else if (['ArrowLeft', 'ArrowRight'].includes(event.key) && !event.target.closest('[data-film-trim], .film-timeline-ruler')) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) void filmTrack.value?.selectAdjacent(event.key === 'ArrowLeft' ? -1 : 1)
  }
}
function startFilmTrim(clip) {
  const sourceTime = previewExport.value
    ? (clip.trimStart || 0) + Math.max(0, filmExportTime.value - clip.start) * (clip.speed || 1)
    : filmSourceTime.value
  filmPlayer.value?.pause()
  quickFilmCutId.value = ''
  filmSelectedClipId.value = clip.id
  filmTrim.value = {
    id: clip.id, sourceUrl: clip.source.url, sourceTime,
    initialStart: clip.trimStart || 0, initialEnd: clip.end,
    range: { start: clip.trimStart || 0, end: clip.end },
  }
}
async function previewFilmTrim(range) {
  const trim = filmTrim.value
  if (!trim || trim.id !== range.id) return
  trim.range = range
  const previewRange = trim.range
  await nextTick()
  if (filmTrim.value !== trim || trim.range !== previewRange) return
  const clip = currentFilmClip.value
  if (clip?.id !== trim.id) return
  const source = range.edge === 'start' ? range.start
    : Math.max(range.start, range.end - (clip.speed || 1) / (wb.data.film?.fps || 30))
  updateFilmPreview(source)
  filmPlayer.value?.seek(source)
  filmSeekRevision.value++
}
async function finishFilmTrim({ cancelled }) {
  const trim = filmTrim.value
  if (!trim) return
  const episodeId = episode.value.id
  const clip = filmTimeline.value.clips.find(item => item.id === trim.id)
  let sourceTime = trim.sourceTime
  const changed = trim.range.start !== trim.initialStart || trim.range.end !== trim.initialEnd
  if (!cancelled && changed && clip) {
    const range = filmClipTrim({ ...clip, trimStart: trim.range.start, end: trim.range.end },
      'end', 0, clip.limit, wb.data.film?.fps || 30)
    const saved = await saveQuickFilm(draft => {
      const target = draft.clips.find(item => item.id === trim.id)
      if (!target || filmSources.value.get(filmMediaKey(target))?.url !== trim.sourceUrl) throw new Error('片段素材已变化，请重新裁剪')
      Object.assign(target, { start: range.start, end: range.end, full: false, planned: false })
    })
    if (saved) sourceTime = filmSourceTime.value
  }
  if (episode.value?.id !== episodeId || filmTrim.value !== trim) return
  filmTrim.value = null
  await nextTick()
  const updated = filmTimeline.value.clips.find(item => item.id === trim.id)
  if (updated) {
    const local = (sourceTime - (updated.trimStart || 0)) / (updated.speed || 1)
    await seekFilmPreview(updated.start + Math.max(0, Math.min(local, updated.duration - .0001)))
  }
}
async function seekFilmPreview(value, play = false, continuous = false) {
  const { clips, duration } = filmTimeline.value
  const position = Math.min(duration, Math.max(0, Number(value)))
  const clip = clips.findLast(item => item.start <= position)
  if (!clip) return
  if (clip.segment) scrollToSegment(clip.segment)
  filmSelectedClipId.value = clip.id
  if (previewExport.value) {
    filmExportTime.value = position
    filmPlayer.value?.seek(position)
  } else {
    const source = (clip.trimStart || 0) + (position - clip.start) * (clip.speed || 1)
    await nextTick()
    if (activeStep.value !== 'film' || previewExport.value || currentFilmClip.value?.id !== clip.id) return
    updateFilmPreview(source)
    filmPlayer.value?.seek(source)
  }
  if (!continuous) filmSeekRevision.value++
  if (play) void filmPlayer.value?.play()
}
function startFilmScrub() {
  filmScrubbing.value = true
  resumeAfterScrub = Boolean(filmPlayer.value?.playing)
  filmPlayer.value?.pause()
}
function seekFilmRuler(time) {
  if (filmScrubbing.value) filmScrubTime.value = time
  void seekFilmPreview(time, !filmScrubbing.value && Boolean(filmPlayer.value?.playing))
}
async function finishFilmScrub(time) {
  filmScrubTime.value = time
  await seekFilmPreview(time, resumeAfterScrub && time < filmTimeline.value.duration)
  filmScrubTime.value = null
  filmScrubbing.value = false
  resumeAfterScrub = false
}
function updateFilmPreview(sourceTime) {
  const clip = currentFilmClip.value
  filmSourceTime.value = sourceTime
  filmPlayhead.value = clip ? Math.max(0, (sourceTime - (clip.trimStart || 0)) / (clip.speed || 1)) : 0
}
function advanceFilmPreview() {
  const next = filmTimeline.value.clips[(currentFilmClip.value?.index ?? -1) + 1]
  if (next) void seekFilmPreview(next.start, true, true)
}
watch(() => episode.value?.id, () => {
  exportConfirmation.value = null
  filmTrim.value = null
  quickFilmLook.value = false
  quickFilmCutId.value = ''
  quickFilmSpeed.value = false
  quickFilmError.value = ''
  filmSelectedClipId.value = ''
})
watch([() => currentFilmClip.value?.id, () => currentFilmClip.value?.source?.url], () => {
  filmPlayhead.value = 0
  filmSourceTime.value = currentFilmClip.value?.trimStart || 0
  lookPreview.value = null
})
watch(sceneFilter, () => {
  filmSelectedClipId.value = ''
  quickFilmCutId.value = ''
})
function quickFilmDraft(metadataOnly = false) {
  const draft = JSON.parse(JSON.stringify(wb.data.film || {}))
  if (!metadataOnly) {
    draft.clips = baseFilmClips.value.map(clip => ({ ...clip }))
    draft.storyboardIds = segments.value.map(segment => segment.id)
    draft.ratio ||= project.value.aspect_ratio
    draft.transitions ||= []
    draft.revision = crypto.randomUUID()
  }
  return draft
}
async function saveQuickFilm(change, { metadataOnly = false, backupLabel } = {}) {
  if (quickFilmSaving.value || !wb.ready) return false
  const id = episode.value.id
  quickFilmSaving.value = true
  quickFilmError.value = ''
  try {
    if (backupLabel || quickFilmBackup.value !== id) {
      await wb.saveRevision('film', backupLabel || '剪辑前自动备份')
      if (episode.value?.id !== id) return false
      quickFilmBackup.value = id
    }
    const draft = quickFilmDraft(metadataOnly)
    await change(draft)
    if (episode.value?.id !== id) return false
    await wb.persist({ ...wb.data, film: draft })
    return episode.value?.id === id
  } catch (reason) {
    if (episode.value?.id === id) {
      quickFilmError.value = reason.message
      await wb.loadDocument()
    }
    return false
  } finally {
    quickFilmSaving.value = false
  }
}

function openFilmInsert() {
  filmPlayer.value?.pause()
  const clip = currentFilmClip.value
  filmInsert.value = { id: clip?.id, anchor: clip ? filmClipTitle(clip) : '' }
}
async function insertFilmClip(clip, placement) {
  const anchorId = filmInsert.value?.id
  if (!filmSources.value.has(filmMediaKey(clip))) throw new Error('请重新选择素材')
  const saved = await saveQuickFilm(draft => {
    let index = draft.clips.length
    if (placement === 'start') index = 0
    if (placement === 'before' || placement === 'after') {
      index = draft.clips.findIndex(item => item.id === anchorId)
      if (index < 0) throw new Error('时间轴已变化，请重新选择位置')
      if (placement === 'after') index++
    }
    draft.clips.splice(index, 0, clip)
    const order = draft.clips.filter(item => isFilmClipIncluded(item, bypassedFilmShots.value)).map(item => item.id)
    draft.transitions = retainFilmTransitions(draft.transitions, draft.clips, order)
  }, { backupLabel: '添加片段前' })
  if (!saved) throw new Error(quickFilmError.value || '片段未保存')
  filmInsert.value = null
  quickFilmCutId.value = ''
  quickFilmLook.value = quickFilmSpeed.value = false
  sceneFilter.value = ''
  await nextTick()
  const inserted = filmTimeline.value.clips.find(item => item.id === clip.id)
  if (inserted) await filmTrack.value?.selectVideo(inserted)
}

async function removeFilmItems({ video = [], audio = [], subtitle = [] }, missingOnly = false) {
  if (filmTrim.value || quickFilmSaving.value || !wb.ready || (video.length && !missingOnly && !inlineFilmEnabled.value)) return false
  const requested = new Set(video)
  if (!requested.size && !audio.length && !subtitle.length) return false
  const current = currentFilmClip.value
  const localTime = current ? filmPlayheadOffset.value - current.start : 0
  const visible = visibleFilmClips.value
  const index = visible.findIndex(clip => clip.id === current?.id)
  const neighbors = [...visible.slice(index + 1), ...visible.slice(0, Math.max(0, index)).reverse()]
  filmPlayer.value?.pause()
  let removed
  const saved = await saveQuickFilm(async draft => {
    removed = new Set(draft.clips.filter(clip => requested.has(clip.id)
      && (!missingOnly || missingFilmSource(clip))).map(clip => clip.id))
    draft.clips = draft.clips.filter(clip => !removed.has(clip.id))
    draft.transitions = draft.transitions.filter(effect => !removed.has(effect.fromClipId) && !removed.has(effect.toClipId))
    if (audio.length) draft.audio = (draft.audio || []).filter(item => !audio.includes(item.id))
    if (subtitle.length) {
      const cues = draft.subtitles ?? await filmTrack.value?.readSubtitles() ?? []
      draft.subtitles = cues.filter(item => !subtitle.includes(item.id))
    }
  }, { backupLabel: missingOnly ? '清理缺失片段前' : '删除时间轴片段前' })
  if (!saved) return false
  quickFilmCutId.value = ''
  notice.value = missingOnly ? `已移除 ${removed.size} 个缺失片段` : '已删除所选片段'
  const stayOnClip = current && !removed.has(current.id)
  const targetId = stayOnClip ? current.id : neighbors.find(clip => !removed.has(clip.id))?.id
  const target = visibleFilmClips.value.find(clip => clip.id === targetId) || visibleFilmClips.value[0]
  if (target) await seekFilmPreview(target.start + (stayOnClip && target.id === current.id ? localTime : 0))
  return true
}

async function setInlineFilmDuration(value, input) {
  const clip = currentFilmClip.value
  if (!clip) return
  const seconds = Math.max(.04, Math.min(900, Number(value) || clip.duration))
  input.value = seconds
  const playing = filmPlayer.value?.playing
  if (await saveQuickFilm(draft => {
    const target = draft.clips.find(item => item.id === clip.id)
    target.end = target.start + seconds * (target.speed || 1)
    target.planned = true
    target.full = false
  })) {
    const updated = filmTimeline.value.clips.find(item => item.id === clip.id)
    if (updated) await seekFilmPreview(updated.start, playing)
  }
}
function editFilmShot() {
  const shot = currentFilmClip.value?.segment
  if (!shot) return
  openWorkbenchStep('shots')
  scrollToRequestedShot(shot.id)
}
async function setInlineFilmSpeed(value, input) {
  const clip = currentFilmClip.value
  if (!clip) return
  const previous = clip.speed || 1
  const speed = filmSpeed(value, previous)
  if (input) input.value = speed
  if (speed === previous) return
  const playing = filmPlayer.value?.playing
  const rawTime = previewExport.value
    ? (clip.trimStart || 0) + Math.max(0, filmExportTime.value - clip.start) * previous
    : filmSourceTime.value
  const index = inlineFilmClips.value.findIndex(item => item.id === clip.id)
  if (index < 0) return
  const source = inlineFilmClips.value[index]
  // A filtered scene can display an abbreviated timeline. Subtitle times use the full cut.
  const offset = inlineFilmClips.value.slice(0, index).reduce((time, item) => time + filmClipDuration(item), 0)
  const newDuration = filmClipDuration({ ...source, speed })
  if (await saveQuickFilm(async draft => {
    const cues = draft.subtitles ?? await filmTrack.value?.readSubtitles()
    const retimed = retimeFilmSubtitles(cues, offset, filmClipDuration(source), newDuration, draft.subtitleFollowSpeed !== false)
    if (retimed !== undefined) draft.subtitles = retimed
    draft.clips.find(item => item.id === clip.id).speed = speed
  })) {
    const updated = filmTimeline.value.clips.find(item => item.id === clip.id)
    if (!updated) return
    const time = Math.max(0, (rawTime - (updated.trimStart || 0)) / speed)
    void seekFilmPreview(updated.start + Math.min(time, updated.duration - .0001), playing)
  }
}
function selectInlineFilmCut(cut) {
  filmTrack.value?.clearSelection()
  quickFilmSpeed.value = false
  quickFilmLook.value = false
  quickFilmCutId.value = cut.left.id
}
async function editInlineFilmCut(changes) {
  const cut = quickFilmCut.value
  if (!cut) return
  const effect = cut.effect || { fromClipId: cut.left.id, toClipId: cut.right.id, direction: 'left', duration: .4 }
  if (await saveQuickFilm(draft => {
    draft.transitions = draft.transitions.filter(item => item.fromClipId !== effect.fromClipId || item.toClipId !== effect.toClipId)
    if (changes) draft.transitions.push({ ...effect, ...changes })
  })) {
    if (!changes) quickFilmCutId.value = ''
    else if (!cut.effect) previewInlineFilmCut(false)
  }
}
function previewInlineFilmCut(play = true) {
  const cut = quickFilmCut.value
  if (cut?.effect) void seekFilmPreview(Math.max(cut.left.start, cut.time - cut.effect.duration / 2 - .3), play)
}
watch(() => previewExport.value?.output_url, () => { filmExportTime.value = 0 })
watch(filmPlayheadOffset, () => {
  if (filmScrubbing.value || filmTrim.value) return
  const track = filmTrack.value?.scrollContainer
  const playhead = track?.querySelector('.film-timeline-playhead')
  if (!playhead) return
  const position = playhead.offsetLeft
  if (position < track.scrollLeft || position >= track.scrollLeft + track.clientWidth) {
    track.scrollLeft = position - 24
  }
}, { flush: 'post' })
const coverPosters = computed(() => episode.value?.cover_posters || [])
const latestCoverPoster = computed(() => coverPosters.value[0] || null)
const exportRunning = computed(() => ['PENDING', 'RUNNING'].includes(latestExport.value?.status))
const filteredSegmentCharacters = computed(() => {
  const query = segmentCharacterSearch.value.trim().toLocaleLowerCase('zh-CN')
  return projectCast.value
    .filter((character) => character.role_type !== 'EXTRA' && character.character_version_id)
    .filter(character => !segmentCharacterFavoritesOnly.value || isFavorite('character', character.character_id))
    .filter((character) => !query || [
      character.extracted_name,
      character.library_name,
      character.description || character.library_description || character.identity_prompt,
    ].some((value) => String(value || '').toLocaleLowerCase('zh-CN').includes(query)))
})
const progress = computed(() => {
  if (!episode.value) return 0
  if (completedVideos.value && completedVideos.value === segments.value.length) return 100
  if (completedVideos.value) return 92
  if (segments.value.some((item) => item.frame_url)) return 78
  if (segments.value.length && segments.value.every((item) => item.status === 'APPROVED')) return 62
  if (projectCast.value.length || currentStyle.value) return 42
  if (segments.value.length) return 28
  return 10
})
const splittingScript = computed(() => [activeJob.value, ...(episode.value?.jobs || [])].some(job =>
  job && ['STORYBOARD_GENERATE', 'SCRIPT_GENERATE'].includes(job.job_type) && ['PENDING', 'RUNNING'].includes(job.status)))
const jobRunning = computed(() => comicPreparationPending.value || preparingJob.value || creatingAllCharacterAssets.value || ['PENDING', 'RUNNING'].includes(activeJob.value?.status))

function syncCreatorProfile(event) {
  creatorProfile.value = event?.detail || storyCreatorProfile()
}

function syncProjectUpdate(event) {
  const updated = event?.detail?.project
  if (!updated || String(updated.id) !== String(project.value?.id || '')) return
  episode.value = { ...episode.value, project: { ...project.value, ...updated } }
}

watch(aiSettingsRevision, async (revision) => {
  const [video, image] = await Promise.all([
    storyApi.videoOptions().catch(() => videoOptions.value),
    storyApi.imageOptions().catch(() => imageOptions.value),
  ])
  if (revision !== aiSettingsRevision.value) return

  const options = withCompshareH3VideoOption(video)
  videoOptions.value = options
  imageOptions.value = image
  for (const [id, settings] of Object.entries(segmentSettings.value)) {
    if (options.models.some(model => model.model_name === settings.modelName)) continue
    settings.modelName = options.models.find(model => model.model_name === normalizeVideoModelName(project.value.default_video_model_name))?.model_name
      || options.default_model || options.models[0]?.model_name || ''
    onModelChange(id)
  }
  for (const settings of Object.values(frameSettings.value)) {
    if (!image.models.some(model => model.model_name === settings.modelName)) {
      settings.modelName = image.default_model || image.models[0]?.model_name || ''
    }
  }
})

onMounted(() => {
  window.addEventListener('story:profile-updated', syncCreatorProfile)
  window.addEventListener('story:compshare-h3-updated', syncCompshareH3Mode)
  window.addEventListener('story:project-updated', syncProjectUpdate)
  load({ showLoading: true })
})
onBeforeUnmount(() => {
  clearFilmstripDrop()
  window.removeEventListener('story:profile-updated', syncCreatorProfile)
  window.removeEventListener('story:compshare-h3-updated', syncCompshareH3Mode)
  window.removeEventListener('story:project-updated', syncProjectUpdate)
  closeVideoReferencePicker()
})

async function load({ showLoading = false } = {}) {
  if (showLoading) loading.value = true
  error.value = ''
  try {
    const [payload, library, styleList, sceneList, videoOptionsPayload, frameOptions, profile] = await Promise.all([
      route.params.episodeId ? storyApi.episode(route.params.episodeId) : storyApi.bootstrap().then((item) => item.activeEpisode),
      storyApi.characters(),
      storyApi.styleLibrary(),
      storyApi.sceneLibrary(),
      storyApi.videoOptions().catch(() => ({ models: [], default_model: '', default_resolution: '480p', duration_seconds: 5 })),
      storyApi.imageOptions().catch(() => ({ models: [], default_model: '' })),
      storyApi.profile().catch(() => creatorProfile.value),
      storyApi.compshareH3Provider().catch(() => null),
    ])
    if (!payload) {
      await router.push('/')
      return
    }
    if (payload.project && !payload.project.episodes) {
      const detail = await storyApi.project(payload.project_id || payload.project.id)
      payload.project.episodes = detail.episodes || []
    }
    if (episode.value?.id !== payload.id) {
      shotImageTab.value = 'frame'
    }
    episode.value = payload
    characters.value = library
    styleLibrary.value = styleList
    sceneLibrary.value = sceneList
    const options = withCompshareH3VideoOption(videoOptionsPayload)
    videoOptions.value = options
    imageOptions.value = frameOptions
    creatorProfile.value = profile || creatorProfile.value
    if (profile?.nickname) saveStoryCreatorProfile(profile)
    scriptDraft.value = payload.script || ''
    storyBrief.value = payload.project?.idea || payload.script_record?.story_brief || payload.project?.summary || ''
    aiInstruction.value = String(payload.project?.ai_writer_instruction ?? DEFAULT_AI_INSTRUCTION).trim()
    targetDuration.value = Number(payload.project?.target_duration_seconds || 60)
    segmentDuration.value = Number(payload.project?.segment_duration_seconds || 8)
    scriptMode.value = !payload.script?.trim() && payload.project?.entry_mode === 'AI_CREATE' ? 'AI_CREATE' : 'IMPORT'
    activeStep.value = (studioStepKeys.has(String(route.query.step)) ? String(route.query.step) : '') || (['segments', 'storyboard', 'video'].includes(payload.project?.active_step)
      ? 'shots'
      : (payload.project?.active_step || 'script'))
    segmentDrafts.value = Object.fromEntries((payload.segments || []).map((segment) => [segment.id, draftFromSegment(segment)]))
    const defaultFrameModel = frameOptions.default_model || frameOptions.models?.[0]?.model_name || ''
    frameSettings.value = Object.fromEntries((payload.segments || []).map((segment) => {
      const metadata = segment.provider_metadata_json || {}
      const savedMode = frameSettings.value[segment.id]?.referenceMode
      const generatedMode = metadata.generation_mode === 'text_to_image' ? 'VIDEO' : 'CONSISTENT'
      return [segment.id, {
        modelName: metadata.model_name || frameSettings.value[segment.id]?.modelName || defaultFrameModel,
        referenceMode: savedMode || (hasNamedCharacters(segment) ? 'CONSISTENT' : generatedMode),
      }]
    }))
    const projectDefaultModel = normalizeVideoModelName(payload.project?.default_video_model_name)
    const defaultModel = options.models?.some((model) => model.model_name === projectDefaultModel)
      ? projectDefaultModel
      : (options.default_model || options.models?.[0]?.model_name || '')
    segmentSettings.value = Object.fromEntries((payload.segments || []).map((segment, index) => {
      const savedSettings = segmentSettings.value[segment.id] || {}
      const draftVideoSettings = segment.video_settings_json || {}
      const modelName = [savedSettings.modelName, draftVideoSettings.model_name, segment.video?.model_name, defaultModel]
        .map(normalizeVideoModelName)
        .find(name => options.models?.some(item => item.model_name === name)) || defaultModel
      const model = options.models?.find((item) => item.model_name === modelName)
      const resolution = [savedSettings.resolution, draftVideoSettings.resolution, segment.video?.resolution, modelName === projectDefaultModel ? payload.project.default_video_resolution : undefined,
        modelName === options.default_model ? options.default_resolution : model?.default_resolution]
        .find(value => model?.resolutions?.includes(value))
        || model?.resolutions?.[0]
        || '480p'
      const supportedDurations = supportedVideoDurations(model)
      const requestedDuration = Number(
        segment.duration_seconds
        || savedSettings.durationSeconds
        || segment.video?.duration_seconds
        || 5,
      )
      const durationSeconds = supportedDurations.includes(requestedDuration)
        ? requestedDuration
        : Number(supportedDurations[0] || 5)
      const defaultUsePreviousTail = index > 0
        ? (Object.prototype.hasOwnProperty.call(draftVideoSettings, 'use_previous_tail')
          ? Boolean(draftVideoSettings.use_previous_tail)
          : (segment.video ? videoUsesPreviousTail(segment.video) : (savedSettings.usePreviousTail ?? !['compshare','autodl','vgenv'].includes(model?.provider_key))))
        : false
      const continuityMode = model?.provider_key === 'local-h3' ? 'REFERENCE' : (savedSettings.continuityMode
        || draftVideoSettings.continuity_mode
        || (segment.video ? videoContinuityMode(segment.video) : 'REFERENCE'))
      const continuityReferences = videoContinuityReferences(segment.video)
      const selectedContinuityFrames = continuityReferences
        .filter((reference) => reference?.media_asset_id && reference?.url)
        .map((reference) => ({
          id: reference.media_asset_id,
          url: reference.url,
          timeSeconds: Number(reference.source_time_seconds || 0),
          sourceVideoId: reference.source_video_id || '',
          sourceSegmentIndex: Number(reference.source_segment_index || 0),
        }))
      const storedFrameInputs = videoFrameInputs(segment.video)
      const selectedPreviousFrameInputs = storedFrameInputs
        .filter((input) => input?.source_key?.startsWith('previous:') && input?.url)
        .map((input) => ({
          id: input.media_asset_id || input.source_key.slice('previous:'.length),
          url: input.url,
          timeSeconds: Number(input.source_time_seconds || 0),
          sourceVideoId: input.source_video_id || '',
          sourceSegmentIndex: Number(input.source_segment_index || 0),
        }))
      const localHasPreviousFrames = Object.prototype.hasOwnProperty.call(savedSettings, 'previousFrames')
      const persistedHasPreviousFrames = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'previousFrames')
      const savedPreviousFrames = localHasPreviousFrames && Array.isArray(savedSettings.previousFrames)
        ? savedSettings.previousFrames
        : (persistedHasPreviousFrames && Array.isArray(draftVideoSettings.previousFrames)
          ? draftVideoSettings.previousFrames
        : (savedSettings.previousFrameAssetId && savedSettings.previousFrameUrl
          ? [{
            id: savedSettings.previousFrameAssetId,
            url: savedSettings.previousFrameUrl,
            timeSeconds: Number(savedSettings.previousFrameTimeSeconds || 0),
            sourceVideoId: savedSettings.previousFrameSourceVideoId || '',
            sourceSegmentIndex: Number(savedSettings.previousFrameSourceSegmentIndex || 0),
          }]
          : []))
      const hasDraftPreviousFrames = localHasPreviousFrames || persistedHasPreviousFrames
      const previousFrames = hasDraftPreviousFrames
        ? savedPreviousFrames
        : (segment.video ? (selectedContinuityFrames.length ? selectedContinuityFrames : selectedPreviousFrameInputs) : savedPreviousFrames)
      const latestPreviousFrame = previousFrames[previousFrames.length - 1] || null
      const customReference = videoCustomReference(segment.video)
      const storedFirstFrame = storedFrameInputs.find((item) => item.frame_role === 'first_frame') || null
      const storedLastFrame = storedFrameInputs.find((item) => item.frame_role === 'last_frame') || null
      const storedFirstFrameKey = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'first_frame_key')
        ? String(draftVideoSettings.first_frame_key || '')
        : String(storedFirstFrame?.source_key || (storedFirstFrame?.url ? 'input:first_frame' : ''))
      const storedFirstFrameUrl = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'first_frame_url')
        ? String(draftVideoSettings.first_frame_url || '')
        : String(storedFirstFrame?.url || '')
      const storedLastFrameKey = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'last_frame_key')
        ? String(draftVideoSettings.last_frame_key || '')
        : String(storedLastFrame?.source_key || (storedLastFrame?.url ? 'input:last_frame' : ''))
      const storedLastFrameUrl = Object.prototype.hasOwnProperty.call(draftVideoSettings, 'last_frame_url')
        ? String(draftVideoSettings.last_frame_url || '')
        : String(storedLastFrame?.url || '')
      // 首尾帧只属于严格首尾帧模式。历史视频留下的 frame inputs 不能在
      // 普通参考模式里继续占用“图片 1”，否则场景和角色会被错误标为未引用。
      const strictFrameMode = continuityMode === 'STRICT_FIRST_FRAME'
        && (storedFirstFrameKey !== 'current' || Boolean(segment.frame_url))
        && (!supportsFrameInputs({ modelName }) || Boolean(storedFirstFrameKey
          && (storedFirstFrameKey === 'current' ? segment.frame_url : storedFirstFrameUrl)))
      const firstFrameKey = strictFrameMode ? storedFirstFrameKey : ''
      const firstFrameUrl = firstFrameKey === 'current' ? segment.frame_url : (strictFrameMode ? storedFirstFrameUrl : '')
      const lastFrameKey = strictFrameMode && (storedLastFrameKey !== 'current' || segment.frame_url) ? storedLastFrameKey : ''
      const lastFrameUrl = lastFrameKey === 'current' ? segment.frame_url : (lastFrameKey ? storedLastFrameUrl : '')
      const hasVideoReferenceOverride = Object.prototype.hasOwnProperty.call(
        draftVideoSettings,
        'video_reference_asset_id',
      )
      const videoReference = hasVideoReferenceOverride
        ? segment.draft_video_reference
        : videoMotionReference(segment.video)
      const defaultSceneReference = Boolean(segment.scene?.reference_url)
      const defaultCustomReference = Boolean(customReference || savedSettings.customReferenceAssetId)
      const hasCustomReferenceOverride = Object.hasOwn(draftVideoSettings, 'custom_reference_asset_id')
      // 首帧是视频输入素材而非自动默认项：由创作者在分镜卡片上明确决定是否引用。
      const draftUsesCurrentFrame = draftVideoSettings.use_current_frame ?? draftVideoSettings.useCurrentFrame
      return [segment.id, {
        modelName,
        resolution,
        durationSeconds,
        generateAudio: Boolean(model?.supports_audio && (savedSettings.generateAudio ?? draftVideoSettings.generate_audio ?? true)),
        // A manually selected video frame is valid even for the first segment.
        // Only the automatic tail needs a preceding segment.
        usePreviousTail: model?.provider_key !== 'local-h3' && Boolean(defaultUsePreviousTail || previousFrames.length),
        continuityMode: strictFrameMode ? 'STRICT_FIRST_FRAME' : 'REFERENCE',
        previousFrames,
        previousFrameAssetId: latestPreviousFrame?.id || '',
        previousFrameUrl: latestPreviousFrame?.url || '',
        previousFrameTimeSeconds: latestPreviousFrame?.timeSeconds ?? null,
        previousFrameSourceVideoId: latestPreviousFrame?.sourceVideoId || '',
        previousFrameSourceSegmentIndex: Number(latestPreviousFrame?.sourceSegmentIndex || 0),
        // Roles can be attached after the shot editor opens, including when saving the prompt.
        useCharacterReferences: draftVideoSettings.use_character_references ?? draftVideoSettings.useCharacterReferences
          ?? segment.video_settings?.use_character_references ?? segment.video_settings?.useCharacterReferences
          ?? savedSettings.useCharacterReferences ?? true,
        useSceneReference: savedSettings.useSceneReference ?? draftVideoSettings.use_scene_reference ?? defaultSceneReference,
        useCustomReference: hasCustomReferenceOverride
          ? Boolean(draftVideoSettings.custom_reference_asset_id)
          : segment.video
          ? Boolean(customReference)
          : (savedSettings.useCustomReference ?? defaultCustomReference),
        customReferenceAssetId: hasCustomReferenceOverride
          ? (draftVideoSettings.custom_reference_asset_id || '')
          : (customReference?.media_asset_id || savedSettings.customReferenceAssetId || ''),
        customReferenceUrl: hasCustomReferenceOverride
          ? (draftVideoSettings.custom_reference_url || '')
          : (customReference?.url || savedSettings.customReferenceUrl || ''),
        useVideoReference: hasVideoReferenceOverride || segment.video
          ? Boolean(videoReference)
          : Boolean(savedSettings.useVideoReference && savedSettings.videoReferenceAssetId),
        videoReferenceAssetId: videoReference?.media_asset_id || savedSettings.videoReferenceAssetId || '',
        videoReferenceUrl: videoReference?.url || savedSettings.videoReferenceUrl || '',
        videoReferenceDuration: Number(videoReference?.duration_seconds || savedSettings.videoReferenceDuration || 0),
        videoReferenceLabel: videoReference?.label || savedSettings.videoReferenceLabel || '',
        videoReferenceSourceVideoId: videoReference?.source_video_id || savedSettings.videoReferenceSourceVideoId || '',
        videoReferenceSourceAssetId: videoReference?.source_asset_id || savedSettings.videoReferenceSourceAssetId || '',
        firstFrameKey,
        firstFrameUrl,
        lastFrameKey,
        lastFrameUrl,
        referenceAudioUrls: savedSettings.referenceAudioUrls ?? draftVideoSettings.reference_audio_urls ?? segment.video?.usage_json?.reference_audio_urls ?? [],
        seed: savedSettings.seed !== undefined ? savedSettings.seed : (draftVideoSettings.seed ?? segment.video?.usage_json?.seed ?? null),
        autodlEditor: '',
        useCurrentFrame: Boolean(segment.frame_url && (draftUsesCurrentFrame
          ?? (segment.video ? videoUsesCurrentFrame(segment.video) : savedSettings.useCurrentFrame))),
        shotImageReferenceIds: draftVideoSettings.shot_image_reference_ids ?? draftVideoSettings.shotImageReferenceIds ?? [],
      }]
    }))
    sceneSelections.value = Object.fromEntries((payload.segments || []).map((segment) => [segment.id, segment.scene_version_id || '']))
    for (const segment of payload.segments || []) {
      if (segment.pending_local_video) {
        window.setTimeout(() => pollVideo(segment.pending_local_video.id, segment.id), 0)
        continue
      }
      if (isCompshareVideo(segment.video) && isCompshareH3Enabled() && segment.video?.provider_request_id) {
        const stillProcessing = ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(segment.video.status)
        const persistenceIncomplete = segment.video.status === 'SUCCEEDED'
          && (!videoHasPlayableOutput(segment.video) || !segment.video.last_frame_url)
        if (stillProcessing || persistenceIncomplete) {
          window.setTimeout(() => resumeCompshareVideo(segment, { notify: false }), 0)
        }
        continue
      }
      if (segment.video && ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(segment.video.status)) {
        window.setTimeout(() => pollVideo(segment.video.id, segment.id), 0)
      }
    }
    comicPreparation.value = (payload.jobs || []).filter(job => job.job_type === 'COMIC_ANALYSIS').at(-1) || null
    if (comicPreparationPending.value) void trackComicPreparation(comicPreparation.value, payload.id)
    if (payload.latest_export && ['PENDING', 'RUNNING'].includes(payload.latest_export.status)) {
      window.setTimeout(() => pollExportJob(payload.latest_export), 0)
    }
    if (payload.latest_cover_job && ['PENDING', 'RUNNING'].includes(payload.latest_cover_job.status)) {
      window.setTimeout(() => pollCoverJob(payload.latest_cover_job), 0)
    }
    if (requestedStep === 'shots' && route.query.segment) {
      window.setTimeout(() => scrollToRequestedShot(String(route.query.segment)), 80)
    }
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    if (showLoading) loading.value = false
  }
}

function scrollToRequestedShot(segmentId) {
  if (segmentId === 'export') { openWorkbenchStep('film'); return }
  selectedShotId.value = segmentId
  nextTick(() => document.getElementById(`shot-${segmentId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}

function scrollToSegment(segment) {
  selectedShotId.value = segment.id
}

async function refreshCreatorProfile() {
  const profile = await storyApi.profile()
  creatorProfile.value = profile
  saveStoryCreatorProfile(profile)
}

async function pollJob(job) {
  activeJob.value = job
  while (['PENDING', 'RUNNING'].includes(activeJob.value.status)) {
    await new Promise((resolve) => window.setTimeout(resolve, 1200))
    activeJob.value = await storyApi.job(activeJob.value.id)
  }
  if (activeJob.value.status === 'FAILED') throw new Error(activeJob.value.error_message || 'AI 任务失败')
  await refreshCreatorProfile().catch(() => {})
  notice.value = activeJob.value.job_type === 'STORYBOARD_GENERATE'
    ? `已生成 ${activeJob.value.result_json.segment_count} 个分镜`
    : activeJob.value.message || '任务完成'
  if (['SEGMENT_AI_WRITE', 'STORYBOARD_FIRST_FRAME', 'STORYBOARD_FIRST_FRAMES'].includes(activeJob.value.job_type)) {
    await refreshEpisodeInPlace()
  } else {
    await load()
  }
  if (activeJob.value.job_type === 'SEGMENT_AI_WRITE') {
    const proposals = activeJob.value.result_json?.proposals || []
    if (proposals.length) {
      const proposal = proposals.find(item => item.segment_id === currentShot.value?.id) || proposals[0]
      const segment = segments.value.find(item => item.id === proposal.segment_id)
      if (segment) openAiPromptProposal(segment, proposal)
      notice.value = ''
    } else {
      recentlyAiWritten.value = activeJob.value.result_json?.segment_ids || []
      window.setTimeout(() => { recentlyAiWritten.value = [] }, 3200)
    }
  }
}

async function trackComicPreparation(initial, episodeId) {
  if (comicPollId === initial.id) return
  comicPollId = initial.id
  const isCurrent = () => comicPollId === initial.id && route.params.episodeId === episodeId
  let current = initial
  try {
    while (isCurrent() && ['PENDING', 'RUNNING'].includes(current.status)) {
      await new Promise(resolve => window.setTimeout(resolve, 1600))
      if (!isCurrent()) return
      current = await storyApi.job(initial.id)
      if (isCurrent()) comicPreparation.value = current
    }
    if (isCurrent() && current.status === 'DONE') {
      await load()
      if (isCurrent()) notice.value = '剧情、修图和角色参考已保存，视频已进入队列'
    }
  } catch (reason) {
    if (isCurrent()) error.value = reason.message
  } finally {
    if (comicPollId === initial.id) comicPollId = ''
  }
}

async function retryComicPreparation() {
  error.value = ''
  try {
    comicPreparation.value = await storyApi.retryComicAnalysis(episode.value.id)
    void trackComicPreparation(comicPreparation.value, episode.value.id)
  } catch (reason) {
    error.value = reason.message
  }
}

function applyEpisodePayloadInPlace(payload) {
  if (!payload) return
  if (!episode.value) {
    episode.value = payload
    return
  }
  const current = episode.value
  const currentSegments = new Map((current.segments || []).map((segment) => [segment.id, segment]))
  const mergedSegments = (payload.segments || []).map((segment) => {
    const existing = currentSegments.get(segment.id)
    if (!existing) return segment
    Object.assign(existing, segment)
    return existing
  })
  const currentProject = current.project || {}
  Object.assign(currentProject, payload.project || {})
  Object.assign(current, payload, {
    project: currentProject,
    segments: mergedSegments,
  })
}

async function refreshEpisodeInPlace() {
  const id = episode.value?.id
  if (!id) return
  const payload = await storyApi.episode(id)
  if (episode.value?.id === id) applyEpisodePayloadInPlace(payload)
}

watch(() => activeStep.value === 'shots' && episode.value?.id, (id, _, onCleanup) => {
  if (!id) return
  let stopped = false
  let timer
  async function sync() {
    try {
      const states = await storyApi.shotVideoState(id)
      if (stopped) return
      const shots = new Map(segments.value.map(shot => [shot.id, shot]))
      let selectionChanged = false
      for (const { segment_id, active_id, current_id } of states) {
        const shot = shots.get(segment_id)
        if (!shot) continue
        const taskId = active_id || shot.pending_local_video?.id
        if (taskId) void pollVideo(taskId, segment_id)
        if ((shot.current_video_id || null) !== current_id) selectionChanged = true
      }
      if (selectionChanged) await refreshEpisodeInPlace()
    } catch { /* Retry on the next pass while the shot workspace is open. */ }
    finally { if (!stopped) timer = window.setTimeout(sync, 2500) }
  }
  onCleanup(() => { stopped = true; window.clearTimeout(timer) })
  void sync()
}, { immediate:true })

async function run(action) {
  if (jobRunning.value) return
  error.value = ''
  notice.value = ''
  preparingJob.value = true
  backgroundJobId.value = ''
  try {
    const job = await action()
    wb.confirm = null
    wb.confirming = false
    preparingJob.value = false
    await pollJob(job)
    return true
  } catch (requestError) {
    error.value = requestError.message
    if (activeJob.value && !['PENDING', 'RUNNING'].includes(activeJob.value.status)) activeJob.value = null
  } finally {
    preparingJob.value = false
  }
}

async function analyzeScript() {
  if (!scriptDraft.value.trim()) return
  if (!durationPlanValid.value) {
    error.value = '总时长需在 4–600 秒之间，单段建议时长需在 4–15 秒之间'
    return
  }
  await run(() => storyApi.analyzeScript(episode.value.id, {
    content: scriptDraft.value.trim(),
    storyboard: true,
    directorStyle: wb.data.preferences?.directorStyle || '通用风格',
    adaptive: Boolean(wb.data.preferences?.adaptive),
    targetDurationSeconds: Number(targetDuration.value),
    segmentDurationSeconds: Number(segmentDuration.value),
    segmentCount: requestedSegmentCount.value ? Number(requestedSegmentCount.value) : null,
  }))
}

function confirmInitialStoryboard() {
  if (!scriptDraft.value.trim() || segments.value.length || splittingScript.value || jobRunning.value) return
  wb.ask('生成分镜', '将用当前剧本生成分镜，费用由已配置的 AI 接口结算。', analyzeScript)
}

function confirmScriptCreation() {
  if (!segments.value.length) return generateScript()
  wb.ask('重新创作剧本', '将根据创作要求重新生成本集剧本和分镜，当前版本会保存到历史。此操作会产生 AI 费用。', generateScript)
}

async function generateScript() {
  if (!storyBrief.value.trim()) return
  if (!durationPlanValid.value) {
    error.value = '总时长需在 4–600 秒之间，单段建议时长需在 4–15 秒之间'
    return
  }
  await run(() => storyApi.generateScript(episode.value.id, {
    brief: storyBrief.value.trim(),
    targetDurationSeconds: Number(targetDuration.value),
    segmentDurationSeconds: Number(segmentDuration.value),
    segmentCount: requestedSegmentCount.value ? Number(requestedSegmentCount.value) : null,
    characterVersionIds: selectedVersionIds.value,
  }))
}

function generateCharacterImages(casts) {
  if (!casts.length || !agentPanel.value || agentPanel.value.shortcutBusy || wb.busy) return
  const targets = casts.flatMap(cast => cast.lookId || !cast.looks?.length
    ? [cast] : cast.looks.map(look => ({ ...cast, lookId:look.id, lookName:look.name })))
  const names = targets.map(cast => `「${cast.extracted_name}」${cast.lookName ? `的「${cast.lookName}」造型` : ''}`)
  return agentPanel.value.sendWorkspaceRequest(`请为${names.join('、')}生成角色三视图。结合当前项目剧本、画风、角色设定和已有参考图，保持人物身份与各造型特征，使用纯白背景。`, {
    episodeId: episode.value.id, projectId: project.value.id, scriptDraft: scriptDraft.value,
    selectedCharacters: targets.map(cast => ({ castId:cast.id, lookId:cast.lookId || null })),
  })
}

function generateCharacterDraft() {
  if (!agentPanel.value || agentPanel.value.shortcutBusy || wb.busy) return
  if (!wb.assetName.trim()) { wb.error = '请填写角色名称'; return }
  const cast = wb.asset
  const text = [
    cast?.id ? `请为已有角色「${cast.extracted_name}」生成角色三视图。` : `请新建角色「${wb.assetName.trim()}」并生成角色三视图。`,
    wb.assetVariantName && `本次造型：${wb.assetVariantName}。`,
    `本次出图要求：${wb.assetPrompt.trim()}`,
    '结合当前项目剧本、画风和已有参考图，使用纯白背景。',
  ].filter(Boolean).join('\n')
  const reference = wb.assetMedia?.id ? [{ ...wb.assetMedia, name:wb.assetName }] : []
  wb.modal = ''
  return agentPanel.value.sendWorkspaceRequest(text, {
    episodeId: episode.value.id, projectId: project.value.id, scriptDraft: scriptDraft.value,
    selectedCharacters: cast?.id ? [{ castId:cast.id, lookId:null }] : undefined,
  }, reference)
}

async function saveScript() {
  error.value = ''
  const episodeId = episode.value.id
  try {
    const saved = await storyApi.saveScript(episodeId, scriptDraft.value)
    if (episode.value?.id === episodeId) {
      episode.value.script = saved.content
      notice.value = '剧本已保存'
    }
  } catch (requestError) {
    error.value = requestError.message
  }
}

function toggleVersion(versionId) {
  selectedVersionIds.value = selectedVersionIds.value.includes(versionId)
    ? selectedVersionIds.value.filter((id) => id !== versionId)
    : [...selectedVersionIds.value, versionId]
}

async function bindCast(cast, versionId) {
  error.value = ''
  try {
    await storyApi.bindCast(project.value.id, cast.id, versionId)
    await load()
    activeStep.value = 'assets'
    notice.value = '角色绑定已更新'
    return true
  } catch (requestError) {
    error.value = requestError.message
    return false
  }
}

function openCastPicker(cast) {
  castPicker.value = cast
  castSearch.value = ''
}

function closeCastPicker() {
  if (bindingCastId.value) return
  castPicker.value = null
  castSearch.value = ''
}

function castHasTrustedAsset(cast) {
  const assetIds = Array.isArray(cast?.ark_asset_ids) ? cast.ark_asset_ids.filter(Boolean) : []
  return Boolean(cast?.ark_asset_id || assetIds.length)
}

function castAssetStatus(cast) {
  if (!castHasTrustedAsset(cast)) {
    if (cast?.identity_source === 'REAL_PERSON') return '真人授权素材未录入'
    if (cast?.identity_source === 'ARK_PRESET') return '方舟预置素材未关联'
    return '私域素材未创建'
  }
  if (cast?.identity_source === 'REAL_PERSON') return '真人授权素材可用'
  if (cast?.identity_source === 'ARK_PRESET') return '方舟预置角色可用'
  return '私域虚拟人像可用'
}

function canCreateCastVirtualAsset(cast) {
  return Boolean(
    cast?.character_version_id
    && cast?.identity_source === 'VIRTUAL'
    && !castHasTrustedAsset(cast),
  )
}

async function selectCastVersion(versionId) {
  if (!castPicker.value || bindingCastId.value) return
  const cast = castPicker.value
  if ((cast.character_version_id || '') === (versionId || '')) {
    closeCastPicker()
    return
  }
  bindingCastId.value = cast.id
  const updated = await bindCast(cast, versionId)
  bindingCastId.value = ''
  if (updated) closeCastPicker()
}

async function createCastVirtualAsset(cast) {
  if (jobRunning.value || !canCreateCastVirtualAsset(cast)) return
  creatingCastAssetId.value = cast.id
  await run(() => storyApi.createCharacterVirtualAsset(cast.character_version_id))
  creatingCastAssetId.value = ''
  activeStep.value = 'assets'
}

function openStylePicker() {
  stylePicker.value = true
}

function closeStylePicker() {
  if (bindingStyleVersionId.value !== null) return
  stylePicker.value = false
}

async function bindProjectStyle(versionId) {
  const nextVersionId = versionId || ''
  if (nextVersionId === (project.value.active_style_version_id || '')) {
    closeStylePicker()
    return
  }
  error.value = ''
  bindingStyleVersionId.value = nextVersionId
  try {
    const updatedProject = await storyApi.bindProjectStyle(project.value.id, nextVersionId)
    episode.value.project = { ...episode.value.project, ...updatedProject }
    if (nextVersionId) {
      const selected = styleVersions.value.find((version) => version.id === nextVersionId)
      if (selected) {
        const selectedProjectStyle = {
          ...selected,
          style_name: selected.styleName,
          style_description: selected.styleDescription,
        }
        episode.value.styles = [
          selectedProjectStyle,
          ...(episode.value.styles || []).filter((item) => item.id !== nextVersionId),
        ]
      }
    }
    stylePicker.value = false
    notice.value = nextVersionId ? '项目风格已更新' : '已取消项目风格'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    bindingStyleVersionId.value = null
  }
}

async function bindSegmentScene(segment, selectedVersionId = sceneSelections.value[segment.id] || '', mediaId) {
  const previousVersionId = segment.scene_version_id || ''
  const nextVersionId = selectedVersionId || ''
  if (!mediaId && nextVersionId === previousVersionId && segmentSettings.value[segment.id]?.useSceneReference) return true
  error.value = ''
  notice.value = ''
  bindingSceneId.value = segment.id
  const previousScene = segment.scene
  const selectedScene = availableScenes.value.find((scene) => scene.id === nextVersionId) || null
  if (!mediaId && nextVersionId !== previousVersionId) {
    segment.scene_version_id = nextVersionId || null
    segment.scene = selectedScene
      ? { ...selectedScene, name: selectedScene.sceneName, description: selectedScene.sceneDescription }
      : null
    sceneSelections.value[segment.id] = nextVersionId
  }
  try {
    const updatedSegment = await storyApi.bindSegmentScene(segment.id, nextVersionId, mediaId)
    Object.assign(segment, updatedSegment)
    sceneSelections.value[segment.id] = updatedSegment.scene_version_id || ''
    if (segmentSettings.value[segment.id]) {
      segmentSettings.value[segment.id].useSceneReference = Boolean(updatedSegment.scene?.reference_url)
      if (updatedSegment.scene?.reference_url) {
        segmentSettings.value[segment.id].continuityMode = 'REFERENCE'
        if (!supportsFrameInputs(segmentSettings.value[segment.id])) {
          segmentSettings.value[segment.id].useCurrentFrame = false
        }
      }
    }
    markLocalContinuityVideosStaleAfter(segment)
    notice.value = updatedSegment.scene_version_id
      ? `分镜 ${wb.shotLabel(segment)} 已绑定场景参考图`
      : `分镜 ${wb.shotLabel(segment)} 已取消场景绑定`
    return true
  } catch (requestError) {
    segment.scene_version_id = previousVersionId || null
    segment.scene = previousScene
    sceneSelections.value[segment.id] = previousVersionId
    error.value = requestError.message
    return false
  } finally {
    bindingSceneId.value = ''
  }
}

function openScenePicker(group) {
  scenePicker.value = { ...group, pickerMode: 'group', error: '' }
}

function openSegmentScenePicker(segment) {
  referenceActionMenuSegmentId.value = ''
  scenePicker.value = {
    pickerMode: 'segment',
    segment,
    sceneOrder: Number(segment.scene_order || segment.segment_index || 1),
    location: segment.location || '未命名场景',
    timeOfDay: segment.time_of_day || '',
    versionId: segment.scene_version_id || '',
    mixed: false,
    segments: [segment],
    error: '',
  }
}

function closeScenePicker() {
  if (!bindingSceneId.value) scenePicker.value = null
}

function sceneGenerationPrompt(group) {
  // 场景图是无人空镜：只能使用 AI 规划的场景视觉描述，不能拼接分镜动作或对白。
  return [
    group?.location,
    group?.timeOfDay,
    group?.sceneImagePrompt || group?.sceneDescription,
  ].filter(Boolean).join('，').slice(0, 3000)
}

function promptMentionReferences(segment, boundOnly = false) {
  const characters = segment.characters || []
  const linkedProps = wb.propRefs(segment)
  const imageMentions = shotImages(segment).map(image => {
    const picture = promptImageReferenceToken(segment, shotImageKey(image)).match(/^图片 (\d+)$/)?.[1]
    const name = shotImageMentionNameFor(image.number)
    return { id: `shot-image:${image.number}`, name, label: picture ? `参考分镜图 ${picture}` : name,
      url: image.url, kind: '图', bound: Boolean(picture), explicitOnly: true, shotImageNumber: image.number }
  })
  const bound = [
    ...characters.map(item => ({ id: item.id, name: item.extracted_name, url: characterReferenceUrl(item), kind: '角', bound: true })),
    ...(segment.scene ? [{ id: segment.scene_version_id, name: segment.scene.name || segment.location, url: segment.scene.reference_url, kind: '景', bound: true }] : []),
    ...linkedProps.map(item => ({ id: item.id, name: item.name, url: item.url, kind: '物', bound: true })),
    ...imageMentions.filter(item => item.bound),
  ]
  if (boundOnly) return bound
  return [
    ...bound,
    ...imageMentions.filter(item => !item.bound),
    ...(!segment.frame_url && hasShotImageMention(storyboardPromptText(segment))
      ? [{ id: segment.id, name: shotImageMentionNameFor(1), label: '参考分镜图', kind: '图', explicitOnly: true }] : []),
    ...projectCast.value.map(item => ({ id: item.id, name: item.extracted_name, url: characterReferenceUrl(item), kind: '角' })),
    ...availableScenes.value.map(item => ({ id: item.id, name: item.sceneName, url: item.reference_url, kind: '景' })),
    ...wb.props.map(item => ({ id: item.id, name: item.name, url: item.url, kind: '物' })),
  ].filter((item, index, items) => item.name && items.findIndex(value => value.name === item.name) === index)
}

function recognizeShotReferences(segment) {
  const draft = segmentDrafts.value[segment.id]
  if (!draft) return
  const next = recognizePromptMentions(draft.videoPrompt, promptMentionReferences(segment, true))
  const changed = next !== draft.videoPrompt
  draft.videoPrompt = next
  notice.value = changed ? '已识别本镜素材引用，保存后生效' : '本镜素材引用已识别'
}

async function bindPromptMention(segment, reference) {
  try {
    if (reference.kind === '图') {
      await setShotImageReference(segment, true, reference.shotImageNumber || 1)
    } else if (reference.kind === '角') {
      const linked = segmentCharacterLink(segment, reference.id)
      if (!linked) {
        const result = await storyApi.addSegmentCharacter(segment.id, reference.id)
        segment.characters = result.characters || []
      }
      const settings = segmentSettings.value[segment.id]
      if (settings && (!linked || !settings.useCharacterReferences)) {
        settings.useCharacterReferences = true
        await onVideoReferenceChange(segment.id)
      }
    } else if (reference.kind === '景' && segment.scene_version_id !== reference.id) {
      await bindSegmentScene(segment, reference.id)
    } else if (reference.kind === '物' && !wb.propRefs(segment).some(item => item.id === reference.id)) {
      await wb.toggleProp(segment, wb.props.find(item => item.id === reference.id))
    }
  } catch (requestError) { error.value = requestError.message }
}

function openSegmentCharacterPicker(segment) {
  referenceActionMenuSegmentId.value = ''
  segmentCharacterPicker.value = segment
  segmentCharacterSearch.value = ''
}

function closeSegmentCharacterPicker() {
  if (savingSegmentCharacterId.value) return
  segmentCharacterPicker.value = null
  segmentCharacterSearch.value = ''
}

function segmentCharacterLink(segment, characterId) {
  return (segment?.characters || []).find((character) => character.id === characterId) || null
}

async function toggleSegmentCharacter(character) {
  const segment = segmentCharacterPicker.value
  if (!segment || savingSegmentCharacterId.value) return
  const currentLink = segmentCharacterLink(segment, character.id)
  if (currentLink && currentLink.link_source !== 'MANUAL') return
  savingSegmentCharacterId.value = character.id
  error.value = ''
  try {
    const result = currentLink
      ? await storyApi.removeSegmentCharacter(segment.id, character.id)
      : await storyApi.addSegmentCharacter(segment.id, character.id)
    segment.characters = result.characters || []
    const settings = segmentSettings.value[segment.id]
    if (!currentLink && settings) {
      settings.useCharacterReferences = true
      await onVideoReferenceChange(segment.id)
    }
    notice.value = currentLink
      ? `分镜 ${wb.shotLabel(segment)} 已移除角色 ${character.extracted_name}`
      : `分镜 ${wb.shotLabel(segment)} 已添加角色 ${character.extracted_name}`
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    savingSegmentCharacterId.value = ''
  }
}

async function removePromptCharacterReference(segment, character) {
  if (savingSegmentCharacterId.value) return
  savingSegmentCharacterId.value = character.id
  error.value = ''
  try {
    const result = await storyApi.removeSegmentCharacter(segment.id, character.id)
    Object.assign(segment, result)
    notice.value = `已取消关联${character.extracted_name || character.name}`
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    savingSegmentCharacterId.value = ''
  }
}

function openSceneGenerator(group = null) {
  const reference = availableScenes.value.find(item=>item.id===group?.versionId)
  sceneGenerator.value = {
    sceneOrder: group?.sceneOrder || null,
    targetMode: group?.pickerMode || 'group',
    targetSegmentId: group?.pickerMode === 'segment' ? group.segment?.id : '',
    sceneId:reference?.sceneId || '',
    referenceVersionId:reference?.id || '',
    name: reference?.sceneName || (group ? group.location : ''),
    description: group ? [group.location,group.timeOfDay,reference?.sceneDescription || group.sceneDescription].filter(Boolean).join(' · ') : '',
    prompt: group ? sceneGenerationPrompt(group) : '',
  }
  closeScenePicker()
}

function processShotScene(segment) {
  const group = sceneGroups.value.find(item=>item.segments.some(shot=>shot.id===segment.id))
  if (group && group.segments.every(shot=>shot.scene_version_id===segment.scene_version_id)) {
    openSceneGenerator({...group,versionId:segment.scene_version_id})
  } else {
    openSegmentScenePicker(segment)
    openSceneGenerator(scenePicker.value)
  }
}

async function applyScenePickerSelection(versionId, mediaId) {
  const picker = scenePicker.value
  if (!picker || bindingSceneId.value) return
  picker.error = ''
  const applied = picker.pickerMode === 'segment'
    ? await bindSegmentScene(picker.segment, versionId, mediaId)
    : await applySceneToGroup(picker, versionId, mediaId)
  if (!applied) {
    picker.error = error.value
    return
  }
  closeScenePicker()
  if (mediaId) {
    try { sceneLibrary.value = await storyApi.sceneLibrary() }
    catch (requestError) { error.value = requestError.message }
  }
}

async function applySceneToGroup(group, versionId, mediaId) {
  if (!group || bindingSceneId.value) return
  const targetVersionId = versionId || ''
  const changedSegments = group.segments.filter(segment => mediaId || (segment.scene_version_id || '') !== targetVersionId)
  if (!changedSegments.length) return true
  bindingSceneId.value = `group-${group.sceneOrder}`
  error.value = ''
  notice.value = ''
  try {
    const result = await storyApi.bindEpisodeSegmentScenes(
      episode.value.id,
      changedSegments.map((segment) => segment.id),
      targetVersionId,
      mediaId,
    )
    const updatedById = new Map((result.segments || []).map((segment) => [segment.id, segment]))
    for (const segment of changedSegments) {
      const updatedSegment = updatedById.get(segment.id)
      if (updatedSegment) {
        Object.assign(segment, updatedSegment)
        sceneSelections.value[segment.id] = updatedSegment.scene_version_id || ''
        if (segmentSettings.value[segment.id]) {
          segmentSettings.value[segment.id].useSceneReference = Boolean(updatedSegment.scene?.reference_url)
        }
      }
    }
    const staleVideoIds = new Set(result.stale_video_ids || [])
    if (staleVideoIds.size) {
      for (const segment of segments.value) {
        if (segment.video?.id && staleVideoIds.has(segment.video.id)) {
          Object.assign(segment.video, {
            status: 'STALE',
            error_message: '分镜场景已调整，请重新生成连续视频',
          })
        }
      }
    }
    notice.value = targetVersionId || mediaId
      ? `场景 ${group.sceneOrder} 已应用到 ${group.segments.length} 个分镜`
      : `场景 ${group.sceneOrder} 已取消场景参考图`
    return true
  } catch (requestError) {
    error.value = requestError.message
    return false
  } finally {
    bindingSceneId.value = ''
  }
}

async function handleProjectSceneCreated(result) {
  const target = sceneGenerator.value
  sceneGenerator.value = null
  sceneLibrary.value = await storyApi.sceneLibrary()
  if (target?.targetMode === 'segment') {
    const segment = segments.value.find((item) => item.id === target.targetSegmentId)
    if (segment) {
      sceneSelections.value[segment.id] = result.version.id
      const applied = await bindSegmentScene(segment, result.version.id)
      if (applied) closeScenePicker()
      return
    }
  }
  const group = sceneGroups.value.find((item) => item.sceneOrder === target?.sceneOrder)
  if (group) {
    await applySceneToGroup(group, result.version.id)
  } else {
    notice.value = '场景图片已生成并加入场景库'
  }
}

function openProjectScenePreview(group) {
  if (!group.selectedScene?.reference_url) return
  imagePreview.value = {
    src: group.selectedScene.reference_url,
    title: group.selectedScene.sceneName,
    meta: `场景 ${group.sceneOrder} 参考图`,
  }
}

function markLocalContinuityVideosStaleAfter(segment) {
  const index = segments.value.findIndex((item) => item.id === segment.id)
  for (let nextIndex = index + 1; nextIndex < segments.value.length; nextIndex += 1) {
    const downstream = segments.value[nextIndex]
    if (!downstream.video || !videoUsesPreviousTail(downstream.video)) break
    Object.assign(downstream.video, {
      status: 'STALE',
      error_message: '分镜场景已调整，请重新生成连续视频',
    })
  }
}

function openStylePreview() {
  if (!currentStyle.value?.reference_url) return
  imagePreview.value = {
    src: currentStyle.value.reference_url,
    title: currentStyle.value.style_name || styleLabel(currentStyle.value.preset_key),
    meta: `第 ${currentStyle.value.version_no} 版`,
  }
}

function openSegmentScenePreview(segment) {
  if (!segment.scene?.reference_url) return
  imagePreview.value = {
    src: segment.scene.reference_url,
    title: segment.scene.name || '场景参考图',
    meta: `分镜 ${wb.shotLabel(segment)} 场景参考`,
  }
}

function draftFromSegment(segment) {
  return {
    framing: segment.framing,
    cameraAngle: segment.camera_angle,
    movement: segment.movement || 'Seedance 智能多镜头',
    videoPrompt: segment.video_prompt,
  }
}

function segmentDraftChanged(segment) {
  const draft = segmentDrafts.value[segment.id]
  if (!draft) return false
  const normalize = (value) => String(value ?? '').trim()
  return normalize(draft.videoPrompt) !== normalize(segment.video_prompt)
    || normalize(draft.framing) !== normalize(segment.framing)
    || normalize(draft.cameraAngle) !== normalize(segment.camera_angle)
}

function modelForSegment(segmentId) {
  const modelName = segmentSettings.value[segmentId]?.modelName
  return videoOptions.value.models?.find((item) => item.model_name === modelName) || null
}

function imageModelForSegment(segmentId) {
  const modelName = frameSettings.value[segmentId]?.modelName
  return imageOptions.value.models?.find((item) => item.model_name === modelName) || null
}

function hasNamedCharacters(segment) {
  return (segment.characters || []).some((item) => item.role_type !== 'EXTRA')
}

function characterReferenceCount(character, modelName) {
  if (modelName && !usesArkCharacterAssets(modelName)) return characterImageReferenceCount(character)
  if (Number(character?.video_reference_count || 0) > 0) return Number(character.video_reference_count)
  const assetIds = Array.isArray(character?.ark_asset_ids) ? character.ark_asset_ids.filter(Boolean) : []
  return assetIds.length || (character?.ark_asset_id ? 1 : 0)
}

function characterReferenceReady(character) {
  return character?.video_reference_ready === true || characterReferenceCount(character) > 0
}

function segmentReferenceCharacters(segment) {
  return (segment.characters || []).filter((item) => item.role_type !== 'EXTRA' && (usesArkCharacterAssets(segmentSettings.value[segment.id]?.modelName) ? characterReferenceReady(item) : characterImageReferenceCount(item) > 0))
}

function segmentMissingReferenceCharacters(segment) {
  return (segment.characters || []).filter((item) => item.role_type !== 'EXTRA' && (usesArkCharacterAssets(segmentSettings.value[segment.id]?.modelName) ? !characterReferenceReady(item) : !characterImageReferenceCount(item)))
}

function supportsAutodlReferenceInputs(segment) {
  return modelForSegment(segment.id)?.provider_key === 'autodl'
    && segmentSettings.value[segment.id]?.continuityMode !== 'STRICT_FIRST_FRAME'
}

function autodlInputsDisabled(segment) {
  return jobRunning.value || ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(segment.video?.status)
}

function openAutodlReferenceInput(segment, kind) {
  if (!supportsAutodlReferenceInputs(segment) || autodlInputsDisabled(segment)) return
  segmentSettings.value[segment.id].autodlEditor = kind
  referenceActionMenuSegmentId.value = ''
}

function toggleReferenceActionMenu(segmentId) {
  referenceActionMenuSegmentId.value = referenceActionMenuSegmentId.value === segmentId ? '' : segmentId
}

function addPromptReferenceImage(segment) {
  referenceActionMenuSegmentId.value = ''
  openCustomReferenceUploader(segment)
}

function addPromptReferenceScene(segment) {
  referenceActionMenuSegmentId.value = ''
  openSegmentScenePicker(segment)
}

async function addPromptPreviousFrame(segment) {
  referenceActionMenuSegmentId.value = ''
  notice.value = `正在读取分镜 ${wb.shotLabel(segment)} 之前的视频画面`
  await openContinuityFramePicker(segment)
}

async function addPromptGeneratedFrame(segment) {
  referenceActionMenuSegmentId.value = ''
  if (segment.frame_url) return setShotImageReference(segment, true)
  notice.value = `正在准备分镜 ${wb.shotLabel(segment)} 的帧生成设置`
  openFrameConfirmation(segment)
}

function addPromptVideoReference(segment) {
  referenceActionMenuSegmentId.value = ''
  notice.value = `正在读取分镜 ${wb.shotLabel(segment)} 的可用参考视频`
  openVideoReferencePicker(segment)
}

async function removePromptCustomReference(segment) {
  const settings = segmentSettings.value[segment.id]
  if (!settings) return
  referenceActionMenuSegmentId.value = ''
  const next = {
    useCustomReference: false, customReferenceAssetId: '', customReferenceUrl: '',
    firstFrameKey: settings.firstFrameKey, firstFrameUrl: settings.firstFrameUrl,
    lastFrameKey: settings.lastFrameKey, lastFrameUrl: settings.lastFrameUrl, continuityMode: settings.continuityMode,
  }
  clearPromptFrameRoleForKey(next, 'custom')
  try {
    await storyApi.updateSegmentVideoSettings(segment.id, next)
    Object.assign(settings, next)
    notice.value = `分镜 ${wb.shotLabel(segment)} 已移除参考图片`
  } catch (requestError) {
    error.value = requestError.message || '参考图片设置保存失败'
  }
}

async function removePromptSceneReference(segment) {
  const settings = segmentSettings.value[segment.id]
  if (!settings || bindingSceneId.value) return
  referenceActionMenuSegmentId.value = ''
  bindingSceneId.value = segment.id
  error.value = ''
  const next = { useSceneReference: false, ...promptFrameRoleSettings(settings) }
  clearPromptFrameRoleForKey(next, 'scene')
  try {
    const updated = await storyApi.updateSegmentVideoSettings(segment.id, next)
    segment.video_settings_json = updated.video_settings_json
    Object.assign(settings, next)
    notice.value = '已关闭场景参考'
  } catch (requestError) {
    error.value = requestError.message || '关闭场景参考失败'
  } finally {
    bindingSceneId.value = ''
  }
}

function syncLegacyPreviousFrameFields(settings) {
  const frames = Array.isArray(settings?.previousFrames) ? settings.previousFrames : []
  const latest = frames[frames.length - 1] || null
  settings.previousFrameAssetId = latest?.id || ''
  settings.previousFrameUrl = latest?.url || ''
  settings.previousFrameTimeSeconds = latest?.timeSeconds ?? null
  settings.previousFrameSourceVideoId = latest?.sourceVideoId || ''
  settings.previousFrameSourceSegmentIndex = Number(latest?.sourceSegmentIndex || 0)
}

function promptPreviousFrameReferences(segment, settings = segmentSettings.value[segment.id]) {
  const previous = previousSegment(segment)
  const selectedFrames = Array.isArray(settings?.previousFrames)
    ? settings.previousFrames.filter((frame) => frame?.id && frame?.url)
    : []
  if (selectedFrames.length) return selectedFrames
  if (!settings?.usePreviousTail || !previous) return []
  // Do not render a permanent loading card for every downstream segment.
  // The default tail only becomes relevant after the immediately preceding
  // segment has a playable video; from that point, an absent tail means the
  // worker is still persisting the continuity frame and a spinner is useful.
  if (!previousTailReady(previous.video)) return []
  return [{
    id: 'default-tail',
    url: previous.video?.last_frame_url || '',
    timeSeconds: null,
    sourceVideoId: previous.video?.id || '',
    sourceSegmentIndex: Number(previous.segment_index || 0),
    defaultTail: true,
  }]
}

async function removePromptPreviousFrame(segment, frame = null) {
  const settings = segmentSettings.value[segment.id]
  if (!settings) return
  const previousState = {
    previousFrames: Array.isArray(settings.previousFrames) ? [...settings.previousFrames] : [],
    usePreviousTail: settings.usePreviousTail,
    previousFrameAssetId: settings.previousFrameAssetId,
    previousFrameUrl: settings.previousFrameUrl,
    previousFrameTimeSeconds: settings.previousFrameTimeSeconds,
    previousFrameSourceVideoId: settings.previousFrameSourceVideoId,
    previousFrameSourceSegmentIndex: settings.previousFrameSourceSegmentIndex,
    firstFrameKey: settings.firstFrameKey,
    firstFrameUrl: settings.firstFrameUrl,
    lastFrameKey: settings.lastFrameKey,
    lastFrameUrl: settings.lastFrameUrl,
  }
  const frameKey = frame ? `previous:${frame.id}` : settings.firstFrameKey
  clearPromptFrameRoleForKey(settings, frameKey)
  const frames = Array.isArray(settings.previousFrames) ? settings.previousFrames : []
  settings.previousFrames = frame && !frame.defaultTail
    ? frames.filter((item) => item.id !== frame.id)
    : []
  settings.usePreviousTail = modelForSegment(segment.id)?.provider_key !== 'local-h3' && Boolean(settings.previousFrames.length)
  syncLegacyPreviousFrameFields(settings)
  try {
    await storyApi.updateSegmentVideoSettings(segment.id, {
      previousFrames: settings.previousFrames,
      previousFrameAssetIds: settings.previousFrames.map((item) => item.id),
      usePreviousTail: settings.usePreviousTail,
      continuityMode: settings.continuityMode || 'REFERENCE',
      firstFrameKey: settings.firstFrameKey || '',
      firstFrameUrl: settings.firstFrameUrl || '',
      lastFrameKey: settings.lastFrameKey || '',
      lastFrameUrl: settings.lastFrameUrl || '',
    })
    notice.value = `分镜 ${wb.shotLabel(segment)} 已移除之前视频帧`
  } catch (requestError) {
    Object.assign(settings, previousState)
    error.value = requestError.message || '视频帧设置保存失败'
  }
}

function shotImages(segment) {
  return [...(segment?.frame_url ? [{ number:1, url:segment.frame_url }] : []), ...(segment?.shot_images || [])]
}

function shotImageKey(image) {
  return image.number === 1 ? 'current' : `shot-image:${image.number}`
}

function extraShotImageReferences(segment, settings = segmentSettings.value[segment?.id]) {
  if (!segment || !settings || settings.continuityMode === 'STRICT_FIRST_FRAME'
    || !(usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3')) return []
  return (segment.shot_images || []).filter(image => settings.shotImageReferenceIds?.includes(image.media_id))
}

async function setExtraShotImageReference(segment, enabled, number) {
  const settings = segmentSettings.value[segment.id]
  const image = segment.shot_images?.find(item => item.number === number)
  if (!settings || !image || shotImageBusy.value || savingShotImageReference.value) return
  error.value = ''
  if (enabled && !(usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3')) {
    error.value = '请选用支持多图参考的视频模型'
    return
  }
  const emptyFirstFrame = settings.continuityMode === 'STRICT_FIRST_FRAME'
    && supportsFrameInputs(settings) && !settings.firstFrameUrl
  const frameChanges = emptyFirstFrame ? {
    continuityMode: 'REFERENCE', firstFrameKey: '', firstFrameUrl: '', lastFrameKey: '', lastFrameUrl: '',
  } : {}
  if (enabled && settings.continuityMode === 'STRICT_FIRST_FRAME' && !emptyFirstFrame) {
    error.value = '请先取消首帧设置，再引用分镜图'
    return
  }
  const ids = new Set((segment.shot_images || []).filter(item =>
    settings.shotImageReferenceIds?.includes(item.media_id)).map(item => item.media_id))
  if (enabled) ids.add(image.media_id)
  else ids.delete(image.media_id)
  const shotImageReferenceIds = [...ids]
  if (enabled && videoReferenceCount(segment, { ...settings, ...frameChanges, shotImageReferenceIds }) > 9) {
    error.value = '参考图已满 9 张'
    return
  }
  savingShotImageReference.value = segment.id
  try {
    const updated = await storyApi.updateSegmentVideoSettings(segment.id, { ...frameChanges, shotImageReferenceIds })
    Object.assign(settings, frameChanges)
    segment.video_settings_json = updated.video_settings_json
    segment.video_prompt = updated.video_prompt
    settings.shotImageReferenceIds = updated.video_settings_json?.shot_image_reference_ids
      ?? updated.video_settings_json?.shotImageReferenceIds ?? shotImageReferenceIds
    const draft = segmentDrafts.value[segment.id]
    if (draft && !enabled) draft.videoPrompt = removeShotImageMention(draft.videoPrompt, number)
    if (draft && enabled && !hasShotImageMention(draft.videoPrompt, number)) {
      draft.videoPrompt = [`@${shotImageMentionNameFor(number)}`, draft.videoPrompt].filter(Boolean).join('\n')
    }
    notice.value = enabled ? `已引用分镜图 ${number}` : `已取消引用分镜图 ${number}`
  } catch (reason) {
    error.value = reason.message || '保存分镜图引用失败'
  } finally {
    savingShotImageReference.value = ''
  }
}

async function setShotImageReference(segment, enabled, number = 1) {
  if (number !== 1) return setExtraShotImageReference(segment, enabled, number)
  const settings = segmentSettings.value[segment.id]
  if (!settings || !segment.frame_url || shotImageBusy.value || savingShotImageReference.value) return
  error.value = ''
  if (enabled && supportsFrameInputs(settings) && settings.continuityMode === 'STRICT_FIRST_FRAME' && settings.firstFrameUrl) {
    if (settings.firstFrameKey !== 'current' && settings.lastFrameKey !== 'current') {
      error.value = '请先取消当前首尾帧设置，再引用分镜图'
    }
    return
  }
  const next = {...settings, useCurrentFrame:enabled}
  if (enabled) onCurrentFrameChange(segment.id, next)
  else clearPromptFrameRoleForKey(next, 'current')
  const changes = Object.fromEntries(Object.entries(next).filter(([key,value])=>settings[key] !== value))
  if (enabled && !settings.useCurrentFrame && videoReferenceCount(segment, next) > 9) {
    error.value = '参考图已满 9 张'
    return
  }
  savingShotImageReference.value = segment.id
  try {
    if (Object.keys(changes).length) {
      const updated = await storyApi.updateSegmentVideoSettings(segment.id, changes)
      const current = segments.value.find(item=>item.id===segment.id)
      if (current) Object.assign(current, updated)
      Object.assign(segmentSettings.value[segment.id] || settings, changes)
    }
    const draft = segmentDrafts.value[segment.id]
    if (draft) {
      if (enabled) {
        const text = normalizeShotImageMention(draft.videoPrompt, wb.shotLabel(segment))
        draft.videoPrompt = hasShotImageMention(text) ? text : [shotImageMention, text].filter(Boolean).join('\n')
      } else {
        draft.videoPrompt = removeShotImageMention(draft.videoPrompt)
      }
    }
    notice.value = enabled ? '已引用分镜图' : '已取消引用分镜图'
  } catch (requestError) {
    error.value = requestError.message || '分镜图引用设置保存失败'
  } finally {
    savingShotImageReference.value = ''
  }
}

async function removePromptVideoReference(segment) {
  if (await clearVideoReference(segment.id)) {
    notice.value = `分镜 ${wb.shotLabel(segment)} 已移除视频参考`
  }
}

function openPromptFramePreview(segment, source, frame = null) {
  const url = source === 'previous' ? frame?.url : segment.frame_url
  if (!url) return
  imagePreview.value = {
    src: url,
    title: source === 'previous' ? '之前视频帧' : '生成帧',
    meta: `分镜 ${wb.shotLabel(segment)}`,
  }
}

function promptCharacterUrl(segment, character, settings = segmentSettings.value[segment.id]) {
  const h3 = usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3'
  return (h3 && character.video_identity_url) || characterReferenceUrl(character)
}

function openPromptCharacterPreview(segment, character) {
  const url = promptCharacterUrl(segment, character)
  if (!url) return
  imagePreview.value = {
    src: url,
    title: character.extracted_name,
    meta: `分镜 ${wb.shotLabel(segment)} 角色参考`,
  }
}

function hasPromptReferenceMaterial(segment) {
  const settings = segmentSettings.value[segment.id]
  return Boolean(
    promptPreviousFrameReferences(segment).length
    || detachedFrameInputs(segment).length
    || settings?.useCurrentFrame
    || extraShotImageReferences(segment, settings).length
    || (settings?.useCustomReference && settings?.customReferenceUrl)
    || usesSceneImage(segment, settings)
    || (settings?.useVideoReference && settings?.videoReferenceUrl),
  )
}

function usesSceneImage(segment, settings) {
  const url = segment.scene?.reference_url
  const provider = modelForSegment(segment.id)?.provider_key
  return Boolean(settings?.useSceneReference && url && (segment.comic_source_asset_id
    || url !== segment.frame_url || usesCompshareH3Direct(settings) || !['local-h3','compshare','autodl','vgenv'].includes(provider)))
}

function promptReferenceCharacters(segment, settings = segmentSettings.value[segment.id]) {
  const canMixFrame = usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3'
  if (!settings?.useCharacterReferences || settings.continuityMode === 'STRICT_FIRST_FRAME' || (settings.useCurrentFrame && !canMixFrame)) return []
  if (usesCompshareH3Direct(settings)) return directReferenceCharacters(segment)
  if (usesCloudVideo(settings)) return (segment.characters || []).filter(item=>item.role_type!=='EXTRA' && characterReferenceUrl(item))
  return segmentReferenceCharacters(segment)
}

function promptImageReferenceDescriptors(segment, settings = segmentSettings.value[segment.id]) {
  if (!settings) return []
  const localH3 = modelForSegment(segment.id)?.provider_key === 'local-h3'
  if (localH3 || (usesCloudVideo(settings) && settings.continuityMode !== 'STRICT_FIRST_FRAME')) {
    const frames = promptPreviousFrameReferences(segment, settings)
      .filter(frame => !localH3 || !frame.defaultTail)
      .map(frame => ({key:`previous:${frame.id}`,url:frame.url}))
    const current = settings.useCurrentFrame ? [{key:'current',url:segment.frame_url}] : []
    const extras = extraShotImageReferences(segment, settings).map(image => ({key:shotImageKey(image),url:image.url}))
    const cast = promptReferenceCharacters(segment, settings)
      .map(character => ({key:`character:${character.id}`,url:promptCharacterUrl(segment, character, settings)}))
    const scene = usesSceneImage(segment, settings) ? [{key:'scene',url:segment.scene.reference_url}] : []
    const custom = settings.useCustomReference && settings.customReferenceAssetId ? [{key:'custom',url:settings.customReferenceUrl}] : []
    const ordered = !localH3 ? [...cast,...scene,...custom,...current,...frames,...extras] : segment.comic_source_asset_id
      ? [...frames,...current,...cast,...scene,...extras,...custom]
      : [...frames,...current,...scene,...cast,...extras,...custom]
    const pictures = new Map()
    return ordered.filter(item=>item.url).map(({key,url})=>{
      const picture = pictures.get(url)
      if (picture) return {key, count:0, picture}
      pictures.set(url, pictures.size + 1)
      return {key, count:1, picture:pictures.size}
    })
  }
  const descriptors = []
  if (settings.continuityMode === 'STRICT_FIRST_FRAME'
    && supportsFrameInputs(settings)
    && settings.firstFrameKey
    && settings.firstFrameUrl) {
    descriptors.push({ key: settings.firstFrameKey, count: 1 })
    if (settings.lastFrameKey && settings.lastFrameUrl) descriptors.push({ key: settings.lastFrameKey, count: 1 })
    return descriptors
  }
  const previousFrames = promptPreviousFrameReferences(segment)
  if (previousFrames.length) {
    previousFrames.forEach((frame) => descriptors.push({ key: `previous:${frame.id}`, count: 1 }))
    if (settings.continuityMode === 'STRICT_FIRST_FRAME') return descriptors
  }
  if (settings.useCurrentFrame) {
    descriptors.push({ key: 'current', count: 1 })
    if (!usesCompshareH3Direct(settings)) return descriptors
  }
  if (settings.useCustomReference && settings.customReferenceUrl) descriptors.push({ key: 'custom', count: 1 })
  if (settings.useSceneReference && segment.scene?.reference_url) descriptors.push({ key: 'scene', count: 1 })
  promptReferenceCharacters(segment).forEach((character) => {
    descriptors.push({
      key: `character:${character.id}`,
      count: usesCompshareH3Direct(settings) ? 1 : Math.max(1, characterReferenceCount(character, settings.modelName)),
    })
  })
  return descriptors
}

function detachedFrameInputs(segment) {
  const settings = segmentSettings.value[segment.id]
  if (!supportsFrameInputs(settings) || settings.continuityMode !== 'STRICT_FIRST_FRAME') return []
  const visible = new Map(promptPreviousFrameReferences(segment).map((frame) => [`previous:${frame.id}`, frame.url]))
  if (settings.useCurrentFrame || shotFrameReferenced.value) visible.set('current', segment.frame_url)
  for (const image of promptExtraImageCards.value) visible.set(shotImageKey(image), image.url)
  if (shotSceneReferenced.value) visible.set('scene', segment.scene?.reference_url)
  if (settings.useCustomReference) visible.set('custom', settings.customReferenceUrl)
  return [
    { key: settings.firstFrameKey, url: settings.firstFrameUrl, role: 'first_frame', label: '首帧画面' },
    { key: settings.lastFrameKey, url: settings.lastFrameUrl, role: 'last_frame', label: '尾帧画面' },
  ].filter((frame) => frame.key && frame.url && visible.get(frame.key) !== frame.url)
}

function promptImageReferenceToken(segment, key) {
  const settings = segmentSettings.value[segment.id]
  if (supportsFrameInputs(settings) && settings?.continuityMode === 'STRICT_FIRST_FRAME') {
    if (settings.firstFrameKey === key && settings.firstFrameUrl) return '首帧'
    if (settings.lastFrameKey === key && settings.lastFrameUrl) return '尾帧'
  }
  let cursor = 1
  for (const descriptor of promptImageReferenceDescriptors(segment)) {
    if (descriptor.key === key && descriptor.picture) return `图片 ${descriptor.picture}`
    const start = cursor
    const end = cursor + descriptor.count - 1
    if (descriptor.key === key) return start === end ? `图片 ${start}` : `图片 ${start}–${end}`
    cursor = end + 1
  }
  return '未使用'
}

function directReferenceCharacters(segment) {
  return (segment.characters || []).filter((item) => item.role_type !== 'EXTRA' && characterReferenceUrl(item))
}

function directMissingReferenceCharacters(segment) {
  return (segment.characters || []).filter((item) => item.role_type !== 'EXTRA' && !characterReferenceUrl(item))
}

function directReferenceImageUrls(segment, settings) {
  const continuityFrames = promptPreviousFrameReferences(segment)
  if (continuityFrames.length && settings.continuityMode === 'STRICT_FIRST_FRAME') return []
  const urls = []
  if (continuityFrames.length && settings.continuityMode !== 'STRICT_FIRST_FRAME') {
    urls.push(...continuityFrames.map((frame) => frame.url))
  }
  if (settings.useCurrentFrame) urls.push(segment.frame_url || '')
  if (settings.useCustomReference) urls.push(settings.customReferenceUrl || '')
  if (settings.useSceneReference) urls.push(segment.scene?.reference_url || '')
  if (settings.useCharacterReferences) urls.push(...directReferenceCharacters(segment).map(characterReferenceUrl))
  urls.push(...wb.propRefs(segment).map(item => item.url).filter(Boolean))
  return [...new Set(urls.filter(Boolean))].slice(0, 9)
}

function directReferenceAssets(segment, settings) {
  const assets = []
  const add = (asset) => {
    if (!asset?.url) return
    const duplicate = assets.some((item) => item.purpose === asset.purpose && item.url === asset.url)
    if (!duplicate) assets.push(asset)
  }
  if (settings.continuityMode !== 'STRICT_FIRST_FRAME') {
    promptPreviousFrameReferences(segment).forEach((frame) => add({
      purpose: 'continuity_frame',
      url: frame.url,
      label: frame.defaultTail ? '上一视频尾帧' : '之前视频帧',
      mediaType: 'image',
      mediaAssetId: frame.id || null,
      sourceVideoId: frame.sourceVideoId || null,
      sourceSegmentIndex: Number(frame.sourceSegmentIndex || 0),
      sourceTimeSeconds: Number(frame.timeSeconds || 0),
    }))
  }
  if (settings.continuityMode !== 'STRICT_FIRST_FRAME') wb.propRefs(segment).forEach(item => add({purpose:'custom_reference',url:item.url,label:item.name,mediaType:'image',mediaAssetId:item.mediaId}))
  if (settings.useCurrentFrame && segment.frame_url) add({
    purpose: 'custom_reference',
    url: segment.frame_url,
    label: '生成帧',
    mediaType: 'image',
  })
  if (settings.useCustomReference && settings.customReferenceUrl) add({
    purpose: 'custom_reference',
    url: settings.customReferenceUrl,
    label: '自定义图片',
    mediaType: 'image',
    mediaAssetId: settings.customReferenceAssetId || null,
  })
  if (settings.useSceneReference && segment.scene?.reference_url) add({
    purpose: 'scene',
    url: segment.scene.reference_url,
    label: segment.scene.name || '场景参考图',
    mediaType: 'image',
  })
  if (settings.useCharacterReferences) {
    directReferenceCharacters(segment).forEach((character) => add({
      purpose: 'character',
      url: characterReferenceUrl(character),
      label: character.extracted_name || '角色参考图',
      mediaType: 'image',
      mediaAssetId: character.id || null,
    }))
  }
  if (settings.useVideoReference && settings.videoReferenceUrl) add({
    purpose: 'motion_reference',
    url: settings.videoReferenceUrl,
    label: settings.videoReferenceLabel || '参考视频',
    mediaType: 'video',
    mediaAssetId: settings.videoReferenceAssetId || null,
    sourceVideoId: settings.videoReferenceSourceVideoId || null,
    durationSeconds: Number(settings.videoReferenceDuration || 0),
  })
  const submittedImageUrls = new Set(directReferenceImageUrls(segment, settings))
  return assets
    .filter((asset) => asset.mediaType === 'video' || submittedImageUrls.has(asset.url))
    .slice(0, 12)
}

function onImageModelChange(segmentId) {
  const settings = frameSettings.value[segmentId]
  if (settings?.referenceMode === 'VIDEO' && !imageModelForSegment(segmentId)?.seedance_text_to_image_compatible) {
    settings.referenceMode = 'CONSISTENT'
  }
}

function onReferenceModeChange(segmentId) {
  const settings = frameSettings.value[segmentId]
  if (settings?.referenceMode !== 'VIDEO') return
  const compatible = imageOptions.value.models?.find((item) => item.seedance_text_to_image_compatible)
  if (compatible) settings.modelName = compatible.model_name
}

function onFrameCharacterReferenceToggle(segmentId, enabled) {
  const settings = frameSettings.value[segmentId]
  if (!settings) return
  settings.referenceMode = enabled ? 'CONSISTENT' : 'VIDEO'
  onReferenceModeChange(segmentId)
}

function modelLabel(modelName) {
  return videoOptions.value.models?.find((item) => item.model_name === modelName)?.display_name || modelName || '未选择'
}

function onModelChange(segmentId) {
  const model = modelForSegment(segmentId)
  if (!model) return
  const settings = segmentSettings.value[segmentId]
  if (model.provider_key === 'local-h3') settings.usePreviousTail = false
  if (!supportsFrameInputs(settings)) {
    if (settings.firstFrameUrl || settings.lastFrameUrl) settings.continuityMode = 'REFERENCE'
    clearPromptFrameRoles(settings)
  }
  if (!model.resolutions.includes(settings.resolution)) {
    settings.resolution = model.default_resolution || model.resolutions[0]
  }
  const supportedDurations = supportedVideoDurations(model)
  if (!supportedDurations.includes(Number(settings.durationSeconds))) {
    const segment = segments.value.find((item) => item.id === segmentId)
    const scriptDuration = Number(segment?.duration_seconds || 5)
    settings.durationSeconds = supportedDurations.includes(scriptDuration)
      ? scriptDuration
      : Number(supportedDurations[0] || 5)
  }
  settings.generateAudio = Boolean(model.supports_audio)
  if (!supportsVideoReference(settings)) settings.useVideoReference = false
}

async function addSegment(afterSegment = null) {
  if (jobRunning.value || addingSegmentAfterId.value) return
  addingSegmentAfterId.value = afterSegment?.id || 'END'
  error.value = ''
  notice.value = '正在新增分镜…'
  try {
    const afterIndex = afterSegment?.segment_index || segments.value.length
    const previousIds = new Set(segments.value.map(item => item.id))
    await storyApi.createSegment(
      episode.value.id,
      afterSegment?.id || '',
      Number(afterSegment?.duration_seconds || project.value.segment_duration_seconds || 8),
    )
    await load()
    const created = segments.value.find(item => !previousIds.has(item.id)) || segments.value[afterIndex] || segments.value.at(-1)
    if (created) selectedShotId.value = created.id
    activeStep.value = 'shots'
    notice.value = `已在分镜 ${afterIndex} 后新增一段`
  } catch (requestError) {
    notice.value = ''
    error.value = requestError.message || '新增分镜失败，请稍后重试'
  } finally {
    addingSegmentAfterId.value = ''
  }
}

async function updateSegmentDuration(segment, value) {
  const duration = Number(value)
  if (savingSegmentDurationId.value || !supportedVideoDurations(modelForSegment(segment.id)).includes(duration)) return
  if (duration === Number(segment.duration_seconds)) {
    if (segmentSettings.value[segment.id]) segmentSettings.value[segment.id].durationSeconds = duration
    return
  }
  savingSegmentDurationId.value = segment.id
  error.value = ''
  notice.value = `正在调整分镜 ${wb.shotLabel(segment)} 时长…`
  try {
    const saved = await storyApi.updateSegment(segment.id, { durationSeconds: duration })
    segment.duration_seconds = Number(saved.duration_seconds ?? duration)
    const settings = segmentSettings.value[segment.id]
    if (settings && supportedVideoDurations(modelForSegment(segment.id)).includes(duration)) {
      settings.durationSeconds = duration
    }
    notice.value = `分镜 ${wb.shotLabel(segment)} 已调整为 ${duration} 秒`
  } catch (requestError) {
    notice.value = ''
    error.value = requestError.message || '调整分镜时长失败'
  } finally {
    savingSegmentDurationId.value = ''
  }
}

function shotDurationOptions(segment) {
  return supportedVideoDurations(modelForSegment(segment.id)).map(value=>({value,label:`${value} 秒`}))
}

async function toggleShotFilmParticipation(segment) {
  if (savingFilmParticipation.value.has(segment.id)) return
  savingFilmParticipation.value.add(segment.id)
  const bypassed = segment.film_bypassed !== true
  const episodeId = episode.value.id
  error.value = ''
  try {
    const saved = await storyApi.updateSegment(segment.id, { filmBypassed: bypassed })
    if (episode.value?.id !== episodeId) return
    const current = segments.value.find(shot => shot.id === segment.id)
    if (!current) return
    current.film_bypassed = saved.film_bypassed === true
    if (!bypassed && wb.data.film?.clips && !wb.data.film.clips.some(clip => clip.segmentId === segment.id)) await wb.loadDocument()
  } catch (reason) {
    if (episode.value?.id === episodeId) error.value = reason.message || '剪辑设置保存失败，请重试'
  } finally {
    savingFilmParticipation.value.delete(segment.id)
  }
}

function canMergeSegment(segment, direction) {
  const index = segments.value.findIndex((item) => item.id === segment.id)
  return direction === 'PREVIOUS' ? index > 0 : index >= 0 && index < segments.value.length - 1
}

function openSegmentMerge(segment, direction) {
  if (jobRunning.value || !canMergeSegment(segment, direction)) return
  const sourceIndex = segments.value.findIndex((item) => item.id === segment.id)
  const target = segments.value[direction === 'PREVIOUS' ? sourceIndex - 1 : sourceIndex + 1]
  if (!target) return
  segmentMerge.value = { segment, direction, target, saving: false, error: '' }
}

async function confirmSegmentMerge() {
  if (!segmentMerge.value || segmentMerge.value.saving) return
  const merge = segmentMerge.value
  error.value = ''
  notice.value = ''
  merge.saving = true
  merge.error = ''
  try {
    await storyApi.mergeSegment(merge.segment.id, merge.direction)
    segmentMerge.value = null
    await load()
    activeStep.value = 'shots'
    notice.value = merge.direction === 'PREVIOUS'
      ? `分镜 ${wb.shotLabel(merge.segment)} 已合并到上一分镜`
      : `分镜 ${wb.shotLabel(merge.segment)} 已合并到下一分镜`
  } catch (requestError) {
    merge.saving = false
    merge.error = requestError.message || '合并失败，请稍后重试'
  }
}

function openSegmentRemoval(segment) {
  if (jobRunning.value || segments.value.length <= 1) return
  segmentRemoval.value = { segment, saving: false, error: '' }
}

async function confirmSegmentRemoval() {
  if (!segmentRemoval.value || segmentRemoval.value.saving) return
  const removal = segmentRemoval.value
  const segment = removal.segment
  error.value = ''
  notice.value = ''
  removal.saving = true
  removal.error = ''
  try {
    const removedIndex = segments.value.findIndex(item => item.id === segment.id)
    const targetAfterRemoval = removedIndex > 0 ? segments.value[removedIndex - 1] : segments.value[1]
    const payload = await storyApi.deleteSegment(segment.id)
    applyEpisodePayloadInPlace(payload)
    if (targetAfterRemoval && segments.value.some(item => item.id === targetAfterRemoval.id)) {
      selectedShotId.value = targetAfterRemoval.id
    } else if (segments.value.length) {
      selectedShotId.value = segments.value[0].id
    }
    for (const state of [segmentDrafts, frameSettings, segmentSettings, sceneSelections, promptOptimizationErrors]) {
      const next = { ...state.value }
      delete next[segment.id]
      state.value = next
    }
    recentlyAiWritten.value = recentlyAiWritten.value.filter((id) => id !== segment.id)
    segmentRemoval.value = null
    activeStep.value = 'shots'
    notice.value = `分镜 ${wb.shotLabel(segment)} 已移除，时间码已重排`
  } catch (requestError) {
    removal.saving = false
    removal.error = requestError.message || '移除失败，请稍后重试'
  }
}

const exportedMediaBaseName = computed(() => {
  const projectTitle = String(project.value?.title || '').trim()
  const episodeTitle = String(episode.value?.title || (episode.value?.episode_no ? `第${episode.value.episode_no}集` : '')).trim()
  const parts = []
  if (projectTitle) parts.push(projectTitle)
  if (episodeTitle && episodeTitle !== projectTitle) parts.push(episodeTitle)
  else if (episode.value?.episode_no) parts.push(`第${episode.value.episode_no}集`)
  const clean = parts.join('-').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120)
  return clean || '导出视频'
})

function exportedFilmDownloadUrl(output) {
  const url = output.output_url
  if (!url) return ''
  const separator = url.includes('?') ? '&' : '?'
  const suffix = output.burned_subtitle_url ? '-带字幕.mp4' : '.mp4'
  return `${url}${separator}filename=${encodeURIComponent(`${exportedMediaBaseName.value}${suffix}`)}`
}

function canExportFilmClips(clips = []) {
  const included = clips.filter(clip => isFilmClipIncluded(clip, bypassedFilmShots.value))
  if (clips.length && !included.length) {
    error.value = '没有参与剪辑的片段'
    return false
  }
  if (!wb.filmEditor && included.some(clip => clip.mediaId || clip.exportId) && (filmLibraryLoading.value || filmLibraryError.value)) {
    error.value = filmLibraryError.value || '正在读取片段素材'
    return false
  }
  const hasMissingSource = included.some(missingFilmSource)
  if (hasMissingSource) error.value = '请先清理缺失片段再导出。'
  return !hasMissingSource
}

function openExportConfirmation(output = null) {
  if (output) return showExportPreview(null, output)
  if (!canExportFilmClips(wb.data.film?.clips)) return
  showExportPreview(quickFilmDraft())
}

async function showExportPreview(film, output = null) {
  if (exportConfirmation.value || quickFilmSaving.value || filmTrim.value) return
  filmPlayer.value?.pause()
  const position = filmPlayheadOffset.value
  exportConfirmation.value = { episodeId: episode.value.id, film, output, position, busy: false, error: '' }
  if (!film) return
  await nextTick()
  await seekFilmPreview(0)
}

async function closeExportPreview() {
  const state = exportConfirmation.value
  if (!state || state.busy) return
  filmPlayer.value?.pause()
  exportConfirmation.value = null
  if (state.film) {
    await nextTick()
    if (episode.value?.id === state.episodeId) await seekFilmPreview(state.position)
  }
}

function formatExportTimecode(value) {
  const seconds = Math.max(0, Math.round(Number(value) || 0))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

async function copyEpisodeStoryboard() {
  const shots = segments.value
  if (!shots.length) return
  const text = formatStoryboardTable(shots.map(segment => ({
    number:wb.shotLabel(segment), duration:formatVideoEditSecond(segmentTimeline.value[segment.id].durationSeconds),
    prompt:storyboardPromptText(segment), framing:segment.framing, dialogue:segment.dialogue,
  })))
  error.value = ''
  notice.value = ''
  try {
    await copyPlainText(text)
    notice.value = `已复制 ${shots.length} 个镜头`
  } catch {
    error.value = '无法复制到剪贴板，请重试'
  }
}

function exportStoryboardText() {
  if (!exportableStoryboardText.value) {
    error.value = '当前没有可导出的分镜文本'
    return
  }
  const safeProjectTitle = String(project.value.title || '短剧项目')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
    .slice(0, 80) || '短剧项目'
  const blob = new Blob([`\ufeff${exportableStoryboardText.value}`], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeProjectTitle}-分镜文本.txt`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
  notice.value = `已导出 ${storyboardTextItems.value.length} 段分镜文本`
}

async function pollExportJob(job, { autoDownload = false } = {}) {
  if (!job?.id || pollingExportJobId.value === job.id) return
  const episodeId = job.episode_id || episode.value?.id
  const burnJob = Boolean(job.payload_json?.subtitleSourceId)
  if (burnJob) subtitleBurning.value = true
  pollingExportJobId.value = job.id
  activeJob.value = job
  try {
    let current = job
    while (['PENDING', 'RUNNING'].includes(current.status)) {
      await new Promise((resolve) => window.setTimeout(resolve, 1500))
      if (String(route.params.episodeId) !== episodeId) return
      current = await storyApi.job(job.id)
      activeJob.value = current
    }
    if (String(route.params.episodeId) !== episodeId) return
    if (current.status === 'FAILED') {
      throw new Error(current.error_message || (burnJob ? '添加字幕失败' : '视频合并失败'))
    }
    if (!burnJob) notice.value = current.message || '视频合并完成'
    await load()
    activeStep.value = 'film'
    if (burnJob && !previewExport.value) productionPreview.value = { status: 'READY' }
    if (autoDownload && !burnJob && completedExport.value?.output_url) {
      window.open(exportedFilmDownloadUrl(completedExport.value), '_blank', 'noopener')
    }
  } catch (requestError) {
    if (String(route.params.episodeId) === episodeId) {
      if (burnJob) subtitleBurnError.value = requestError.message
      else error.value = requestError.message
    }
  } finally {
    if (pollingExportJobId.value === job.id) pollingExportJobId.value = ''
    if (burnJob) subtitleBurning.value = false
  }
}

async function confirmVideoExport() {
  const state = exportConfirmation.value
  if (!state || state.busy || state.episodeId !== episode.value?.id) return
  if (state.output) {
    window.open(exportedFilmDownloadUrl(state.output), '_blank', 'noopener')
    return closeExportPreview()
  }
  state.busy = true
  state.error = ''
  filmPlayer.value?.pause()
  try {
    if (wb.data.film?.revision !== state.film.revision || !state.film.revision) {
      const saved = await saveQuickFilm(draft => Object.assign(draft, state.film))
      if (!saved) throw new Error(quickFilmError.value || '剪辑未保存')
    }
    if (exportConfirmation.value !== state) return
    const job = await storyApi.createVideoExport(state.episodeId, state.film)
    if (exportConfirmation.value !== state) return
    exportConfirmation.value = null
    wb.filmEditor = false
    await pollExportJob(job, { autoDownload: true })
  } catch (requestError) {
    state.error = requestError.message
    state.busy = false
  }
}

async function saveSegment(segment) {
  error.value = ''
  savingSegmentId.value = segment.id
  try {
    const draft = segmentDrafts.value[segment.id]
    const submittedPrompt = draft.videoPrompt
    const promptChanged = String(submittedPrompt || '').trim() !== String(segment.video_prompt || '').trim()
    const updatedSegment = await storyApi.updateSegment(segment.id, draft)
    if (draft.videoPrompt === submittedPrompt) draft.videoPrompt = updatedSegment.video_prompt
    for (const key of [
      'framing', 'camera_angle', 'movement', 'video_prompt', 'script_text', 'dialogue', 'action_text',
      'first_frame_description', 'image_prompt', 'negative_prompt', 'continuity_note', 'status',
      'frame_review_status', 'updated_at', 'characters',
    ]) {
      if (key in updatedSegment) segment[key] = updatedSegment[key]
    }
    if (segment.video) {
      if (promptChanged) {
        segment.video_outdated = true
        segment.video = { ...segment.video, prompt_outdated: true }
      }
      if (['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(segment.video.status)) {
        segment.video = {
          ...segment.video,
          status: 'STALE',
          error_message: '分镜文案或提示词已修改',
        }
      }
    }
    for (const downstream of segments.value) {
      if (downstream.scene_order !== segment.scene_order || downstream.segment_index <= segment.segment_index || !downstream.frame_url) continue
      downstream.status = 'STALE'
      downstream.frame_review_status = 'PENDING'
    }
    notice.value = `分镜 ${wb.shotLabel(segment)} 已保存`
    return true
  } catch (requestError) {
    error.value = requestError.message
    return false
  } finally {
    savingSegmentId.value = ''
  }
}

function aiWriterSegmentContext(segment) {
  const settings = segmentSettings.value[segment.id] || {}
  return {
    segmentId: segment.id,
    targetModel: settings.modelName || '',
    durationSeconds:settings.durationSeconds, resolution:settings.resolution,
    previousFrameAssetIds: (settings.previousFrames || [])
      .map((frame) => frame?.id)
      .filter(Boolean),
    usePreviousTail: Boolean(settings.usePreviousTail),
    continuityMode: settings.continuityMode || 'REFERENCE',
    useCurrentFrame: Boolean(settings.useCurrentFrame),
    shotImageReferenceIds: extraShotImageReferences(segment, settings).map(image => image.media_id),
    useSceneReference: Boolean(settings.useSceneReference),
    useCharacterReferences: Boolean(settings.useCharacterReferences),
    customReferenceAssetId: settings.useCustomReference ? (settings.customReferenceAssetId || null) : null,
    videoReferenceAssetId: settings.useVideoReference ? (settings.videoReferenceAssetId || null) : null,
    firstFrameKey: settings.firstFrameKey || '',
    lastFrameKey: settings.lastFrameKey || '',
    firstFrameUrl: settings.firstFrameUrl || '', lastFrameUrl: settings.lastFrameUrl || '',
    generateAudio:settings.generateAudio, referenceAudioUrls:settings.referenceAudioUrls, seed:settings.seed,
  }
}

async function aiWriteSegments(segment = null) {
  if (jobRunning.value || aiWritingScope.value) return
  const episodeId = episode.value.id
  const settings = segment && segmentSettings.value[segment.id]
  const h3Prompt = settings && (modelForSegment(segment.id)?.provider_key === 'local-h3'
    || (usesCloudVideo(settings) && !usesCompshareH3Direct(settings)))
  aiWritingScope.value = segment?.id || 'ALL'
  const targets = segment ? [segment] : segments.value
  try {
    if (h3Prompt) {
      error.value = ''
      notice.value = ''
      delete promptOptimizationErrors.value[segment.id]
      const result = await storyApi.optimizeVideoPrompt(segment.id, {
        ...shotVideoPromptRequest(segment, settings),
        persistDraft: true,
      })
      if (episode.value?.id === episodeId) {
        const current = segments.value.find(item => item.id === segment.id)
        if (current && result.segment) Object.assign(current, result.segment)
        notice.value = '提示词已优化并保存'
      }
      return
    }
    await run(() => storyApi.aiWriteSegments(episodeId, {
      segmentIds: segment ? [segment.id] : [],
      instruction: aiInstruction.value.trim(),
      previewOnly: true,
      segmentContexts: targets.map(aiWriterSegmentContext),
    }))
  } catch (requestError) {
    if (episode.value?.id === episodeId) {
      const message = requestError.message || '提示词优化失败'
      if (h3Prompt) promptOptimizationErrors.value[segment.id] = message
      else error.value = message
    }
  } finally {
    aiWritingScope.value = ''
  }
}

async function addFilmSubtitles() {
  if (!canAddFilmSubtitles.value || subtitleBurning.value || exportRunning.value || jobRunning.value) return
  const episodeId = episode.value.id
  subtitleBurnError.value = ''
  subtitleBurning.value = true
  try {
    const job = await storyApi.addFilmSubtitles(episodeId, savedExport.value.id)
    if (String(route.params.episodeId) === episodeId) await pollExportJob(job)
  } catch (requestError) {
    if (String(route.params.episodeId) === episodeId) subtitleBurnError.value = requestError.message || '添加字幕失败'
  } finally {
    subtitleBurning.value = false
  }
}

async function updateProjectAspectRatio(aspectRatio) {
  const id = project.value.id
  if (!id || !aspectRatio || aspectRatio === project.value.aspect_ratio || savingProjectAspect.value) return
  savingProjectAspect.value = true
  try {
    const updated = await storyApi.updateProject(id, { aspectRatio })
    if (project.value.id === id) project.value.aspect_ratio = updated?.aspect_ratio || aspectRatio
  } catch (requestError) {
    if (project.value.id === id) error.value = requestError.message || '更新画幅失败'
  } finally {
    savingProjectAspect.value = false
  }
}

function openCoverDesigner() {
  if (!completedExport.value?.output_url) {
    error.value = '请先合并生成成片'
    return
  }
  const duration = Number(completedExport.value.duration_seconds || 0)
  const latestTime = Number(latestCoverPoster.value?.frame_time_seconds ?? NaN)
  const defaultTime = Number.isFinite(latestTime)
    ? latestTime
    : Math.min(Math.max(duration * 0.32, 0), Math.max(0, duration - 0.05))
  coverDesigner.value = {
    title: latestCoverPoster.value?.title || project.value.title || episode.value?.title || '短剧封面',
    timeSeconds: defaultTime,
    durationSeconds: duration,
    generating: false,
    message: '',
    error: '',
    result: latestCoverPoster.value,
  }
  productionPreview.value = null
  nextTick(() => {
    if (!coverDesignerVideo.value) return
    coverDesignerVideo.value.currentTime = defaultTime
    coverDesignerVideo.value.pause()
  })
}

function closeCoverDesigner() {
  if (coverDesigner.value?.generating) return
  coverDesigner.value = null
}

function onCoverVideoLoaded(event) {
  if (!coverDesigner.value) return
  const duration = Number(event.currentTarget.duration || coverDesigner.value.durationSeconds || 0)
  coverDesigner.value.durationSeconds = duration
  coverDesigner.value.timeSeconds = Math.min(
    Math.max(0, Number(coverDesigner.value.timeSeconds || 0)),
    Math.max(0, duration - 0.05),
  )
  event.currentTarget.currentTime = coverDesigner.value.timeSeconds
  event.currentTarget.pause()
}

function updateCoverFrame(event) {
  if (!coverDesigner.value) return
  const nextTime = Number(event.target.value || 0)
  coverDesigner.value.timeSeconds = nextTime
  if (coverDesignerVideo.value) {
    coverDesignerVideo.value.pause()
    coverDesignerVideo.value.currentTime = nextTime
  }
}

function useCurrentCoverFrame() {
  if (!coverDesigner.value || !coverDesignerVideo.value) return
  coverDesignerVideo.value.pause()
  coverDesigner.value.timeSeconds = Number(coverDesignerVideo.value.currentTime || 0)
  notice.value = `已选择 ${coverDesigner.value.timeSeconds.toFixed(2)} 秒画面`
}

function onCoverVideoTimeUpdate(event) {
  if (!coverDesigner.value || coverDesigner.value.generating) return
  coverDesigner.value.timeSeconds = Number(event.currentTarget.currentTime || 0)
}

async function pollCoverJob(job) {
  if (!job?.id || pollingCoverJobId.value === job.id) return
  pollingCoverJobId.value = job.id
  let currentJob = job
  if (coverDesigner.value) coverDesigner.value.generating = true
  try {
    while (['PENDING', 'RUNNING'].includes(currentJob.status)) {
      if (coverDesigner.value) coverDesigner.value.message = currentJob.message || '正在生成封面'
      await new Promise((resolve) => window.setTimeout(resolve, 1500))
      currentJob = await storyApi.job(job.id)
    }
    if (currentJob.status === 'FAILED') {
      throw new Error(currentJob.error_message || '封面生成失败')
    }
    const result = currentJob.result_json || null
    await refreshEpisodeInPlace()
    if (coverDesigner.value) {
      coverDesigner.value.result = result || latestCoverPoster.value
      coverDesigner.value.message = ''
      coverDesigner.value.error = ''
    }
    notice.value = currentJob.message || '封面已生成'
  } catch (requestError) {
    if (coverDesigner.value) coverDesigner.value.error = requestError.message || '封面生成失败'
    else error.value = requestError.message || '封面生成失败'
  } finally {
    if (coverDesigner.value) coverDesigner.value.generating = false
    pollingCoverJobId.value = ''
  }
}

async function generateEpisodeCover() {
  if (!coverDesigner.value || coverDesigner.value.generating) return
  const title = coverDesigner.value.title.trim()
  if (!title) {
    coverDesigner.value.error = '请填写封面标题'
    return
  }
  coverDesigner.value.error = ''
  coverDesigner.value.generating = true
  try {
    const video=coverDesignerVideo.value
    if(!video?.videoWidth)throw new Error('请等待封面画面加载')
    const canvas=document.createElement('canvas');canvas.width=Math.min(1280,video.videoWidth);canvas.height=Math.round(canvas.width*video.videoHeight/video.videoWidth)
    const context=canvas.getContext('2d');context.drawImage(video,0,0,canvas.width,canvas.height)
    const fontSize=Math.round(canvas.width*.055);context.font=`700 ${fontSize}px system-ui`;context.textAlign='center';context.textBaseline='middle';context.fillStyle='rgba(0,0,0,.6)';context.fillRect(0,canvas.height-fontSize*2,canvas.width,fontSize*2);context.fillStyle='white';context.fillText(title,canvas.width/2,canvas.height-fontSize,canvas.width*.9)
    const job = await storyApi.generateEpisodeCover(episode.value.id, {
      imageData:canvas.toDataURL('image/png'),
      title,
      frameTimeSeconds: Number(coverDesigner.value.timeSeconds || 0),
    })
    await pollCoverJob(job)
  } catch (requestError) {
    coverDesigner.value.error = requestError.message || '封面生成失败'
    coverDesigner.value.generating = false
  }
}

async function refreshProjectVideoStats() {
  const id = project.value?.id
  if (!id) return
  try {
    const detail = await storyApi.project(id)
    if (project.value?.id === id && detail?.video_generation_stats) {
      project.value.video_generation_stats = detail.video_generation_stats
    }
  } catch {
  }
}

async function openProductionPreview() {
  const requestId = productionPreviewRequestId.value + 1
  productionPreviewRequestId.value = requestId
  if (!completedVideoSegments.value.length) {
    productionPreview.value = { status: 'EMPTY' }
    return
  }

  productionPreview.value = { status: 'PREPARING' }
  try {
    if (!completedExportMatchesCurrentVideos.value) {
      const job = exportRunning.value && latestExport.value?.id
        ? latestExport.value
        : await storyApi.createVideoExport(episode.value.id)
      let exportJob = job
      while (['PENDING', 'RUNNING'].includes(exportJob?.status)) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500))
        exportJob = await storyApi.job(job.id)
      }
      if (exportJob?.status === 'FAILED') throw new Error(exportJob.error_message || '自动合成预览失败')
      await load()
    }
    if (productionPreviewRequestId.value !== requestId) return
    if (!completedExport.value) throw new Error('合成完成后未获取到成片')
    productionPreview.value = { status: 'READY' }
  } catch (requestError) {
    if (productionPreviewRequestId.value !== requestId) return
    productionPreview.value = { status: 'FAILED', error: requestError.message || '自动合成预览失败' }
  }
}

function closeProductionPreview() {
  productionPreviewRequestId.value += 1
  productionPreview.value = null
}

function openAiPromptProposal(segment, proposal = aiPromptHistory.value[segment.id]) {
  if (!proposal?.video_prompt) return
  aiPromptProposalDialog.value = { segment, prompt: proposal.video_prompt, framing:proposal.framing }
}

async function acceptAiPromptProposal() {
  const { segment, prompt, framing } = aiPromptProposalDialog.value
  const draft = segmentDrafts.value[segment.id]
  if (!draft || savingSegmentId.value) return
  draft.videoPrompt = prompt
  if (framing && draft.framing === segment.framing) {
    if (draft.cameraAngle === segment.camera_angle && (!segment.camera_angle || segment.camera_angle === segment.framing)) draft.cameraAngle = framing
    draft.framing = framing
  }
  const saved = await saveSegment(segment)
  if (saved) aiPromptProposalDialog.value = null
}

async function generateStoryboards() {
  await run(() => storyApi.generateStoryboards(episode.value.id))
}

function openFrameConfirmation(segment, chain = false) {
  if (shotImageBusy.value) return
  const settings = frameSettings.value[segment.id]
  if (!settings?.modelName) {
    error.value = '请先在「AI 接口」配置图像模型'
    return
  }
  error.value = ''
  frameConfirmation.value = { segment, chain }
}

async function confirmFrameGeneration() {
  if (!frameConfirmation.value || jobRunning.value || shotImageTask.value) return
  const { segment, chain } = frameConfirmation.value
  const before = new Set(shotImages(segment).map(image => image.url))
  frameConfirmation.value = null
  shotImageTask.value = { segmentId: segment.id, number: nextShotImageNumber(segment), operation: 'generate' }
  try {
    const success = await run(() => storyApi.regenerateSegment(segment.id, chain, {
      ...frameSettings.value[segment.id],
      append: true,
      sourcePrompt: storyboardPromptText(segment),
    }))
    if (!success) return
    const refreshedSegment = segments.value.find((item) => item.id === segment.id)
    const image = shotImages(refreshedSegment).findLast(item => !before.has(item.url))
    if (image && segmentSettings.value[segment.id]) {
      if (currentShot.value?.id === segment.id) {
        shotImageTab.value = 'frame'
        selectedShotImageNumber.value = image.number
      }
      if (!before.size && image.number === 1) {
        segmentSettings.value[segment.id].useCurrentFrame = true
        onCurrentFrameChange(segment.id)
        await persistPromptFrameRoles(refreshedSegment)
      }
      notice.value = `分镜 ${wb.shotLabel(segment)} 的分镜图已生成`
    }
  } catch (requestError) {
    error.value = requestError.message || '生成帧设置保存失败'
  } finally {
    shotImageTask.value = null
  }
}

const videoQuote = ref(null)
const videoQuoteLoading = ref(false)
let videoQuoteRequest = 0
watch(() => {
  const shot = currentShot.value
  const settings = shot && segmentSettings.value[shot.id]
  return activeStep.value === 'shots' && settings ? [settings.modelName, settings.resolution, Number(settings.durationSeconds), usesCompshareH3Direct(settings)] : null
}, async (selection) => {
  const request = ++videoQuoteRequest
  videoQuote.value = null
  videoQuoteLoading.value = Boolean(selection)
  if (!selection) return
  try {
    const [modelName, resolution, durationSeconds, direct] = selection
    const result = direct ? { billing_mode: 'LOCAL_COMPSHARE', sufficient: true } : await storyApi.videoCostEstimate({ modelName, resolution, durationSeconds })
    if (request === videoQuoteRequest) videoQuote.value = result
  } catch { /* Confirmation retries the estimate and exposes any billing error. */ }
  finally { if (request === videoQuoteRequest) videoQuoteLoading.value = false }
})
const videoQuoteLabel = computed(() => {
  const quote = videoQuote.value
  if (videoQuoteLoading.value) return '估算中'
  if (!quote) return '生成视频'
  if (['BYOK', 'LOCAL_COMPSHARE', 'LOCAL_H3'].includes(quote.billing_mode)) return '生成视频'
  if (quote.reserve_amount == null && quote.reserve_amount_credits == null) return '生成视频'
  return formatBillingAmount(quote, 'reserve_amount', 'reserve_amount_credits')
})

function videoRequestSettings(segment, settings) {
  const localH3 = modelForSegment(segment.id)?.provider_key === 'local-h3'
  return {
    modelName: settings.modelName,
    resolution: settings.resolution,
    durationSeconds: Number(settings.durationSeconds),
    generateAudio: settings.generateAudio,
    usePreviousTail: !localH3 && Boolean(settings.usePreviousTail || promptPreviousFrameReferences(segment).length),
    continuityMode: localH3 ? 'REFERENCE' : settings.continuityMode,
    previousFrameAssetIds: localH3 || usesCloudVideo(settings) ? (settings.previousFrames || []).filter(frame => frame.id && frame.url).map(frame => frame.id)
      : (hasSelectedPreviousFrame(segment) ? settings.previousFrames.map(frame => frame.id) : []),
    previousFrameAssetId: !localH3 && hasSelectedPreviousFrame(segment) ? settings.previousFrameAssetId : null,
    useCurrentFrame: settings.useCurrentFrame,
    shotImageReferenceIds: extraShotImageReferences(segment, settings).map(image => image.media_id),
    useCharacterReferences: settings.useCharacterReferences,
    useSceneReference: settings.useSceneReference,
    customReferenceAssetId: settings.useCustomReference ? settings.customReferenceAssetId : null,
    videoReferenceAssetId: settings.continuityMode !== 'STRICT_FIRST_FRAME' && settings.useVideoReference ? settings.videoReferenceAssetId : null,
  }
}

function shotVideoPromptRequest(segment, settings) {
  const request = {
    ...videoRequestSettings(segment, settings),
    prompt: segmentDrafts.value[segment.id]?.videoPrompt ?? segment.video_prompt,
    instruction: aiInstruction.value.trim(),
  }
  if (usesCloudVideo(settings)) {
    const first = supportsFrameInputs(settings) && settings.continuityMode === 'STRICT_FIRST_FRAME' ? settings.firstFrameUrl : ''
    const last = first ? settings.lastFrameUrl : ''
    Object.assign(request, {
      firstFrameUrl: first || '', lastFrameUrl: last || '',
      firstFrameInput: first ? promptFrameInput(segment, settings.firstFrameKey, first, 'first_frame') : null,
      lastFrameInput: last ? promptFrameInput(segment, settings.lastFrameKey, last, 'last_frame') : null,
    })
    if (settings.modelName === 'AutoDL-MiniMax-H3') {
      const voices = (wb.data.shotAssets?.[segment.id]?.voiceIds || []).map(id => wb.data.voices?.[id]?.url).filter(Boolean)
      request.referenceAudioUrls = first ? [] : [...new Set([...(settings.referenceAudioUrls || []), ...voices])].slice(0,3)
      request.seed = first ? null : (settings.seed ?? null)
    }
  }
  return request
}

function needsVideoPromptSave(targets, resume) {
  const changed = targets.filter(segmentDraftChanged)
  const empty = targets.find(item => !storyboardPromptText(item))
  if (!empty && !changed.length) return false
  wb.error = ''
  if (empty) {
    wb.ask('提示词为空', `请先填写分镜 ${wb.shotLabel(empty)} 的提示词。`, () => {
      wb.modal = ''
      selectWorkbenchShot(empty)
    })
    wb.confirm.confirmLabel = '返回编辑'
    return true
  }
  const label = changed.length === 1 ? `分镜 ${wb.shotLabel(changed[0])} 的提示词` : `${changed.length} 个分镜的提示词`
  wb.ask('提示词未保存', `${label}有修改，请先保存再生成视频。`, async () => {
    for (const item of changed) {
      if (!segments.value.includes(item)) throw new Error('分镜已更新，请重新选择')
      if (!segmentDraftChanged(item)) continue
      if (!await saveSegment(item)) throw new Error(error.value || '提示词保存失败')
      if (segmentDraftChanged(item)) throw new Error('提示词已变更，请重新保存')
    }
    await resume()
  })
  wb.confirm.confirmLabel = '保存并继续'
  return true
}

async function openVideoConfirmation(segment, remaining = []) {
  if (savingSegmentDurationId.value === segment.id || savingSegmentId.value === segment.id) return
  if (needsVideoPromptSave([segment], () => openVideoConfirmation(segment, remaining))) return
  const blockReason = videoGenerationBlockReason(segment)
  if (blockReason) {
    error.value = blockReason
    return
  }
  const savedPrompt = segment.video_prompt
  const settings = segmentSettings.value[segment.id]
  if (!settings?.modelName) {
    error.value = '当前没有可用的视频模型'
    return
  }
  const model = modelForSegment(segment.id)
  if (!supportedVideoDurations(model).includes(Number(settings.durationSeconds))) {
    error.value = `当前模型不支持 ${settings.durationSeconds} 秒视频，请更换模型或时长`
    return
  }
  const localH3 = model.provider_key === 'local-h3'
  if (aiWritingScope.value === segment.id) return
  const previous = previousSegment(segment)
  const explicitFirstFrame = Boolean(supportsFrameInputs(settings) && settings.firstFrameUrl)
  const selectedVideoFrames = promptPreviousFrameReferences(segment)
  const usesPreviousTail = !localH3 && (explicitFirstFrame
    ? Boolean(settings.firstFrameKey.startsWith('previous:'))
    : Boolean(selectedVideoFrames.length || (settings.usePreviousTail && previous)))
  const strictFirstFrame = Boolean(explicitFirstFrame || (usesPreviousTail && settings.continuityMode === 'STRICT_FIRST_FRAME'))
  const selectedPreviousFrame = hasSelectedPreviousFrame(segment)
  if (usesPreviousTail && !explicitFirstFrame && !selectedPreviousFrame && previous && !previousTailReady(previous.video)) {
    error.value = h3ProviderSucceeded(previous.video)
      ? '上一分镜尾帧正在提取，请稍候'
      : ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(previous.video?.status)
        ? '上一分镜视频正在生成，请等待完成'
        : '请先成功生成上一分镜视频'
    return
  }
  const namedCharacters = (segment.characters || []).filter((item) => item.role_type !== 'EXTRA')
  const wantsCharacterReferences = Boolean(!strictFirstFrame && settings.useCharacterReferences && namedCharacters.length)
  const directCompshare = usesCompshareH3Direct(settings)
  const cloud = usesCloudVideo(settings)
  const availableCharacters = wantsCharacterReferences
    ? (cloud ? promptReferenceCharacters(segment) : directCompshare ? directReferenceCharacters(segment) : segmentReferenceCharacters(segment))
    : []
  const missingAssets = wantsCharacterReferences
    ? (cloud ? namedCharacters.filter(item=>!characterReferenceUrl(item)) : directCompshare ? directMissingReferenceCharacters(segment) : segmentMissingReferenceCharacters(segment))
    : []
  const trustedFrame = trustedFrameReady(segment)
  const usesSceneReference = !strictFirstFrame && usesSceneImage(segment, settings)
  const customReference = !strictFirstFrame && settings.useCustomReference && settings.customReferenceAssetId && settings.customReferenceUrl
    ? { id: settings.customReferenceAssetId, url: settings.customReferenceUrl }
    : null
  const videoReference = !strictFirstFrame && settings.useVideoReference
    && settings.videoReferenceAssetId && settings.videoReferenceUrl
    ? {
        id: settings.videoReferenceAssetId,
        url: settings.videoReferenceUrl,
        durationSeconds: Number(settings.videoReferenceDuration || 0),
        label: settings.videoReferenceLabel || '视频参考',
      }
    : null
  if (!strictFirstFrame && settings.useVideoReference && !supportsVideoReference(settings)) {
    error.value = '视频参考当前仅支持 MiniMax H3'
    return
  }
  if (!strictFirstFrame && settings.useVideoReference && !videoReference) {
    error.value = '请先选择视频参考片段'
    return
  }
  if (!localH3 && wantsCharacterReferences && !availableCharacters.length) {
    error.value = usesArkCharacterAssets(settings.modelName) ? '当前分镜没有可用的角色参考素材，请先完成至少一个角色入库或取消采用角色参考' : '当前分镜缺少角色参考图，请先添加角色图片或取消采用角色素材'
    return
  }
  if (!localH3 && wantsCharacterReferences && missingAssets.length) {
    error.value = `${usesArkCharacterAssets(settings.modelName) ? '当前方舟账号未入库' : '缺少角色图'}：${missingAssets.map((item) => item.extracted_name).join('、')}`
    return
  }
  const usesShotImage = Boolean(segment.frame_url && (strictFirstFrame
    ? [settings.firstFrameKey,settings.lastFrameKey].includes('current') : settings.useCurrentFrame))
  const hasReferenceAssets = wantsCharacterReferences || usesSceneReference || Boolean(customReference) || Boolean(videoReference)
    || ((cloud || directCompshare) && usesShotImage)
    || extraShotImageReferences(segment, settings).length > 0
    || (localH3 && selectedVideoFrames.length > 0)
  const usesTrustedFrame = !usesPreviousTail && !hasReferenceAssets && settings.useCurrentFrame
    && (localH3 ? Boolean(segment.frame_url) : trustedFrame)
  const textOnly = !strictFirstFrame && !usesPreviousTail && !hasReferenceAssets && !usesTrustedFrame
  error.value = ''
  const requestSettings = { ...settings, generateAudio: Boolean(model.supports_audio && settings.generateAudio !== false) }
  const promptRequest = localH3 || (cloud && !directCompshare) ? shotVideoPromptRequest(segment, requestSettings) : null
  try {
    const [estimate, finalPrompt] = await Promise.all([
      directCompshare
      ? { billing_mode: 'LOCAL_COMPSHARE', sufficient: true }
      : storyApi.videoCostEstimate({
        modelName: settings.modelName,
        resolution: settings.resolution,
        durationSeconds: Number(settings.durationSeconds),
      }),
      promptRequest ? storyApi.previewVideoPrompt(segment.id, promptRequest) : null,
    ])
    if (!segments.value.includes(segment) || segmentDraftChanged(segment) || segment.video_prompt !== savedPrompt) return
    videoConfirmation.value = {
      segment,
      remaining,
      savedPrompt,
      settings: requestSettings,
      model,
      styleVersionId: '',
      refreshingStyle: false,
      assetCount: finalPrompt
        ? finalPrompt.references.filter(item=>item.role==='identity').length
        : directCompshare || cloud
        ? availableCharacters.length
        : availableCharacters.reduce((sum, item) => sum + characterReferenceCount(item, settings.modelName), 0),
      skippedCharacterNames: finalPrompt ? [] : missingAssets.map((item) => item.extracted_name),
      sceneReference: usesSceneReference ? segment.scene : null,
      usesShotImage,
      customReference,
      videoReference,
      trustedFrame,
      usesPreviousTail,
      strictFirstFrame,
      textOnly: finalPrompt ? finalPrompt.references.length === 0 : textOnly,
      estimate,
      vgenvTier: estimate?.model_tier || '',
      directCompshare,
      finalPrompt,
      promptRequest,
    }
  } catch (requestError) {
    error.value = requestError.message
  }
}

const optimizingConfirmationPrompt = ref(false)
const optimizeBeforeGeneratePrompt = ref(false)
const copiedConfirmationPrompt = ref(false)
let copiedConfirmationPromptTimer = 0

async function selectVideoConfirmationStyle(styleVersionId) {
  const confirmation = videoConfirmation.value
  if (!confirmation || confirmation.styleVersionId === styleVersionId || confirmation.refreshingStyle || optimizingConfirmationPrompt.value) return
  if (!confirmation.promptRequest) {
    confirmation.styleVersionId = styleVersionId
    return
  }
  confirmation.refreshingStyle = true
  confirmation.finalPrompt.error = ''
  const promptRequest = { ...confirmation.promptRequest, styleVersionId }
  try {
    const finalPrompt = await storyApi.previewVideoPrompt(confirmation.segment.id, promptRequest)
    if (videoConfirmation.value === confirmation) {
      Object.assign(confirmation, { styleVersionId, promptRequest, finalPrompt })
      copiedConfirmationPrompt.value = false
    }
  } catch (requestError) {
    if (videoConfirmation.value === confirmation) confirmation.finalPrompt.error = requestError.message || '风格预览更新失败'
  } finally {
    confirmation.refreshingStyle = false
  }
}

async function copyConfirmationPrompt() {
  const text = videoConfirmation.value?.finalPrompt?.prompt?.trim()
  if (!text) return
  try {
    await copyPlainText(text)
    copiedConfirmationPrompt.value = true
    clearTimeout(copiedConfirmationPromptTimer)
    copiedConfirmationPromptTimer = window.setTimeout(() => { copiedConfirmationPrompt.value = false }, 1800)
  } catch (copyError) {
    if (videoConfirmation.value?.finalPrompt) {
      videoConfirmation.value.finalPrompt.error = copyError.message || '复制失败'
    }
  }
}

async function optimizeConfirmationPrompt() {
  const confirmation = videoConfirmation.value
  if (!confirmation?.finalPrompt || !confirmation.promptRequest || confirmation.refreshingStyle || optimizingConfirmationPrompt.value) return false
  const episodeId = episode.value?.id
  optimizingConfirmationPrompt.value = true
  confirmation.finalPrompt.error = ''
  try {
    const result = await storyApi.optimizeVideoPrompt(confirmation.segment.id, {
      ...confirmation.promptRequest,
      persistDraft: !confirmation.styleVersionId,
    })
    if (episode.value?.id === episodeId && result.segment) {
      const current = segments.value.find(item => item.id === confirmation.segment.id)
      if (current) Object.assign(current, result.segment)
    }
    if (videoConfirmation.value === confirmation) {
      confirmation.finalPrompt = { ...confirmation.finalPrompt, ...result, error: '' }
      copiedConfirmationPrompt.value = false
    }
    notice.value = confirmation.styleVersionId ? '本次提示词已优化' : '提示词已优化并保存'
    return true
  } catch (requestError) {
    if (videoConfirmation.value === confirmation && confirmation.finalPrompt) {
      confirmation.finalPrompt.error = requestError.message || '提示词优化失败'
    }
    return false
  } finally {
    optimizingConfirmationPrompt.value = false
  }
}

function requestConfirmVideoGeneration() {
  const confirmation = videoConfirmation.value
  if (!confirmation || confirmation.refreshingStyle || optimizingConfirmationPrompt.value) return
  if (confirmation.model?.provider_key === 'local-h3' && confirmation.finalPrompt && !confirmation.finalPrompt.optimized) {
    optimizeBeforeGeneratePrompt.value = true
    return
  }
  void confirmVideoGeneration()
}

async function optimizeAndConfirmVideoGeneration() {
  const confirmation = videoConfirmation.value
  optimizeBeforeGeneratePrompt.value = false
  if (!confirmation?.finalPrompt || !confirmation.promptRequest) return
  const episodeId = episode.value?.id
  const segment = confirmation.segment
  videoConfirmation.value = null
  copiedConfirmationPrompt.value = false
  error.value = ''
  delete promptOptimizationErrors.value[segment.id]
  notice.value = `分镜 ${wb.shotLabel(segment)} 正在后台优化提示词并提交视频生成…`
  try {
    const result = await storyApi.optimizeVideoPrompt(segment.id, {
      ...confirmation.promptRequest,
      persistDraft: !confirmation.styleVersionId,
    })
    if (episode.value?.id === episodeId && result.segment) {
      const current = segments.value.find(item => item.id === segment.id)
      if (current) Object.assign(current, result.segment)
    }
    const nextConfirmation = {
      ...confirmation,
      finalPrompt: { ...confirmation.finalPrompt, ...result, error: '' },
    }
    await confirmVideoGeneration(nextConfirmation)
  } catch (requestError) {
    const message = requestError.message || '提示词优化失败'
    promptOptimizationErrors.value[segment.id] = message
    error.value = `分镜 ${wb.shotLabel(segment)} 优化失败：${message}`
  }
}

function skipOptimizeAndConfirmVideoGeneration() {
  optimizeBeforeGeneratePrompt.value = false
  void confirmVideoGeneration()
}

function previousSegment(segment) {
  const index = segments.value.findIndex((item) => item.id === segment.id)
  return index > 0 ? segments.value[index - 1] : null
}

function videoUsesPreviousTail(video) {
  return (video?.reference_assets_json || []).some((item) => item?.purpose === 'continuity_frame')
}

function videoContinuityMode(video) {
  const strict = (video?.reference_assets_json || []).some((item) => (
    ['continuity_frame', 'frame_input'].includes(item?.purpose) && item?.mode === 'STRICT_FIRST_FRAME'
  )) || video?.usage_json?.continuity_mode === 'STRICT_FIRST_FRAME'
  return strict ? 'STRICT_FIRST_FRAME' : 'REFERENCE'
}

function videoContinuityReferences(video) {
  return (video?.reference_assets_json || []).filter((item) => item?.purpose === 'continuity_frame')
}

function videoFrameInputs(video) {
  const references = (video?.reference_assets_json || []).filter((item) => (
    ['first_frame', 'last_frame'].includes(item?.frame_role)
  ))
  if (references.length) return references
  const metadataInputs = video?.usage_json?.frame_inputs
  return Array.isArray(metadataInputs) ? metadataInputs : []
}

function videoCustomReference(video) {
  return (video?.reference_assets_json || []).find((item) => item?.purpose === 'custom_reference') || null
}

function videoUsesSceneReference(video) {
  return (video?.reference_assets_json || []).some((item) => item?.purpose === 'scene')
}

function videoUsesCurrentFrame(video) {
  if (video?.billing_mode === 'LOCAL_H3' && typeof video.request_json?.useCurrentFrame === 'boolean') {
    return video.request_json.useCurrentFrame
  }
  const firstFrame = videoFrameInputs(video).find((item) => item.frame_role === 'first_frame')
  if (firstFrame) return firstFrame.source_key === 'current'
  if (video?.cloud_h3_provider) return (video.reference_assets_json || []).some(item=>item.purpose==='current_frame')
  // MiniMax H3's first_frame_url is an extracted output preview after the task
  // completes, not a user-selected generation frame input.
  if (video?.credential_mode === 'LOCAL_COMPSHARE') return false
  return Boolean(video?.first_frame_url) && !videoUsesPreviousTail(video)
    && !(video?.reference_assets_json || []).length
}

function videoHasPlayableOutput(video) {
  const providerCompleted = h3ProviderSucceeded(video)
  return Boolean(video?.output_url && (['SUCCEEDED', 'STALE'].includes(video.status) || providerCompleted))
}

function shotVideoDownloadName(segment) {
  const version = segment.video.version_no ? `-第${segment.video.version_no}版` : ''
  const extension = /\.webm(?:[?#]|$)/i.test(segment.video.output_url) ? 'webm' : 'mp4'
  return `分镜-${wb.shotLabel(segment)}${version}.${extension}`
}

function shotVideoTask(segment) {
  return segment.pending_local_video || segment.video
}

function canCancelShotVideo(video) {
  return video?.cloud_h3_provider === 'vgenv' && video.status === 'QUEUED' && Boolean(video.provider_task_id)
}

function confirmCancelShotVideo(segment) {
  const task = shotVideoTask(segment)
  if (!canCancelShotVideo(task)) return
  wb.ask('取消生成', '确认取消当前视频生成？', () => wb.cancelVideo(segment.id, task.id))
}

function shotVideoProcessing(segment) {
  return ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(shotVideoTask(segment)?.status)
}

function videoMotionReference(video) {
  return (video?.reference_assets_json || []).find((item) => (
    item?.purpose === 'motion_reference' && item?.media_type === 'video'
  )) || null
}

function h3ProviderSucceeded(video) {
  return video?.credential_mode === 'LOCAL_COMPSHARE'
    && String(video?.usage_json?.provider_status || '').toLowerCase() === 'succeeded'
}

function previousTailReady(video) {
  return Boolean(video?.last_frame_url && (
    ['SUCCEEDED', 'STALE'].includes(video.status) || h3ProviderSucceeded(video)
  ))
}

function segmentVideoPoster(video, segment) {
  const urls = [
    videoHasPlayableOutput(video) && localVideoThumbnailUrl(video),
    video?.last_frame_url,
    video?.first_frame_url,
    segment?.frame_url,
  ]
  return urls.find(url => url && !failedShotPosters.value.has(url)) || ''
}

function timelinePreview(segment) {
  return segmentVideoPoster(segment.video, segment)
}

function onShotPosterError(event) {
  failedShotPosters.value.add(event.currentTarget.getAttribute('src'))
}

function setFilmstripCanvas(segmentId, canvas) {
  if (canvas) filmstripCanvases.set(segmentId, canvas)
  else filmstripCanvases.delete(segmentId)
}

function drawVideoFrame(canvas, media) {
  const scale = Math.min(1, 960 / Math.max(media.videoWidth, media.videoHeight))
  const width = Math.round(media.videoWidth * scale)
  const height = Math.round(media.videoHeight * scale)
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  canvas.getContext('2d').drawImage(media, 0, 0, width, height)
}

function drawFilmstripFrame(segment, media, time) {
  const canvas = filmstripCanvases.get(segment.id)
  if (!canvas || !media.videoWidth || !media.videoHeight) return
  drawVideoFrame(canvas, media)
  canvas.dataset.time = String(time)
  canvas.hidden = false
}

function filmstripImageUrl(segment) {
  if (shotVideoProcessing(segment)) return ''
  const url = timelinePreview(segment)
  return /^\/(media\/|api\/story\/videos\/)/.test(url) ? url : ''
}

function filmstripVideo(segment) {
  return !shotVideoProcessing(segment) && videoHasPlayableOutput(segment.video) ? segment.video : null
}

function startFilmstripDrag(segment, event) {
  const video = filmstripVideo(segment)
  const url = filmstripImageUrl(segment)
  const order = canSortFilmstrip.value ? segments.value.map(shot => shot.id) : null
  if (!event.dataTransfer || (!video && !url && !order)) {
    event.preventDefault()
    return
  }
  const canvas = filmstripCanvases.get(segment.id)
  const reference = video || url ? {
    video, url,
    sourceLabel: wb.shotLabel(segment),
    sourceSegmentId:segment.id,
    sourceSegmentIndex:segment.segment_index,
    sourceVideoId:segment.video?.id || '',
    timeSeconds:video ? Number(canvas?.dataset.time || 0) : null,
  } : null
  filmstripDrag.value = { id: segment.id, order, reference }
  draggedFilmstripPreview.value = reference ? {
    id: segment.id, url, label: `镜头 ${reference.sourceLabel}`,
    canvas: canvas && !canvas.hidden ? canvas : null,
  } : null
  if (order) event.dataTransfer.setData(filmstripShotMime, segment.id)
  if (reference) event.dataTransfer.setData(filmstripMime, segment.id)
  event.dataTransfer.effectAllowed = order && reference ? 'copyMove' : order ? 'move' : 'copy'
}

function finishFilmstripDrag() {
  filmstripDrag.value = null
  draggedFilmstripPreview.value = null
  clearFilmstripDrop()
}

function scrollFilmstrip(event) {
  const track = shotStrip.value
  if (!track || event.ctrlKey || event.metaKey || (event.deltaX && track.contains(event.target))) return
  const before = track.scrollLeft
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? track.clientWidth
    : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
  track.scrollLeft += (event.deltaX || event.deltaY) * unit
  if (track.scrollLeft !== before) event.preventDefault()
}

function filmstripInsertionIndex(track, x) {
  const cards = Array.from(track.querySelectorAll('.wb-filmstrip-card'))
  const firstAfter = cards.findIndex(card => {
    const rect = card.getBoundingClientRect()
    return x < rect.left + rect.width / 2
  })
  const index = firstAfter < 0 ? cards.length : firstAfter
  const source = segments.value.findIndex(shot => shot.id === filmstripDrag.value?.id)
  return source < 0 || index === source || index === source + 1 ? -1 : index
}

function scrollFilmstripDrag() {
  filmstripScrollFrame = 0
  const track = shotStrip.value
  if (!track || !filmstripDrag.value?.order) return
  const { left, right } = track.getBoundingClientRect()
  const edge = 32
  const step = Math.max(0, edge - (right - filmstripDragX)) - Math.max(0, edge - (filmstripDragX - left))
  const before = track.scrollLeft
  track.scrollLeft += step / 3
  if (track.scrollLeft === before) return
  filmstripDropIndex.value = filmstripInsertionIndex(track, filmstripDragX)
  filmstripScrollFrame = requestAnimationFrame(scrollFilmstripDrag)
}

function allowFilmstripDrop(event) {
  if (!filmstripDrag.value?.order || !event.dataTransfer?.types.includes(filmstripShotMime)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  filmstripDragX = event.clientX
  filmstripDropIndex.value = filmstripInsertionIndex(event.currentTarget, filmstripDragX)
  if (!filmstripScrollFrame) filmstripScrollFrame = requestAnimationFrame(scrollFilmstripDrag)
}

function clearFilmstripDrop() {
  filmstripDropIndex.value = -1
  cancelAnimationFrame(filmstripScrollFrame)
  filmstripScrollFrame = 0
}

function leaveFilmstrip(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) clearFilmstripDrop()
}

async function dropFilmstripShot(event) {
  const drag = filmstripDrag.value
  if (!drag?.order || !event.dataTransfer?.types.includes(filmstripShotMime)) return
  event.preventDefault()
  const index = filmstripInsertionIndex(event.currentTarget, event.clientX)
  finishFilmstripDrag()
  if (index < 0 || !canSortFilmstrip.value) return
  const before = segments.value[index]
  const anchorId = (before || segments.value.at(-1))?.id
  const reordered = drag.order.filter(id => id !== drag.id)
  const anchorIndex = reordered.indexOf(anchorId)
  if (anchorIndex < 0) return
  reordered.splice(before ? anchorIndex : anchorIndex + 1, 0, drag.id)
  const episodeId = episode.value.id
  const sameEpisode = () => route.params.episodeId === episodeId && episode.value?.id === episodeId
  savingFilmstripOrder.value = true
  error.value = ''
  notice.value = ''
  try {
    const payload = await storyApi.reorderSegments(episodeId, reordered, drag.order)
    if (!sameEpisode()) return
    selectedShotId.value = currentShot.value?.id || ''
    applyEpisodePayloadInPlace(payload)
    notice.value = '分镜顺序已保存'
  } catch (reason) {
    if (!sameEpisode()) return
    error.value = reason.message || '分镜顺序保存失败'
    if (reason.status === 409) {
      const latest = await storyApi.episode(episodeId).catch(() => null)
      if (sameEpisode()) applyEpisodePayloadInPlace(latest)
    }
  } finally {
    savingFilmstripOrder.value = false
  }
}

function startShotImageDrag(event) {
  if (shotImageTab.value !== 'frame' || !selectedShotImage.value?.url || shotImageBusy.value || !event.dataTransfer) {
    event.preventDefault()
    return
  }
  event.dataTransfer.setData(shotImageMime, `${currentShot.value.id}:${selectedShotImage.value.number}`)
  event.dataTransfer.effectAllowed = 'copy'
  draggingShotImage.value = true
}

function acceptsFilmstripReference(segment) {
  const reference = filmstripDrag.value?.reference
  if (!reference || !segmentSettings.value[segment.id]) return false
  return reference.video ? !shotImageBusy.value : modelForSegment(segment.id)?.provider_key === 'local-h3'
}

function allowPromptReferenceDrop(segment, event) {
  if (event.dataTransfer?.types.includes(filmstripMime)) {
    event.preventDefault()
    event.dataTransfer.dropEffect = acceptsFilmstripReference(segment) ? 'copy' : 'none'
    return
  }
  if (event.dataTransfer?.types.some(type => ['Files', shotImageMime, 'text/uri-list'].includes(type))) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    return
  }
}

async function dropPromptReference(segment, event) {
  if (event.dataTransfer?.types.includes(filmstripMime)) {
    event.preventDefault()
    const reference = acceptsFilmstripReference(segment) ? filmstripDrag.value.reference : null
    finishFilmstripDrag()
    if (!reference) return
    const { video, url, sourceLabel, ...source } = reference
    if (video) {
      await openVideoReferencePicker(segment, {
        source: { id: video.id, source_type: 'VIDEO', url: video.output_url, duration_seconds: video.duration_seconds,
          label: `镜头 ${sourceLabel}` },
        time: source.timeSeconds,
      })
    } else {
      await addFilmstripImageReference(segment, url, source)
    }
    return
  }
  if (event.dataTransfer?.types.includes(shotImageMime)) {
    event.preventDefault()
    draggingShotImage.value = false
    const [segmentId, number = '1'] = event.dataTransfer.getData(shotImageMime).split(':')
    if (segmentId === segment.id) await setShotImageReference(segment, true, Number(number))
    return
  }
  if (event.dataTransfer?.files.length) {
    event.preventDefault()
    dropCustomReferenceOnShot(segment, event)
    return
  }
  if (event.dataTransfer?.types.includes('text/uri-list')) {
    event.preventDefault()
    const address = event.dataTransfer.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#'))
    if (!address || !URL.canParse(address)) return
    const url = new URL(address)
    if (url.origin !== window.location.origin || !/^\/media\/[a-f0-9-]+\.(png|jpe?g|webp)$/i.test(url.pathname)) {
      error.value = '请拖入帧章里的分镜图或本地图片文件'
      return
    }
    const shotImage = shotImages(segment).find(image => image.url === url.pathname)
    if (shotImage) {
      await setShotImageReference(segment, true, shotImage.number)
      return
    }
    await addDroppedMediaShotImage(segment, url.pathname)
    return
  }
}

async function addDroppedMediaShotImage(segment, mediaUrl) {
  if (savingShotImageReference.value) return
  error.value = ''
  try {
    await saveWorkbenchShotFrame(shotImageTarget(segment, 'frame'), null, null, mediaUrl)
    const added = shotImages(segment).find(image => image.url === mediaUrl)
    if (!added || shotImageBusy.value) return
    const settings = segmentSettings.value[segment.id]
    const canReference = added.number === 1
      ? !(supportsFrameInputs(settings) && settings?.continuityMode === 'STRICT_FIRST_FRAME' && settings?.firstFrameUrl && settings.firstFrameKey !== 'current' && settings.lastFrameKey !== 'current')
      : (usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3')
        && settings?.continuityMode !== 'STRICT_FIRST_FRAME'
    if (canReference && videoReferenceCount(segment, settings) < 9) {
      await setShotImageReference(segment, true, added.number)
      notice.value = added.number === 1 ? '已添加并引用分镜图' : `已添加并引用分镜图 ${added.number}`
    }
  } catch (reason) {
    error.value = reason.message || '添加分镜图失败'
  }
}

async function addFilmstripImageReference(segment, url, source) {
  const settings = segmentSettings.value[segment.id]
  if (addingFilmstripFrame.value) return
  if (videoReferenceCount(segment) >= 9) {
    error.value = '参考图已满 9 张'
    return
  }
  const selected = settings.previousFrames || []
  if (selected.some(item => item.sourceSegmentId === source.sourceSegmentId && item.sourceVideoId === source.sourceVideoId
    && item.timeSeconds === source.timeSeconds)) {
    notice.value = '已添加这张画面'
    return
  }
  addingFilmstripFrame.value = segment.id
  error.value = ''
  try {
    const response = await fetch(url)
    if (!response.ok) throw new Error('无法读取分镜画面')
    const image = await response.blob()
    const extension = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[image.type]
    if (!extension) throw new Error('无法将此分镜画面用作参考图')
    const file = new File([image], `shot-${source.sourceSegmentIndex}.${extension}`, {type:image.type})
    const uploaded = await storyApi.uploadMedia(file, 'segment_custom_reference', segment.project_id)
    const previousFrames = [...(settings.previousFrames || []), {...source,id:uploaded.id,url:uploaded.url}]
    await storyApi.updateSegmentVideoSettings(segment.id, {
      previousFrames, previousFrameAssetIds:previousFrames.map(item => item.id),
      usePreviousTail:false, continuityMode:'REFERENCE',
    })
    settings.previousFrames = previousFrames
    settings.usePreviousTail = false
    settings.continuityMode = 'REFERENCE'
    syncLegacyPreviousFrameFields(settings)
    notice.value = `已添加分镜 ${source.sourceSegmentIndex} 的参考画面`
  } catch (requestError) {
    error.value = requestError.message || '添加分镜参考图失败'
  } finally {
    addingFilmstripFrame.value = ''
  }
}

function formatVideoTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

async function openVideoHistory(segment, mode = 'edit') {
  videoHistory.value = { segment, mode, items: [], preview: null }
  videoEdit.value = null
  videoHistoryLoading.value = true
  error.value = ''
  try {
    const items = await storyApi.segmentVideoHistory(segment.id)
    const preview = items.find((item) => item.is_current && videoHasPlayableOutput(item))
      || items.find(videoHasPlayableOutput)
      || items[0]
      || null
    videoHistory.value = { segment, mode, items, preview }
    initializeVideoEdit(preview)
  } catch (requestError) {
    closeVideoHistory()
    error.value = requestError.message
  } finally {
    videoHistoryLoading.value = false
  }
}

function closeVideoHistory() {
  stopVideoEditDrag()
  videoHistory.value = null
  videoEdit.value = null
}

function initializeVideoEdit(video) {
  if (!videoHasPlayableOutput(video)) {
    videoEdit.value = null
    return
  }
  const duration = Math.max(1, roundVideoEditSecond(Number(video.duration_seconds || 1)))
  videoEdit.value = {
    videoId: video.id,
    duration,
    playhead: 0,
    startSeconds: 0,
    endSeconds: Math.min(duration, 1),
    mode: 'KEEP_RANGE',
    previewing: false,
    saving: false,
    progress: 0,
    message: '',
    error: '',
  }
}

function previewVideoVersion(video) {
  if (!videoHistory.value) return
  videoHistory.value.preview = video
  initializeVideoEdit(video)
}

function interpolateHistoryVideo(fps) {
  const history = videoHistory.value
  if (!history?.preview || rifeBusy.value) return
  history.upscaleStatus = null
  void startRife([{ segmentId: history.segment.id, videoId: history.preview.id, historyOnly: !history.preview.is_current }],fps)
}

async function refreshRifeHistory(task) {
  const history = videoHistory.value
  if (!history?.preview) return
  const source = task.payload_json.targets.find(target => target.segmentId === history.segment.id)
  if (!source) return
  const items = await storyApi.segmentVideoHistory(source.segmentId)
  if (videoHistory.value !== history) return
  history.items = items
  const result = task.result_json.results?.find(item => item.segmentId === source.segmentId) || task.result_json
  const take = items.find(item => item.id === result.video_id)
  if (history.mode === 'history' && history.preview.id === source.videoId && take) {
    previewVideoVersion(take)
    await nextTick()
    if (videoHistory.value === history) videoHistoryList.value?.querySelector('article.active')?.scrollIntoView({block:'nearest'})
  } else {
    history.preview = items.find(item => item.id === history.preview.id) || history.preview
  }
}

function onVideoEditTimeUpdate(event) {
  const edit = videoEdit.value
  if (!edit) return
  edit.playhead = Number(event.target.currentTime || 0)
  if (edit.previewing && edit.playhead >= edit.endSeconds) {
    event.target.pause()
    edit.previewing = false
  }
}

function videoEditPercent(second) {
  const edit = videoEdit.value
  if (!edit) return 0
  const duration = Math.max(0.01, Number(edit.duration) || 0.01)
  return Math.max(0, Math.min(100, (Number(second || 0) / duration) * 100))
}

function stopVideoEditDrag() {
  if (videoEditDragCleanup) {
    videoEditDragCleanup()
    videoEditDragCleanup = null
  }
  videoEditDragging.value = ''
}

function applyVideoEditPointer(which, clientX) {
  const edit = videoEdit.value
  const track = videoEditTrack.value
  if (!edit || !track) return
  const rect = track.getBoundingClientRect()
  if (!rect.width) return
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  const duration = Math.max(0.01, Number(edit.duration) || 1)
  const minGap = Math.min(0.1, Math.max(0.01, roundVideoEditSecond(duration * 0.03)))
  let nextSecond = roundVideoEditSecond(ratio * duration)
  if (which === 'start') {
    nextSecond = Math.max(0, Math.min(roundVideoEditSecond(edit.endSeconds - minGap), nextSecond))
    edit.startSeconds = nextSecond
  } else {
    nextSecond = Math.min(duration, Math.max(roundVideoEditSecond(edit.startSeconds + minGap), nextSecond))
    edit.endSeconds = nextSecond
  }
  edit.error = ''
  edit.previewing = false
  edit.playhead = nextSecond
  if (videoHistoryPlayer.value) videoHistoryPlayer.value.currentTime = nextSecond
}

function startVideoEditDrag(which, event) {
  const edit = videoEdit.value
  if (!edit || edit.saving) return
  stopVideoEditDrag()
  videoEditDragging.value = which
  videoEditActiveHandle.value = which
  applyVideoEditPointer(which, event.clientX)
  const onMove = (moveEvent) => applyVideoEditPointer(which, moveEvent.clientX)
  const onUp = () => stopVideoEditDrag()
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
  videoEditDragCleanup = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
  }
}

function onVideoEditTrackPointerDown(event) {
  const edit = videoEdit.value
  const track = videoEditTrack.value
  if (!edit || edit.saving || !track) return
  const rect = track.getBoundingClientRect()
  if (!rect.width) return
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  const clicked = ratio * Math.max(0.01, Number(edit.duration) || 1)
  const distStart = Math.abs(clicked - edit.startSeconds)
  const distEnd = Math.abs(clicked - edit.endSeconds)
  const which = distEnd < distStart || (distEnd === distStart && clicked >= edit.endSeconds) ? 'end' : 'start'
  startVideoEditDrag(which, event)
}

function nudgeVideoEditHandle(which, event) {
  const edit = videoEdit.value
  if (!edit || edit.saving) return
  const step = event.shiftKey ? 0.5 : 0.1
  let delta = 0
  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') delta = -step
  else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') delta = step
  else return
  event.preventDefault()
  const duration = Math.max(0.01, Number(edit.duration) || 1)
  const minGap = Math.min(0.1, Math.max(0.01, roundVideoEditSecond(duration * 0.03)))
  videoEditActiveHandle.value = which
  if (which === 'start') {
    edit.startSeconds = Math.max(0, Math.min(roundVideoEditSecond(edit.endSeconds - minGap), roundVideoEditSecond(edit.startSeconds + delta)))
    edit.playhead = edit.startSeconds
  } else {
    edit.endSeconds = Math.min(duration, Math.max(roundVideoEditSecond(edit.startSeconds + minGap), roundVideoEditSecond(edit.endSeconds + delta)))
    edit.playhead = edit.endSeconds
  }
  edit.error = ''
  edit.previewing = false
  if (videoHistoryPlayer.value) videoHistoryPlayer.value.currentTime = edit.playhead
}

function seekVideoEditTo(second) {
  const edit = videoEdit.value
  if (!edit || !videoHistoryPlayer.value) return
  const clamped = Math.max(0, Math.min(edit.duration, Number(second || 0)))
  edit.playhead = clamped
  edit.previewing = false
  videoHistoryPlayer.value.currentTime = clamped
}

onBeforeUnmount(stopVideoEditDrag)

function roundVideoEditSecond(value) {
  return Math.round((Number(value) || 0) * 100) / 100
}

function formatVideoEditSecond(value) {
  return roundVideoEditSecond(value).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')
}

function videoEditSelectedDuration() {
  const edit = videoEdit.value
  return edit ? Math.max(0, roundVideoEditSecond(Number(edit.endSeconds) - Number(edit.startSeconds))) : 0
}

function videoEditOutputDuration() {
  const edit = videoEdit.value
  if (!edit) return 0
  const selected = videoEditSelectedDuration()
  return roundVideoEditSecond(edit.mode === 'KEEP_RANGE' ? selected : edit.duration - selected)
}

function videoEditValid() {
  const edit = videoEdit.value
  if (!edit || edit.saving || videoEditSelectedDuration() < 0.01 || videoEditOutputDuration() < 1) return false
  return !(edit.mode === 'KEEP_RANGE' && edit.startSeconds === 0 && edit.endSeconds === edit.duration)
}

async function previewVideoEditSelection() {
  const edit = videoEdit.value
  const player = videoHistoryPlayer.value
  if (!edit || !player) return
  player.currentTime = edit.startSeconds
  edit.playhead = edit.startSeconds
  edit.previewing = true
  try {
    await player.play()
  } catch {
    edit.previewing = false
  }
}

const videoResolutionHeight = segment => {
  const res = String(segment.video?.resolution || '').trim().toLowerCase()
  return Number.parseInt(res, 10) || 0
}
const upscalable480pSegments = computed(() => completedVideoSegments.value.filter(segment => videoResolutionHeight(segment) === 480))
const upscalable1080pSegments = computed(() => {
  if (!completedVideoSegments.value.length || upscalable480pSegments.value.length) return []
  return completedVideoSegments.value.filter(segment => {
    const h = videoResolutionHeight(segment)
    return h >= 768 && h < 1080
  })
})

const batchUpscaleHeight = computed(() => batchUpscaling.value?.targetHeight || (upscalable480pSegments.value.length ? 768 : 1080))
const batchUpscaleTargets = computed(() => batchUpscaleHeight.value === 768 ? upscalable480pSegments.value : upscalable1080pSegments.value)
const batchUpscaleRows = computed(() => batchUpscaleTargets.value.map(segment => {
  const size = filmDimensions.get(segment.video.output_url)
  const height = size ? Math.min(size.width, size.height) : videoResolutionHeight(segment)
  return { id: segment.id, label: wb.shotLabel(segment), size, resolution: height + 'P' }
}))

function confirmBatchUpscale(targetHeight) {
  const targets = [...batchUpscaleTargets.value]
  if (!targets.length || batchUpscaling.value) return
  wb.ask(
    `批量超分到 ${targetHeight}P`,
    `将当前 ${targets.length} 个分镜视频依次超分辨率到 ${targetHeight}P，并自动设为各镜头当前采用版本？`,
    () => { void runBatchUpscale(targets, targetHeight) },
  )
}

async function submitUpscaleToAgent(episodeId, targets, targetHeight, adopt = false) {
  const chatId = agentPanel.value?.workspaceChatId()
  const { job, chat } = await storyApi.submitVideoUpscale(episodeId, { targets, targetHeight, adopt, chatId })
  creativeAgentTaskChat.value = chat
  if (route.params.episodeId === episodeId) openCreativeAgent()
  return job
}

async function runBatchUpscale(targets, targetHeight) {
  if (!targets.length || batchUpscaling.value || videoUpscaleTarget.value) return
  const episodeId = episode.value.id
  batchUpscaling.value = { targetHeight, total: targets.length, done: 0 }
  error.value = ''
  let job
  try {
    job = await submitUpscaleToAgent(episodeId, targets.map(segment => ({
      segmentId: segment.id, videoId: segment.video.id,
    })), targetHeight, true)
    while (route.params.episodeId === episodeId && ['PENDING', 'RUNNING'].includes(job.status)) {
      await new Promise(resolve => window.setTimeout(resolve, 1700))
      job = await storyApi.job(job.id)
      batchUpscaling.value.done = job.completed_count || 0
    }
    if (route.params.episodeId === episodeId && job.status === 'DONE') await refreshEpisodeInPlace()
  } catch (requestError) {
    if (!job && route.params.episodeId === episodeId) error.value = requestError.message || '提交超分任务失败'
  } finally {
    batchUpscaling.value = null
  }
}

function videoUpscaleTargets(video) {
  if (!videoHasPlayableOutput(video)) return []
  const resolution = String(video.resolution || '').trim().toLowerCase()
  if (resolution.endsWith('k')) return []
  const sourceHeight = Number.parseInt(resolution, 10) || 0
  return [768, 1080].filter(target => target > sourceHeight)
}

async function submitVideoUpscale(targetHeight) {
  const history = videoHistory.value
  if (batchUpscaling.value || videoUpscaleTarget.value || !videoUpscaleTargets(history?.preview).includes(targetHeight)) return
  const episodeId = episode.value.id
  videoUpscaleTarget.value = targetHeight
  history.upscaleStatus = { message: '正在提交超分…' }
  try {
    await submitUpscaleToAgent(episodeId, [{ segmentId: history.segment.id, videoId: history.preview.id }], targetHeight)
    if (videoHistory.value === history) closeVideoHistory()
  } catch (requestError) {
    const message = requestError.message || '提交超分任务失败'
    history.upscaleStatus = { message, failed: true }
    if (videoHistory.value !== history && route.params.episodeId === episodeId) error.value = message
  } finally {
    videoUpscaleTarget.value = null
  }
}

async function submitVideoEdit() {
  const edit = videoEdit.value
  const history = videoHistory.value
  if (!edit || !history || !videoEditValid()) return
  edit.saving = true
  edit.progress = 0
  edit.message = '正在创建剪辑任务'
  edit.error = ''
  error.value = ''
  try {
    let job = await storyApi.editSegmentVideo(history.segment.id, edit.videoId, {
      mode: edit.mode,
      startSeconds: Number(edit.startSeconds),
      endSeconds: Number(edit.endSeconds),
    })
    activeJob.value = job
    while (['PENDING', 'RUNNING'].includes(job.status)) {
      edit.progress = Number(job.progress || 0)
      edit.message = job.message || '正在剪辑视频'
      await new Promise((resolve) => window.setTimeout(resolve, 1200))
      job = await storyApi.job(job.id)
      activeJob.value = job
    }
    if (job.status === 'FAILED') throw new Error(job.error_message || '视频剪辑失败')
    notice.value = job.message || '剪辑版本已生成'
    await refreshEpisodeInPlace()
    const currentSegment = segments.value.find((item) => item.id === history.segment.id) || history.segment
    await openVideoHistory(currentSegment)
  } catch (requestError) {
    edit.error = requestError.message
    edit.saving = false
  }
}

async function selectVideoVersion(video) {
  if (!videoHistory.value || !videoHasPlayableOutput(video) || selectingVideoId.value) return
  const segment = videoHistory.value.segment
  selectingVideoId.value = video.id
  error.value = ''
  try {
    const selected = await storyApi.selectSegmentVideo(segment.id, video.id)
    segment.video = selected
    segment.video_outdated = Boolean(selected.prompt_outdated)
    const settings = segmentSettings.value[segment.id]
    const selectedModel = videoOptions.value.models?.find((item) => item.model_name === selected.model_name)
    if (settings && selectedModel) {
      settings.modelName = selected.model_name
      settings.resolution = selectedModel.resolutions?.includes(selected.resolution)
        ? selected.resolution
        : (selectedModel.default_resolution || selectedModel.resolutions?.[0] || settings.resolution)
      const selectedDuration = Number(segment.duration_seconds || settings.durationSeconds || selected.duration_seconds || 5)
      const supportedDurations = supportedVideoDurations(selectedModel)
      settings.durationSeconds = supportedDurations.includes(selectedDuration)
        ? selectedDuration
        : Number(supportedDurations[0] || 5)
      settings.generateAudio = Boolean(selectedModel.supports_audio)
      settings.usePreviousTail = videoUsesPreviousTail(selected)
      settings.continuityMode = videoContinuityMode(selected)
      settings.previousFrames = videoContinuityReferences(selected)
        .filter((reference) => reference?.media_asset_id && reference?.url)
        .map((reference) => ({
          id: reference.media_asset_id,
          url: reference.url,
          timeSeconds: Number(reference.source_time_seconds || 0),
          sourceVideoId: reference.source_video_id || '',
          sourceSegmentIndex: Number(reference.source_segment_index || 0),
        }))
      syncLegacyPreviousFrameFields(settings)
      settings.useSceneReference = videoUsesSceneReference(selected)
      const customReference = videoCustomReference(selected)
      settings.useCustomReference = Boolean(customReference)
      settings.customReferenceAssetId = customReference?.media_asset_id || ''
      settings.customReferenceUrl = customReference?.url || ''
      const videoReference = videoMotionReference(selected)
      settings.useVideoReference = Boolean(videoReference)
      settings.videoReferenceAssetId = videoReference?.media_asset_id || ''
      settings.videoReferenceUrl = videoReference?.url || ''
      settings.videoReferenceDuration = Number(videoReference?.duration_seconds || 0)
      settings.videoReferenceLabel = videoReference?.label || ''
      settings.videoReferenceSourceVideoId = videoReference?.source_video_id || ''
      settings.videoReferenceSourceAssetId = videoReference?.source_asset_id || ''
      const selectedFrameInputs = videoFrameInputs(selected)
      const selectedFirstFrame = selectedFrameInputs.find((item) => item.frame_role === 'first_frame') || null
      const selectedLastFrame = selectedFrameInputs.find((item) => item.frame_role === 'last_frame') || null
      settings.firstFrameKey = selectedFirstFrame?.source_key || ''
      settings.firstFrameUrl = settings.firstFrameKey === 'current' ? segment.frame_url || '' : selectedFirstFrame?.url || ''
      settings.lastFrameKey = selectedLastFrame?.source_key || ''
      settings.lastFrameUrl = settings.lastFrameKey === 'current' ? segment.frame_url || '' : selectedLastFrame?.url || ''
      if (!segment.frame_url) clearPromptFrameRoleForKey(settings, 'current')
      settings.useCurrentFrame = Boolean(segment.frame_url && videoUsesCurrentFrame(selected))
      await storyApi.updateSegmentVideoSettings(segment.id, {
        videoReferenceAssetId: videoReference?.media_asset_id || null,
        useCurrentFrame: settings.useCurrentFrame,
        continuityMode: settings.continuityMode,
        firstFrameKey: settings.firstFrameKey,
        firstFrameUrl: settings.firstFrameUrl,
        lastFrameKey: settings.lastFrameKey,
        lastFrameUrl: settings.lastFrameUrl,
      })
    }
    closeVideoHistory()
    notice.value = `分镜 ${wb.shotLabel(segment)} 已切换到第 ${selected.version_no} 版视频`
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    selectingVideoId.value = ''
  }
}

function trustedFrameReady(segment) {
  return segment.provider_metadata_json?.seedance_input_trusted === true
    && Boolean(segment.frame_url) && segment.status === 'READY'
}

function frameRoleActive(segment, key, role) {
  const settings = segmentSettings.value[segment.id]
  return String(settings?.[role === 'first_frame' ? 'firstFrameKey' : 'lastFrameKey'] || '') === key
}

function canSetPromptLastFrame(segment, key) {
  const settings = segmentSettings.value[segment.id]
  return Boolean(settings?.firstFrameUrl && settings.firstFrameKey !== key)
}

function promptFrameInput(segment, key, url, role) {
  const settings = segmentSettings.value[segment.id]
  const previousFrame = key.startsWith('previous:')
    ? promptPreviousFrameReferences(segment).find((frame) => `previous:${frame.id}` === key)
    : null
  return {
    role,
    url,
    sourceKey: key,
    mediaAssetId: previousFrame && !previousFrame.defaultTail ? previousFrame.id : null,
    sourceVideoId: previousFrame?.sourceVideoId || null,
    sourceSegmentIndex: Number(previousFrame?.sourceSegmentIndex || 0),
    sourceTimeSeconds: Number(previousFrame?.timeSeconds || 0),
    continuityMode: settings?.continuityMode || 'STRICT_FIRST_FRAME',
  }
}

function promptFrameRoleSettings(settings) {
  return {
    continuityMode: settings.continuityMode || 'REFERENCE',
    firstFrameKey: settings.firstFrameKey || '',
    firstFrameUrl: settings.firstFrameUrl || '',
    lastFrameKey: settings.lastFrameKey || '',
    lastFrameUrl: settings.lastFrameUrl || '',
  }
}

async function persistPromptFrameRoles(segment) {
  const settings = segmentSettings.value[segment.id]
  if (!settings) return
  const updated = await storyApi.updateSegmentVideoSettings(segment.id, {
    ...promptFrameRoleSettings(settings),
    useCurrentFrame: settings.useCurrentFrame,
    useSceneReference: settings.useSceneReference,
    shotImageReferenceIds: settings.shotImageReferenceIds,
  })
  segment.video_settings_json = updated.video_settings_json
}

async function setPromptFrameRole(segment, key, url, role) {
  const settings = segmentSettings.value[segment.id]
  if (!settings || !url || !supportsFrameInputs(settings)) return
  error.value = ''
  const keyField = role === 'first_frame' ? 'firstFrameKey' : 'lastFrameKey'
  const urlField = role === 'first_frame' ? 'firstFrameUrl' : 'lastFrameUrl'
  const active = settings[keyField] === key
  if (role === 'last_frame' && !active && !canSetPromptLastFrame(segment, key)) {
    error.value = settings.firstFrameKey === key ? '首帧和尾帧不能使用同一张画面' : '请先设置首帧，再设置尾帧'
    return
  }
  const previousState = {
    firstFrameKey: settings.firstFrameKey,
    firstFrameUrl: settings.firstFrameUrl,
    lastFrameKey: settings.lastFrameKey,
    lastFrameUrl: settings.lastFrameUrl,
    continuityMode: settings.continuityMode,
    useVideoReference: settings.useVideoReference,
  }
  if (active && role === 'first_frame') {
    await setContinuityMode(segment.id, 'REFERENCE')
    return
  }
  if (active) {
    settings[keyField] = ''
    settings[urlField] = ''
  } else {
    if (role === 'first_frame' && settings.lastFrameKey === key) {
      settings.lastFrameKey = ''
      settings.lastFrameUrl = ''
    }
    settings[keyField] = key
    settings[urlField] = url
    settings.continuityMode = 'STRICT_FIRST_FRAME'
  }
  try {
    await persistPromptFrameRoles(segment)
    notice.value = active
      ? (role === 'first_frame' ? '已取消首帧，尾帧设置同时清除' : '已取消尾帧')
      : `已将${key.startsWith('previous:') ? '之前视频画面' : '当前图片'}设为${role === 'first_frame' ? '首帧' : '尾帧'}`
  } catch (requestError) {
    Object.assign(settings, previousState)
    error.value = requestError.message || '帧用途保存失败'
  }
}

function clearPromptFrameRoleForKey(settings, key) {
  if (!settings || !key) return
  if (settings.firstFrameKey === key) {
    settings.firstFrameKey = ''
    settings.firstFrameUrl = ''
    settings.lastFrameKey = ''
    settings.lastFrameUrl = ''
    settings.continuityMode = 'REFERENCE'
  } else if (settings.lastFrameKey === key) {
    settings.lastFrameKey = ''
    settings.lastFrameUrl = ''
  }
}

function clearPromptFrameRoles(settings) {
  if (!settings) return
  settings.continuityMode = 'REFERENCE'
  settings.firstFrameKey = ''
  settings.firstFrameUrl = ''
  settings.lastFrameKey = ''
  settings.lastFrameUrl = ''
}

async function setContinuityMode(segmentId, mode) {
  const settings = segmentSettings.value[segmentId]
  const segment = segments.value.find((item) => item.id === segmentId)
  if (!settings || !segment || settings.continuityMode === mode) return
  if (mode === 'STRICT_FIRST_FRAME' && !supportsFrameInputs(settings) && (settings.previousFrames?.length || 0) > 1) {
    error.value = '严格首帧只能使用一张视频画面，请先移除多余选帧'
    return
  }
  const previousState = { ...settings }
  error.value = ''
  if (mode === 'REFERENCE') {
    // A frame keeps its place in the material selection when its strict role is removed.
    for (const key of [settings.firstFrameKey, settings.lastFrameKey]) {
      if (key === 'scene') settings.useSceneReference = true
      if (key === 'current') settings.useCurrentFrame = true
      if (key === 'custom') settings.useCustomReference = true
      const image = (segment.shot_images || []).find(item => key === shotImageKey(item))
      if (image && image.number !== 1) settings.shotImageReferenceIds = [...new Set([...(settings.shotImageReferenceIds || []), image.media_id])]
    }
    clearPromptFrameRoles(settings)
  } else {
    settings.usePreviousTail = true
    const frames = promptPreviousFrameReferences(segment)
    if (supportsFrameInputs(settings)) {
      if (!frames[0]?.url) {
        Object.assign(settings, previousState)
        error.value = '请在图片上选择首帧'
        return
      }
      settings.firstFrameKey = `previous:${frames[0].id}`
      settings.firstFrameUrl = frames[0].url
      settings.lastFrameKey = frames[1]?.url ? `previous:${frames[1].id}` : ''
      settings.lastFrameUrl = frames[1]?.url || ''
    } else {
      settings.useVideoReference = false
      settings.useCurrentFrame = false
      settings.useCharacterReferences = false
      settings.useSceneReference = false
      settings.useCustomReference = false
    }
    settings.continuityMode = mode
  }
  try {
    await persistPromptFrameRoles(segment)
  } catch (requestError) {
    Object.assign(settings, previousState)
    error.value = requestError.message || '画面模式保存失败'
  }
}

function hasSelectedPreviousFrame(segment) {
  const settings = segmentSettings.value[segment.id]
  return Boolean(Array.isArray(settings?.previousFrames) && settings.previousFrames.some((frame) => (
    frame?.id && frame?.url && frame?.sourceVideoId
  )))
}

function continuityFrameTimeLabel(seconds) {
  const value = Math.max(0, Number(seconds || 0))
  const minutes = Math.floor(value / 60)
  const remaining = value - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${remaining.toFixed(2).padStart(5, '0')}`
}

function continuityFrameSourceLabel(frame) {
  const sourceIndex = Number(frame?.sourceSegmentIndex ?? frame?.previousFrameSourceSegmentIndex ?? 0)
  return sourceIndex ? `分镜 ${sourceIndex}` : '历史视频'
}

function continuityVideoPoster(video) {
  return video?.last_frame_url || video?.first_frame_url || ''
}

async function openContinuityFramePicker(segment) {
  const previous = previousSegment(segment)
  const settings = segmentSettings.value[segment.id]
  continuityFramePicker.value = {
    segment,
    previous,
    projects: [],
    projectId: String(project.value?.id || ''),
    keyword: '',
    videos: [],
    selectedVideo: null,
    durationSeconds: 0,
    timeSeconds: 0,
    loading: true,
    saving: false,
    sourceLoading: false,
    sourceRequestId: 0,
  }
  error.value = ''
  try {
    const [projects, videos] = await Promise.all([
      storyApi.projectNavigation(),
      storyApi.continuityVideos(segment.id, { projectId: String(project.value?.id || '') }),
    ])
    const selectedVideo = videos.find((video) => video.id === settings.previousFrameSourceVideoId)
      || videos.find((video) => video.id === previous?.video?.id)
      || videos[0]
    const duration = Number(selectedVideo?.duration_seconds || segment.duration_seconds || 5)
    const usesSavedSelection = selectedVideo?.id === settings.previousFrameSourceVideoId
      && hasSelectedPreviousFrame(segment)
    Object.assign(continuityFramePicker.value, {
      projects: Array.isArray(projects) ? projects : [],
      videos,
      selectedVideo,
      durationSeconds: duration,
      timeSeconds: usesSavedSelection
        ? Number(settings.previousFrameTimeSeconds || 0)
        : Math.max(0, duration - 0.04),
      loading: false,
    })
    await nextTick()
  } catch (requestError) {
    continuityFramePicker.value = null
    error.value = requestError.message
  }
}

async function selectContinuitySourceVideo(video) {
  const picker = continuityFramePicker.value
  if (!picker || picker.saving || picker.selectedVideo?.id === video.id) return
  const settings = segmentSettings.value[picker.segment.id]
  const duration = Number(video.duration_seconds || picker.segment.duration_seconds || 5)
  const usesSavedSelection = video.id === settings.previousFrameSourceVideoId
    && hasSelectedPreviousFrame(picker.segment)
  picker.selectedVideo = video
  picker.durationSeconds = duration
  picker.timeSeconds = usesSavedSelection
    ? Number(settings.previousFrameTimeSeconds || 0)
    : Math.max(0, duration - 0.04)
  await nextTick()
}

function onContinuityVideoMetadata(event) {
  if (!continuityFramePicker.value) return
  const duration = Number(event.target.duration || continuityFramePicker.value.durationSeconds || 0)
  continuityFramePicker.value.durationSeconds = duration
  continuityFramePicker.value.timeSeconds = Math.min(
    continuityFramePicker.value.timeSeconds,
    Math.max(0, duration - 0.04),
  )
  event.target.currentTime = continuityFramePicker.value.timeSeconds
}

function onContinuityVideoTimeUpdate(event) {
  if (!continuityFramePicker.value || continuityFramePicker.value.saving) return
  continuityFramePicker.value.timeSeconds = Number(event.target.currentTime || 0)
}

function seekContinuityFrame(event) {
  if (!continuityFramePicker.value) return
  const value = Number(event.target.value || 0)
  continuityFramePicker.value.timeSeconds = value
  if (continuityFrameVideo.value) {
    continuityFrameVideo.value.pause()
    continuityFrameVideo.value.currentTime = value
  }
}

function resetContinuityFrameSelection() {
  if (!continuityFramePicker.value) return
  const picker = continuityFramePicker.value
  const settings = segmentSettings.value[picker.segment.id]
  if (!settings || picker.saving) return
  picker.saving = true
  error.value = ''
  const previousFrames = settings.previousFrames
  settings.previousFrames = []
  syncLegacyPreviousFrameFields(settings)
  settings.usePreviousTail = true
  storyApi.updateSegmentVideoSettings(picker.segment.id, { previousFrameAssetIds: [], usePreviousTail: true })
    .then(() => {
      closeContinuityFramePicker()
      notice.value = '已恢复使用上一视频尾帧'
    })
    .catch((requestError) => {
      settings.previousFrames = previousFrames
      syncLegacyPreviousFrameFields(settings)
      error.value = requestError.message || '恢复上一视频尾帧失败'
    })
    .finally(() => {
      picker.saving = false
    })
}

async function confirmContinuityFrameSelection() {
  const picker = continuityFramePicker.value
  if (!picker || picker.saving || !picker.selectedVideo) return
  const settings = segmentSettings.value[picker.segment.id]
  if (!settings) return
  const selectedTime = Number(picker.timeSeconds || 0)
  const existingFrames = Array.isArray(settings.previousFrames) ? settings.previousFrames : []
  const alreadySelected = existingFrames.some((frame) => (
    frame.sourceVideoId === picker.selectedVideo.id
      && Math.abs(Number(frame.timeSeconds || 0) - selectedTime) < 0.02
  ))
  if (alreadySelected) {
    notice.value = '该视频画面已经添加，请移动时间轴后再选'
    return
  }
  if (existingFrames.length >= 9) {
    error.value = '视频参考画面最多添加 9 张'
    return
  }
  picker.saving = true
  error.value = ''
  const switchToReferenceMode = settings.continuityMode === 'STRICT_FIRST_FRAME' && existingFrames.length > 0
  try {
    const selected = await storyApi.selectContinuityFrame(picker.segment.id, {
      sourceVideoId: picker.selectedVideo.id,
      timeSeconds: selectedTime,
    })
    const selectedFrame = {
      id: selected.id,
      url: selected.url,
      timeSeconds: Number(selected.time_seconds || 0),
      sourceVideoId: selected.source_video_id,
      sourceSegmentIndex: Number(selected.source_segment_index || 0),
    }
    const nextFrames = [...existingFrames, selectedFrame]
    if (switchToReferenceMode) {
      settings.continuityMode = 'REFERENCE'
      clearPromptFrameRoles(settings)
    }
    await storyApi.updateSegmentVideoSettings(picker.segment.id, {
      previousFrameAssetIds: nextFrames.map((frame) => frame.id),
      usePreviousTail: true,
      continuityMode: settings.continuityMode,
      ...(switchToReferenceMode ? {
        firstFrameKey: '',
        firstFrameUrl: '',
        lastFrameKey: '',
        lastFrameUrl: '',
      } : {}),
    })
    settings.previousFrames = nextFrames
    syncLegacyPreviousFrameFields(settings)
    settings.usePreviousTail = true
    if (!supportsFrameInputs(settings)) settings.useCurrentFrame = false
    notice.value = switchToReferenceMode
      ? `已切换为参考画面并添加第 ${nextFrames.length} 张，可继续选择`
      : `已添加${continuityFrameSourceLabel(selectedFrame)} ${continuityFrameTimeLabel(selected.time_seconds)} 的画面，可继续选择下一张`
  } catch (requestError) {
    error.value = requestError.message || '保存视频画面失败'
  } finally {
    picker.saving = false
  }
}

function openCustomReferenceUploader(segment, file = null) {
  const settings = segmentSettings.value[segment.id]
  customReferenceUploader.value = {
    segment,
    file: null,
    previewUrl: settings?.customReferenceUrl || '',
    uploading: false,
    dragging: false,
    error: '',
  }
  if (file) setCustomReferenceFile(file)
}

function chooseCustomReferenceFile() {
  customReferenceFileInput.value?.click()
}

function setCustomReferenceFile(file) {
  const uploader = customReferenceUploader.value
  if (!uploader || !file) return
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    uploader.error = '请选择 JPEG、PNG 或 WebP 图片'
    return
  }
  if (!file.size || file.size > 10 * 1024 * 1024) {
    uploader.error = '图片不能为空或超过 10MB'
    return
  }
  uploader.file = file
  uploader.error = ''
  const reader = new FileReader()
  reader.addEventListener('load', () => {
    if (customReferenceUploader.value?.file === file) {
      customReferenceUploader.value.previewUrl = String(reader.result || '')
    }
  })
  reader.readAsDataURL(file)
}

function onCustomReferenceFileChange(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (file) setCustomReferenceFile(file)
}

function dropCustomReferenceInModal(event) {
  if (!customReferenceUploader.value) return
  customReferenceUploader.value.dragging = false
  const file = event.dataTransfer?.files?.[0]
  if (file) setCustomReferenceFile(file)
}

function dropCustomReferenceOnShot(segment, event) {
  customReferenceDragSegmentId.value = ''
  const file = event.dataTransfer?.files?.[0]
  openCustomReferenceUploader(segment, file || null)
}

async function uploadCustomReference() {
  const uploader = customReferenceUploader.value
  if (!uploader?.file || uploader.uploading) return
  uploader.uploading = true
  uploader.error = ''
  try {
    const uploaded = await storyApi.uploadMedia(
      uploader.file,
      'segment_custom_reference',
      project.value.id,
    )
    const settings = segmentSettings.value[uploader.segment.id]
    const referenceSettings = {
      customReferenceAssetId: uploaded.id, customReferenceUrl: uploaded.url,
      useCustomReference: true, continuityMode: 'REFERENCE',
      useCurrentFrame: (supportsFrameInputs(settings) || modelForSegment(uploader.segment.id)?.provider_key === 'local-h3')
        && settings.useCurrentFrame,
      firstFrameKey:'', firstFrameUrl:'', lastFrameKey:'', lastFrameUrl:'',
    }
    await storyApi.updateSegmentVideoSettings(uploader.segment.id, referenceSettings)
    Object.assign(settings, referenceSettings)
    customReferenceUploader.value = null
    notice.value = `分镜 ${wb.shotLabel(uploader.segment)} 已上传并启用自定义参考图`
  } catch (requestError) {
    uploader.error = requestError.message
    uploader.uploading = false
  }
}

function openCustomReferencePreview(segment) {
  const url = segmentSettings.value[segment.id]?.customReferenceUrl
  if (!url) return
  imagePreview.value = {
    src: url,
    title: '自定义参考图',
    meta: `分镜 ${wb.shotLabel(segment)}`,
  }
}

function closeVideoReferencePicker() {
  window.clearTimeout(videoReferenceSearchTimer)
  const localUrl = videoReferencePicker.value?.localObjectUrl
  if (localUrl) URL.revokeObjectURL(localUrl)
  videoReferencePicker.value = null
}

function videoReferenceTimeLabel(seconds) {
  const value = Math.max(0, Number(seconds || 0))
  const minutes = Math.floor(value / 60)
  const remaining = value - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${remaining.toFixed(1).padStart(4, '0')}`
}

function normalizeVideoReferenceRange(picker = videoReferencePicker.value) {
  if (!picker) return
  const duration = Math.max(0, Number(picker.durationSeconds || picker.selectedSource?.duration_seconds || 0))
  let start = Math.max(0, Math.min(Number(picker.startSeconds || 0), Math.max(0, duration - 2)))
  let end = Math.max(start + 2, Math.min(Number(picker.endSeconds || duration || start + 2), duration || start + 15))
  if (end - start > 15) end = start + 15
  if (duration && end > duration) {
    end = duration
    start = Math.max(0, end - Math.min(15, end))
  }
  picker.startSeconds = Number(start.toFixed(2))
  picker.endSeconds = Number(end.toFixed(2))
}

async function openVideoReferencePicker(segment, draggedVideo = null) {
  if (videoReferencePicker.value?.saving) return
  if (!draggedVideo && !supportsVideoReference(segmentSettings.value[segment.id])) {
    error.value = '视频参考当前仅支持 MiniMax H3'
    return
  }
  closeVideoReferencePicker()
  const selectedSource = draggedVideo?.source || null
  const durationSeconds = Number(selectedSource?.duration_seconds || 0)
  videoReferencePicker.value = {
    segment,
    dragged: Boolean(draggedVideo),
    mode: draggedVideo ? 'frame' : 'clip',
    timeSeconds: draggedVideo?.time || 0,
    frameReady: false,
    projects: [],
    projectId: String(project.value?.id || ''),
    keyword: '',
    sources: [],
    selectedSource,
    durationSeconds,
    startSeconds: 0,
    endSeconds: Math.min(15, durationSeconds),
    loading: !draggedVideo,
    saving: false,
    dragging: false,
    error: '',
    localObjectUrl: '',
    previewing: false,
    sourceLoading: false,
    sourceRequestId: 0,
  }
  const picker = videoReferencePicker.value
  if (draggedVideo) {
    await nextTick()
    if (videoReferencePicker.value === picker) videoReferenceDialog.value?.focus()
    return
  }
  try {
    const [projects, sources] = await Promise.all([
      storyApi.projectNavigation(),
      storyApi.referenceVideos(segment.id, { projectId: String(project.value?.id || '') }),
    ])
    if (videoReferencePicker.value !== picker) return
    const settings = segmentSettings.value[segment.id]
    const selectedSource = sources.find((source) => (
      source.source_type === 'VIDEO' && source.id === settings.videoReferenceSourceVideoId
    )) || sources.find((source) => (
      source.source_type === 'UPLOAD' && source.id === settings.videoReferenceSourceAssetId
    )) || sources.find((source) => source.is_default_previous) || sources[0] || null
    Object.assign(videoReferencePicker.value, {
      projects: Array.isArray(projects) ? projects : [],
      sources,
      selectedSource,
      durationSeconds: Number(selectedSource?.duration_seconds || 0),
      startSeconds: 0,
      endSeconds: Math.min(15, Number(selectedSource?.duration_seconds || 0)),
      loading: false,
    })
    normalizeVideoReferenceRange()
    await nextTick()
  } catch (requestError) {
    if (videoReferencePicker.value !== picker) return
    picker.loading = false
    picker.error = requestError.message
  }
}

async function loadVideoReferenceSources({ preserveSelection = false } = {}) {
  const picker = videoReferencePicker.value
  if (!picker) return
  const requestId = ++picker.sourceRequestId
  picker.sourceLoading = true
  picker.error = ''
  try {
    const sources = await storyApi.referenceVideos(picker.segment.id, {
      projectId: picker.projectId,
      keyword: picker.keyword,
    })
    if (!videoReferencePicker.value || picker.sourceRequestId !== requestId) return
    const current = preserveSelection ? picker.selectedSource : null
    const selectedSource = current && sources.find((source) => (
      source.source_type === current.source_type && source.id === current.id
    ))
      || sources.find((source) => source.is_default_previous)
      || sources[0]
      || null
    picker.sources = sources
    if (selectedSource !== picker.selectedSource) {
      picker.selectedSource = selectedSource
      picker.durationSeconds = Number(selectedSource?.duration_seconds || 0)
      picker.startSeconds = 0
      picker.endSeconds = Math.min(15, picker.durationSeconds)
      normalizeVideoReferenceRange(picker)
    }
  } catch (requestError) {
    if (videoReferencePicker.value && picker.sourceRequestId === requestId) picker.error = requestError.message || '读取视频失败'
  } finally {
    if (videoReferencePicker.value && picker.sourceRequestId === requestId) picker.sourceLoading = false
  }
}

function closeContinuityFramePicker() {
  window.clearTimeout(continuityFrameSearchTimer)
  continuityFramePicker.value = null
}

async function loadContinuityFrameVideos({ preserveSelection = false } = {}) {
  const picker = continuityFramePicker.value
  if (!picker) return
  const requestId = ++picker.sourceRequestId
  picker.sourceLoading = true
  error.value = ''
  try {
    const videos = await storyApi.continuityVideos(picker.segment.id, {
      projectId: picker.projectId,
      keyword: picker.keyword,
    })
    if (!continuityFramePicker.value || picker.sourceRequestId !== requestId) return
    const current = preserveSelection ? picker.selectedVideo : null
    const selectedVideo = current && videos.find((video) => video.id === current.id)
      || videos.find((video) => video.id === picker.previous?.video?.id)
      || videos[0]
      || null
    picker.videos = videos
    if (selectedVideo !== picker.selectedVideo) {
      picker.selectedVideo = selectedVideo
      const duration = Number(selectedVideo?.duration_seconds || picker.segment.duration_seconds || 5)
      picker.durationSeconds = duration
      picker.timeSeconds = Math.max(0, duration - 0.04)
    }
  } catch (requestError) {
    if (continuityFramePicker.value && picker.sourceRequestId === requestId) error.value = requestError.message || '读取视频失败'
  } finally {
    if (continuityFramePicker.value && picker.sourceRequestId === requestId) picker.sourceLoading = false
  }
}

function onContinuityFrameProjectChange() {
  void loadContinuityFrameVideos()
}

function queueContinuityFrameSearch() {
  window.clearTimeout(continuityFrameSearchTimer)
  continuityFrameSearchTimer = window.setTimeout(() => {
    void loadContinuityFrameVideos({ preserveSelection: true })
  }, 260)
}

function onVideoReferenceProjectChange() {
  void loadVideoReferenceSources()
}

function queueVideoReferenceSearch() {
  window.clearTimeout(videoReferenceSearchTimer)
  videoReferenceSearchTimer = window.setTimeout(() => {
    void loadVideoReferenceSources({ preserveSelection: true })
  }, 260)
}

async function selectVideoReferenceSource(source) {
  const picker = videoReferencePicker.value
  if (!picker || picker.saving) return
  if (picker.localObjectUrl) URL.revokeObjectURL(picker.localObjectUrl)
  picker.localObjectUrl = ''
  picker.selectedSource = source
  picker.durationSeconds = Number(source.duration_seconds || 0)
  picker.startSeconds = 0
  picker.endSeconds = Math.min(15, picker.durationSeconds)
  picker.error = ''
  normalizeVideoReferenceRange(picker)
  await nextTick()
}

function chooseVideoReferenceFile() {
  videoReferenceFileInput.value?.click()
}

function setVideoReferenceFile(file) {
  const picker = videoReferencePicker.value
  if (!picker || picker.dragged || picker.saving || !file) return
  if (file.type !== 'video/mp4') {
    picker.error = '请选择 MP4 视频'
    return
  }
  if (!file.size || file.size > 250 * 1024 * 1024) {
    picker.error = '视频不能为空或超过 250MB'
    return
  }
  if (picker.localObjectUrl) URL.revokeObjectURL(picker.localObjectUrl)
  const localObjectUrl = URL.createObjectURL(file)
  picker.localObjectUrl = localObjectUrl
  picker.selectedSource = {
    id: `local-${Date.now()}`,
    source_type: 'LOCAL',
    url: localObjectUrl,
    label: file.name,
    duration_seconds: 0,
    file,
  }
  picker.durationSeconds = 0
  picker.startSeconds = 0
  picker.endSeconds = 0
  picker.error = ''
  picker.dragging = false
}

function onVideoReferenceFileChange(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (file) setVideoReferenceFile(file)
}

function dropVideoReferenceFile(event) {
  const picker = videoReferencePicker.value
  if (!picker || picker.dragged || picker.saving) return
  picker.dragging = false
  const file = event.dataTransfer?.files?.[0]
  if (file) setVideoReferenceFile(file)
}

function onVideoReferenceMetadata(event) {
  const picker = videoReferencePicker.value
  if (!picker) return
  const duration = Number(event.target.duration || picker.selectedSource?.duration_seconds || 0)
  picker.durationSeconds = duration
  if (picker.selectedSource) picker.selectedSource.duration_seconds = duration
  if (!picker.endSeconds) picker.endSeconds = Math.min(15, duration)
  normalizeVideoReferenceRange(picker)
  event.target.currentTime = picker.mode === 'frame'
    ? Math.min(picker.timeSeconds, Math.max(0, duration - 0.001))
    : picker.startSeconds
}

function updateVideoReferenceFrame(event) {
  const picker = videoReferencePicker.value
  const player = event.currentTarget
  if (!picker?.dragged) return
  picker.frameReady = !player.seeking && player.readyState >= 2 && Boolean(player.videoWidth)
  if (picker.frameReady) picker.timeSeconds = player.currentTime
}

function seekVideoReferenceFrame(event) {
  const picker = videoReferencePicker.value
  const player = videoReferencePlayer.value
  if (!picker || !player || player.readyState === 0) return
  picker.timeSeconds = Number(event.target.value)
  player.pause()
  if (player.currentTime !== picker.timeSeconds) {
    picker.frameReady = false
    player.currentTime = picker.timeSeconds
  }
}

function setVideoReferenceMode(mode) {
  const picker = videoReferencePicker.value
  videoReferencePlayer.value?.pause()
  picker.previewing = false
  picker.mode = mode
  picker.error = ''
}

function updateVideoReferenceRange(boundary, event) {
  const picker = videoReferencePicker.value
  if (picker.saving) return
  picker.previewing = false
  if (!picker) return
  picker[boundary] = Number(event.target.value || 0)
  normalizeVideoReferenceRange(picker)
  if (videoReferencePlayer.value) {
    videoReferencePlayer.value.pause()
    videoReferencePlayer.value.currentTime = boundary === 'startSeconds'
      ? picker.startSeconds
      : Math.max(picker.startSeconds, picker.endSeconds - 0.04)
  }
}

function previewVideoReferenceClip() {
  const picker = videoReferencePicker.value
  const player = videoReferencePlayer.value
  if (!picker || !player || picker.saving) return
  player.currentTime = picker.startSeconds
  picker.previewing = true
  player.play().catch(() => { picker.previewing = false })
}

function onVideoReferenceTimeUpdate(event) {
  const picker = videoReferencePicker.value
  if (!picker) return
  updateVideoReferenceFrame(event)
  if (!picker.previewing) return
  if (Number(event.target.currentTime || 0) >= picker.endSeconds) {
    event.target.pause()
    event.target.currentTime = picker.startSeconds
    picker.previewing = false
  }
}

async function confirmVideoReferenceFrame() {
  const picker = videoReferencePicker.value
  const player = videoReferencePlayer.value
  if (!picker?.frameReady || picker.saving || shotImageBusy.value || !player || player.seeking) return
  picker.saving = true
  picker.error = ''
  try {
    player.pause()
    const target = shotImageTarget(picker.segment, 'frame')
    const canvas = document.createElement('canvas')
    drawVideoFrame(canvas, player)
    const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!image) throw new Error('无法读取当前视频画面')
    const media = await storyApi.uploadMedia(new File([image], 'video-frame.png', { type: image.type }),
      'segment_custom_reference', target.projectId)
    await saveWorkbenchShotFrame(target, media.id)
    const segment = segments.value.find(item => item.id === target.segmentId)
    const settings = segmentSettings.value[target.segmentId]
    const number = segment?.shot_images?.find(image => image.media_id === media.id)?.number ?? 1
    if (segment && settings && currentShot.value?.id === target.segmentId) {
      shotImageTab.value = 'frame'
      selectedShotImageNumber.value = number
      const supportsExtraImages = usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3'
      if (supportsExtraImages && settings.continuityMode !== 'STRICT_FIRST_FRAME') {
        await setShotImageReference(segment, true, number)
      }
    }
    if (videoReferencePicker.value === picker) closeVideoReferencePicker()
    const addedImage = segment && (shotImages(segment).find(image => image.media_id === media.id) || { number, url: media.url, media_id: media.id })
    if (addedImage?.url) {
      wb.ask('提示：建议对视频抽帧洗图', '已从分镜视频抽取画面作为分镜图。视频抽帧含有压缩伪影与涂抹感，直接引用可能导致后续视频画质退化。是否立即在后台高清洗图并替换？', () => { washWorkbenchShotImage(segment, addedImage, true) })
    }
  } catch (requestError) {
    picker.error = requestError.message || '保存分镜图失败'
  } finally {
    picker.saving = false
  }
}

async function confirmVideoReferenceClip() {
  const picker = videoReferencePicker.value
  if (!picker || picker.saving || !picker.selectedSource) return
  if (!supportsVideoReference(segmentSettings.value[picker.segment.id])) return
  normalizeVideoReferenceRange(picker)
  if (Math.round((picker.endSeconds - picker.startSeconds) * 100) < 200) {
    picker.error = '参考片段至少需要 2 秒'
    return
  }
  picker.saving = true
  picker.error = ''
  try {
    let sourceVideoId = null
    let sourceAssetId = null
    if (picker.selectedSource.source_type === 'LOCAL') {
      const uploaded = await storyApi.uploadMedia(
        picker.selectedSource.file,
        'segment_video_reference_source',
        project.value.id,
      )
      sourceAssetId = uploaded.id
    } else if (picker.selectedSource.source_type === 'VIDEO') {
      sourceVideoId = picker.selectedSource.id
    } else {
      sourceAssetId = picker.selectedSource.id
    }
    const clip = await storyApi.selectReferenceVideoClip(picker.segment.id, {
      sourceVideoId,
      sourceAssetId,
      startSeconds: Number(picker.startSeconds),
      endSeconds: Number(picker.endSeconds),
    })
    const settings = segmentSettings.value[picker.segment.id]
    if (!settings || videoReferencePicker.value !== picker) return
    const changes = {
      videoReferenceAssetId: clip.id,
      continuityMode: 'REFERENCE',
      useCurrentFrame: settings.continuityMode === 'REFERENCE' && settings.useCurrentFrame,
      firstFrameKey: '', firstFrameUrl: '', lastFrameKey: '', lastFrameUrl: '',
    }
    await storyApi.updateSegmentVideoSettings(picker.segment.id, changes)
    if (videoReferencePicker.value !== picker) return
    Object.assign(settings, changes, {
      videoReferenceUrl: clip.url,
      videoReferenceDuration: Number(clip.duration_seconds || 0),
      videoReferenceLabel: clip.label || '视频参考',
      videoReferenceSourceVideoId: clip.source_video_id || '',
      videoReferenceSourceAssetId: clip.source_asset_id || '',
      useVideoReference: true,
    })
    notice.value = `分镜 ${wb.shotLabel(picker.segment)} 已采用 ${settings.videoReferenceLabel}`
    closeVideoReferencePicker()
  } catch (requestError) {
    picker.error = requestError.message || '保存参考视频失败'
  } finally {
    picker.saving = false
  }
}

async function clearVideoReference(segmentId) {
  const settings = segmentSettings.value[segmentId]
  if (!settings) return false
  const previous = {
    useVideoReference: settings.useVideoReference,
    videoReferenceAssetId: settings.videoReferenceAssetId,
    videoReferenceUrl: settings.videoReferenceUrl,
    videoReferenceDuration: settings.videoReferenceDuration,
    videoReferenceLabel: settings.videoReferenceLabel,
    videoReferenceSourceVideoId: settings.videoReferenceSourceVideoId,
    videoReferenceSourceAssetId: settings.videoReferenceSourceAssetId,
  }
  settings.useVideoReference = false
  settings.videoReferenceAssetId = ''
  settings.videoReferenceUrl = ''
  settings.videoReferenceDuration = 0
  settings.videoReferenceLabel = ''
  settings.videoReferenceSourceVideoId = ''
  settings.videoReferenceSourceAssetId = ''
  try {
    await storyApi.updateSegmentVideoSettings(segmentId, { videoReferenceAssetId: null })
    return true
  } catch (requestError) {
    Object.assign(settings, previous)
    error.value = requestError.message
    return false
  }
}

async function clearVideoReferenceAndClose(segmentId) {
  if (await clearVideoReference(segmentId)) closeVideoReferencePicker()
}

async function onVideoReferenceChange(segmentId) {
  const settings = segmentSettings.value[segmentId]
  if (!settings) return
  const selected = Boolean(settings.useCharacterReferences)
  if (selected) {
    if (settings.continuityMode === 'STRICT_FIRST_FRAME') settings.continuityMode = 'REFERENCE'
    if (supportsFrameInputs(settings)) clearPromptFrameRoles(settings)
    else if (modelForSegment(segmentId)?.provider_key !== 'local-h3') settings.useCurrentFrame = false
  }
  try {
    await storyApi.updateSegmentVideoSettings(segmentId, {
      useCharacterReferences: selected,
      ...(supportsFrameInputs(settings) ? {
        continuityMode: settings.continuityMode,
        firstFrameKey: settings.firstFrameKey,
        firstFrameUrl: settings.firstFrameUrl,
        lastFrameKey: settings.lastFrameKey,
        lastFrameUrl: settings.lastFrameUrl,
      } : {}),
    })
  } catch (requestError) {
    settings.useCharacterReferences = !selected
    error.value = requestError.message || '角色素材设置保存失败'
  }
}

function onMotionVideoReferenceChange(segmentId) {
  const settings = segmentSettings.value[segmentId]
  if (!settings?.useVideoReference) return
  if (!supportsVideoReference(settings)) {
    settings.useVideoReference = false
    error.value = '视频参考当前仅支持 MiniMax H3'
    return
  }
  settings.continuityMode = 'REFERENCE'
  settings.useCurrentFrame = false
  clearPromptFrameRoles(settings)
  const segment = segments.value.find((item) => item.id === segmentId)
  if (segment) persistPromptFrameRoles(segment).catch((requestError) => {
    error.value = requestError.message || '视频参考设置保存失败'
  })
}

function onCurrentFrameChange(segmentId, settings = segmentSettings.value[segmentId]) {
  if (!settings?.useCurrentFrame) return
  if (settings.modelName === 'AutoDL-MiniMax-H3') return
  if (supportsFrameInputs(settings)) return
  settings.usePreviousTail = false
  settings.continuityMode = 'REFERENCE'
  if (modelForSegment(segmentId)?.provider_key === 'local-h3') return
  settings.useCharacterReferences = false
  settings.useSceneReference = false
  settings.useCustomReference = false
  settings.useVideoReference = false
}

function videoReferenceCount(segment, settings = segmentSettings.value[segment.id]) {
  if (!settings) return 0
  if ((supportsFrameInputs(settings) && settings.firstFrameUrl) || (settings.usePreviousTail && settings.continuityMode === 'STRICT_FIRST_FRAME')) return 0
  if (usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3') {
    return promptImageReferenceDescriptors(segment, settings).reduce((sum, item) => sum + item.count, 0)
  }
  if (usesCompshareH3Direct(settings)) return directReferenceImageUrls(segment, settings).length
  let count = 0
  count += promptPreviousFrameReferences(segment).length
  if (settings.useCharacterReferences && hasNamedCharacters(segment)) {
    count += segmentReferenceCharacters(segment).reduce((sum, item) => sum + characterReferenceCount(item, settings.modelName), 0)
  }
  if (settings.useSceneReference && segment.scene?.reference_url) count += 1
  if (settings.useCustomReference && settings.customReferenceAssetId) count += 1
  return count
}

function videoInputSummary(segment) {
  const settings = segmentSettings.value[segment.id]
  if (settings?.continuityMode === 'STRICT_FIRST_FRAME'
    && supportsFrameInputs(settings)
    && settings.firstFrameUrl) {
    return `首帧 1/1 · 尾帧 ${settings.lastFrameUrl ? 1 : 0}/1`
  }
  const videoCount = segmentSettings.value[segment.id]?.useVideoReference ? 1 : 0
  const videoLimit = ['local-h3', 'vgenv'].includes(modelForSegment(segment.id)?.provider_key) ? 1 : 3
  return `参考图 ${videoReferenceCount(segment)}/9 · 参考视频 ${videoCount}/${videoLimit}`
}

function videoGenerationBlockReason(segment) {
  if (savingSegmentId.value === segment.id) return '正在保存提示词'
  if (savingSegmentDurationId.value === segment.id) return '正在保存分镜时长'
  if (savingVideoModelId.value === segment.id) return '正在保存视频模型'
  if (savingShotImageReference.value === segment.id) return '正在保存分镜图引用'
  if (addingFilmstripFrame.value === segment.id) return '正在添加分镜参考图'
  if (episode.value?.comic_enrich && !episode.value.comic_analysis_complete) return '请先完成漫画解析'
  if (shotVideoProcessing(segment)) return '当前视频正在生成'
  const model = modelForSegment(segment.id)
  if (aiWritingScope.value === segment.id) return '正在优化提示词'
  // Saving can change the cast and reference count. Validate those against the saved shot.
  if (segmentDraftChanged(segment)) return ''
  const selectedDuration = Number(segmentSettings.value[segment.id]?.durationSeconds || segment.duration_seconds)
  if (model && !supportedVideoDurations(model).includes(selectedDuration)) return `当前模型不支持 ${selectedDuration} 秒`
  const settings = segmentSettings.value[segment.id]
  if (!settings?.modelName || settings.modelName === '本机导入') return '请先配置视频模型'
  if (supportsFrameInputs(settings) && settings?.lastFrameUrl && !settings.firstFrameUrl) return '设置尾帧前必须先设置首帧'
  if (usesCloudVideo(settings) && !model.aspect_ratios.includes(project.value.aspect_ratio)) return '当前云模型不支持项目画幅'
  if (supportsFrameInputs(settings) && settings?.firstFrameUrl && settings.lastFrameUrl === settings.firstFrameUrl) return '首帧和尾帧不能使用同一张画面'
  if (settings?.useVideoReference && !supportsVideoReference(settings)) return '视频参考仅支持 MiniMax H3'
  if (settings?.useVideoReference && (!settings.videoReferenceAssetId || !settings.videoReferenceUrl)) return '请先选择视频参考片段'
  if (model?.provider_key === 'autodl' && settings.continuityMode === 'STRICT_FIRST_FRAME') {
    if (!settings.firstFrameUrl) return 'AutoDL 首尾帧模式请先设置首帧'
    if (!settings.lastFrameUrl) return 'AutoDL 首尾帧模式还需要设置尾帧'
    return ''
  }
  const previous = previousSegment(segment)
  const usePreviousTail = Boolean(
    previous && segmentSettings.value[segment.id]?.usePreviousTail && !hasSelectedPreviousFrame(segment),
  )
  const namedCharacters = (segment.characters || []).filter((item) => item.role_type !== 'EXTRA')
  if (model?.provider_key !== 'local-h3' && settings?.useCharacterReferences && settings.continuityMode !== 'STRICT_FIRST_FRAME' && !settings.firstFrameUrl && namedCharacters.length) {
    const missingCharacters = usesCloudVideo(settings)
      ? namedCharacters.filter(item=>!characterReferenceUrl(item))
      : segmentMissingReferenceCharacters(segment)
    if (missingCharacters.length) return `${usesArkCharacterAssets(settings.modelName) ? '当前方舟账号未入库' : '缺少角色图'}：${missingCharacters.map((item) => item.extracted_name).join('、')}`
  }
  const referenceCount = videoReferenceCount(segment)
  if (referenceCount > 9) return `参考图已选择 ${referenceCount}/9，请减少参考素材`
  if (usePreviousTail) {
    if (!hasSelectedPreviousFrame(segment)) {
      if (previousTailReady(previous.video)) return ''
      if (h3ProviderSucceeded(previous.video)) return '上一分镜尾帧正在提取'
      if (['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(previous.video?.status)) return '等待上一分镜视频完成'
      if (previous.video?.status !== 'SUCCEEDED') return '请先成功生成上一分镜视频或选择其他历史视频画面'
      if (!previous.video?.last_frame_url) return '上一分镜视频没有可用尾帧，请选择其他历史视频画面'
    }
  }
  return ''
}

async function createCurrentAccountCharacterAssets() {
  if (creatingAllCharacterAssets.value) return
  creatingAllCharacterAssets.value = true
  error.value = ''
  notice.value = '正在为当前方舟账号提交私域角色素材'
  try {
    const result = await storyApi.migrateCharacterVirtualAssets()
    let jobs = Array.isArray(result.jobs) ? result.jobs : []
    while (jobs.some((job) => ['PENDING', 'RUNNING'].includes(job.status))) {
      await new Promise((resolve) => window.setTimeout(resolve, 1400))
      jobs = await Promise.all(jobs.map((job) => (
        ['PENDING', 'RUNNING'].includes(job.status) ? storyApi.job(job.id) : job
      )))
    }
    const failed = jobs.filter((job) => job.status === 'FAILED')
    await load()
    if (failed.length) throw new Error(`${failed.length} 个角色素材入库失败，请前往角色库查看`)
    notice.value = jobs.length ? '当前方舟账号的角色素材已入库' : '没有可自动入库的角色，请前往角色库检查真人授权素材'
  } catch (requestError) {
    error.value = requestError.message || '角色素材入库失败'
  } finally {
    creatingAllCharacterAssets.value = false
  }
}

function segmentAssetsReady(segment) {
  const namedCharacters = (segment.characters || []).filter((item) => item.role_type !== 'EXTRA')
  return namedCharacters.length > 0 && namedCharacters.every(characterReferenceReady)
}

async function confirmVideoGeneration(explicitConfirmation = null) {
  const confirmation = explicitConfirmation || videoConfirmation.value
  if (!confirmation || confirmation.refreshingStyle) return
  const { segment, settings, finalPrompt, promptRequest, vgenvTier, styleVersionId } = confirmation
  const episodeId = episode.value?.id
  if (videoConfirmation.value === confirmation) videoConfirmation.value = null
  if (!segments.value.includes(segment)) return
  if (segmentDraftChanged(segment) || segment.video_prompt !== confirmation.savedPrompt) {
    return openVideoConfirmation(segment, confirmation.remaining)
  }
  error.value = ''
  let submitted = false
  try {
    const blockReason = videoGenerationBlockReason(segment)
    if (blockReason) throw new Error(blockReason)
    const directCompshare = usesCompshareH3Direct(settings)
    const explicitFirstFrame = Boolean(supportsFrameInputs(settings) && settings.continuityMode === 'STRICT_FIRST_FRAME' && settings.firstFrameUrl)
    const continuityFrames = promptPreviousFrameReferences(segment)
    const strictFirstFrame = Boolean(explicitFirstFrame || (continuityFrames.length && settings.continuityMode === 'STRICT_FIRST_FRAME'))
    const continuityFrameUrls = continuityFrames.map((frame) => frame.url).filter(Boolean)
    const continuityFrameUrl = continuityFrameUrls[0] || ''
    const firstFrameUrl = settings.firstFrameUrl || (strictFirstFrame ? continuityFrameUrl : (directCompshare ? '' : (settings.useCurrentFrame ? segment.frame_url : '')))
    const firstFrameInput = explicitFirstFrame
      ? promptFrameInput(segment, settings.firstFrameKey, settings.firstFrameUrl, 'first_frame')
      : null
    const lastFrameInput = settings.lastFrameUrl
      ? promptFrameInput(segment, settings.lastFrameKey, settings.lastFrameUrl, 'last_frame')
      : null
    const directImages = directCompshare && !firstFrameUrl ? directReferenceImageUrls(segment, settings) : []
    const directFrameIndex = settings.useCurrentFrame && segment.frame_url ? directImages.indexOf(segment.frame_url) : -1
    const directFrameLabel = directFrameIndex >= 0 ? `<Picture ${directFrameIndex + 1}>` : ''
    let video = directCompshare
      ? await storyApi.generateCompshareH3Video({
        segmentId: segment.id,
        prompt: appendVideoStyle(firstFrameUrl
          ? formatShotFrameMentions(storyboardPromptText(segment), shotImages(segment), firstFrameUrl, settings.lastFrameUrl)
          : formatShotImageMention(storyboardPromptText(segment), directFrameLabel),
        styleVersionId ? styleVersions.value.find(version => version.id === styleVersionId) : currentStyle.value, Boolean(styleVersionId)),
        resolution: settings.resolution,
        durationSeconds: Number(settings.durationSeconds),
        aspectRatio: project.value.aspect_ratio || '9:16',
        firstFrameUrl,
        lastFrameUrl: settings.lastFrameUrl || '',
        firstFrameInput,
        lastFrameInput,
        referenceImageUrls: directImages,
        referenceAssets: explicitFirstFrame ? [] : directReferenceAssets(segment, settings),
        referenceVideos: !explicitFirstFrame && settings.useVideoReference && settings.videoReferenceUrl
          ? [{ url: settings.videoReferenceUrl, durationSeconds: Number(settings.videoReferenceDuration || 0) }]
          : [],
        videoReferenceAssetId: !explicitFirstFrame && settings.useVideoReference ? settings.videoReferenceAssetId : '',
        continuityMode: settings.continuityMode,
        versionNo: Number(segment.video?.version_no || 0) + 1,
      })
      : await storyApi.generateVideo(segment.id, {
        ...(promptRequest || videoRequestSettings(segment, settings)),
        ...(styleVersionId ? { styleVersionId } : {}),
        ...(finalPrompt ? { prompt:finalPrompt.prompt, sourcePrompt:promptRequest.prompt, referenceSignature:finalPrompt.signature, useOriginalPrompt:true } : {}),
        ...(vgenvTier ? { vgenvTier } : {}),
        confirmCost: true,
      })
    if (directCompshare) {
      video.use_previous_tail = Boolean(
        (explicitFirstFrame && settings.firstFrameKey.startsWith('previous:'))
        || (!explicitFirstFrame && continuityFrames.length)
      )
      video.continuity_frame_urls = video.use_previous_tail
        ? continuityFrameUrls
        : []
      video.continuity_frames = video.use_previous_tail
        ? continuityFrames
          .filter((frame) => !frame.defaultTail && frame.id && frame.url)
          .map((frame) => ({
            mediaAssetId: frame.id,
            url: frame.url,
            sourceVideoId: frame.sourceVideoId || '',
            sourceSegmentIndex: Number(frame.sourceSegmentIndex || 0),
            sourceTimeSeconds: Number(frame.timeSeconds || 0),
          }))
        : []
      video.continuity_frame_url = video.use_previous_tail
        ? continuityFrameUrl
        : ''
      video.continuity_mode = settings.continuityMode
      video.first_frame_input = firstFrameInput
      video.last_frame_input = lastFrameInput
      video.video_reference_asset_id = !explicitFirstFrame && settings.useVideoReference ? settings.videoReferenceAssetId : ''
      video = await storyApi.syncCompshareH3SegmentVideo(segment.id, video)
    }
    if (video.billing_mode === 'LOCAL_H3' || video.cloud_h3_provider) segment.pending_local_video = video
    else segment.video = video
    submitted = true
    if (!directCompshare) await refreshCreatorProfile().catch(() => {})
    const currentIndex = segments.value.findIndex((item) => item.id === segment.id)
    for (const downstream of segments.value.slice(currentIndex + 1)) {
      if (downstream.video && !videoUsesPreviousTail(downstream.video)) break
      if (downstream.video && !['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(downstream.video.status)) {
        downstream.video = {
          ...downstream.video,
          status: 'STALE',
          error_message: '上一分镜视频已重新生成，请重新生成本段',
        }
      }
    }
    notice.value = directCompshare
      ? `分镜 ${wb.shotLabel(segment)} 已提交优云智算视频生成`
      : `分镜 ${wb.shotLabel(segment)} 已提交视频生成`
    const [next, ...remaining] = confirmation.remaining
    if (next) await openVideoConfirmation(next, remaining)
    await pollVideo(video.id, segment.id)
  } catch (requestError) {
    if (episode.value?.id !== episodeId) return
    if (finalPrompt && !submitted) {
      finalPrompt.error = requestError.message || '视频提交失败'
      videoConfirmation.value = confirmation
      return
    }
    error.value = shotVideoAlert(wb.shotLabel(segment), requestError.message || '视频提交失败')
  }
}

function shotVideoAlert(shotNumber, message) {
  return shotNumber ? `分镜 ${shotNumber} · ${message}` : message
}

async function pollVideo(videoId, segmentId) {
  if (pollingVideoIds.value.includes(videoId)) return
  pollingVideoIds.value = [...pollingVideoIds.value, videoId]
  const episodeId = episode.value?.id
  const target = segments.value.find(item => item.id === segmentId)
  const targetNumber = target ? wb.shotLabel(target) : ''
  const reportError = message => {
    if (episode.value?.id !== episodeId) return
    const current = segments.value.find(item => item.id === segmentId)
    error.value = shotVideoAlert(current ? wb.shotLabel(current) : targetNumber, message)
  }
  const directCompshare = String(videoId || '').startsWith('compshare-h3:')
  try {
    let video = await storyApi.video(videoId)
    while (['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(video.status)) {
      const segment = segments.value.find((item) => item.id === segmentId)
      if (segment) {
        if (video.production_job_id || video.billing_mode === 'LOCAL_H3' || video.cloud_h3_provider) segment.pending_local_video = video
        else segment.video = video
      }
      await new Promise((resolve) => window.setTimeout(resolve, 3000))
      video = await storyApi.video(videoId)
    }
    const segment = segments.value.find((item) => item.id === segmentId)
    if (directCompshare && segment) {
      video = await storyApi.syncCompshareH3SegmentVideo(segmentId, video)
    }
    if (segment) {
      const pendingSeparate = video.production_job_id || video.billing_mode === 'LOCAL_H3' || video.cloud_h3_provider
      if (pendingSeparate && segment.pending_local_video?.id === video.id) segment.pending_local_video = null
      if (!video.production_job_id && video.status !== 'CANCELLED' && (!pendingSeparate || video.status === 'SUCCEEDED' || !videoHasPlayableOutput(segment.video))) {
        segment.video = video
      }
    }
    await refreshCreatorProfile().catch(() => {})
    if (video.status === 'SUCCEEDED') {
      notice.value = `分镜 ${segment ? wb.shotLabel(segment) : ''} 视频生成完成`
      void refreshProjectVideoStats()
      if (directCompshare && video.story_video_id && segment) {
        void waitForCompsharePersistence(segment, video)
      }
      if (episode.value?.analysis_method === 'COMIC_PANELS' && completedVideos.value === segments.value.length) {
        const detail = await storyApi.episode(episode.value.id)
        const exportJob = detail.latest_export
        if (episode.value?.id === detail.id && exportJob?.payload_json?.comic_auto_export) {
          episode.value.latest_export = exportJob
          if (['PENDING', 'RUNNING'].includes(exportJob.status)) void pollExportJob(exportJob)
        }
      }
    }
    if (video.status === 'FAILED') reportError(video.error_message || '视频生成失败')
  } catch (requestError) {
    reportError(requestError.message || '获取视频状态失败')
  } finally {
    pollingVideoIds.value = pollingVideoIds.value.filter((id) => id !== videoId)
  }
}

function isCompshareVideo(video) {
  return Boolean(video && !video.cloud_h3_provider && (video.direct_provider === 'compshare' || video.model_name === 'MiniMax-H3'))
}

async function resumeCompshareVideo(segment, { notify = false } = {}) {
  const persisted = segment.video
  if (!persisted?.provider_request_id || !isCompshareH3Enabled()) return
  try {
    let video = await storyApi.video(`compshare-h3:${persisted.provider_request_id}`)
    video = await storyApi.syncCompshareH3SegmentVideo(segment.id, video)
    segment.video = video
    if (['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(video.status)) {
      await pollVideo(video.id, segment.id)
    } else if (video.status === 'SUCCEEDED' && video.story_video_id) {
      await waitForCompsharePersistence(segment, video, { notify })
    }
  } catch (requestError) {
    error.value = requestError.message || '优云智算视频状态恢复失败'
  }
}

async function waitForCompsharePersistence(segment, video, { notify = true } = {}) {
  const storedVideoId = video.story_video_id
  if (!storedVideoId || persistingCompshareVideoIds.value.includes(storedVideoId)) return
  persistingCompshareVideoIds.value = [...persistingCompshareVideoIds.value, storedVideoId]
  try {
    for (let attempt = 0; attempt < 24; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 2500))
      const persisted = await storyApi.video(storedVideoId)
      // The worker writes the continuity tail before it finishes transferring
      // the complete MP4. Keep the in-memory segment fresh so the next card
      // immediately unlocks without a page reload.
      if (persisted.last_frame_url || videoHasPlayableOutput(persisted)) {
        segment.video = persisted
      }
      if (['SUCCEEDED', 'FAILED', 'STALE'].includes(persisted.status)) {
        segment.video = persisted
        await refreshCreatorProfile().catch(() => {})
        if (persisted.status === 'SUCCEEDED') void refreshProjectVideoStats()
        if (notify && persisted.status === 'SUCCEEDED' && persisted.last_frame_url) {
          notice.value = `分镜 ${wb.shotLabel(segment)} 成片与尾帧已保存`
        }
        if (persisted.status === 'FAILED') error.value = persisted.error_message || '优云智算视频转存失败'
        return
      }
    }
  } catch (requestError) {
    error.value = requestError.message || '优云智算成片保存状态查询失败'
  } finally {
    persistingCompshareVideoIds.value = persistingCompshareVideoIds.value.filter((id) => id !== storedVideoId)
  }
}
function logout() {
  clearStorySession()
  router.replace({ name: 'home' })
}

const workbenchAssetKind = computed(() => ({ characters: 'character', scenes: 'scene', props: 'prop' })[assetTab.value])
const isMediaLibraryTab = computed(() => assetTab.value === 'frames' || assetTab.value === 'videos')
const workbenchScenes = computed(() => [...filteredSceneGroups.value.map(item => ({ ...item, ...wb.data.scenes?.[item.sceneKey] })), ...Object.values(wb.data.scenes || {}).filter(item => item.custom)].filter(item => !item.hidden))
const workbenchAssets = computed(() => assetTab.value === 'characters' ? filteredCast.value : assetTab.value === 'scenes' ? workbenchScenes.value : wb.props)
const libraryFrames = ref([])
const libraryVideos = ref([])
const libraryMediaLoading = ref(false)
const libraryProjectOnly = ref(true)
const libraryFavoritesOnly = ref(false)
const librarySearch = ref('')
const libraryVideoPreview = ref(null)
const referencingLibraryItem = ref(false)
async function loadMediaLibrary() {
  libraryMediaLoading.value = true
  try {
    const [framesRes, videosRes] = await Promise.all([
      storyApi.assets({ category: 'frame' }),
      storyApi.assets({ category: 'shot-video' }),
    ])
    libraryFrames.value = framesRes?.items || []
    libraryVideos.value = videosRes?.items || []
  } catch {
    // Keep existing items if background refresh fails
  } finally {
    libraryMediaLoading.value = false
  }
}
watch([activeStep, () => episode.value?.id], ([step, episodeId]) => {
  if (step === 'assets' && episodeId) void loadMediaLibrary()
}, { immediate: true })
watch(assetTab, (tab) => {
  if ((tab === 'frames' || tab === 'videos') && episode.value?.id) void loadMediaLibrary()
})
function matchesLibraryFilters(item) {
  if (libraryProjectOnly.value && project.value?.id && item.project_id !== project.value.id) return false
  if (sceneFilter.value && item.scene_key !== sceneFilter.value) return false
  const query = librarySearch.value.trim().toLocaleLowerCase('zh-CN')
  if (!query) return true
  return [item.title, item.label, item.location, item.prompt, item.project_title, item.model_name, item.segment_index ? `镜头 ${item.segment_index}` : '']
    .some(value => String(value || '').toLocaleLowerCase('zh-CN').includes(query))
}
const filteredLibraryFrames = computed(() => libraryFrames.value.filter(item => matchesLibraryFilters(item)
  && (!libraryFavoritesOnly.value || isFavorite('frame', libraryFavoriteId(item)))))
const filteredLibraryVideos = computed(() => libraryVideos.value.filter(item => matchesLibraryFilters(item)
  && (!libraryFavoritesOnly.value || isFavorite('video', libraryFavoriteId(item)))))
async function referenceLibraryFrameToShot({ item, shot }) {
  if (!item?.media_id || !shot || referencingLibraryItem.value) return
  referencingLibraryItem.value = true
  try {
    const existing = shotImages(shot).find(image => image.media_id === item.media_id || image.url === item.url)
    if (!existing) {
      await saveWorkbenchShotFrame(shotImageTarget(shot, 'frame'), item.media_id)
    }
    const updatedShot = segments.value.find(s => s.id === shot.id) || shot
    const number = shotImages(updatedShot).find(image => image.media_id === item.media_id || image.url === item.url)?.number ?? 1
    const settings = segmentSettings.value[updatedShot.id]
    if (settings && settings.continuityMode !== 'STRICT_FIRST_FRAME') {
      await setShotImageReference(updatedShot, true, number)
    }
    notice.value = `已将「${item.title || '分镜图'}」引用到镜头 ${wb.shotLabel(updatedShot)}`
  } catch (requestError) {
    error.value = requestError.message || '引用分镜图失败'
  } finally {
    referencingLibraryItem.value = false
  }
}
async function referenceLibraryVideoToShot({ item, shot }) {
  if (!item?.url || !shot) return
  libraryVideoPreview.value = null
  const label = item.segment_index ? `镜头 ${item.segment_index} · V${item.version_no || 1}` : (item.label || '历史视频')
  await openVideoReferencePicker(shot, {
    source: {
      id: item.id,
      source_type: 'VIDEO',
      url: item.url,
      duration_seconds: item.duration_seconds,
      label,
    },
    time: 0,
  })
}
function locateLibraryShot(item) {
  const target = segments.value.find(shot => shot.id === item?.segment_id)
  if (!target) return
  libraryVideoPreview.value = null
  selectedShotId.value = target.id
  openWorkbenchStep('shots')
}
function confirmScriptAnalysis() {
  if (!segments.value.length) return analyzeScript()
  wb.ask('重新确认剧本', '将重新拆分本集剧本。当前分镜会先保存到历史版本。', analyzeScript)
}
async function reextractWorkbench(plan) {
  const id = episode.value.id
  const target = plan.planMode === 'duration' && plan.targetDuration ? plan.targetDuration : Number(targetDuration.value)
  const preferred = plan.planMode === 'speed'
    ? ({ 舒缓: 12, 标准: 8, 紧凑: 6, 快节奏: 4 }[plan.speed] || 8)
    : Number(segmentDuration.value)
  if (!Number.isInteger(target) || target < 4 || target > 600) {
    wb.error = '本集时长需在 4–600 秒之间'
    return
  }
  wb.modal = ''
  await run(() => storyApi.generateStoryboard(id, {
    directorStyle: plan.directorStyle,
    adaptive: plan.adaptive,
    targetDurationSeconds: target,
    segmentDurationSeconds: preferred,
  }))
}
function restoreWorkbenchPrompt(segment) {
  wb.ask('恢复默认提示词', '将当前编辑内容替换为本镜头已保存的提示词。', async () => { segmentDrafts.value[segment.id].videoPrompt = segment.video_prompt || segment.script_text || '' })
}
async function insertWorkbenchPresets(items) {
  const shotId = currentShot.value?.id
  const draft = segmentDrafts.value[shotId]
  if (!draft || !items.length) return
  const original = (draft.videoPrompt || '').trimEnd()
  const prefix = original ? `${original}\n` : ''
  draft.videoPrompt = prefix + items.map(([name, direction]) => `${name}：${direction}`).join('\n')
  wb.modal = ''
  wb.presetSelection = []
  notice.value = `已插入 ${items.length} 项镜头预设`
  await nextTick()
  if (currentShot.value?.id === shotId) shotPromptEditor.value?.[0]?.revealText(prefix.length)
}
async function toggleWorkbenchModelMenu(event) {
  const trigger = event.currentTarget
  wb.toggleMenu('model')
  if (wb.menu === 'model') {
    await nextTick()
    trigger?.parentElement?.querySelector('[aria-checked="true"]')?.focus()
  }
}
function onWorkbenchModelKeydown(event) {
  if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return
  const choices = [...event.currentTarget.querySelectorAll('[role="menuitemradio"]')]
  const index = choices.indexOf(document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
  event.preventDefault(); choices[next]?.focus()
}
async function selectWorkbenchModel(model) {
  const shot = currentShot.value
  const settings = shot && segmentSettings.value[shot.id]
  if (!settings || settings.modelName === model.model_name || savingVideoModelId.value) return
  const previous = {...settings}
  settings.modelName = model.model_name
  onModelChange(shot.id)
  wb.modal = ''
  savingVideoModelId.value = shot.id
  try {
    const updated = await storyApi.updateSegmentVideoSettings(shot.id, {modelName:settings.modelName,resolution:settings.resolution})
    shot.video_settings_json = updated.video_settings_json
  } catch (requestError) {
    Object.assign(settings, previous)
    error.value = requestError.message || '视频模型保存失败'
  } finally {
    savingVideoModelId.value = ''
  }
}
async function selectWorkbenchLibrary(item) {
  await wb.guard(async () => {
    const attached = await storyApi.attachWorkbenchAsset(episode.value.id, { id: item.sourceId || item.id, category: item.sourceCategory || item.category, variantId:item.variantId || null, kind: wb.assetKind })
    wb.assetMedia = attached; wb.modal = 'asset'
  })
}
function openWorkbenchImageEditor() { wb.imageEditor = { url: '', name: '未命名画布', kind: workbenchAssetKind.value, asset: null } }
async function saveWorkbenchImage(file) {
  const source = wb.imageEditor || {}
  const kind = source.kind || 'prop'
  wb.openAsset(kind, source.asset || null)
  if (!wb.assetName) wb.assetName = source.name || '画布图片'
  await wb.uploadAsset(file)
  if (wb.assetMedia) wb.imageEditor = null
  else source.saveError = wb.error || '图片保存失败，请重试'
}
async function workbenchImageAi(source) {
  wb.openAsset(source.kind || 'prop', source.aiMode==='generate'?null:source.asset || null)
  if(source.aiMode==='generate')wb.assetPrompt=''
  if (source.imageFile) await wb.uploadAsset(source.imageFile)
  if (wb.assetMedia) wb.imageEditor = null
  else if (wb.imageEditor) wb.imageEditor.saveError = wb.error || '参考图片保存失败，请重试'
}
function openWorkbenchAssetBatch() {
  wb.batchType = 'asset'; wb.batchAssetKind = workbenchAssetKind.value
  wb.batchAssets = workbenchAssets.value; wb.selected = wb.batchAssets.filter(item => !item.face_url && !item.url && !item.selectedScene?.reference_url).map(item => item.id || item.sceneKey)
  wb.modal = 'batch'
}
async function generateWorkbenchBatch(type) {
  if (type === 'asset') {
    if (wb.batchAssetKind === 'character' && agentPanel.value?.shortcutBusy) return
    const assets = wb.batchAssets.filter(item => wb.selected.includes(item.id || item.sceneKey))
    if (wb.batchAssetKind === 'character') {
      wb.modal = ''
      generateCharacterImages(assets)
      return
    }
    wb.ask('批量生成素材', `确认生成 ${assets.length} 个素材图片？费用由当前图片模型结算。`, async () => {
      for (const item of assets) {
        const kind = wb.batchAssetKind
        const prompt = item.description || item.name || item.location
        const job = await storyApi.workbenchMedia(episode.value.id, {operation:'image',name:item.name||item.location,prompt,aspectRatio:project.value.aspect_ratio,targetKind:kind,target:item.id || item.sceneKey,referenceVersionId:item.selectedScene?.id,idempotencyKey:crypto.randomUUID(),confirm:true})
        const result = await wb.waitJob(job)
        wb.openAsset(kind,item); wb.assetMedia = result; await wb.saveAsset()
        if (wb.error) throw new Error(wb.error)
      }
      wb.modal = ''; notice.value = '批量素材生成完成'
    })
    return
  }
  if (type === 'video') {
    const selected = segments.value.filter(item => wb.selected.includes(item.id))
    if (!selected.length) return
    if (needsVideoPromptSave(selected, () => generateWorkbenchBatch(type))) return
    wb.modal = ''
    for (const item of selected) { if (wb.modelName) { segmentSettings.value[item.id].modelName = wb.modelName; onModelChange(item.id) } }
    // Each provider request retains its existing cost review and immutable snapshot.
    await openVideoConfirmation(selected[0], selected.slice(1))
  } else {
    const selected = segments.value.filter(item => wb.selected.includes(item.id))
    wb.ask('批量生成图片', `确认生成 ${selected.length} 个${type === 'position' ? '站位图' : '分镜图'}？费用由当前图片模型结算。`, async () => {
      for (const segment of selected) {
        if (type === 'frame') {
          const settings = frameSettings.value[segment.id]
          if (!settings?.modelName) throw new Error('当前没有可用的图片模型')
          await wb.waitJob(await storyApi.regenerateSegment(segment.id,false,{...settings,append:true}))
          continue
        }
        const job = await storyApi.workbenchMedia(episode.value.id, { operation: 'image', segmentId: segment.id, prompt: `俯视站位图，标注人物站位关系。${segmentDrafts.value[segment.id].videoPrompt}`, aspectRatio: project.value.aspect_ratio, targetKind: 'position', target: segment.id, idempotencyKey: crypto.randomUUID(), confirm: true })
        const result = await wb.waitJob(job)
        await storyApi.bindWorkbenchImage(episode.value.id,segment.id,{kind:type,mediaId:result.id}); await wb.loadDocument()
      }
      await load(); wb.modal = ''; notice.value = '批量图片生成完成'
    })
  }
}
const shotImageUpload = ref(null)
let shotImageUploadTarget = null
const shotFramePicker = ref(null)
const selectingLibraryFrame = ref(false)
const imagePickerBusy = computed(() => Boolean(bindingSceneId.value || selectingLibraryFrame.value))
const selectedLibrarySceneUrl = computed(() =>
  availableScenes.value.find(scene => scene.id === scenePicker.value?.versionId)?.reference_url || '')

function closeImagePicker() {
  if (imagePickerBusy.value) return
  closeScenePicker()
  shotFramePicker.value = null
}

function selectLibraryImage(item) {
  if (scenePicker.value) {
    return item.category === 'scene' ? applyScenePickerSelection(item.id) : applyScenePickerSelection('', item.media_id)
  }
  return selectShotFrameFromLibrary(item)
}

function shotImageTarget(segment, kind) {
  return { segmentId: segment.id, episodeId: segment.episode_id, projectId: segment.project_id, kind, expectedUrl: segment.frame_url || '' }
}
function openShotFrameLibrary(segment) {
  shotFramePicker.value = { ...shotImageTarget(segment, 'frame'), error: '' }
}
async function selectShotFrameFromLibrary(item) {
  const target = shotFramePicker.value
  if (!target || selectingLibraryFrame.value) return
  const segment = segments.value.find(shot => shot.id === target.segmentId)
  const existing = shotImages(segment).find(image => image.url === item.url)
  if (existing) {
    if (currentShot.value?.id === target.segmentId) selectedShotImageNumber.value = existing.number
    shotFramePicker.value = null
    return
  }
  selectingLibraryFrame.value = true
  target.error = ''
  try {
    await saveWorkbenchShotFrame(target, item.media_id)
    shotFramePicker.value = null
  } catch (reason) { target.error = reason.message }
  finally { selectingLibraryFrame.value = false }
}
function chooseWorkbenchShotImage(segment, kind) {
  shotImageUploadTarget = shotImageTarget(segment, kind)
  shotImageUpload.value.click()
}
async function uploadWorkbenchShotImage(event) {
  const file = event.target.files[0], target = shotImageUploadTarget
  event.target.value = ''
  shotImageUploadTarget = null
  if (!file || !target) return
  await wb.guard(async () => {
    const media = await storyApi.uploadMedia(file, 'segment_custom_reference', target.projectId)
    if (target.kind === 'frame') {
      await saveWorkbenchShotFrame(target, media.id)
    } else {
      await storyApi.bindWorkbenchImage(target.episodeId, target.segmentId, { kind: target.kind, mediaId: media.id })
      if (episode.value?.id === target.episodeId) {
        await wb.loadDocument()
        notice.value = '镜头图片已保存'
      }
    }
  })
}
function deleteWorkbenchShotFrame(segment) {
  const target = shotImageTarget(segment, 'frame')
  const image = selectedShotImage.value
  if (!image) return
  wb.ask('删除分镜图', `从镜头 ${wb.shotLabel(segment)} 中移除分镜图 ${image.number}？`, () => saveWorkbenchShotFrame(target, null, image), true)
}
function applyWorkbenchShotFrameUpdate(segment, updated, removedImage = null) {
  segment.shot_images = updated.shot_images
  segment.frame_url = updated.frame_url
  segment.frame_review_status = updated.frame_review_status
  segment.provider_metadata_json = updated.provider_metadata_json
  segment.video_settings_json = updated.video_settings_json
  segment.video_prompt = updated.video_prompt
  const settings = segmentSettings.value[segment.id]
  if (!settings) return
  const saved = updated.video_settings_json || {}
  settings.useCurrentFrame = Boolean(saved.use_current_frame ?? saved.useCurrentFrame
    ?? (updated.frame_url && settings.useCurrentFrame))
  settings.shotImageReferenceIds = saved.shot_image_reference_ids ?? saved.shotImageReferenceIds ?? []
  if (removedImage) clearPromptFrameRoleForKey(settings, shotImageKey(removedImage))
  if (!updated.frame_url) clearPromptFrameRoleForKey(settings, 'current')
  for (const role of ['first', 'last']) {
    const image = shotImages(segment).find(item => shotImageKey(item) === settings[`${role}FrameKey`])
    if (image) settings[`${role}FrameUrl`] = image.url
  }
}

async function saveWorkbenchShotFrame({ episodeId, segmentId, expectedUrl }, mediaId, removedImage = null, mediaUrl = '') {
  const settings = segmentSettings.value[segmentId]
  const changes = removedImage?.number === 1 ? { mediaId: null, expectedUrl }
    : removedImage ? { removeImageId: removedImage.media_id }
    : { ...(mediaId ? { mediaId } : { mediaUrl }), append: true, useCurrentFrame: Boolean(settings?.useCurrentFrame) }
  const updated = await storyApi.bindWorkbenchImage(episodeId, segmentId, { kind: 'frame', ...changes })
  const segment = segments.value.find(item => item.id === segmentId)
  if (!segment) return
  applyWorkbenchShotFrameUpdate(segment, updated, removedImage)
  const draft = segmentDrafts.value[segmentId]
  if (removedImage && draft) draft.videoPrompt = removeShotImageMention(draft.videoPrompt, removedImage.number)
  if (!removedImage && currentShot.value?.id === segmentId) {
    selectedShotImageNumber.value = segment.shot_images?.find(image => (mediaId ? image.media_id === mediaId : image.url === mediaUrl))?.number ?? 1
  }
  notice.value = mediaId || mediaUrl ? '分镜图已添加' : '分镜图已移除'
}
function exportWorkbenchDialogue() {
  const text=segments.value.filter(item=>String(item.dialogue||'').trim()).map(item=>`镜头 ${wb.shotLabel(item)}\n${String(item.dialogue).trim()}`).join('\n\n')
  if(!text){notice.value='当前剧集暂无台词';return}
  const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'})),link=document.createElement('a')
  link.href=url;link.download=`${project.value.title}-${episode.value.title}-台词.txt`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
function useWorkbenchVoice(segment, character) {
  const voice = wb.data.voices?.[character.id]
  if (!voice?.url) { wb.openVoice(character); return }
  const settings = segmentSettings.value[segment.id]
  if (settings.modelName !== 'AutoDL-MiniMax-H3' || settings.continuityMode === 'STRICT_FIRST_FRAME') {
    error.value = '角色参考音频需使用 AutoDL H3 普通参考模式'
    return
  }
  wb.ask('采用角色参考音频', '将启用 H3 参考音频工作流。该工作流稳定性较低，确认后会把此音频与当前画面一起提交。', async () => {
    const next = JSON.parse(JSON.stringify(wb.data)); next.shotAssets ||= {}; next.shotAssets[segment.id] ||= {}
    const ids = next.shotAssets[segment.id].voiceIds || []
    next.shotAssets[segment.id].voiceIds = [...new Set([...ids, character.id])].slice(0,3)
    await wb.persist(next)
    notice.value = '角色参考音频已加入当前镜头'
  })
}
function closeStudioOverlay(event) {
  if(event.key!=='Escape'||event.defaultPrevented)return
  if(videoHistory.value){if(!videoEdit.value?.saving)closeVideoHistory();return}
  if(videoReferencePicker.value){if(!videoReferencePicker.value.saving)closeVideoReferencePicker();return}
  if(continuityFramePicker.value){if(!continuityFramePicker.value.saving)closeContinuityFramePicker();return}
  if(customReferenceUploader.value){if(!customReferenceUploader.value.uploading)customReferenceUploader.value=null;return}
  if(frameConfirmation.value){frameConfirmation.value=null;return}
  if(videoConfirmation.value){videoConfirmation.value=null;return}
  if(stylePicker.value){closeStylePicker();return}
  if(scenePicker.value||shotFramePicker.value){closeImagePicker();return}
  if(castPicker.value){castPicker.value=null;return}
  if(segmentCharacterPicker.value){segmentCharacterPicker.value=null;return}
  if(segmentRemoval.value){if(!segmentRemoval.value.saving)segmentRemoval.value=null;return}
  if(segmentMerge.value){if(!segmentMerge.value.saving)segmentMerge.value=null;return}
}
onMounted(()=>document.addEventListener('keydown',closeStudioOverlay))
onBeforeUnmount(()=>document.removeEventListener('keydown',closeStudioOverlay))
function closeWorkbenchMenus(event) {
  if (!event.target.closest('[data-wb-menu],.wb-prop-picker,.story-select__menu.is-workbench')) wb.menu = ''
}
onMounted(() => document.addEventListener('pointerdown', closeWorkbenchMenus))
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeWorkbenchMenus))

watchEffect(() => {
  const value = episode.value
  if (!value || value.id !== route.params.episodeId) {
    creativeAgentContext.value = null
    return
  }
  const shot = ['shots','stage3d'].includes(activeStep.value) ? currentShot.value : null
  const shotLabel = shot ? `镜头 ${wb.shotLabel(shot)}` : ''
  const episodeTitle = value.title || `第${value.episode_no}集`
  creativeAgentContext.value = {
    episodeId: value.id, projectId: project.value.id, segmentId: shot?.id || null, stage3d: activeStep.value === 'stage3d',
    scriptDraft: scriptDraft.value, sourcePrompt: shot ? storyboardPromptText(shot) : '',
    shotSettings: shot && segmentSettings.value[shot.id] ? aiWriterSegmentContext(shot) : undefined,
    shotLayout: value.segments.map(item => `${item.id}:${item.scene_key || item.scene_order || item.location}`).join('|'),
    projectTitle: project.value.title, episodeTitle, shotLabel,
    sceneName: shot?.scene?.name || [shot?.location, shot?.time_of_day].filter(Boolean).join(' '),
    castNames: shot?.characters?.map(character => character.look_name
      ? `${character.extracted_name}（${character.look_name}）` : character.extracted_name).join('、') || '',
    label: [project.value.title, episodeTitle, shotLabel].filter(Boolean).join(' · '),
  }
})

async function syncAgentWorkspace(event) {
  const action = event.detail
  if (action?.tool === 'set_project_aspect_ratio') {
    if (action.projectId !== project.value.id) return
    try {
      await Promise.all([refreshEpisodeInPlace(), wb.loadDocument()])
    } catch (reason) { error.value = reason.message }
    return
  }
  if (action?.episodeId !== episode.value?.id) return
  const id = action.episodeId
  if (action.tool === 'storyboard' || action.tool === 'insert_shots') {
    const script = scriptDraft.value !== episode.value.script ? scriptDraft.value : null
    const drafts = segments.value.filter(segmentDraftChanged).map(item => [item.id, segmentDrafts.value[item.id]])
    await load()
    if (route.params.episodeId !== id) return
    if (script !== null) scriptDraft.value = script
    for (const [segmentId, draft] of drafts) {
      if (segmentDrafts.value[segmentId]) segmentDrafts.value[segmentId] = draft
    }
    return
  }
  const scriptBefore = episode.value.script
  const batchPromptsBefore = action.tool === 'rewrite_shot_prompts'
    ? new Map(segments.value.map(item => [item.id, item.video_prompt])) : null
  const segment = segments.value.find(item => item.id === action.segmentId)
  const promptBefore = segment?.video_prompt
  const framingBefore = segment?.framing
  const angleBefore = segment?.camera_angle
  try {
    await refreshEpisodeInPlace()
    if (route.params.episodeId !== id) return
    if (action.tool === 'regroup_shots') sceneFilter.value = ''
    if (action.tool === 'scene' && action.reviewStatus === 'ACCEPTED') await wb.loadDocument()
    if (route.params.episodeId !== id) return
    if (action.tool === 'apply_script' && scriptDraft.value === (scriptBefore || '')) scriptDraft.value = episode.value.script
    if (batchPromptsBefore) {
      for (const item of segments.value) {
        const draft = segmentDrafts.value[item.id]
        if (draft && draft.videoPrompt === batchPromptsBefore.get(item.id)) draft.videoPrompt = item.video_prompt
      }
    }
    if (action.tool === 'apply_shot_prompt' && segment && segmentDrafts.value[segment.id]) {
      const draft = segmentDrafts.value[segment.id]
      if (draft.videoPrompt === promptBefore || storyboardPromptText(segment) === action.sourcePrompt) draft.videoPrompt = segment.video_prompt
      if (draft.framing === framingBefore) draft.framing = segment.framing
      if (draft.cameraAngle === angleBefore) draft.cameraAngle = segment.camera_angle
    }
    const addedFrame = ['shot_image', 'add_shot_image'].includes(action.tool) || action.tool === 'scene' && action.segmentId
    if ((action.tool === 'apply_shot_prompt' || addedFrame) && segment) {
      const settings = segmentSettings.value[segment.id]
      const saved = segment.video_settings_json || {}
      if (settings) {
        if (typeof saved.use_current_frame === 'boolean') settings.useCurrentFrame = saved.use_current_frame
        settings.shotImageReferenceIds = saved.shot_image_reference_ids ?? saved.shotImageReferenceIds ?? []
      }
    }
    if (addedFrame && currentShot.value?.id === action.segmentId) {
      shotImageTab.value = 'frame'
      selectedShotImageNumber.value = segment?.shot_images?.find(image => image.url === action.asset?.url)?.number ?? 1
    }
  } catch (reason) { error.value = reason.message }
}
onMounted(() => window.addEventListener('story:agent-updated', syncAgentWorkspace))
onBeforeUnmount(() => {
  window.removeEventListener('story:agent-updated', syncAgentWorkspace)
  creativeAgentContext.value = null
})
</script>

<template>
  <main class="studio-page production-workbench" :class="`workbench-${activeStep}`" @keydown.capture="filmKeyboard">
    <header class="workbench-topbar">
      <div class="workbench-project"><button type="button" aria-label="返回我的项目" @click="router.push({ name: 'projects' })"><WorkbenchIcon name="back" /></button><strong>{{ project.title || '短剧项目' }}</strong><span v-if="activeStep === 'script' && (project.episodes?.length || 0) > 1" class="workbench-all-episodes">全部剧集</span><StorySelect v-else-if="(project.episodes?.length || 0) > 1" :model-value="episode?.id || ''" :options="(project.episodes || []).filter(Boolean).map(item => ({ value: item.id, label: item.title || `第 ${item.episode_no} 集` }))" aria-label="切换剧集" @update:model-value="router.push({ name: 'studio', params: { episodeId: $event }, query: { step: activeStep } })" /></div>
      <nav class="workbench-steps" aria-label="制作步骤"><button v-for="step in workbenchSteps" :key="step.key" :class="{ active: activeStep === step.key }" :aria-current="activeStep === step.key ? 'step' : undefined" type="button" @click="openWorkbenchStep(step.key)"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="step.icon" /></svg>{{ step.label }}</button></nav>
      <div class="workbench-account"><button class="workbench-recharge" type="button" @click="openAiSettings">AI 接口</button><ThemeToggle /><CreatorAccount compact :tenant-name="creatorProfile.tenant_name" @logout="logout" /></div>
    </header>

    <StoryLoading v-if="loading" compact class="studio-loading-character" message="正在加载制作数据" />
    <div v-else-if="!episode" class="fatal-state"><h1>无法打开项目</h1><p>{{ error }}</p><button type="button" @click="load({ showLoading: true })">重试</button></div>
    <div v-else class="studio-shell">
      <section class="studio-workspace">
        <Transition name="studio-toast" mode="out-in" appear>
          <div v-if="error" :key="`error:${error}`" class="studio-alert error" role="alert"><span class="studio-alert__icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 7v6m0 4h.01M10.3 3.5 2.6 17a2 2 0 0 0 1.74 3h15.32A2 2 0 0 0 21.4 17L13.7 3.5a2 2 0 0 0-3.4 0Z" /></svg></span><p>{{ error }}</p><button type="button" aria-label="关闭提示" @click="error = ''"><StoryCloseIcon /></button></div>
          <div v-else-if="notice && !jobRunning" :key="`notice:${notice}`" class="studio-alert" :class="addingSegmentAfterId ? 'pending' : 'success'" role="status" :aria-live="addingSegmentAfterId ? 'polite' : 'assertive'"><span class="studio-alert__icon" aria-hidden="true"><i v-if="addingSegmentAfterId" class="studio-alert__spinner"></i><svg v-else viewBox="0 0 24 24"><path d="m5 12 4.2 4.2L19 6.5" /></svg></span><p>{{ notice }}</p><button type="button" aria-label="关闭提示" @click="notice = ''"><StoryCloseIcon /></button></div>
        </Transition>

        <div v-if="comicPreparationPending" class="shot-model-notice" role="status">
          <span>{{ comicPreparation.message || '正在准备漫画' }}</span><progress :value="comicPreparation.progress || 0" max="100" aria-label="漫画解析进度"></progress>
        </div>
        <div v-else-if="comicPreparation?.status === 'FAILED'" class="shot-model-notice" role="alert">
          <span>{{ comicPreparation.error_message || '漫画解析失败' }}</span><button type="button" @click="retryComicPreparation">重试漫画解析</button>
        </div>

        <template v-if="activeStep === 'script'">
          <header class="workspace-header workbench-script-heading">
            <h1>项目设置</h1>
            <WorkbenchProjectOptions :ratio="project.aspect_ratio" :ratio-options="projectAspectOptions"
              :aspect-saving="savingProjectAspect" :style-name="currentStyle?.style_name" :style-image="currentStyle?.reference_url"
              @update:ratio="updateProjectAspectRatio" @select-style="openStylePicker" />
          </header>
          <div class="workbench-script-layout">
            <div class="workbench-script-sidebar">
              <WorkbenchCoverPanel :poster="latestCoverPoster" :project-cover="project.cover_url" :output="completedExport"
                :fallback-frame="segments[0]?.frame_url" @preview="imagePreview = $event" @design="openCoverDesigner" />
              <aside class="workbench-directory">
                <header>
                  <strong>剧本正文</strong>
                  <button type="button" aria-label="＋ 新建剧集" @click="wb.newEpisode"><WorkbenchIcon name="plus" /><span>新建剧集</span></button>
                </header>
                <button :class="{ active: scriptOverview }" type="button" @click="router.replace({ query: { ...route.query, view: 'overview' } })">
                  <WorkbenchIcon name="file" /><span>剧本总览</span>
                </button>
                <template v-for="item in project.episodes?.length ? project.episodes : [episode]" :key="item.id">
                  <button :class="{ active: !scriptOverview && item.id === episode.id }" type="button"
                    @click="item.id === episode.id ? focusScriptScene({ location: '' }) : router.push({ name: 'studio', params: { episodeId: item.id }, query: { step: 'script' } })">
                    <WorkbenchIcon name="file" /><span>{{ item.title || `第${item.episode_no}集` }}</span>
                    <small v-if="item.status === 'APPROVED' || (item.id === episode.id && segments.length)">已确认</small>
                  </button>
                  <template v-if="!scriptOverview && item.id === episode.id">
                    <button v-for="group in sceneGroups" :key="group.sceneKey" class="workbench-directory-scene" type="button" @click="focusScriptScene(group)">
                      • 场次 {{ group.sceneOrder }} · {{ group.location }}
                    </button>
                  </template>
                </template>
                <button type="button" :aria-expanded="showPlan" @click="showPlan = !showPlan">时长与拆分设置 {{ showPlan ? '−' : '+' }}</button>
                <button v-if="!scriptOverview && segments.length" type="button" :disabled="jobRunning" :aria-pressed="scriptMode === 'AI_CREATE'"
                  @click="scriptMode = scriptMode === 'AI_CREATE' ? 'IMPORT' : 'AI_CREATE'">{{ scriptMode === 'AI_CREATE' ? '返回剧本' : 'AI 创作' }}</button>
              </aside>
            </div>
            <section class="workbench-script-content">
              <header class="workbench-script-controls">
                <h2>{{ scriptOverview ? '剧本总览' : episode.title || `第 ${episode.episode_no} 集` }}</h2>
                <button v-if="!scriptOverview" type="button" @click="wb.openHistory('script')"><WorkbenchIcon name="history" />历史版本</button>
              </header>
              <article v-if="scriptOverview" class="wb-script-overview" aria-label="剧本总览"><p v-if="originalIdea && episode.script" class="wb-script-overview-text">{{ episode.script }}</p><template v-else><p>【剧本】<br />{{ project.title }}</p><p>【剧情概述】<br />{{ project.summary || '暂无剧情概述' }}</p><p>【人物介绍】<br /><template v-for="item in projectCast" :key="item.id">{{ item.extracted_name }}：{{ item.description || roleLabel(item.role_type) }}<br /></template></p></template></article><template v-else>
          <div v-if="!segments.length" class="mode-switch"><button :class="{ active: scriptMode === 'IMPORT' }" type="button" @click="scriptMode = 'IMPORT'">导入现有剧本</button><button :class="{ active: scriptMode === 'AI_CREATE' }" type="button" @click="scriptMode = 'AI_CREATE'">从角色库 AI 创作</button></div>

          <div v-if="scriptMode === 'IMPORT'" class="script-stage">
            <div class="script-editor-panel">
              <div class="panel-heading"><span>剧本内容</span><small>{{ [...scriptDraft].length.toLocaleString() }} 字</small></div>
              <textarea v-model="scriptDraft" aria-label="剧本正文" placeholder="粘贴完整剧本，AI 将识别角色、场景和对白，并按所选时长拆分分镜。"></textarea>
              <div class="editor-actions"><span class="workbench-script-meta">{{ sceneGroups.length }} 个场次 · {{ [...scriptDraft].length.toLocaleString() }} 字 · {{ scriptDraft === episode.script ? '草稿已保存' : '尚未保存' }}</span><button type="button" :disabled="!scriptDraft.trim() || scriptDraft === episode.script || jobRunning" @click="saveScript">保存草稿</button><button class="primary" :disabled="!scriptDraft.trim() || !durationPlanValid || jobRunning" type="button" @click="confirmScriptAnalysis">{{ segments.length ? '重新确认剧本' : '确认并拆分剧本' }}</button></div>
            </div>
            <aside v-if="showPlan" class="duration-panel"><h3>{{ targetDuration }} 秒 · 预计 {{ plannedSegmentCount || '—' }} 个分镜</h3><div class="target-duration-options"><button v-for="item in [30,60,90]" :key="item" :class="{ active: targetDuration === item }" type="button" @click="targetDuration = item">{{ item }} 秒</button></div><section class="segment-duration-control"><span>建议平均时长</span><div><button v-for="item in [5,8,10,12,15]" :key="item" :class="{ active: segmentDuration === item }" type="button" @click="segmentDuration = item">{{ item }} 秒</button></div></section><label>指定分镜数（可选）<input v-model.number="customSegmentCount" type="number" :min="minCustomSegmentCount" :max="maxCustomSegmentCount" step="1" placeholder="AI 自动决定" /></label><p class="duration-panel-hint">AI 会按剧情在 4–15 秒间自由搭配，每段时间可继续修改</p><label>自定义总时长<input v-model.number="targetDuration" type="number" min="4" max="600" step="1" /></label><small v-if="!durationPlanValid">总时长需在 4–600 秒之间</small></aside>
          </div>

          <div v-else class="ai-script-stage">
            <div class="story-brief-panel"><div class="panel-heading"><span>故事要求</span></div><textarea v-model="storyBrief" placeholder="填写故事类型、主要冲突、转折、结局和情绪节奏。"></textarea><div class="editor-actions"><span>角色 {{ selectedVersionIds.length ? `已选 ${selectedVersionIds.length} 个` : '未选择' }}</span><label class="inline-segment-count"><span>分镜数</span><input v-model.number="customSegmentCount" type="number" :min="minCustomSegmentCount" :max="maxCustomSegmentCount" step="1" placeholder="AI 自动" /><small>每段自动 4–15 秒</small></label><button class="primary" :disabled="!storyBrief.trim() || !durationPlanValid || jobRunning" type="button" @click="confirmScriptCreation">生成分镜</button></div></div>
            <aside class="cast-picker"><div class="panel-heading"><span>角色库（可选）</span><button type="button" @click="router.push({ name: 'characters', query: { project: project.id } })">管理角色库</button></div><button v-for="version in lockedVersions" :key="version.id" :class="{ active: selectedVersionIds.includes(version.id) }" type="button" @click="toggleVersion(version.id)"><img v-if="version.face_url" :src="version.face_url" alt="" /><span v-else>{{ version.characterName.slice(0,1) }}</span><div><strong>{{ version.characterName }}</strong><small>第 {{ version.version_no }} 版 · {{ roleLabel(version.role_type) }}</small></div><i>✓</i></button><p v-if="!lockedVersions.length">暂无可用角色版本。</p></aside>
          </div>


              </template>
            </section>
          </div>
        </template>

        <template v-else-if="activeStep === 'assets'">
          <header class="workbench-toolbar"><div class="workbench-toolbar-start"><StorySelect v-model="sceneFilter" :options="sceneFilterOptions" aria-label="筛选场次" /><nav class="workbench-asset-tabs" aria-label="资料库类型"><button v-for="tab in [{key:'characters',label:'角色',count:projectCast.length},{key:'scenes',label:'场景',count:workbenchScenes.length},{key:'props',label:'道具',count:wb.props.length},{key:'frames',label:'分镜图',count:filteredLibraryFrames.length},{key:'videos',label:'分镜视频',count:filteredLibraryVideos.length}]" :key="tab.key" :class="{ active: assetTab === tab.key }" type="button" @click="assetTab = tab.key"><span>{{ tab.label }}</span><small>{{ tab.count }}</small></button></nav></div><div class="workspace-header-actions"><template v-if="!isMediaLibraryTab"><button type="button" @click="wb.modal = 'reextract'" aria-label="↶ 重新提取"><WorkbenchIcon name="reset" /><span>重新提取</span></button><button type="button" @click="openWorkbenchAssetBatch" aria-label="☷ 批量生成"><WorkbenchIcon name="batch" /><span>批量生成</span></button><button type="button" @click="openWorkbenchImageEditor">画布编辑</button></template><template v-else><nav class="wb-tabs" aria-label="资料范围"><button :class="{ active: libraryProjectOnly }" type="button" @click="libraryProjectOnly = true">本项目</button><button :class="{ active: !libraryProjectOnly }" type="button" @click="libraryProjectOnly = false">全部项目</button></nav><button class="asset-favorite-filter" type="button" :aria-pressed="libraryFavoritesOnly" @click="libraryFavoritesOnly = !libraryFavoritesOnly">收藏</button>
                <input v-model="librarySearch" class="wb-library-search" type="search" :placeholder="assetTab === 'videos' ? '搜索镜头、模型或提示词' : '搜索镜头或场景'" aria-label="搜索资料库" /></template></div></header>
          <p v-if="!isMediaLibraryTab" class="workbench-style-label">● 风格：{{ currentStyle?.style_name || '未指定风格' }}</p>
          <WorkbenchMediaLibraryGrid v-if="assetTab === 'frames'" :wb="wb" kind="frame" :items="filteredLibraryFrames" :favorites-only="libraryFavoritesOnly"
            :shots="segments" :current-shot="currentShot" :episode-id="episode?.id || ''" :loading="libraryMediaLoading" :busy="referencingLibraryItem"
            @preview="item => imagePreview = { src: item.url, title: item.title || '分镜图', meta: item.location || item.project_title || '' }"
            @edit="item => wb.imageEditor = { asset: null, kind: 'scene', url: item.url, name: item.title || '分镜图' }"
            @reference="referenceLibraryFrameToShot" @locate="locateLibraryShot" />
          <WorkbenchMediaLibraryGrid v-else-if="assetTab === 'videos'" :wb="wb" kind="video" :items="filteredLibraryVideos" :favorites-only="libraryFavoritesOnly"
            :shots="segments" :current-shot="currentShot" :episode-id="episode?.id || ''" :loading="libraryMediaLoading" :busy="referencingLibraryItem"
            @preview="item => libraryVideoPreview = item"
            @reference="referenceLibraryVideoToShot" @locate="locateLibraryShot" />
          <WorkbenchAssetGrid v-else :wb="wb" :items="workbenchAssets" :kind="workbenchAssetKind"
            @generate-character="generateCharacterImages([$event])" :generation-busy="agentPanel?.shortcutBusy" @preview-look="look => imagePreview={src:look.face_url,title:look.name,meta:'角色三视图'}" />
        </template>

        <template v-else-if="activeStep === 'shots'">
          <div v-if="wb.importUndoId" class="wb-undo-import" role="status">分镜已导入<button type="button" :disabled="wb.busy" @click="wb.undoImport">撤销导入</button></div><header class="workspace-header shot-workspace-header">
            <div class="workspace-header-actions">
              <button type="button" :disabled="!segments.length || !wb.ready" @click="storyboardPreviewOpen = true"><WorkbenchIcon name="play" /><span>分镜预演</span></button>
              <button type="button" :disabled="!segments.length" @click="copyEpisodeStoryboard"><WorkbenchIcon name="copy" /><span>复制整集分镜</span></button>
              <button type="button" :disabled="jobRunning" @click="wb.modal = 'reextract'" aria-label="↶ 重新提取分镜脚本"><WorkbenchIcon name="reset" /><span>重新提取分镜脚本</span></button>
              <button type="button" @click="wb.modal = 'import'" aria-label="⇧ 导入分镜脚本"><WorkbenchIcon name="import" /><span>导入分镜脚本</span></button>
              <button type="button" @click="wb.openHistory('shots')" aria-label="◷ 历史版本"><WorkbenchIcon name="history" /><span>历史版本</span></button>
              <div class="wb-menu-wrap" data-wb-menu><button type="button" :aria-expanded="wb.menu === 'batch'" @click="wb.toggleMenu('batch')" aria-label="☷ 批量生成 ﹀"><WorkbenchIcon name="batch" /><span>批量生成</span><WorkbenchIcon name="chevron" /></button><div v-if="wb.menu === 'batch'" class="wb-menu" role="menu"><button v-for="item in [{key:'video',label:'视频'},{key:'frame',label:'分镜图'},{key:'position',label:'站位图'}]" :key="item.key" type="button" role="menuitem" @click="wb.openBatch(item.key)">{{ item.label }}</button></div></div>
            </div>
            <WorkbenchProjectOptions :ratio="project.aspect_ratio" :ratio-options="projectAspectOptions"
              :aspect-saving="savingProjectAspect" :style-name="currentStyle?.style_name" :style-image="currentStyle?.reference_url"
              @update:ratio="updateProjectAspectRatio" @select-style="openStylePicker" />
          </header>

          <div v-if="!segments.length" class="empty-stage">
            <h2>{{ splittingScript ? '正在拆分剧本' : scriptDraft.trim() ? '剧本已就绪' : '请先填写剧本' }}</h2>
            <button v-if="!splittingScript && scriptDraft.trim()" class="primary" type="button" :disabled="jobRunning" @click="confirmInitialStoryboard">生成分镜</button>
            <button v-else-if="!splittingScript" type="button" @click="openWorkbenchStep('script')">返回项目设置</button>
          </div>
          <div v-else-if="!videoOptions.models?.length" class="shot-model-notice" role="status"><span>尚未配置视频模型</span><button type="button" class="ai-settings-link" @click="openAiSettings">配置 AI 接口</button></div>
          <div v-if="!episode.generation_gate?.ready" class="shot-gate"><strong>生成帧前还需完成</strong><span v-for="reason in episode.generation_gate?.reasons" :key="reason">{{ reason }}</span></div>

          <section v-if="segments.length" class="workbench-shot-stage"><aside v-if="currentShot" class="workbench-shot-assets"><h2>镜头号 {{ wb.shotLabel(currentShot) }}</h2><section><header><h3>出镜角色</h3><button type="button" aria-label="添加出镜角色" @click="openSegmentCharacterPicker(currentShot)"><WorkbenchIcon name="plus" /></button></header><article v-for="character in currentShot.characters || []" :key="character.id" class="wb-shot-character"><img v-if="character.face_url" :src="character.face_url" alt="" /><b v-else>{{ (character.extracted_name || '角').slice(0,1) }}</b><button class="wb-shot-character-name" type="button" :title="character.extracted_name" @click="openSegmentCharacterPicker(currentShot)"><span>{{ character.extracted_name }}</span><WorkbenchIcon name="chevron" /></button><button class="wb-shot-character-remove" type="button" :aria-label="`移除${character.extracted_name}`" @click="removePromptCharacterReference(currentShot, character)"><WorkbenchIcon name="trash" /></button><button class="wb-shot-character-voice" type="button" @click="wb.openVoice(character)"><WorkbenchIcon name="play" /><span>{{ wb.data.voices?.[character.id]?.name || '选择音色' }}</span></button><button v-if="wb.data.voices?.[character.id]?.url" class="wb-shot-character-audio" type="button" @click="useWorkbenchVoice(currentShot,character)">{{ wb.data.shotAssets?.[currentShot.id]?.voiceIds?.includes(character.id) ? '已引用音频' : '引用音频' }}</button></article><button v-if="!currentShot.characters?.length" type="button" @click="openSegmentCharacterPicker(currentShot)">选择角色</button></section>
            <section class="wb-shot-previz-card">
              <header>
                <h3>{{ shotImageTabLabel }}</h3>
                <div class="wb-menu-wrap wb-shot-image-header-actions" data-wb-menu
                  @keydown.esc.stop="$event.currentTarget.querySelector('[aria-expanded=true]')?.focus(); wb.menu = ''">
                  <button v-if="shotImageTab === 'frame'" class="wb-shot-image-add" type="button" aria-label="新增分镜图"
                    aria-haspopup="menu" :aria-expanded="wb.menu === 'add-shot-image'" :disabled="shotImageBusy"
                    @click="wb.toggleMenu('add-shot-image')"><WorkbenchIcon name="plus" /><span>新增</span></button>
                  <div v-if="shotImageTab === 'frame' && wb.menu === 'add-shot-image'" class="wb-menu" role="menu" aria-label="新增分镜图">
                    <button type="button" role="menuitem" :disabled="shotImageBusy" @click="wb.menu = ''; chooseWorkbenchShotImage(currentShot, 'frame')">上传图片</button>
                    <button type="button" role="menuitem" :disabled="shotImageBusy" @click="wb.menu = ''; openShotFrameLibrary(currentShot)">从资产库添加</button>
                  </div>
                  <button type="button" aria-label="更多分镜图片" aria-haspopup="menu" :aria-expanded="wb.menu === 'shot-images'" @click="wb.toggleMenu('shot-images')">···</button>
                  <div v-if="wb.menu === 'shot-images'" class="wb-menu" role="menu">
                    <button type="button" role="menuitem" @click="shotImageTab = shotImageTab === 'frame' ? 'position' : 'frame'; wb.menu = ''">
                      {{ shotImageTab === 'frame' ? '站位图' : '返回分镜图' }}
                    </button>
                  </div>
                </div>
              </header>
              <div class="wb-shot-previz">
                <button class="wb-shot-previz-preview" type="button" :aria-label="`查看${shotImageTabLabel}`" :disabled="!shotImageUrl"
                  :draggable="shotImageTab === 'frame' && Boolean(shotImageUrl) && !shotImageBusy"
                  :title="shotImageTab === 'frame' && shotImageUrl ? '拖到提示词引用分镜图' : undefined"
                  @dragstart="startShotImageDrag" @dragend="draggingShotImage = false"
                  @click="imagePreview = { src: shotImageUrl, title: shotImageTabLabel }">
                  <img v-if="shotImageUrl" :src="shotImageUrl" :alt="shotImageTabLabel" draggable="false" />
                </button>
                <button v-if="shotImageTab === 'frame' && selectedShotImage" type="button"
                  class="wb-shot-image-usage wb-shot-image-reference" :data-usage="selectedShotImageUsage"
                  :aria-pressed="selectedShotImageUsage !== 'preview'" aria-label="引用分镜图"
                  :title="selectedShotImageUsage === 'preview' ? '引用分镜图' : '取消引用分镜图'"
                  :disabled="shotImageBusy || Boolean(savingShotImageReference)"
                  @click="setShotImageReference(currentShot, selectedShotImageUsage === 'preview', selectedShotImage.number)">
                  {{ selectedShotImageUsage === 'preview' ? '引用分镜图' : shotImageUsageLabels[selectedShotImageUsage] }}
                </button>
                <div class="wb-shot-previz-actions" :class="{ 'is-frame': shotImageTab === 'frame' }">
                  <button v-if="shotImageTab === 'frame'" type="button" aria-label="从库里添加" title="从库里添加"
                    :disabled="shotImageBusy" @click="openShotFrameLibrary(currentShot)"><WorkbenchIcon name="image" /></button>
                  <button type="button" :aria-label="shotImageGenerateLabel" :title="shotImageGenerateLabel"
                    :disabled="shotImageBusy" @click="createWorkbenchShotImage"><WorkbenchIcon :name="shotImageTab === 'frame' ? 'sparkles' : 'image'" /></button>
                  <button type="button" :aria-label="`上传${shotImageTabLabel}`" :title="`上传${shotImageTabLabel}`"
                    :disabled="shotImageBusy" @click="chooseWorkbenchShotImage(currentShot, shotImageTab)"><WorkbenchIcon name="upload" /></button>
                  <button v-if="shotImageTab === 'frame'" type="button" aria-label="删除分镜图" title="删除分镜图"
                    :disabled="shotImageBusy || !shotImageUrl" @click="deleteWorkbenchShotFrame(currentShot)"><WorkbenchIcon name="trash" /></button>
                </div>
              </div>
              <div v-if="shotImageTab === 'frame' && (currentShotImages.length > 1 || selectedShotImage?.number > 1 || currentShotImageTask)" class="wb-shot-image-strip" role="group" aria-label="分镜图列表">
                <button v-for="image in currentShotImages" :key="image.number" type="button"
                  :aria-label="`查看分镜图 ${image.number}`" :aria-pressed="image.number === selectedShotImage.number"
                  :aria-busy="isWashingShotImage(image.number)"
                  :data-reference="image.number === 1 ? shotFrameReferenced : extraShotImageReferences(currentShot).some(item => item.media_id === image.media_id)"
                  @click="selectedShotImageNumber = image.number">
                  <img :src="image.url" alt="" loading="lazy" draggable="false" />
                  <i v-if="isWashingShotImage(image.number)" class="prompt-reference-card__spinner" aria-hidden="true"></i>
                  <span>{{ image.number }}</span>
                </button>
                <button v-if="pendingAddedShotImage" type="button" disabled aria-busy="true" :aria-label="`分镜图 ${pendingAddedShotImage.number} 生成中`">
                  <i class="prompt-reference-card__spinner" aria-hidden="true"></i>
                  <span>{{ pendingAddedShotImage.number }}</span>
                </button>
              </div>
            </section><section><header><h3>分镜道具</h3><button type="button" aria-label="添加分镜道具" @click="wb.toggleMenu('props')"><WorkbenchIcon name="plus" /></button></header><div v-if="wb.menu === 'props'" class="wb-prop-picker"><button v-for="item in wb.props" :key="item.id" :class="{ active: wb.propRefs(currentShot).some(value => value.id === item.id) }" type="button" @click="wb.toggleProp(currentShot,item)">{{ item.name }}</button><button type="button" @click="wb.openAsset('prop')">＋ 新建道具</button></div><article v-for="item in wb.propRefs(currentShot)" :key="item.id"><img v-if="item.url" :src="item.url" alt="" /><span>{{ item.name }}</span><button type="button" :aria-label="`移除${item.name}`" @click="wb.toggleProp(currentShot,item)"><StoryCloseIcon /></button></article></section><section class="wb-other-references"><header><h3>其他关联</h3></header><div><button type="button" @click="addPromptReferenceImage(currentShot)"><WorkbenchIcon name="plus" /><span>上传</span></button><button type="button" @click="openFrameConfirmation(currentShot)"><WorkbenchIcon name="plus" /><span>创作</span></button></div></section>
            <section :class="{ 'is-empty-binding': !currentShot.scene?.reference_url }">
              <header><h3>分镜场景</h3><button type="button" aria-label="选择分镜场景" @click="openSegmentScenePicker(currentShot)"><WorkbenchIcon name="plus" /></button></header>
              <template v-if="currentShot.scene?.reference_url">
                <div class="wb-shot-scene-preview">
                  <button class="workbench-scene-image" type="button" aria-label="更换分镜场景图" @click="openSegmentScenePicker(currentShot)"><img :src="currentShot.scene.reference_url" alt="" /></button>
                  <span v-if="shotImageUsage.scene" class="wb-shot-image-usage" :data-usage="shotImageUsage.scene">{{ shotImageUsageLabels[shotImageUsage.scene] }}</span>
                </div>
                <strong>{{ currentShot.location }}</strong>
                <button type="button" @click="openSegmentScenePicker(currentShot)">更换场景</button>
                <button type="button" @click="processShotScene(currentShot)">AI 处理场景</button>
              </template>
            </section>
            <section class="wb-project-video-stats" aria-label="项目视频统计">
              <header><h3>项目视频统计</h3></header>
              <dl>
                <div><dt>场次</dt><dd>{{ sceneGroups.length }} 个</dd></div>
                <div><dt>镜头</dt><dd>{{ segments.length }} 个</dd></div>
                <div><dt>累计生成</dt><dd>{{ projectVideoStats.count }} 次</dd></div>
                <div><dt>累计时长</dt><dd>{{ formatVideoEditSecond(projectVideoStats.durationSeconds) }} 秒</dd></div>
                <div><dt>设计总时长</dt><dd>{{ formatVideoEditSecond(projectPlannedSeconds) }} 秒</dd></div>
                <div title="已出片镜头的设计时长 ÷ 累计生成时长"><dt>出片率</dt><dd>{{ projectYieldLabel }}</dd></div>
              </dl>
            </section></aside><div class="shot-list">
            <article v-for="segment in visibleShots" :id="`shot-${segment.id}`" :key="segment.id" class="shot-row" :class="[`state-${segment.status.toLowerCase()}`, { 'ai-updated': recentlyAiWritten.includes(segment.id) }]">
              <header v-if="segment.status !== 'APPROVED'" class="shot-row__header">
                <div class="shot-row__actions">
                  <i>{{ statusLabel(segment.status) }}</i>
                </div>
              </header>

              <div class="shot-row__body">
                <section v-if="segmentDrafts[segment.id]" class="shot-script-column">
                  <div
                    class="shot-prompt-composer"
                    :class="{ 'is-generating': aiWritingScope === segment.id, 'is-saving': savingSegmentId === segment.id || addingFilmstripFrame === segment.id, 'is-filmstrip-drop': draggingShotImage || acceptsFilmstripReference(segment) }"
                    :aria-busy="aiWritingScope === segment.id || savingSegmentId === segment.id"
                    @dragover="allowPromptReferenceDrop(segment, $event)"
                    @drop="dropPromptReference(segment, $event)"
                  >
                    <div class="wb-prompt-tools">
                      <button class="wb-shot-preset-button" type="button" @click="wb.modal = 'presets'">
                        <WorkbenchIcon name="settings" />镜头预设
                      </button>
                      <div class="wb-prompt-commands">
                        <button type="button" class="shot-film-toggle" aria-label="参与剪辑" :aria-pressed="segment.film_bypassed !== true"
                          :disabled="savingFilmParticipation.has(segment.id)" :title="segment.film_bypassed ? '恢复参与剪辑' : '在剪辑中跳过此分镜'"
                          @click="toggleShotFilmParticipation(segment)"><WorkbenchIcon :name="segment.film_bypassed ? 'unlink' : 'link'" />{{ segment.film_bypassed ? '已跳过剪辑' : '参与剪辑' }}</button>
                        <button type="button" :disabled="jobRunning || !agentPanel || agentPanel.shortcutBusy || !storyboardPromptText(segment)" @click="adjustShotPrompt(segment)"><WorkbenchIcon name="sparkles" />调整提示词</button>
                        <button v-if="aiPromptHistory[segment.id]" type="button" @click="openAiPromptProposal(segment)">查看候选</button>
                        <button type="button" :disabled="jobRunning" @click="recognizeShotReferences(segment)" title="把正文中的本镜素材名关联为 @ 引用">智能识别</button>
                        <button v-if="segmentDraftChanged(segment)" class="wb-prompt-save" type="button" :disabled="savingSegmentId === segment.id" @click="saveSegment(segment)">{{ savingSegmentId === segment.id ? '保存中' : '保存' }}</button>
                        <button class="wb-prompt-icon" type="button" aria-label="全屏编辑提示词" title="全屏编辑提示词" @click="wb.fullPrompt = true"><WorkbenchIcon name="expand" /></button>
                        <div class="wb-menu-wrap" data-wb-menu @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('button')?.focus()">
                          <button class="wb-prompt-icon" type="button" aria-label="更多镜头操作" title="更多镜头操作" :aria-expanded="wb.menu === 'prompt-more'" @click="wb.toggleMenu('prompt-more')"><WorkbenchIcon name="more" /></button>
                          <div v-if="wb.menu === 'prompt-more'" class="wb-menu" role="menu">
                            <button v-if="segment.comic_original_frame_url" type="button" role="menuitem" @click="wb.menu = ''; imagePreview = { src: segment.comic_original_frame_url, title: '原始漫画画格' }">查看原始漫画画格</button>
                            <button type="button" role="menuitem" @click="wb.menu = ''; restoreWorkbenchPrompt(segment)">恢复默认提示词</button>
                            <button type="button" role="menuitem" @click="shotSettingsOpen = !shotSettingsOpen; wb.menu = ''">镜头设置</button>
                            <button type="button" role="menuitem" @click="wb.menu = ''; localVideoInput.click()">导入本机视频</button>
                          </div>
                        </div>
                      </div>
                    </div>
                    <div class="shot-video-prompt">
                      <span class="shot-video-prompt__header">
                        <strong class="shot-video-prompt__index">分镜 {{ wb.shotLabel(segment) }}</strong>
                        <span class="shot-video-prompt__meta">
                          <b>{{ segmentTimeline[segment.id]?.timecode || segment.timecode }}</b>
                          <em>{{ segment.location }}</em><em>{{ segment.time_of_day }}</em><em>{{ segment.framing }}</em><em>智能多镜头</em>
                        </span>
                      </span>
                      <StoryPromptEditor ref="shotPromptEditor" v-model="segmentDrafts[segment.id].videoPrompt" :references="promptMentionReferences(segment)" :disabled="jobRunning" placeholder="描述画面，输入 @ 引用素材" @reference="bindPromptMention(segment, $event)" @unlink="removePromptCharacterReference(segment, $event)" />
                    </div>
                    <div v-if="segment.comic_dialogue?.length && shotSettingsOpen" class="shot-comic-dialogue">
                      <strong>漫画原对白</strong><p>{{ segment.dialogue }}</p>
                    </div>
                    <div v-if="segmentSettings[segment.id]?.usePreviousTail || segmentSettings[segment.id]?.continuityMode === 'STRICT_FIRST_FRAME'" class="prompt-continuity-mode" aria-label="视频画面使用模式">
                      <span>画面模式</span>
                      <button class="continuity-mode-reference" :class="{ active: segmentSettings[segment.id].continuityMode !== 'STRICT_FIRST_FRAME' }" :aria-pressed="segmentSettings[segment.id].continuityMode !== 'STRICT_FIRST_FRAME'" :disabled="jobRunning" type="button" title="作为普通参考图，可与角色和场景参考一起使用" @click="setContinuityMode(segment.id, 'REFERENCE')">参考素材</button>
                      <button class="continuity-mode-strict" :class="{ active: segmentSettings[segment.id].continuityMode === 'STRICT_FIRST_FRAME' }" :aria-pressed="segmentSettings[segment.id].continuityMode === 'STRICT_FIRST_FRAME'" :disabled="jobRunning" type="button" title="首尾帧模式不能混用普通参考素材" @click="setContinuityMode(segment.id, 'STRICT_FIRST_FRAME')">{{ supportsFrameInputs(segmentSettings[segment.id]) ? '首尾帧' : '严格首帧' }}</button>
                    </div>
                    <div v-if="pendingAddedShotImage || shotSceneReferenced || shotCharacterReferences.length || promptExtraImageCards.length || (segmentSettings[segment.id]?.useCurrentFrame && segment.frame_url) || (shotSettingsOpen ? hasPromptReferenceMaterial(segment) : (promptPreviousFrameReferences(segment).some(frame => !frame.defaultTail) || segmentSettings[segment.id]?.useCustomReference || segmentSettings[segment.id]?.useVideoReference || shotFrameReferenced))" class="prompt-reference-strip" aria-label="参考素材">
                      <article v-for="frame in promptPreviousFrameReferences(segment).filter(frame => shotSettingsOpen || !frame.defaultTail)" :key="`prompt-previous-${frame.id}`" class="prompt-reference-card" :class="{ loading: !frame.url }">
                        <button class="prompt-reference-card__preview" :disabled="!frame.url" type="button" title="查看之前视频帧" @click="openPromptFramePreview(segment, 'previous', frame)">
                          <img v-if="frame.url" :src="frame.url" alt="之前视频帧" />
                          <i v-else class="prompt-reference-card__spinner" aria-hidden="true"></i>
                          <span><small>{{ promptImageReferenceToken(segment, `previous:${frame.id}`) }}</small><strong>{{ frame.defaultTail ? '上一视频尾帧' : (frame.timeSeconds == null ? continuityFrameSourceLabel(frame) : `${continuityFrameSourceLabel(frame)} ${continuityFrameTimeLabel(frame.timeSeconds)}`) }}</strong></span>
                        </button>
                        <div v-if="frame.url && (!frame.defaultTail || supportsFrameInputs(segmentSettings[segment.id]))" class="prompt-frame-role-actions" aria-label="参考图操作">
                          <button v-if="!frame.defaultTail" class="prompt-reference-assistant" type="button" :aria-label="`用 AI 处理${continuityFrameSourceLabel(frame)}参考图`" title="用 AI 处理参考图" @click="openCreativeAgent({ id: frame.id, url: frame.url, label: continuityFrameSourceLabel(frame) })"><WorkbenchIcon name="sparkles" /></button>
                          <template v-if="supportsFrameInputs(segmentSettings[segment.id])">
                          <button :class="{ active: frameRoleActive(segment, `previous:${frame.id}`, 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, `previous:${frame.id}`, frame.url, 'first_frame')">首</button>
                          <button :class="{ active: frameRoleActive(segment, `previous:${frame.id}`, 'last_frame') }" :disabled="!frameRoleActive(segment, `previous:${frame.id}`, 'last_frame') && !canSetPromptLastFrame(segment, `previous:${frame.id}`)" type="button" :title="canSetPromptLastFrame(segment, `previous:${frame.id}`) ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, `previous:${frame.id}`, frame.url, 'last_frame')">尾</button>
                          </template>
                        </div>
                        <button class="prompt-reference-card__remove" :disabled="addingFilmstripFrame === segment.id" type="button" aria-label="移除参考画面" title="移除参考画面" @click="removePromptPreviousFrame(segment, frame)"><StoryCloseIcon /></button>
                      </article>
                      <article v-for="frame in (shotSettingsOpen ? detachedFrameInputs(segment) : [])" :key="`input:${frame.key}`" class="prompt-reference-card">
                        <button class="prompt-reference-card__preview" type="button" :title="`查看${frame.label}`" @click="imagePreview = { src: frame.url, title: frame.label, meta: `分镜 ${wb.shotLabel(segment)}` }">
                          <img :src="frame.url" :alt="frame.label" />
                          <span><small>{{ promptImageReferenceToken(segment, frame.key) }}</small><strong>{{ frame.label }}</strong></span>
                        </button>
                        <button class="prompt-reference-card__remove" type="button" :aria-label="`取消${frame.label}`" @click="setPromptFrameRole(segment, frame.key, frame.url, frame.role)"><StoryCloseIcon /></button>
                      </article>
                      <article v-if="segment.frame_url && (shotFrameReferenced || segmentSettings[segment.id]?.useCurrentFrame)" class="prompt-reference-card" :class="{ loading: isWashingShotImage(1) }" :aria-busy="isWashingShotImage(1)">
                        <button class="prompt-reference-card__preview" :disabled="isWashingShotImage(1)" type="button" title="查看分镜图" @click="openPromptFramePreview(segment, 'current')">
                          <img :src="segment.frame_url" alt="分镜图" draggable="false" />
                          <i v-if="isWashingShotImage(1)" class="prompt-reference-card__spinner" aria-hidden="true"></i>
                          <span><small>{{ promptImageReferenceToken(segment, 'current') }}</small><strong>{{ isWashingShotImage(1) ? '分镜图 1 洗图中' : '分镜图' }}</strong></span>
                        </button>
                        <div v-if="supportsFrameInputs(segmentSettings[segment.id]) && !isWashingShotImage(1)" class="prompt-frame-role-actions" aria-label="设置生成帧用途">
                          <button :class="{ active: frameRoleActive(segment, 'current', 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, 'current', segment.frame_url, 'first_frame')">首</button>
                          <button :class="{ active: frameRoleActive(segment, 'current', 'last_frame') }" :disabled="!frameRoleActive(segment, 'current', 'last_frame') && !canSetPromptLastFrame(segment, 'current')" type="button" :title="canSetPromptLastFrame(segment, 'current') ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, 'current', segment.frame_url, 'last_frame')">尾</button>
                        </div>
                        <button v-if="!showingShotFrameChoices && !isWashingShotImage(1)" class="prompt-reference-card__remove" type="button" aria-label="取消引用分镜图" title="取消引用分镜图" :disabled="Boolean(savingShotImageReference)" @click="setShotImageReference(segment, false)"><StoryCloseIcon /></button>
                      </article>
                      <article v-for="image in promptExtraImageCards" :key="image.media_id" class="prompt-reference-card" :class="{ loading: isWashingShotImage(image.number) }" :aria-busy="isWashingShotImage(image.number)">
                        <button class="prompt-reference-card__preview" type="button" :title="`查看分镜图 ${image.number}`" :disabled="isWashingShotImage(image.number)"
                          @click="imagePreview = { src: image.url, title: `分镜图 ${image.number}` }">
                          <img :src="image.url" alt="" />
                          <i v-if="isWashingShotImage(image.number)" class="prompt-reference-card__spinner" aria-hidden="true"></i>
                          <span><small>{{ promptImageReferenceToken(segment, shotImageKey(image)) }}</small><strong>分镜图 {{ image.number }}{{ isWashingShotImage(image.number) ? ' 洗图中' : '' }}</strong></span>
                        </button>
                        <div v-if="supportsFrameInputs(segmentSettings[segment.id]) && !isWashingShotImage(image.number)" class="prompt-frame-role-actions" :aria-label="`设置分镜图 ${image.number} 的用途`">
                          <button :class="{ active: frameRoleActive(segment, shotImageKey(image), 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, shotImageKey(image), image.url, 'first_frame')">首</button>
                          <button :class="{ active: frameRoleActive(segment, shotImageKey(image), 'last_frame') }" :disabled="!frameRoleActive(segment, shotImageKey(image), 'last_frame') && !canSetPromptLastFrame(segment, shotImageKey(image))" type="button" :title="canSetPromptLastFrame(segment, shotImageKey(image)) ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, shotImageKey(image), image.url, 'last_frame')">尾</button>
                        </div>
                        <button v-if="!showingShotFrameChoices && !isWashingShotImage(image.number)" class="prompt-reference-card__remove" type="button" :aria-label="`取消引用分镜图 ${image.number}`"
                          :disabled="Boolean(savingShotImageReference)" @click="setShotImageReference(segment, false, image.number)"><StoryCloseIcon /></button>
                      </article>
                      <article v-if="pendingAddedShotImage" class="prompt-reference-card loading" role="status">
                        <div class="prompt-reference-card__preview">
                          <i class="prompt-reference-card__spinner" aria-hidden="true"></i>
                          <span><strong>分镜图 {{ pendingAddedShotImage.number }} 生成中</strong></span>
                        </div>
                      </article>
                      <article v-if="segmentSettings[segment.id]?.useCustomReference && segmentSettings[segment.id]?.customReferenceUrl" class="prompt-reference-card">
                        <button class="prompt-reference-card__preview" type="button" title="查看参考图片" @click="openCustomReferencePreview(segment)">
                          <img :src="segmentSettings[segment.id].customReferenceUrl" alt="参考图片" />
                          <span><small>{{ promptImageReferenceToken(segment, 'custom') }}</small><strong>自定义图片</strong></span>
                        </button>
                        <div class="prompt-frame-role-actions" aria-label="参考图操作">
                          <button v-if="segmentSettings[segment.id].customReferenceAssetId" class="prompt-reference-assistant" type="button" aria-label="用 AI 处理自定义参考图" title="用 AI 处理参考图" @click="openCreativeAgent({ id: segmentSettings[segment.id].customReferenceAssetId, url: segmentSettings[segment.id].customReferenceUrl, label: '自定义参考图' })"><WorkbenchIcon name="sparkles" /></button>
                          <template v-if="supportsFrameInputs(segmentSettings[segment.id])">
                          <button :class="{ active: frameRoleActive(segment, 'custom', 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, 'custom', segmentSettings[segment.id].customReferenceUrl, 'first_frame')">首</button>
                          <button :class="{ active: frameRoleActive(segment, 'custom', 'last_frame') }" :disabled="!frameRoleActive(segment, 'custom', 'last_frame') && !canSetPromptLastFrame(segment, 'custom')" type="button" :title="canSetPromptLastFrame(segment, 'custom') ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, 'custom', segmentSettings[segment.id].customReferenceUrl, 'last_frame')">尾</button>
                          </template>
                        </div>
                        <button class="prompt-reference-card__remove" type="button" aria-label="移除参考图片" title="移除参考图片" @click="removePromptCustomReference(segment)"><StoryCloseIcon /></button>
                      </article>
                      <article v-if="shotSceneReferenced" class="prompt-reference-card">
                        <button class="prompt-reference-card__preview" type="button" :title="`查看${segment.scene.name || ''}场景参考图`" @click="openSegmentScenePreview(segment)">
                          <img :src="segment.scene.reference_url" :alt="`${segment.scene.name || '当前场景'}参考图`" />
                          <span><small>{{ promptImageReferenceToken(segment, shotImageUsage.scene === 'shared' ? 'current' : 'scene') }}</small><strong>{{ segment.scene.name || '当前场景' }}</strong></span>
                        </button>
                        <div v-if="supportsFrameInputs(segmentSettings[segment.id])" class="prompt-frame-role-actions" aria-label="设置场景图片用途">
                          <button :class="{ active: frameRoleActive(segment, 'scene', 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, 'scene', segment.scene.reference_url, 'first_frame')">首</button>
                          <button :class="{ active: frameRoleActive(segment, 'scene', 'last_frame') }" :disabled="!frameRoleActive(segment, 'scene', 'last_frame') && !canSetPromptLastFrame(segment, 'scene')" type="button" :title="canSetPromptLastFrame(segment, 'scene') ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, 'scene', segment.scene.reference_url, 'last_frame')">尾</button>
                        </div>
                        <button class="prompt-reference-card__remove" :disabled="bindingSceneId === segment.id" type="button" aria-label="关闭场景参考" title="关闭场景参考" @click="removePromptSceneReference(segment)"><StoryCloseIcon /></button>
                      </article>
                      <article v-for="character in shotCharacterReferences" :key="`prompt-character-${character.id}`" class="prompt-reference-card is-character" :class="{ inactive: segmentSettings[segment.id]?.continuityMode === 'STRICT_FIRST_FRAME' }">
                        <button class="prompt-reference-card__preview" :disabled="!characterReferenceUrl(character)" type="button" :title="characterReferenceUrl(character) ? `查看${character.extracted_name}角色参考图` : `${character.extracted_name}使用方舟可信素材`" @click="openPromptCharacterPreview(segment, character)">
                          <img v-if="characterReferenceUrl(character)" :src="promptCharacterUrl(segment, character)" :alt="`${character.extracted_name}角色参考图`" />
                          <b v-else class="prompt-reference-card__placeholder">{{ character.extracted_name?.slice(0, 1) || '角' }}</b>
                          <span><small>{{ promptImageReferenceToken(segment, `character:${character.id}`) }}</small><strong>{{ character.extracted_name }}</strong></span>
                        </button>
                        <button class="prompt-reference-card__remove" :disabled="savingSegmentCharacterId === character.id" type="button" :aria-label="`移除角色${character.extracted_name}`" :title="`移除角色${character.extracted_name}`" @click="removePromptCharacterReference(segment, character)"><StoryCloseIcon /></button>
                      </article>
                      <article v-if="segmentSettings[segment.id]?.useVideoReference && segmentSettings[segment.id]?.videoReferenceUrl" class="prompt-reference-card">
                        <button class="prompt-reference-card__preview" type="button" title="预览或更换视频参考" @click="openVideoReferencePicker(segment)">
                          <video :src="segmentSettings[segment.id].videoReferenceUrl" muted playsinline preload="metadata"></video>
                          <span><small>{{ segmentSettings[segment.id].continuityMode === 'STRICT_FIRST_FRAME' ? '未使用' : '视频 1' }}</small><strong>{{ segmentSettings[segment.id].videoReferenceLabel || '已选片段' }}</strong></span>
                        </button>
                        <button class="prompt-reference-card__remove" type="button" aria-label="移除视频参考" title="移除视频参考" @click="removePromptVideoReference(segment)"><StoryCloseIcon /></button>
                      </article>
                    </div>
                    <AutodlVideoInputs v-if="shotSettingsOpen && supportsAutodlReferenceInputs(segment)" v-model:audio-urls="segmentSettings[segment.id].referenceAudioUrls" v-model:seed="segmentSettings[segment.id].seed" v-model:editor="segmentSettings[segment.id].autodlEditor" :disabled="autodlInputsDisabled(segment)" />
                    <small v-if="shotSettingsOpen || videoReferenceCount(segment) > 9" class="prompt-reference-summary" :class="{ active: videoReferenceCount(segment) > 0, exceeded: videoReferenceCount(segment) > 9 }">{{ videoInputSummary(segment) }}</small>
                    <div v-if="shotSettingsOpen" class="shot-prompt-toolbar" role="region" aria-label="镜头设置">
                      <div class="shot-prompt-leading-actions">
                        <div class="prompt-reference-menu-wrap">
                          <button class="prompt-reference-add-button" :class="{ active: referenceActionMenuSegmentId === segment.id }" :disabled="jobRunning" type="button" aria-label="添加参考素材" :aria-expanded="referenceActionMenuSegmentId === segment.id" @click="toggleReferenceActionMenu(segment.id)">
                            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                          </button>
                          <div v-if="referenceActionMenuSegmentId === segment.id" class="prompt-reference-menu" role="menu">
                            <button type="button" role="menuitem" @click="openSegmentCharacterPicker(segment)">
                              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M5 21a7 7 0 0 1 14 0M19 8v6M16 11h6" /></svg>
                              <span>添加角色</span>
                            </button>
                            <button type="button" role="menuitem" @click="addPromptReferenceImage(segment)">
                              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m3 16 5-5 4 4 3-3 6 6M16.5 8h.01" /></svg>
                              <span>添加参考图片</span>
                            </button>
                            <button type="button" role="menuitem" @click="addPromptReferenceScene(segment)">
                              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V7l8-4 8 4v13M8 20v-6h8v6M9 9h.01M15 9h.01" /></svg>
                              <span>添加参考场景</span>
                            </button>
                            <button type="button" role="menuitem" title="从当前账号任意项目的已完成视频中选择画面" @click="addPromptPreviousFrame(segment)">
                              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v12H4zM8 10v4M12 8v8M16 10v4" /></svg>
                              <span>添加视频帧</span>
                            </button>
                            <button type="button" role="menuitem" @click="addPromptGeneratedFrame(segment)">
                              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m12 7 1.05 3.05L16 11l-2.95 1.05L12 15l-1.05-2.95L8 11l2.95-.95L12 7Z" /></svg>
                              <span>{{ segment.frame_url ? '添加生成帧' : '生成帧' }}</span>
                            </button>
                            <button :disabled="!supportsVideoReference(segmentSettings[segment.id])" type="button" role="menuitem" title="视频参考仅支持 MiniMax H3" @click="addPromptVideoReference(segment)">
                              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h12v14H4zM16 9l4-2v10l-4-2zM8 9l4 3-4 3z" /></svg>
                              <span>添加参考视频</span>
                            </button>
                            <template v-if="supportsAutodlReferenceInputs(segment)">
                              <button type="button" role="menuitem" :disabled="autodlInputsDisabled(segment)" @click="openAutodlReferenceInput(segment, 'audio')">
                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l11-2v13M9 8l11-2" /><ellipse cx="6" cy="18" rx="3" ry="2" /><ellipse cx="17" cy="16" rx="3" ry="2" /></svg><span>添加参考音频</span>
                              </button>
                              <button type="button" role="menuitem" :disabled="autodlInputsDisabled(segment)" @click="openAutodlReferenceInput(segment, 'seed')">
                                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 8h.01M16 16h.01M12 12h.01" /></svg><span>设置随机种子</span>
                              </button>
                            </template>
                          </div>
                        </div>
                        <label v-if="hasNamedCharacters(segment) && segmentSettings[segment.id]" class="audio-switch prompt-character-reference-toggle">
                          <input v-model="segmentSettings[segment.id].useCharacterReferences" type="checkbox" aria-label="采用角色素材" @change="onVideoReferenceChange(segment.id)" />
                          <span>角色素材</span>
                        </label>
                        <label class="shot-planned-duration" :class="{ saving: savingSegmentDurationId === segment.id }">
                          <span>{{ savingSegmentDurationId === segment.id ? '保存中' : '时长' }}</span>
                          <StorySelect
                            :model-value="segmentSettings[segment.id]?.durationSeconds ?? Number(segment.duration_seconds)"
                            :disabled="Boolean(savingSegmentDurationId)"
                            :options="shotDurationOptions(segment)"
                            aria-label="调整分镜时长"
                            @update:model-value="updateSegmentDuration(segment, $event)"
                          />
                        </label>
                      </div>
                      <div class="shot-prompt-actions" data-wb-menu @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('.shot-actions-trigger')?.focus()">
                        <button type="button" aria-label="收起镜头设置" @click="shotSettingsOpen = false"><WorkbenchIcon name="batch" /></button><div class="wb-menu-wrap">
                          <button class="shot-actions-trigger" type="button" aria-label="分镜操作" title="分镜操作" aria-haspopup="menu" :aria-expanded="wb.menu === 'shot-actions'" @click="wb.toggleMenu('shot-actions')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3" stroke-linecap="round" /></svg></button>
                          <div v-if="wb.menu === 'shot-actions'" class="wb-menu shot-prompt-segment-actions" role="menu" aria-label="分镜操作">
                            <button class="add" :class="{ 'segment-add-loading': addingSegmentAfterId === segment.id }" :disabled="jobRunning || Boolean(addingSegmentAfterId)" type="button" role="menuitem" @click="wb.menu = ''; addSegment(segment)">
                              <i v-if="addingSegmentAfterId === segment.id" class="segment-add-spinner" aria-hidden="true"></i><svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                              <span>{{ addingSegmentAfterId === segment.id ? '新增中' : '后面新增' }}</span>
                            </button>
                            <button class="merge" :disabled="jobRunning || Boolean(segmentMerge) || !canMergeSegment(segment, 'PREVIOUS')" type="button" role="menuitem" title="移除当前分镜，并把提示词追加到上一分镜" @click="wb.menu = ''; openSegmentMerge(segment, 'PREVIOUS')">
                              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6 8 12l6 6M9 12h11M3 5h5M3 19h5" /></svg>
                              <span>合并到上一分镜</span>
                            </button>
                            <button class="merge" :disabled="jobRunning || Boolean(segmentMerge) || !canMergeSegment(segment, 'NEXT')" type="button" role="menuitem" title="移除当前分镜，并把提示词追加到下一分镜" @click="wb.menu = ''; openSegmentMerge(segment, 'NEXT')">
                              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6 6 6-6 6M15 12H4M21 5h-5M21 19h-5" /></svg>
                              <span>合并到下一分镜</span>
                            </button>
                            <button class="remove" :disabled="segments.length <= 1 || jobRunning" type="button" role="menuitem" @click="wb.menu = ''; openSegmentRemoval(segment)">
                              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M18 7l-1 13H7L6 7M10 11v5M14 11v5" /></svg>
                              <span>移除</span>
                            </button>
                          </div>
                        </div>
                        <button
                          class="prompt-save-button"
                          aria-label="保存修改"
                          :class="{ 'has-changes': segmentDraftChanged(segment) }"
                          :disabled="savingSegmentId === segment.id || !segmentDrafts[segment.id].videoPrompt.trim()"
                          type="button"
                          :title="savingSegmentId === segment.id ? '正在保存' : (segmentDraftChanged(segment) ? '保存未保存的修改' : '当前没有未保存的修改')"
                          @click="saveSegment(segment)"
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6.5 10.5 12 5l5.5 5.5" /></svg>
                          <span>{{ savingSegmentId === segment.id ? '保存中' : '保存' }}</span>
                        </button>
                      </div>
                    </div>
                    <div class="workbench-generation-controls">
                      <div class="wb-generation-spec">
                        <div class="wb-menu-wrap" data-wb-menu @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('button')?.focus()">
                          <button class="wb-model-trigger" type="button" :disabled="Boolean(savingVideoModelId)" aria-haspopup="menu" :aria-expanded="wb.menu === 'model'" :title="modelLabel(segmentSettings[segment.id].modelName)" @click="toggleWorkbenchModelMenu">
                            <span class="model-option-label">
                              <VideoModelMark :model="modelForSegment(segment.id)" />
                              <span>{{ modelLabel(segmentSettings[segment.id].modelName) }}</span>
                            </span>
                            <WorkbenchIcon name="chevron" />
                          </button>
                          <div v-if="wb.menu === 'model'" class="wb-model-menu" role="menu" aria-label="视频模型" @keydown="onWorkbenchModelKeydown">
                            <button v-for="model in videoOptions.models" :key="model.model_name" type="button" role="menuitemradio"
                              :aria-checked="segmentSettings[segment.id].modelName === model.model_name" @click="selectWorkbenchModel(model); wb.menu = ''">
                              <span class="model-option-label">
                                <VideoModelMark :model="model" />
                                <span>{{ model.display_name || model.label || model.model_name }}</span>
                              </span>
                              <span v-if="segmentSettings[segment.id].modelName === model.model_name" aria-hidden="true">✓</span>
                            </button>
                          </div>
                        </div>
                        <StorySelect v-model="segmentSettings[segment.id].resolution" aria-label="选择视频分辨率"
                          :options="(modelForSegment(segment.id)?.resolutions || []).map(value => ({value,label:value.toUpperCase()}))" />
                        <StorySelect :model-value="segmentSettings[segment.id].durationSeconds" aria-label="视频生成时长"
                          :disabled="Boolean(savingSegmentDurationId)" :options="shotDurationOptions(segment)"
                          @update:model-value="updateSegmentDuration(segment, $event)" />
                      </div>
                      <div class="wb-generation-actions">
                        <div class="wb-generation-options" data-wb-menu
                          @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('button')?.focus()">
                          <button type="button" class="wb-generation-settings" aria-label="视频设置" title="视频设置"
                            :aria-expanded="wb.menu === 'video-options'" @click="wb.toggleMenu('video-options')">
                            <WorkbenchIcon name="settings" />
                          </button>
                          <div v-if="wb.menu === 'video-options'" class="wb-video-options" role="group" aria-label="视频设置">
                            <label><input v-model="segmentSettings[segment.id].generateAudio" type="checkbox" />生成声音</label>
                            <label><input v-model="segmentSettings[segment.id].usePreviousTail" type="checkbox" @change="onVideoReferenceChange(segment.id)" />衔接上一镜头尾帧</label>
                          </div>
                        </div>
                        <span v-if="videoQuoteLabel !== '生成视频'" class="wb-generation-quote">{{ videoQuoteLabel }}</span>
                        <button class="primary wb-generate-video" :aria-label="videoHasPlayableOutput(segment.video) ? '重新生成视频' : '生成视频'"
                          :disabled="Boolean(videoGenerationBlockReason(segment))"
                          :title="videoGenerationBlockReason(segment) || (videoHasPlayableOutput(segment.video) ? '重新生成视频' : '生成视频')"
                          type="button" @click="openVideoConfirmation(segment)">
                          <WorkbenchIcon name="sparkles" />
                        </button>
                      </div>
                    </div>
                    <p v-if="promptOptimizationErrors[segment.id]" class="wb-error wb-prompt-optimization-error" role="alert">
                      {{ promptOptimizationErrors[segment.id] }}
                      <button v-if="promptOptimizationErrors[segment.id].includes('AI 接口')" class="ai-settings-link" type="button" @click="openAiSettings()">打开 AI 接口</button>
                    </p>
                  </div>
                  <div v-if="usesArkCharacterAssets(segmentSettings[segment.id]?.modelName) && segmentSettings[segment.id]?.useCharacterReferences && segmentSettings[segment.id]?.continuityMode !== 'STRICT_FIRST_FRAME' && !segmentSettings[segment.id]?.firstFrameUrl && segmentMissingReferenceCharacters(segment).length" class="shot-cast-asset-warning"><span>当前方舟账号未入库：{{ segmentMissingReferenceCharacters(segment).map((item) => item.extracted_name).join('、') }}</span><button type="button" :disabled="creatingAllCharacterAssets" @click="createCurrentAccountCharacterAssets">{{ creatingAllCharacterAssets ? '入库中' : '一键入库' }}</button></div>
                </section>

                <aside v-if="segmentSettings[segment.id]" class="shot-video-column">
                  <div v-if="!segment.pending_local_video && videoHasPlayableOutput(segment.video)" class="shot-video-preview">
                    <FilmSourceInfo :url="segment.video.output_url" />
                    <StoryVideoPlayer :key="segment.video.id" class="shot-video-player" :src="segment.video.output_url" :poster="segmentVideoPoster(segment.video, segment) || undefined" film compact track-frames @frame="(media, time) => drawFilmstripFrame(segment, media, time)">
                      <div class="wb-video-tools" role="group" aria-label="分镜视频操作">
                        <button v-if="videoUpscaleTargets(segment.video).length" type="button"
                          :aria-label="`超分到 ${videoUpscaleTargets(segment.video)[0]}P`"
                          :title="`超分到 ${videoUpscaleTargets(segment.video)[0]}P`"
                          :disabled="Boolean(batchUpscaling) || jobRunning"
                          @click="wb.ask(`超分到 ${videoUpscaleTargets(segment.video)[0]}P`, `将镜头 ${wb.shotLabel(segment)} 当前视频超分辨率到 ${videoUpscaleTargets(segment.video)[0]}P，并自动设为当前采用版本？`, () => { void runBatchUpscale([segment], videoUpscaleTargets(segment.video)[0]) })">
                          <WorkbenchIcon name="sparkles" />
                        </button>
                        <button type="button" aria-label="剪辑视频" title="剪辑视频" @click="openVideoHistory(segment)"><WorkbenchIcon name="scissors" /></button>
                        <button type="button" aria-label="提取音频片段" title="提取音频片段" @click="wb.ask('提取音频片段', '提取当前分镜开头最多 5 秒的音频？', () => wb.mediaOperation('extract_audio', segment))"><WorkbenchIcon name="audio" /></button>
                        <button type="button" aria-label="重新生成视频" :title="videoGenerationBlockReason(segment) || '重新生成视频'" :disabled="Boolean(videoGenerationBlockReason(segment))" @click="openVideoConfirmation(segment)"><WorkbenchIcon name="reset" /></button>
                        <button type="button" aria-label="查看历史版本" :title="'历史版本 · 第 ' + segment.video.version_no + ' 版'" @click="openVideoHistory(segment, 'history')"><WorkbenchIcon name="history" /></button>
                        <a :href="segment.video.output_url" :download="shotVideoDownloadName(segment)" aria-label="下载分镜视频" title="下载分镜视频"><WorkbenchIcon name="download" /></a>
                      </div>
                    </StoryVideoPlayer>
                  </div>
                  <div v-else class="video-state" :class="[`status-${(shotVideoTask(segment)?.status || 'idle').toLowerCase()}`, `ratio-${project.aspect_ratio.replace(':','-')}`]">
                    <button class="video-history-icon" type="button" aria-label="查看历史版本" title="历史版本" @click="openVideoHistory(segment,'history')">
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></svg>
                    </button>
                    <i></i><strong>{{ shotVideoTask(segment) ? statusLabel(shotVideoTask(segment).status) : '等待生成' }}</strong>
                    <span v-if="localH3ProgressLabel(shotVideoTask(segment))">{{ localH3ProgressLabel(shotVideoTask(segment)) }}</span>
                    <span v-if="shotVideoTask(segment)?.error_message">{{ shotVideoTask(segment).error_message }}</span>
                    <button v-if="canCancelShotVideo(shotVideoTask(segment))" class="video-state__cancel" type="button" @click="confirmCancelShotVideo(segment)">取消生成</button>
                  </div>

                </aside>
              </div>
            </article>
          </div>
          <section v-if="currentShot" ref="shotStrip" class="workbench-filmstrip" aria-label="分镜列表"
            :class="{ 'is-sorting': filmstripDrag?.order }" @wheel="scrollFilmstrip"
            @dragover="allowFilmstripDrop" @dragleave="leaveFilmstrip" @drop="dropFilmstripShot">
            <div v-for="(segment, index) in segments" :key="segment.id" class="wb-filmstrip-cell"
              :class="{ 'is-drop-slot': filmstripDropIndex === index, 'is-dragged': filmstripDrag?.id === segment.id }">
              <button v-if="index > 0" class="wb-filmstrip-insert" type="button" :aria-label="`在分镜 ${wb.shotLabel(segments[index - 1])} 后新增`" title="新增分镜" :disabled="jobRunning || Boolean(addingSegmentAfterId)" @click="addSegment(segments[index - 1])"><WorkbenchIcon name="plus" /></button>
              <div class="wb-filmstrip-card">
                <button class="wb-filmstrip-select" :aria-pressed="currentShot.id === segment.id" :aria-label="`镜头 ${wb.shotLabel(segment)} · ${shotDurationLabel(segment)}`"
                  :aria-description="shotVideoProcessing(segment) ? statusLabel(shotVideoTask(segment).status) : undefined"
                  :draggable="canSortFilmstrip || Boolean(filmstripVideo(segment) || filmstripImageUrl(segment))"
                  :title="(filmstripVideo(segment) || filmstripImageUrl(segment)) ? (canSortFilmstrip ? '拖动排序 · 拖到提示词或创作助手添加参考' : '拖到提示词或创作助手添加参考') : (canSortFilmstrip ? '拖动排序' : undefined)"
                  @dragstart="startFilmstripDrag(segment, $event)" @dragend="finishFilmstripDrag"
                  type="button" @click="selectWorkbenchShot(segment)">
                  <span class="wb-filmstrip-thumbnail">
                    <span v-if="shotVideoProcessing(segment)" class="wb-filmstrip-processing">
                      <i aria-hidden="true"></i>{{ statusLabel(shotVideoTask(segment).status) }}
                    </span>
                    <template v-else>
                      <img v-if="timelinePreview(segment)" :src="timelinePreview(segment)" draggable="false" alt="" loading="lazy" @error="onShotPosterError" />
                      <WorkbenchIcon v-else name="image" />
                      <canvas v-if="videoHasPlayableOutput(segment.video)" :key="segment.video.id"
                        :ref="canvas => setFilmstripCanvas(segment.id, canvas)" hidden aria-hidden="true"></canvas>
                    </template>
                  </span>
                  <span class="wb-filmstrip-caption"><strong>{{ wb.shotLabel(segment) }}</strong><small>{{ shotDurationLabel(segment) }}</small><span v-if="segment.film_bypassed" class="wb-filmstrip-reserve">备用</span></span>
                </button>
                <div class="wb-filmstrip-card-actions">
                  <button type="button" :aria-label="`复制分镜 ${wb.shotLabel(segment)}`" title="复制分镜" :disabled="jobRunning || wb.busy" @click="wb.copyShot(segment)"><WorkbenchIcon name="copy" /></button>
                  <button type="button" :aria-label="`删除分镜 ${wb.shotLabel(segment)}`" title="删除分镜" :disabled="jobRunning || segments.length <= 1" @click="openSegmentRemoval(segment)"><WorkbenchIcon name="trash" /></button>
                </div>
              </div>
            </div>
            <div class="wb-filmstrip-cell wb-filmstrip-tail" :class="{ 'is-drop-slot': filmstripDropIndex === segments.length }">
              <button class="wb-filmstrip-insert" type="button" aria-label="在末尾新增分镜" title="新增分镜" :disabled="jobRunning || Boolean(addingSegmentAfterId)" @click="addSegment(segments.at(-1))"><WorkbenchIcon name="plus" /></button>
            </div>
          </section>
          </section>
        </template>
        <StageEditor v-else-if="activeStep === 'stage3d'" :key="episode.id" :episode="episode" :selected="selectedShotId"
          :film="wb.data.film" @select="selectedShotId = $event" @reload="load()" @step="openWorkbenchStep" />
        <template v-else-if="activeStep === 'film'">
          <header class="workbench-toolbar film-workbench-toolbar">
            <div class="workbench-toolbar-start">
              <StorySelect v-model="sceneFilter" :options="sceneFilterOptions" aria-label="短片筛选场次" />
              <span>{{ currentFilmClip ? filmClipTitle(currentFilmClip) : '镜头 —' }} / 共 {{ visibleFilmClips.length }} 个</span>
              <span v-if="previewExport" :title="filmExportInfo">{{ filmExportInfo }}</span>
              <span v-else-if="completedExport" role="status">成片待更新</span>
            </div>
            <div class="workspace-header-actions film-workbench-actions">
              <span>{{ completedVideoSegments.length }}/{{ segments.length }} 已完成</span>
              <FilmUpscaleButton v-if="batchUpscaleTargets.length || batchUpscaling" :height="batchUpscaleHeight"
                :targets="batchUpscaleRows" :progress="batchUpscaling"
                :disabled="Boolean(batchUpscaling) || subtitleBurning || exportRunning || jobRunning" @confirm="confirmBatchUpscale" />
              <button type="button" :disabled="quickFilmSaving" @click="wb.filmEditor = true" aria-label="✂ 剪辑"><WorkbenchIcon name="scissors" /><span>剪辑</span></button>
              <button type="button" @click="exportWorkbenchDialogue">导出台词</button>
              <nav v-if="completedExport" class="episode-export-downloads" aria-label="成片操作">
                <button v-if="canAddFilmSubtitles" class="film-add-subtitles" type="button"
                  :disabled="subtitleBurning || exportRunning || jobRunning" @click="addFilmSubtitles">{{ addFilmSubtitlesLabel }}</button>
                <button v-if="previewExport" type="button" :aria-label="latestCoverPoster ? '重新生成封面' : '生成封面'" @click="openCoverDesigner">{{ latestCoverPoster ? '更新封面' : '生成封面' }}</button>
                <button v-if="previewExport" type="button" :disabled="!filmTimeline.clips.length || subtitleBurning || exportRunning || jobRunning" @click="openExportConfirmation()">重新合并</button>
                <a v-else :href="exportedFilmDownloadUrl(completedExport)" target="_blank" rel="noopener">下载已保存视频</a>
              </nav>
              <button class="primary" :disabled="!wb.ready || quickFilmSaving || (!previewExport && !filmTimeline.clips.length) || subtitleBurning || exportRunning || jobRunning" type="button" @click="openExportConfirmation(previewExport)">{{ exportRunning && !subtitleBurning ? '正在导出' : previewExport?.burned_subtitle_url ? '下载带字幕视频' : '导出视频' }}</button>
            </div>
          </header>
          <p v-if="subtitleBurnError && !productionPreview" class="wb-error" role="alert">{{ subtitleBurnError }}</p>
          <div v-if="!previewExport" class="workbench-film-preview">
            <Teleport :to="exportScreen || 'body'" :disabled="!exportScreen">
            <StoryVideoPlayer v-if="currentFilmClip" ref="filmPlayer" :src="currentFilmClip.videoUrl" :still="currentFilmClip.kind === 'image' ? currentFilmClip.source?.url : undefined" :placeholder-aspect="wb.data.film?.ratio || project.aspect_ratio" :next-video="nextFilmVideo"
              :poster="currentFilmClip.source?.poster || undefined" :clip-navigation="!exportConfirmation"
              @previous="filmTrack?.selectAdjacent(-1)" @next="filmTrack?.selectAdjacent(1)"
              :timeline="{ offset: currentFilmClip.start, duration: filmTimeline.duration, clip: inlineFilmEnabled ? { id: currentFilmClip.id, start: currentFilmClip.trimStart || 0, end: currentFilmClip.end, speed: currentFilmClip.speed || 1, muted: currentFilmClip.muted, volume: currentFilmClip.volume } : undefined }" :motion="filmMotion" :mirror-x="currentFilmClip.mirrorX === true" :look="displayLook" :dissolve="filmDissolve" film
              @metadata="recordFilmSourceDuration" @timeupdate="updateFilmPreview" @playback="filmPlayback = $event" @seek="seekFilmPreview" @ended="advanceFilmPreview" v-slot="{ videoArea }">
              <FilmPreviewCaptions :cues="filmActiveCaptions" :area="videoArea" />
              <div v-if="quickFilmLook === 'post' && videoArea" ref="filmFocusMonitor" class="film-post-monitor"
                :style="{left:videoArea.left+'px',top:videoArea.top+'px',width:videoArea.width+'px',height:videoArea.height+'px'}"></div>
            </StoryVideoPlayer>
            </Teleport>
            <audio v-if="currentFilmClip" ref="filmSound" src="/film-sfx/whip.wav" preload="auto" @loadedmetadata="syncFilmSound"></audio>
            <div v-else class="workbench-film-empty"><span>▷</span><strong>{{ bypassedFilmShots.size && !activeFilmDraftClips.length ? '没有参与剪辑的片段' : segments.length ? '暂无可播放镜头' : '暂无镜头' }}</strong><button type="button" @click="openWorkbenchStep('shots')">进入分镜制作</button></div>
          </div>
          <section v-if="previewExport" class="episode-export-result">
            <div class="episode-export-player" :class="`ratio-${project.aspect_ratio.replace(':','-')}`"><StoryVideoPlayer ref="filmPlayer" :key="previewExport.output_url" :src="previewExport.output_url" film clip-navigation @previous="filmTrack?.selectAdjacent(-1)" @next="filmTrack?.selectAdjacent(1)" @timeupdate="filmExportTime = $event" v-slot="{ videoArea }">
                <FilmPreviewCaptions v-if="!previewExport.burned_subtitle_url" :cues="filmActiveCaptions" :area="videoArea" />
              </StoryVideoPlayer></div>
            <a v-if="latestCoverPoster" class="episode-cover-latest" :href="latestCoverPoster.url" target="_blank" rel="noopener"><img :src="latestCoverPoster.url" alt="最新成片封面" /><span><small>最新封面</small><strong>{{ latestCoverPoster.title }}</strong><em v-if="latestCoverPoster.frame_time_seconds != null">{{ Number(latestCoverPoster.frame_time_seconds).toFixed(2) }} 秒画面</em></span><b>查看大图</b></a>
          </section>
          <section class="episode-production-timeline">
            <div class="film-inline-tools">
              <button type="button" :disabled="!wb.ready || quickFilmSaving || Boolean(filmTrim)" @click="openFilmInsert"><WorkbenchIcon name="plus" />添加片段</button>
              <template v-if="inlineFilmEnabled && currentFilmClip && !missingFilmClipIds.has(currentFilmClip.id) && (!filmTrack?.selectionKind || filmTrack.selectionKind === 'video')">
                <label class="film-inline-duration">时长 <input type="number" :value="Number(currentFilmClip.duration.toFixed(2))" min=".04" max="900" step=".01" :disabled="!wb.ready || quickFilmSaving" @change="setInlineFilmDuration($event.target.valueAsNumber, $event.target)" @keydown.enter="$event.target.blur()" /> 秒</label>
                <button v-if="currentFilmClip.segment" type="button" @click="editFilmShot">编辑分镜</button>
                <MasterPanel v-if="currentFilmClip.source?.stage_master" :key="currentFilmClip.videoUrl"
                  :episode-id="episode.id" :master="currentFilmClip.source.stage_master" :proxy="currentFilmClip.videoUrl"
                  :time="filmSourceTime" @open="filmPlayer?.pause()" />
                <button type="button" :aria-expanded="quickFilmSpeed" :disabled="!wb.ready || quickFilmSaving" @click="quickFilmSpeed = !quickFilmSpeed; quickFilmCutId = ''; quickFilmLook = false">变速 · {{ Number((currentFilmClip.speed || 1).toFixed(3)) }}×</button>
                <button type="button" :aria-expanded="quickFilmLook === 'filter'" :disabled="!wb.ready || quickFilmSaving" @click="toggleFilmLookPanel('filter')">滤镜</button>
                <button v-if="currentFilmClip.videoUrl || currentFilmClip.kind==='image'" type="button" :aria-expanded="quickFilmLook === 'post'"
                  :disabled="!wb.ready || quickFilmSaving" @click="toggleFilmLookPanel('post')">后期</button>
                <button v-if="currentFilmClip.videoUrl" type="button" :aria-pressed="currentFilmClip.mirrorX === true"
                  :disabled="!wb.ready || quickFilmSaving || Boolean(filmTrim)" @click="toggleInlineFilmMirror">左右镜像</button>
                <FilmLookFields v-if="quickFilmLook === 'filter'" :look="displayLook" :clip-start="currentFilmClip.trimStart || 0" :clip-end="currentFilmClip.end" :speed="currentFilmClip.speed || 1" :disabled="quickFilmSaving" @preview="lookPreview = $event" @change="editInlineFilmLook" />
                <FilmPostFields v-if="quickFilmLook === 'post' && (currentFilmClip.videoUrl || currentFilmClip.kind==='image')" :key="currentFilmClip.id"
                  :look="currentFilmClip.look" :source-time="filmSourceTime" :clip-start="currentFilmClip.trimStart || 0" :clip-end="currentFilmClip.end"
                  :speed="currentFilmClip.speed" :monitor="filmFocusMonitor" :disabled="quickFilmSaving"
                  @pause="filmPlayer?.pause()" @seek="seekFilmPreview(currentFilmClip.start + $event)"
                  @preview="lookPreview = $event" @change="editInlineFilmLook" />
                <div v-if="quickFilmSpeed" class="film-inline-fields">
                  <label>倍速 <input type="number" :value="Number((currentFilmClip.speed || 1).toFixed(3))" min=".25" max="4" step=".01" :disabled="quickFilmSaving" @change="setInlineFilmSpeed($event.target.valueAsNumber, $event.target)" @keydown.enter="$event.target.blur()" /> ×</label>
                  <button v-for="speed in filmSpeedPresets" :key="speed" type="button" :disabled="quickFilmSaving" :aria-pressed="(currentFilmClip.speed || 1) === speed" @click="setInlineFilmSpeed(speed)">{{ speed }}×</button>
                </div>
                <div v-else-if="quickFilmCut" class="film-inline-fields">
                  <FilmTransitionFields :effect="quickFilmCut.effect" :disabled="quickFilmSaving"
                    @change="editInlineFilmCut" @preview="previewInlineFilmCut()" @remove="editInlineFilmCut(null)" />
                </div>
                <FilmSourceInfo :url="currentFilmClip.videoUrl" />
              </template>
              <button type="button" :disabled="!filmTrack?.canDeleteSelection" @click="filmTrack?.deleteSelection()">{{ filmTrack?.deleteLabel || '删除所选' }}</button>
              <button v-if="missingFilmClipIds.size" type="button" :disabled="!wb.ready || quickFilmSaving || Boolean(filmTrim)"
                @click="removeFilmItems({ video: [...missingFilmClipIds] }, true)">清理全部缺失片段（{{ missingFilmClipIds.size }}）</button>
              <p v-if="quickFilmError" class="wb-error" role="alert">{{ quickFilmError }}</p>
            </div>
            <FilmTimelineTracks ref="filmTrack" :remove-items="removeFilmItems" :key="episode.id" :episode-id="episode.id" :film="wb.data.film" :output="previewExport"
              :current-clip-id="currentFilmClip?.id" @select-clip="selectFilmClip" :clips="filmTimeline.clips" :movable="!sceneFilter" :duration="filmTimeline.duration" :edit-duration="filmTrackEditDuration"
              :position="filmPlayheadOffset" :edit-position="filmTrackEditPosition"
              :playing="filmPlayback.playing" :muted="filmPlayback.muted" :seek-revision="filmSeekRevision"
              :editable="wb.ready && (inlineFilmEnabled || wb.data.film?.clips?.length === 0) && !quickFilmSaving" :trimming="Boolean(filmTrim)" :save="saveQuickFilm" @seek="seekFilmPreview">
              <template #default="{ isSelected, pixelsPerSecond, videoShifts, snapping, snapPoints, snapTime, setSnapGuide, trackExtent }">
                <FilmTimelineRuler :extent="trackExtent" :duration="filmTimeline.duration" :position="filmPlayheadOffset" :pixels-per-second="pixelsPerSecond"
                  :snap-time="snapTime" @snap-end="setSnapGuide(null)"
                  @seek="seekFilmRuler" @scrub-start="startFilmScrub" @scrub-end="finishFilmScrub" />
                <i class="film-timeline-playhead" :style="{ '--timeline-offset': filmPlayheadOffset }" aria-hidden="true"></i>
                <div v-if="visibleFilmCuts.length" class="film-inline-cuts">
                  <button v-for="cut in visibleFilmCuts" :key="cut.left.id" type="button" :style="{ '--timeline-offset': cut.time }" :class="{ applied: cut.effect }" :disabled="!wb.ready || quickFilmSaving"
                    :aria-label="cut.effect ? `编辑${filmTransitionInfo(cut.effect)?.label || ''}转场` : '添加转场'" :title="cut.effect ? `编辑${filmTransitionInfo(cut.effect)?.label || ''}转场` : '添加转场'" :aria-pressed="quickFilmCut?.left.id === cut.left.id"
                    @click="selectInlineFilmCut(cut)"><WorkbenchIcon :name="cut.effect && filmTransitionInfo(cut.effect)?.icon || 'plus'" /></button>
                </div>
                <button v-for="clip in visibleFilmClips" :key="clip.id"
                  :class="{ ready: !!clip.source, current: currentFilmClip === clip }"
                  data-film-kind="video" :data-film-id="clip.id" :data-film-selected="isSelected('video', clip.id)"
                  :style="{ '--timeline-offset': clip.start, '--clip-duration': clip.duration, '--film-video-shift': videoShifts.get(clip.id) }" :aria-pressed="currentFilmClip === clip"
                  :title="`${filmClipTitle(clip)} · ${formatVideoEditSecond(clip.duration)} 秒`" type="button" @click="selectFilmClip(clip)">
                  <span :class="{ 'film-black-thumb': clip.kind === 'color' }">
                    <img v-if="clip.source?.poster || clip.source?.kind === 'image'" :src="clip.source.poster || clip.source.url" :style="clip.mirrorX ? { transform: 'scaleX(-1)' } : undefined" alt="" @error="onShotPosterError" />
                    <video v-else-if="clip.videoUrl && !clip.segment" :src="clip.videoUrl" muted preload="metadata" playsinline></video>
                    <b v-else-if="clip.segment">{{ clip.videoUrl ? '▷' : '待生成' }}</b>
                  </span>
                  <div><strong>{{ filmClipTitle(clip) }}</strong><em>{{ clip.speed && clip.speed !== 1 ? `${Number(Number(clip.speed).toFixed(3))}× · ` : '' }}{{ formatVideoEditSecond(clip.duration) }} 秒</em></div>
                </button>
                <FilmClipTrimHandles v-if="inlineFilmEnabled && currentFilmClip?.source && visibleFilmClips.includes(currentFilmClip)"
                  :key="currentFilmClip.id" :clip="currentFilmClip" :label="filmClipTitle(currentFilmClip)"
                  :source-duration="currentFilmClip.limit" :fps="wb.data.film?.fps || 30"
                  :pixels-per-second="pixelsPerSecond" :track="filmTrack?.scrollContainer" :disabled="!wb.ready || quickFilmSaving || videoShifts.size > 0 || Boolean(currentFilmClip.segment && currentFilmClip.videoUrl && !hasFilmSourceDuration(currentFilmClip.segment))"
                  :snapping="snapping" :snap-points="snapPoints" @snap="setSnapGuide"
                  @start="startFilmTrim" @preview="previewFilmTrim" @finish="finishFilmTrim" />
              </template>
            </FilmTimelineTracks>
          </section><button class="wb-video-history-tab" type="button" @click="wb.openHistory('film')"><span>历史记录</span><WorkbenchIcon name="history" /></button>

        </template>
      </section>
    </div>

    <StoryboardPreview v-if="storyboardPreviewOpen && activeStep === 'shots' && episode" :key="episode.id" :episode="episode" :wb="wb" @close="storyboardPreviewOpen = false" @edit-shot="editPreviewShot" />
    <input ref="shotImageUpload" type="file" hidden accept="image/jpeg,image/png,image/webp" @change="uploadWorkbenchShotImage" />
    <input ref="localVideoInput" type="file" hidden accept="video/mp4,video/webm" @change="importLocalVideo" /><WorkbenchDialogs v-if="episode" :wb="wb" :episode="episode" :shot="currentShot" :models="videoOptions.models" :generation-busy="agentPanel?.shortcutBusy" @generate-character="generateCharacterDraft" @reextract="reextractWorkbench" @batch="generateWorkbenchBatch" @insert-preset="insertWorkbenchPresets" @select-model="selectWorkbenchModel" @select-library="selectWorkbenchLibrary" />
    <WorkbenchVideoRegion v-if="wb.videoRegion" :shot="wb.videoRegion" :wb="wb" />
    <WorkbenchVoice v-if="episode && wb.modal === 'voice'" :wb="wb" :episode="episode" />
    <WorkbenchImageEditor v-if="wb.imageEditor" :source="wb.imageEditor" :busy="wb.busy" :fetch-image="url => storyApi.workbenchImageSource(episode.id,url)" :remove-background="file => storyApi.workbenchRemoveBackground(episode.id,file)" @close="wb.imageEditor = null" @save="saveWorkbenchImage" @ai="workbenchImageAi" />
    <FilmClipPicker v-if="episode && filmInsert" :episode-id="episode.id" :anchor="filmInsert.anchor" :shots="shotMedia" :assets="filmAssets"
      :loading="filmLibraryLoading" :error="filmLibraryError" :insert="insertFilmClip" @upload="filmAssets.unshift($event)" @close="filmInsert = null" />
    <WorkbenchFilmEditor v-if="episode && wb.filmEditor" :wb="wb" :episode="episode" :read-subtitles="filmTrack?.readSubtitles" @close="wb.filmEditor = false" :previewing-export="Boolean(exportConfirmation)" @export="showExportPreview" @edit="openVideoHistory" />
    <WorkbenchOverlay v-if="wb.fullPrompt && currentShot" title="分镜脚本" kind="fullscreen" @close="wb.fullPrompt = false"><StoryPromptEditor v-model="segmentDrafts[currentShot.id].videoPrompt" class="wb-full-prompt" label="全屏分镜脚本" :references="promptMentionReferences(currentShot)" @reference="bindPromptMention(currentShot, $event)" /><template #footer><button type="button" @click="wb.fullPrompt = false">完成</button><button class="primary" type="button" @click="saveSegment(currentShot)">保存修改</button></template></WorkbenchOverlay>
    <WorkbenchOverlay v-if="libraryVideoPreview" :title="libraryVideoPreview.segment_index ? `镜头 ${libraryVideoPreview.segment_index} · V${libraryVideoPreview.version_no || 1}` : (libraryVideoPreview.label || '历史分镜视频')" width="780px" @close="libraryVideoPreview = null">
      <div class="wb-library-video-preview">
        <StoryVideoPlayer :key="libraryVideoPreview.id" :src="libraryVideoPreview.url" :poster="libraryVideoPreview.thumbnail_url || undefined" film />
        <div v-if="libraryVideoPreview.model_name || libraryVideoPreview.duration_seconds || libraryVideoPreview.location" class="wb-library-video-meta">
          <span v-if="libraryVideoPreview.model_name">{{ libraryVideoPreview.model_name }}</span>
          <span v-if="libraryVideoPreview.duration_seconds">{{ Math.round(libraryVideoPreview.duration_seconds * 10) / 10 }}s</span>
          <span v-if="libraryVideoPreview.location">{{ libraryVideoPreview.location }}</span>
          <span v-if="libraryVideoPreview.is_current" class="is-current">当前采用版本</span>
        </div>
        <p v-if="libraryVideoPreview.prompt" class="wb-library-video-prompt">{{ libraryVideoPreview.prompt }}</p>
      </div>
      <template #footer>
        <button v-if="libraryVideoPreview.segment_id && segments.some(shot => shot.id === libraryVideoPreview.segment_id)" type="button" @click="locateLibraryShot(libraryVideoPreview)">前往该分镜</button>
        <button v-if="currentShot" type="button" class="primary" @click="referenceLibraryVideoToShot({ item: libraryVideoPreview, shot: currentShot })">引用到当前镜头（镜头 {{ wb.shotLabel(currentShot) }}）</button>
        <button type="button" @click="libraryVideoPreview = null">关闭</button>
      </template>
    </WorkbenchOverlay>
    <WorkbenchOverlay v-if="scenePicker || shotFramePicker" :title="scenePicker ? '选择素材' : '添加分镜图'" width="820px" :busy="imagePickerBusy" @close="closeImagePicker">
      <p v-if="scenePicker?.error || shotFramePicker?.error" class="wb-error" role="alert">{{ scenePicker?.error || shotFramePicker?.error }}</p>
      <FrameLibraryGrid :picker-category="scenePicker ? 'scene' : 'frame'" :project-id="project.id"
        :selected-id="scenePicker?.versionId" :selected-url="scenePicker ? selectedLibrarySceneUrl : ''"
        :busy="imagePickerBusy" @select="selectLibraryImage" />
      <template #footer>
        <button v-if="scenePicker && (scenePicker.versionId || scenePicker.mixed)" type="button" class="danger"
          :disabled="imagePickerBusy" @click="applyScenePickerSelection('')">取消绑定</button>
        <button type="button" :disabled="imagePickerBusy" @click="closeImagePicker">关闭</button>
        <button v-if="scenePicker" type="button" class="primary" :disabled="imagePickerBusy"
          @click="openSceneGenerator(scenePicker)">{{ scenePicker.versionId ? 'AI 处理场景' : 'AI 生成场景' }}</button>
      </template>
    </WorkbenchOverlay>

    <div v-if="frameConfirmation" class="cost-modal frame-generation-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="frame-generation-title">
        <header><span>分镜 {{ wb.shotLabel(frameConfirmation.segment) }}</span><button type="button" aria-label="关闭生成帧弹窗" @click="frameConfirmation = null"><StoryCloseIcon /></button></header>
        <h2 id="frame-generation-title">{{ frameConfirmation.chain ? '重生成连续帧' : (shotImages(frameConfirmation.segment).length ? '生成另一张分镜图' : '生成分镜图') }}</h2>
        <div class="frame-generation-form">
          <label><span>图片模型</span><StorySelect v-model="frameSettings[frameConfirmation.segment.id].modelName" aria-label="选择图片模型" :options="imageOptions.models.map((model) => ({ value: model.model_name, label: model.display_name }))" @change="onImageModelChange(frameConfirmation.segment.id)" /></label>
          <label v-if="hasNamedCharacters(frameConfirmation.segment)" class="audio-switch frame-character-switch"><input :checked="frameSettings[frameConfirmation.segment.id].referenceMode === 'CONSISTENT'" type="checkbox" @change="onFrameCharacterReferenceToggle(frameConfirmation.segment.id, $event.target.checked)" /><span>采用角色参考图</span></label>
          <p v-if="frameConfirmation.chain" class="frame-chain-note">当前分镜生成成功后，将继续重生成同场景的后续连续帧。</p>
        </div>
        <footer class="cost-modal__actions"><button class="cost-modal__cancel" type="button" @click="frameConfirmation = null">取消</button><button class="cost-modal__confirm" type="button" @click="confirmFrameGeneration">确认生成</button></footer>
      </section>
    </div>

    <WorkbenchOverlay v-if="aiPromptProposalDialog" :title="`镜头 ${wb.shotLabel(aiPromptProposalDialog.segment)} · 候选提示词`"
      width="620px" :busy="Boolean(savingSegmentId)" @close="aiPromptProposalDialog = null">
      <textarea class="ai-prompt-proposal" aria-label="候选提示词" :value="aiPromptProposalDialog.prompt" readonly />
      <template #footer>
        <button type="button" :disabled="Boolean(savingSegmentId)" @click="aiPromptProposalDialog = null">关闭</button>
        <button class="primary" type="button" :disabled="Boolean(savingSegmentId) || jobRunning" @click="acceptAiPromptProposal">应用到分镜</button>
      </template>
    </WorkbenchOverlay>

    <div v-if="videoConfirmation" class="cost-modal video-confirmation-modal" :class="{ 'h3-video-confirmation': videoConfirmation.finalPrompt }">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="video-confirmation-title">
        <header class="video-confirmation-header">
          <div>
            <span>分镜 {{ wb.shotLabel(videoConfirmation.segment) }}</span>
            <h2 id="video-confirmation-title">确认生成视频</h2>
          </div>
          <button type="button" aria-label="关闭视频生成确认弹窗" :disabled="optimizingConfirmationPrompt" @click="videoConfirmation = null; copiedConfirmationPrompt = false"><StoryCloseIcon /></button>
        </header>
        <div class="video-confirmation-body">
          <dl>
            <div><dt>模型</dt><dd>{{ modelLabel(videoConfirmation.settings.modelName) }}</dd></div>
            <div><dt>规格</dt><dd>{{ videoConfirmation.settings.resolution.toUpperCase() }} · {{ videoConfirmation.settings.durationSeconds }} 秒</dd></div>
            <div v-if="videoConfirmation.vgenvTier">
              <dt>模型档位</dt>
              <dd>
                <StorySelect v-model="videoConfirmation.vgenvTier" class="video-confirmation-tier"
                  aria-label="模型档位" :menu-min-width="112" :options="vgenvTiers" />
              </dd>
            </div>
            <div><dt>生成方式</dt><dd>{{ videoConfirmation.textOnly ? '文生视频' : (videoConfirmation.strictFirstFrame ? (videoConfirmation.settings.lastFrameUrl ? '首尾帧生成' : '首帧生成') : (videoConfirmation.usesPreviousTail ? videoInputSummary(videoConfirmation.segment) : '参考素材生成')) }}</dd></div>
            <div>
              <dt>画面风格</dt>
              <dd>
                <StorySelect :model-value="videoConfirmation.styleVersionId" class="video-confirmation-style" aria-label="本次画面风格"
                  :options="videoStyleOptions" :menu-min-width="220" :disabled="videoConfirmation.refreshingStyle || optimizingConfirmationPrompt"
                  @change="selectVideoConfirmationStyle" />
              </dd>
            </div>
            <div v-if="videoConfirmation.sceneReference"><dt>场景参考</dt><dd>{{ videoConfirmation.sceneReference.name }}</dd></div>
            <div v-if="!videoConfirmation.finalPrompt && videoConfirmation.usesShotImage"><dt>分镜图</dt><dd>参与生成</dd></div>
            <div v-if="videoConfirmation.customReference"><dt>自定义参考</dt><dd>已启用</dd></div>
            <div v-if="videoConfirmation.videoReference"><dt>视频参考</dt><dd>{{ videoConfirmation.videoReference.label }} · {{ videoConfirmation.videoReference.durationSeconds.toFixed(1) }} 秒</dd></div>
            <div v-if="videoConfirmation.assetCount"><dt>角色素材</dt><dd>{{ videoConfirmation.assetCount }} 个</dd></div>
            <div v-if="videoConfirmation.skippedCharacterNames?.length"><dt>文字生成</dt><dd>{{ videoConfirmation.skippedCharacterNames.join('、') }}</dd></div>
            <template v-if="!['BYOK', 'LOCAL_COMPSHARE', 'LOCAL_H3'].includes(videoConfirmation.estimate?.billing_mode)">
              <div><dt>预冻结</dt><dd>{{ formatBillingAmount(videoConfirmation.estimate, 'reserve_amount', 'reserve_amount_credits') }}</dd></div>
              <div><dt>可用余额</dt><dd>{{ formatBillingAmount(videoConfirmation.estimate, 'available_cny') }}</dd></div>
            </template>
            <div v-else><dt>计费方式</dt><dd>{{ videoConfirmation.estimate?.billing_mode === 'LOCAL_H3' ? '本地机器' : (videoConfirmation.directCompshare ? '优云智算' : '自有 API') }}</dd></div>
          </dl>
          <p v-if="videoConfirmation.directCompshare">任务将由当前浏览器直连优云智算，平台不记录成本或余额消耗。</p>
          <p v-else-if="videoConfirmation.estimate?.billing_mode === 'BYOK'">{{ videoConfirmation.estimate.sufficient ? '费用由你配置的接口服务商结算。' : '请在「AI 接口」保存' + (videoConfirmation.estimate.provider_name || '视频') + '密钥。' }}</p>
          <p v-else-if="videoConfirmation.estimate?.billing_mode !== 'LOCAL_H3'" :class="{ error: !videoConfirmation.estimate?.sufficient }">{{ videoConfirmation.estimate?.sufficient ? '提交后先冻结预计上限，成功按实际用量结算，失败自动退回。' : '余额不足，请联系管理员充值后再生成。' }}</p>
          <div v-if="videoConfirmation.finalPrompt" class="h3-prompt-preview" :aria-busy="videoConfirmation.refreshingStyle">
            <fieldset v-if="videoConfirmation.finalPrompt.references.length" class="h3-prompt-references">
              <legend>参考素材顺序</legend>
              <ol>
                <li v-for="item in videoConfirmation.finalPrompt.references" :key="item.label">
                  <img v-if="item.kind === 'image'" :src="item.url" alt="" />
                  <span><b>{{ item.label }}</b> {{ item.name }} · {{ item.purpose }}</span>
                </li>
              </ol>
            </fieldset>
            <div class="h3-prompt-text">
              <div class="h3-prompt-heading">
                <label for="video-confirmation-prompt">{{ ['compshare', 'vgenv'].includes(videoConfirmation.model.provider_key) ? '提交提示词' : '最终提示词' }} <small v-if="videoConfirmation.finalPrompt.optimized">已优化</small><small v-else-if="videoConfirmation.finalPrompt.outdated">待重新优化</small></label>
                <div class="h3-prompt-heading-actions">
                  <small v-if="videoConfirmation.model.provider_key === 'compshare'">优云 Context-IR 已开启</small>
                  <small v-else-if="videoConfirmation.model.provider_key === 'vgenv'">由 vgenv 在提交后优化</small>
                  <button
                    v-if="videoConfirmation.model.provider_key === 'local-h3'"
                    class="h3-prompt-action h3-prompt-optimize"
                    type="button"
                    :disabled="optimizingConfirmationPrompt || videoConfirmation.refreshingStyle"
                    @click="optimizeConfirmationPrompt"
                  ><WorkbenchIcon name="sparkles" /><span>{{ optimizingConfirmationPrompt ? '正在优化…' : (videoConfirmation.finalPrompt.optimized ? '重新生成' : '优化提示词') }}</span></button>
                  <button
                    v-if="videoConfirmation.finalPrompt.prompt"
                    class="h3-prompt-action"
                    type="button"
                    :disabled="optimizingConfirmationPrompt || videoConfirmation.refreshingStyle"
                    @click="copyConfirmationPrompt"
                  ><WorkbenchIcon name="copy" /><span>{{ copiedConfirmationPrompt ? '已复制' : '复制' }}</span></button>
                </div>
              </div>
              <textarea id="video-confirmation-prompt" :value="videoConfirmation.finalPrompt.prompt" spellcheck="false" readonly />
            </div>
          </div>
        </div>
        <footer class="video-confirmation-footer">
          <p v-if="videoConfirmation.finalPrompt?.error" class="error" role="alert">{{ videoConfirmation.finalPrompt.error }}</p>
          <div class="cost-modal__actions">
            <button class="cost-modal__cancel" type="button" :disabled="optimizingConfirmationPrompt" @click="videoConfirmation = null; copiedConfirmationPrompt = false">取消</button>
            <button class="cost-modal__confirm" type="button" :disabled="!videoConfirmation.estimate?.sufficient || optimizingConfirmationPrompt || videoConfirmation.refreshingStyle" @click="requestConfirmVideoGeneration">{{ optimizingConfirmationPrompt ? '正在优化…' : videoConfirmation.refreshingStyle ? '正在更新…' : '确认并生成' }}</button>
          </div>
        </footer>
      </section>
    </div>

    <WorkbenchOverlay v-if="optimizeBeforeGeneratePrompt && videoConfirmation" title="是否先优化提示词？" kind="optimize-confirm" width="460px" @close="optimizeBeforeGeneratePrompt = false">
      <p>当前为本机 MiniMax H3 且提示词尚未优化，是否自动优化提示词后立即生成视频？</p>
      <template #footer>
        <button type="button" @click="skipOptimizeAndConfirmVideoGeneration">直接生成</button>
        <button type="button" @click="optimizeBeforeGeneratePrompt = false">取消</button>
        <button class="primary" type="button" @click="optimizeAndConfirmVideoGeneration">自动优化并生成</button>
      </template>
    </WorkbenchOverlay>

    <div v-if="customReferenceUploader" class="cost-modal custom-reference-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="custom-reference-title">
        <header><span>分镜 {{ wb.shotLabel(customReferenceUploader.segment) }}</span><button :disabled="customReferenceUploader.uploading" type="button" aria-label="关闭自定义参考图上传" @click="customReferenceUploader = null"><StoryCloseIcon /></button></header>
        <h2 id="custom-reference-title">上传自定义参考图</h2>
        <input ref="customReferenceFileInput" hidden type="file" accept="image/jpeg,image/png,image/webp" @change="onCustomReferenceFileChange" />
        <button class="custom-reference-dropzone" :class="{ dragging: customReferenceUploader.dragging, ready: customReferenceUploader.file }" type="button" @click="chooseCustomReferenceFile" @dragenter.prevent="customReferenceUploader.dragging = true" @dragover.prevent="customReferenceUploader.dragging = true" @dragleave.prevent="customReferenceUploader.dragging = false" @drop.prevent="dropCustomReferenceInModal">
          <img v-if="customReferenceUploader.previewUrl" :src="customReferenceUploader.previewUrl" alt="自定义参考图预览" />
          <span v-else><b aria-hidden="true">＋</b><strong>选择或拖入图片</strong><small>JPEG、PNG、WebP，最大 10MB</small></span>
          <em>{{ customReferenceUploader.dragging ? '松开即可选择' : (customReferenceUploader.file ? '已选择，点击可更换' : '点击选择或拖拽上传') }}</em>
        </button>
        <p class="custom-reference-warning">手动上传的真人或高度写实人脸可能无法通过视频模型校验，建议使用场景、物体或可信 AI 素材。</p>
        <p v-if="customReferenceUploader.error" class="custom-reference-error">{{ customReferenceUploader.error }}</p>
        <footer class="cost-modal__actions"><button class="cost-modal__cancel" :disabled="customReferenceUploader.uploading" type="button" @click="customReferenceUploader = null">取消</button><button class="cost-modal__confirm" :disabled="customReferenceUploader.uploading || !customReferenceUploader.file" type="button" @click="uploadCustomReference">{{ customReferenceUploader.uploading ? '正在上传' : '上传并使用' }}</button></footer>
      </section>
    </div>

    <div v-if="continuityFramePicker" class="cost-modal continuity-frame-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="continuity-frame-title">
        <header><span>分镜 {{ wb.shotLabel(continuityFramePicker.segment) }} · 选择衔接画面</span><button :disabled="continuityFramePicker.saving" type="button" aria-label="关闭视频选帧" @click="closeContinuityFramePicker"><StoryCloseIcon /></button></header>
        <div v-if="continuityFramePicker.loading" class="continuity-frame-loading"><i></i><span>正在读取可选视频</span></div>
        <div v-else class="continuity-frame-layout">
          <div class="continuity-frame-workspace">
            <h2 id="continuity-frame-title">从视频中选择画面</h2>
            <div class="continuity-frame-player" :class="`ratio-${project.aspect_ratio.replace(':','-')}`">
              <video v-if="continuityFramePicker.selectedVideo" :key="continuityFramePicker.selectedVideo.id" ref="continuityFrameVideo" :src="continuityFramePicker.selectedVideo.output_url" controls playsinline preload="auto" @loadedmetadata="onContinuityVideoMetadata" @timeupdate="onContinuityVideoTimeUpdate"></video>
            </div>
            <div class="continuity-frame-timeline">
              <input :value="continuityFramePicker.timeSeconds" type="range" min="0" :max="Math.max(0, continuityFramePicker.durationSeconds - 0.04)" step="0.04" aria-label="选择视频画面时间" @input="seekContinuityFrame" />
              <div><strong>{{ continuityFrameTimeLabel(continuityFramePicker.timeSeconds) }}</strong><span>{{ continuityFrameTimeLabel(continuityFramePicker.durationSeconds) }}</span></div>
            </div>
            <p>播放视频或拖动时间轴，停在需要衔接的画面后确认。</p>
            <div class="continuity-frame-warning"><b aria-hidden="true">!</b><span>若选择的不是紧邻上一视频的尾帧，所选画面必须不含人脸，否则可能无法通过视频模型校验。</span></div>
          </div>
          <aside class="continuity-video-panel">
            <header>
              <div class="continuity-video-heading"><span>选择视频</span><b>{{ continuityFramePicker.videos.length }}</b></div>
              <div class="continuity-video-filters">
                <StorySelect v-model="continuityFramePicker.projectId" :options="continuityFrameProjectOptions" aria-label="筛选视频所属项目" :menu-min-width="220" @change="onContinuityFrameProjectChange" />
                <label><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg><input v-model="continuityFramePicker.keyword" type="search" placeholder="搜索视频提示词" @input="queueContinuityFrameSearch" @keyup.enter="loadContinuityFrameVideos({ preserveSelection: true })" /></label>
              </div>
            </header>
            <div class="continuity-video-list">
              <button v-for="video in continuityFramePicker.videos" :key="video.id" :class="{ active: continuityFramePicker.selectedVideo?.id === video.id }" :disabled="continuityFramePicker.saving" type="button" @click="selectContinuitySourceVideo(video)">
                <span class="continuity-video-thumb"><img v-if="continuityVideoPoster(video)" :src="continuityVideoPoster(video)" alt="" /><i v-else aria-hidden="true">▶</i></span>
                <span class="continuity-video-copy"><strong>{{ video.source_project_title ? `${video.source_project_title} · ` : '' }}分镜 {{ video.source_segment_index }} · 第 {{ video.version_no }} 版</strong><small><template v-if="video.source_episode_no">第 {{ video.source_episode_no }} 集 · </template>{{ video.resolution?.toUpperCase() }} · {{ video.duration_seconds }} 秒</small><em>{{ video.is_current ? '当前使用' : formatVideoTime(video.created_at) }}</em></span>
                <i aria-hidden="true">✓</i>
              </button>
              <p v-if="continuityFramePicker.sourceLoading" class="continuity-video-loading">正在筛选视频</p>
              <p v-else-if="!continuityFramePicker.videos.length" class="continuity-video-empty">暂无匹配视频</p>
            </div>
          </aside>
        </div>
        <footer class="cost-modal__actions"><span class="continuity-frame-selected-count">已选 {{ segmentSettings[continuityFramePicker.segment.id]?.previousFrames?.length || 0 }}/9</span><button v-if="hasSelectedPreviousFrame(continuityFramePicker.segment) && previousSegment(continuityFramePicker.segment)" class="continuity-frame-default" :disabled="continuityFramePicker.saving" type="button" @click="resetContinuityFrameSelection">恢复默认尾帧</button><button class="cost-modal__cancel" :disabled="continuityFramePicker.saving" type="button" @click="closeContinuityFramePicker">完成</button><button class="cost-modal__confirm" :disabled="continuityFramePicker.saving || continuityFramePicker.loading || !continuityFramePicker.selectedVideo" type="button" @click="confirmContinuityFrameSelection"><i v-if="continuityFramePicker.saving" class="continuity-frame-spinner" aria-hidden="true"></i>{{ continuityFramePicker.saving ? '正在保存画面' : '添加当前画面' }}</button></footer>
      </section>
    </div>

    <input ref="videoReferenceFileInput" class="visually-hidden" type="file" accept="video/mp4" @change="onVideoReferenceFileChange" />
    <div v-if="videoReferencePicker" class="cost-modal video-reference-modal" :class="{ 'has-dragged-source': videoReferencePicker.dragged }">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section ref="videoReferenceDialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="video-reference-title">
        <header><span>{{ videoReferencePicker.dragged ? videoReferencePicker.selectedSource.label : `分镜 ${wb.shotLabel(videoReferencePicker.segment)} · 视频参考` }}</span><button :disabled="videoReferencePicker.saving" type="button" aria-label="关闭视频参考" @click="closeVideoReferencePicker"><StoryCloseIcon /></button></header>
        <div v-if="videoReferencePicker.loading" class="continuity-frame-loading"><i></i><span>正在读取视频</span></div>
        <div v-else class="video-reference-layout">
          <div class="video-reference-workspace">
            <h2 id="video-reference-title">{{ videoReferencePicker.dragged ? '如何参考这段视频？' : '选择参考片段' }}</h2>
            <div v-if="videoReferencePicker.dragged" class="video-reference-modes" role="group" aria-label="参考方式">
              <button :aria-pressed="videoReferencePicker.mode === 'frame'" :disabled="videoReferencePicker.saving" type="button" @click="setVideoReferenceMode('frame')">参考一帧</button>
              <button :aria-pressed="videoReferencePicker.mode === 'clip'" :disabled="videoReferencePicker.saving || !supportsVideoReference(segmentSettings[videoReferencePicker.segment.id])" :title="supportsVideoReference(segmentSettings[videoReferencePicker.segment.id]) ? undefined : '当前模型不支持视频参考'" type="button" @click="setVideoReferenceMode('clip')">参考视频</button>
            </div>
            <div
              class="video-reference-player"
              :class="[{ dragging: videoReferencePicker.dragging }, `ratio-${project.aspect_ratio.replace(':','-')}`]"
              @dragenter.prevent="videoReferencePicker.dragging = !videoReferencePicker.dragged && !videoReferencePicker.saving"
              @dragover.prevent="videoReferencePicker.dragging = !videoReferencePicker.dragged && !videoReferencePicker.saving"
              @dragleave.prevent="videoReferencePicker.dragging = false"
              @drop.prevent="dropVideoReferenceFile"
            >
              <video v-if="videoReferencePicker.selectedSource" :key="videoReferencePicker.selectedSource.id" ref="videoReferencePlayer" :src="videoReferencePicker.selectedSource.url" controls playsinline :preload="videoReferencePicker.dragged ? 'auto' : 'metadata'"
                @loadedmetadata="onVideoReferenceMetadata" @loadeddata="updateVideoReferenceFrame" @seeking="updateVideoReferenceFrame" @seeked="updateVideoReferenceFrame" @timeupdate="onVideoReferenceTimeUpdate"
                @error="videoReferencePicker.frameReady = false; videoReferencePicker.error = '无法读取参考视频'"></video>
              <button v-else type="button" @click="chooseVideoReferenceFile"><b aria-hidden="true">+</b><span>上传 MP4</span></button>
            </div>
            <div v-if="videoReferencePicker.mode === 'frame'" class="video-reference-range">
              <div><strong>{{ videoReferenceTimeLabel(videoReferencePicker.timeSeconds) }}</strong></div>
              <label><span>取帧</span><input :value="videoReferencePicker.timeSeconds" :disabled="videoReferencePicker.saving || !videoReferencePicker.durationSeconds" type="range" min="0" :max="Math.max(0, videoReferencePicker.durationSeconds - 0.001)" step="0.001" @input="seekVideoReferenceFrame" /></label>
            </div>
            <div v-else-if="videoReferencePicker.selectedSource" class="video-reference-range">
              <div><strong>{{ videoReferenceTimeLabel(videoReferencePicker.startSeconds) }}–{{ videoReferenceTimeLabel(videoReferencePicker.endSeconds) }}</strong><span>{{ (videoReferencePicker.endSeconds - videoReferencePicker.startSeconds).toFixed(1) }} 秒</span></div>
              <label><span>起点</span><input :value="videoReferencePicker.startSeconds" type="range" min="0" :max="Math.max(0, videoReferencePicker.durationSeconds - 2)" step="0.1" @input="updateVideoReferenceRange('startSeconds', $event)" /></label>
              <label><span>终点</span><input :value="videoReferencePicker.endSeconds" type="range" min="0" :max="videoReferencePicker.durationSeconds" step="0.1" @input="updateVideoReferenceRange('endSeconds', $event)" /></label>
              <button type="button" @click="previewVideoReferenceClip">{{ videoReferencePicker.previewing ? '预览中' : '预览片段' }}</button>
            </div>
            <p v-if="videoReferencePicker.error" class="video-reference-error">{{ videoReferencePicker.error }}</p>
          </div>
          <aside v-if="!videoReferencePicker.dragged" class="video-reference-sources">
            <header>
              <div class="video-reference-source-heading"><span>选择视频</span><button :disabled="videoReferencePicker.saving" type="button" @click="chooseVideoReferenceFile"><b aria-hidden="true">+</b> 上传</button></div>
              <div class="video-reference-filters">
                <StorySelect v-model="videoReferencePicker.projectId" :options="videoReferenceProjectOptions" aria-label="筛选视频所属项目" :menu-min-width="220" @change="onVideoReferenceProjectChange" />
                <label><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg><input v-model="videoReferencePicker.keyword" type="search" placeholder="搜索视频提示词" @input="queueVideoReferenceSearch" @keyup.enter="loadVideoReferenceSources({ preserveSelection: true })" /></label>
              </div>
            </header>
            <div class="video-reference-source-list">
              <button v-if="videoReferencePicker.selectedSource?.source_type === 'LOCAL'" class="active video-reference-source-card" type="button"><span class="video-reference-source-thumb"><i aria-hidden="true">↑</i></span><span><strong>{{ videoReferencePicker.selectedSource.label }}</strong><small>本地上传</small></span><i aria-hidden="true">✓</i></button>
              <button v-for="source in videoReferencePicker.sources" :key="`${source.source_type}-${source.id}`" class="video-reference-source-card" :class="{ active: videoReferencePicker.selectedSource?.source_type === source.source_type && videoReferencePicker.selectedSource?.id === source.id }" :disabled="videoReferencePicker.saving" type="button" @click="selectVideoReferenceSource(source)">
                <span class="video-reference-source-thumb"><img v-if="source.thumbnail_url" :src="source.thumbnail_url" alt="" /><i v-else aria-hidden="true">▶</i></span><span><strong>{{ source.project_title ? `${source.project_title} · ` : '' }}{{ source.label }}</strong><small>{{ Number(source.duration_seconds || 0).toFixed(1) }} 秒<span v-if="source.is_default_previous"> · 上一分镜</span></small></span><i aria-hidden="true">✓</i>
              </button>
              <button v-if="!videoReferencePicker.sourceLoading && !videoReferencePicker.sources.length && videoReferencePicker.selectedSource?.source_type !== 'LOCAL'" class="video-reference-empty" type="button" @click="chooseVideoReferenceFile">暂无匹配视频，上传 MP4</button>
              <p v-if="videoReferencePicker.sourceLoading" class="video-reference-source-loading">正在筛选视频</p>
            </div>
          </aside>
        </div>
        <footer class="cost-modal__actions">
          <button v-if="!videoReferencePicker.dragged && segmentSettings[videoReferencePicker.segment.id]?.videoReferenceAssetId" class="role-picker-unbind" :disabled="videoReferencePicker.saving" type="button" @click="clearVideoReferenceAndClose(videoReferencePicker.segment.id)">移除参考</button>
          <button class="cost-modal__cancel" :disabled="videoReferencePicker.saving" type="button" @click="closeVideoReferencePicker">取消</button>
          <button v-if="videoReferencePicker.mode === 'frame'" class="cost-modal__confirm" :disabled="videoReferencePicker.saving || !videoReferencePicker.frameReady || shotImageBusy" type="button" @click="confirmVideoReferenceFrame">{{ videoReferencePicker.saving ? '正在保存画面' : '添加为分镜图' }}</button>
          <button v-else class="cost-modal__confirm" :disabled="videoReferencePicker.saving || videoReferencePicker.loading || !videoReferencePicker.selectedSource || Math.round((videoReferencePicker.endSeconds - videoReferencePicker.startSeconds) * 100) < 200" type="button" @click="confirmVideoReferenceClip">{{ videoReferencePicker.saving ? '正在保存片段' : '使用该片段' }}</button>
        </footer>
      </section>
    </div>

    <div v-if="segmentRemoval" class="cost-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="segment-removal-title">
        <header><span>分镜 {{ wb.shotLabel(segmentRemoval.segment) }}</span><button :disabled="segmentRemoval.saving" type="button" aria-label="关闭移除分镜弹窗" @click="segmentRemoval = null"><StoryCloseIcon /></button></header>
        <h2 id="segment-removal-title">确认移除分镜</h2>
        <p>{{ segmentRemoval.saving ? '正在移除分镜并重排后续时间码，请稍候。' : '该分镜的首帧和视频记录会一并移除，后续时间码将自动重排。' }}</p>
        <p v-if="segmentRemoval.error" class="segment-merge-error" role="alert">{{ segmentRemoval.error }}</p>
        <footer class="cost-modal__actions"><button class="cost-modal__cancel" :disabled="segmentRemoval.saving" type="button" @click="segmentRemoval = null">取消</button><button class="cost-modal__confirm danger-confirm" :disabled="segmentRemoval.saving" type="button" @click="confirmSegmentRemoval"><i v-if="segmentRemoval.saving" class="segment-removal-spinner" aria-hidden="true"></i>{{ segmentRemoval.saving ? '正在移除' : '确认移除' }}</button></footer>
      </section>
    </div>

    <div v-if="segmentMerge" class="cost-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="segment-merge-title">
        <header><span>分镜 {{ wb.shotLabel(segmentMerge.segment) }}</span><button :disabled="segmentMerge.saving" type="button" aria-label="关闭合并分镜弹窗" @click="segmentMerge = null"><StoryCloseIcon /></button></header>
        <h2 id="segment-merge-title">确认合并分镜</h2>
        <p>将移除当前分镜，并把视频提示词追加到分镜 {{ wb.shotLabel(segmentMerge.target) }}。</p>
        <p v-if="segmentMerge.error" class="segment-merge-error">{{ segmentMerge.error }}</p>
        <footer class="cost-modal__actions"><button class="cost-modal__cancel" :disabled="segmentMerge.saving" type="button" @click="segmentMerge = null">取消</button><button class="cost-modal__confirm" :disabled="segmentMerge.saving" type="button" @click="confirmSegmentMerge"><i v-if="segmentMerge.saving" class="segment-merge-spinner" aria-hidden="true"></i>{{ segmentMerge.saving ? '正在合并' : '确认合并' }}</button></footer>
      </section>
    </div>

    <FilmExportDialog v-if="exportConfirmation" :episode-id="exportConfirmation.episodeId"
      :film="exportConfirmation.film" :output="exportConfirmation.output" :busy="exportConfirmation.busy"
      :error="exportConfirmation.error" @close="closeExportPreview" @confirm="confirmVideoExport">
      <div ref="exportScreen" class="film-export-screen"></div>
    </FilmExportDialog>

    <div v-if="productionPreview" class="cost-modal production-preview-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="production-preview-title">
        <header><span>成片预览</span><button type="button" aria-label="关闭成片预览" @click="closeProductionPreview"><StoryCloseIcon /></button></header>
        <template v-if="productionPreview.status === 'READY' && completedExport">
          <h2 id="production-preview-title">自动合成预览</h2>
          <p>已按当前分镜顺序合成为一条视频。</p>
          <div class="production-preview-player" :class="`ratio-${project.aspect_ratio.replace(':','-')}`">
            <video :key="completedExport.output_url" :src="completedExport.output_url" controls playsinline preload="metadata"></video>
          </div>
          <div class="production-preview-meta"><strong>{{ completedExport.duration_seconds }} 秒</strong><span>{{ completedVideoSegments.length }} 个已生成分镜<span v-if="completedExport.subtitle_status === 'READY'"> · {{ completedExport.subtitle_cue_count }} 条字幕<span v-if="completedExport.subtitle_proofread_status === 'APPLIED'"> · AI 校对 {{ completedExport.subtitle_proofread_change_count || 0 }} 处</span></span><span v-else-if="completedExport.subtitle_status === 'EMPTY'"> · 未识别到对白</span><span v-else-if="completedExport.subtitle_status === 'FAILED'"> · 字幕生成失败，可重试</span></span></div>
          <p v-if="subtitleBurnError" class="wb-error" role="alert">{{ subtitleBurnError }}</p>
          <footer class="cost-modal__actions">
            <button v-if="canAddFilmSubtitles" class="film-add-subtitles cost-modal__cancel" type="button"
              :disabled="subtitleBurning || exportRunning || jobRunning" @click="addFilmSubtitles">{{ addFilmSubtitlesLabel }}</button>
            <button class="cost-modal__cancel" type="button" @click="openCoverDesigner">{{ latestCoverPoster ? '重新生成封面' : '生成封面' }}</button>
            <a class="cost-modal__confirm" :href="exportedFilmDownloadUrl(completedExport)" target="_blank" rel="noopener">{{ completedExport.burned_subtitle_url ? '下载带字幕视频' : '下载视频' }}</a>
            <button class="cost-modal__cancel" type="button" @click="closeProductionPreview">关闭</button>
          </footer>
        </template>
        <template v-else-if="productionPreview.status === 'PREPARING'">
          <h2 id="production-preview-title">正在自动合成预览</h2>
          <p>正在按当前分镜顺序拼接视频，完成后自动显示成片。</p>
          <div class="production-preview-pending"><i aria-hidden="true"></i><span>{{ completedVideoSegments.length }} 个已生成分镜</span></div>
          <footer class="cost-modal__actions"><button class="cost-modal__cancel" type="button" @click="closeProductionPreview">取消</button></footer>
        </template>
        <template v-else-if="productionPreview.status === 'FAILED'">
          <h2 id="production-preview-title">自动合成失败</h2>
          <p>{{ productionPreview.error }}</p>
          <footer class="cost-modal__actions"><button class="cost-modal__confirm" type="button" @click="openProductionPreview">重试</button><button class="cost-modal__cancel" type="button" @click="closeProductionPreview">关闭</button></footer>
        </template>
        <template v-else>
          <h2 id="production-preview-title">暂无可预览视频</h2>
          <p>生成任意一个分镜视频后，即可自动合成为预览成片。</p>
          <footer class="cost-modal__actions"><button class="cost-modal__cancel" type="button" @click="closeProductionPreview">关闭</button></footer>
        </template>
      </section>
    </div>

    <div v-if="coverDesigner" class="cost-modal cover-designer-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="cover-designer-title">
        <header><span>成片封面</span><button :disabled="coverDesigner.generating" type="button" aria-label="关闭封面生成弹窗" @click="closeCoverDesigner"><StoryCloseIcon /></button></header>
        <h2 id="cover-designer-title">选择画面并生成封面</h2>
        <div class="cover-designer-layout">
          <div class="cover-frame-workspace">
            <div class="cover-frame-player" :class="`ratio-${project.aspect_ratio.replace(':','-')}`"><video ref="coverDesignerVideo" :src="completedExport.output_url" controls playsinline preload="metadata" @loadedmetadata="onCoverVideoLoaded" @timeupdate="onCoverVideoTimeUpdate"></video></div>
            <div class="cover-frame-timeline"><div><strong>{{ Number(coverDesigner.timeSeconds || 0).toFixed(2) }} 秒</strong><span>拖动选择最适合作为封面的画面</span></div><input :value="coverDesigner.timeSeconds" type="range" min="0" :max="Math.max(0, Number(coverDesigner.durationSeconds || 0) - 0.05)" step="0.01" @input="updateCoverFrame" /><button type="button" @click="useCurrentCoverFrame">使用当前画面</button></div>
          </div>
          <aside class="cover-title-workspace">
            <label><span>封面标题</span><input v-model="coverDesigner.title" :disabled="coverDesigner.generating" type="text" maxlength="60" placeholder="输入短剧标题" /><small>{{ coverDesigner.title.length }}/60</small></label>
            <div class="cover-result-preview" :class="`ratio-${project.aspect_ratio.replace(':','-')}`"><img v-if="coverDesigner.result?.url" :src="coverDesigner.result.url" alt="生成的封面海报" /><div v-else><b aria-hidden="true">✦</b><strong>使用所选视频画面</strong><span>叠加封面标题</span></div></div>
            <p v-if="coverDesigner.error" class="cover-designer-error" role="alert">{{ coverDesigner.error }}</p>
          </aside>
        </div>
        <footer class="cost-modal__actions"><a v-if="coverDesigner.result?.url" class="cost-modal__cancel" :href="coverDesigner.result.url" target="_blank" rel="noopener">下载封面</a><button class="cost-modal__cancel" :disabled="coverDesigner.generating" type="button" @click="closeCoverDesigner">取消</button><button class="cost-modal__confirm" :disabled="coverDesigner.generating || !coverDesigner.title.trim()" type="button" @click="generateEpisodeCover"><i v-if="coverDesigner.generating" class="segment-removal-spinner" aria-hidden="true"></i>{{ coverDesigner.generating ? (coverDesigner.message || '正在生成封面') : (coverDesigner.result ? '重新生成' : '生成封面') }}</button></footer>
      </section>
    </div>

    <div v-if="videoHistory" class="cost-modal video-history-modal" :class="{'wb-video-history-drawer':videoHistory.mode==='history'}">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="video-history-title">
        <header>
          <div class="video-history-heading">
            <span class="video-history-badge">分镜 {{ wb.shotLabel(videoHistory.segment) }}</span>
            <h2 id="video-history-title">{{ videoHistory.mode==='history' ? '历史记录' : '播放与剪辑' }}</h2>
          </div>
          <div class="video-history-upscale-actions">
            <FilmSourceInfo v-if="videoHasPlayableOutput(videoHistory.preview)" compact
              :url="videoHistory.preview.output_url" :video-id="videoHistory.preview.id" :history-only="!videoHistory.preview.is_current"
              :disabled="rifeBusy || videoEdit?.saving || Boolean(batchUpscaling) || videoUpscaleTarget !== null || exportRunning"
              :progress="rifeTask?.current_video_id === videoHistory.preview.id ? rifeTask.clip_progress : undefined"
              @pause="videoHistoryPlayer?.pause()" @interpolate="interpolateHistoryVideo" />
            <button v-for="target in videoUpscaleTargets(videoHistory.preview)" :key="target" class="video-history-upscale"
              type="button" :disabled="videoUpscaleTarget !== null" @click="submitVideoUpscale(target)">
              {{ videoUpscaleTarget === target ? `${target}P 超分中…` : `超分到 ${target}P` }}
            </button>
          </div>
          <button type="button" :aria-label="videoHistory.mode==='history' ? '关闭历史记录' : '关闭播放与剪辑'" @click="closeVideoHistory"><StoryCloseIcon /></button>
          <p v-if="videoHistory.upscaleStatus" class="video-history-upscale-status"
            :role="videoHistory.upscaleStatus.failed ? 'alert' : 'status'">{{ videoHistory.upscaleStatus.message }}</p>
        </header>
        <div v-if="videoHistoryLoading" class="video-history-empty">正在加载</div>
        <div v-else-if="!videoHistory.items.length" class="video-history-empty">暂无生成记录</div>
        <div v-else class="video-history-layout">
          <div class="video-history-preview">
            <video v-if="videoHasPlayableOutput(videoHistory.preview)" ref="videoHistoryPlayer" :key="videoHistory.preview.id" :src="videoHistory.preview.output_url" :poster="segmentVideoPoster(videoHistory.preview, videoHistory.segment) || undefined" controls playsinline preload="metadata" @timeupdate="onVideoEditTimeUpdate"></video>
            <div v-else><strong>{{ statusLabel(videoHistory.preview?.status) }}</strong><span>{{ videoHistory.preview?.error_message || '该版本暂无可播放视频' }}</span></div>
          </div>
          <section v-if="videoHistory.mode!=='history' && videoEdit && videoHasPlayableOutput(videoHistory.preview)" class="video-simple-editor">
            <header>
              <div class="video-edit-summary">
                <span>简易剪辑</span>
                <button class="video-edit-dot-pill is-start" type="button" title="定位到起点" @click="seekVideoEditTo(videoEdit.startSeconds)"><i></i>起点 {{ formatVideoEditSecond(videoEdit.startSeconds) }}s</button>
                <button class="video-edit-dot-pill is-end" type="button" title="定位到终点" @click="seekVideoEditTo(videoEdit.endSeconds)"><i></i>终点 {{ formatVideoEditSecond(videoEdit.endSeconds) }}s</button>
              </div>
              <em>剪辑后 {{ formatVideoEditSecond(videoEditOutputDuration()) }}s / 总长 {{ formatVideoEditSecond(videoEdit.duration) }}s · 原版保留</em>
            </header>
            <div ref="videoEditTrack" class="video-edit-timeline" @pointerdown="onVideoEditTrackPointerDown">
              <div class="video-edit-track">
                <div
                  class="video-edit-range"
                  :class="videoEdit.mode === 'KEEP_RANGE' ? 'is-keep' : 'is-remove'"
                  :style="{ left: `${videoEditPercent(videoEdit.startSeconds)}%`, width: `${Math.max(0, videoEditPercent(videoEdit.endSeconds) - videoEditPercent(videoEdit.startSeconds))}%` }"
                ></div>
                <i class="video-edit-playhead" :style="{ left: `${videoEditPercent(videoEdit.playhead)}%` }" aria-hidden="true"></i>
              </div>
              <button
                type="button"
                class="video-edit-handle is-start"
                :class="{ active: videoEditDragging === 'start' }"
                :style="{ left: `${videoEditPercent(videoEdit.startSeconds)}%`, zIndex: videoEditActiveHandle === 'start' ? 4 : 3 }"
                :disabled="videoEdit.saving"
                :aria-label="`拖动起点，当前 ${formatVideoEditSecond(videoEdit.startSeconds)} 秒`"
                @pointerdown.stop="startVideoEditDrag('start', $event)"
                @keydown="nudgeVideoEditHandle('start', $event)"
              ></button>
              <button
                type="button"
                class="video-edit-handle is-end"
                :class="{ active: videoEditDragging === 'end' }"
                :style="{ left: `${videoEditPercent(videoEdit.endSeconds)}%`, zIndex: videoEditActiveHandle === 'end' ? 4 : 3 }"
                :disabled="videoEdit.saving"
                :aria-label="`拖动终点，当前 ${formatVideoEditSecond(videoEdit.endSeconds)} 秒`"
                @pointerdown.stop="startVideoEditDrag('end', $event)"
                @keydown="nudgeVideoEditHandle('end', $event)"
              ></button>
            </div>
            <div class="video-edit-actions">
              <div class="video-edit-modes">
                <button :class="{ active: videoEdit.mode === 'REMOVE_RANGE' }" type="button" @click="videoEdit.mode = 'REMOVE_RANGE'">删除选中片段</button>
                <button :class="{ active: videoEdit.mode === 'KEEP_RANGE' }" type="button" @click="videoEdit.mode = 'KEEP_RANGE'">仅保留选中片段</button>
              </div>
              <button type="button" :disabled="videoEdit.saving" @click="previewVideoEditSelection">{{ videoEdit.previewing ? '预览中' : '预览选区' }}</button>
              <button class="primary" :disabled="!videoEditValid()" type="button" @click="submitVideoEdit">{{ videoEdit.saving ? `${videoEdit.message || '剪辑中'} ${videoEdit.progress}%` : '生成剪辑版本' }}</button>
            </div>
            <p v-if="videoEdit.error" class="video-edit-error">{{ videoEdit.error }}</p>
          </section>
          <div ref="videoHistoryList" class="video-history-list">
            <article v-for="video in videoHistory.items" :key="video.id" :class="{ active: videoHistory.preview?.id === video.id, current: video.is_current }">
              <button class="video-history-thumb" type="button" @click="previewVideoVersion(video)"><img v-if="segmentVideoPoster(video, videoHistory.segment)" :src="segmentVideoPoster(video, videoHistory.segment)" alt="" /><span v-else>{{ statusLabel(video.status) }}</span></button>
              <VideoVersionDetails :video="video" :time="formatVideoTime(video.created_at)" />
              <button class="video-history-select" :disabled="!videoHasPlayableOutput(video) || selectingVideoId === video.id || (video.is_current && video.status === 'SUCCEEDED')" type="button" @click="selectVideoVersion(video)">{{ video.is_current && video.status === 'SUCCEEDED' ? '当前使用' : (selectingVideoId === video.id ? '切换中' : '设为当前') }}</button>
            </article>
          </div>
        </div>
      </section>
    </div>

    <div v-if="segmentCharacterPicker" class="cost-modal role-picker-modal segment-character-picker-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="segment-character-picker-title">
        <header><span>分镜 {{ wb.shotLabel(segmentCharacterPicker) }}</span><button type="button" aria-label="关闭角色选择" @click="closeSegmentCharacterPicker"><StoryCloseIcon /></button></header>
        <div class="role-picker-heading">
          <h2 id="segment-character-picker-title">添加角色</h2>
          <div class="role-picker-filters"><button class="asset-favorite-filter" type="button" :aria-pressed="segmentCharacterFavoritesOnly" @click="segmentCharacterFavoritesOnly = !segmentCharacterFavoritesOnly">收藏</button>
          <label class="role-picker-search"><span aria-hidden="true"></span><input v-model="segmentCharacterSearch" type="search" autocomplete="off" placeholder="搜索角色名称或描述" aria-label="搜索项目角色" /></label></div>
        </div>
        <div v-if="filteredSegmentCharacters.length" class="role-picker-grid">
          <button
            v-for="character in filteredSegmentCharacters"
            :key="character.id"
            :class="{ active: Boolean(segmentCharacterLink(segmentCharacterPicker, character.id)) }"
            :disabled="Boolean(savingSegmentCharacterId) || segmentCharacterLink(segmentCharacterPicker, character.id)?.link_source !== 'MANUAL' && Boolean(segmentCharacterLink(segmentCharacterPicker, character.id))"
            type="button"
            @click="toggleSegmentCharacter(character)"
          >
            <span class="role-picker-image"><img v-if="characterReferenceUrl(character)" :src="characterReferenceUrl(character)" :alt="character.extracted_name" /><b v-else>{{ character.extracted_name?.slice(0,1) || '角' }}</b></span>
            <span class="role-picker-copy"><strong>{{ character.extracted_name }}</strong><small>{{ roleLabel(character.role_type) }} · 第 {{ character.version_no || 1 }} 版</small><em>{{ character.description || character.library_description || character.identity_prompt || '暂无角色描述' }}</em></span>
            <i>{{ savingSegmentCharacterId === character.id ? '处理中' : (segmentCharacterLink(segmentCharacterPicker, character.id)?.link_source === 'MANUAL' ? '移除' : (segmentCharacterLink(segmentCharacterPicker, character.id) ? '已在本段' : '添加')) }}</i>
          </button>
        </div>
        <div v-else class="role-picker-empty">{{ segmentCharacterFavoritesOnly ? '没有匹配的收藏角色' : projectCast.length ? '没有找到可添加的角色' : '项目暂未绑定角色' }}</div>
        <footer class="cost-modal__actions"><button class="cost-modal__cancel" :disabled="Boolean(savingSegmentCharacterId)" type="button" @click="closeSegmentCharacterPicker">关闭</button></footer>
      </section>
    </div>

    <div v-if="castPicker" class="cost-modal role-picker-modal">
      <div class="cost-modal__backdrop" aria-hidden="true"></div>
      <section role="dialog" aria-modal="true" aria-labelledby="role-picker-title">
        <header><span>剧本角色 · {{ castPicker.extracted_name }}</span><button type="button" aria-label="关闭角色选择" @click="closeCastPicker"><StoryCloseIcon /></button></header>
        <div class="role-picker-heading">
          <h2 id="role-picker-title">选择角色</h2>
          <div class="role-picker-filters"><button class="asset-favorite-filter" type="button" :aria-pressed="castFavoritesOnly" @click="castFavoritesOnly = !castFavoritesOnly">收藏</button>
          <label class="role-picker-search"><span aria-hidden="true"></span><input v-model="castSearch" type="search" autocomplete="off" placeholder="搜索角色名称或描述" aria-label="搜索角色" /></label></div>
        </div>
        <div v-if="filteredCastVersions.length" class="role-picker-grid">
          <button v-for="version in filteredCastVersions" :key="version.id" :class="{ active: castPicker.character_version_id === version.id }" :disabled="Boolean(bindingCastId)" type="button" @click="selectCastVersion(version.id)">
            <span class="role-picker-image"><img v-if="characterReferenceUrl(version)" :src="characterReferenceUrl(version)" :alt="version.characterName" /><b v-else>{{ version.characterName.slice(0,1) }}</b></span>
            <span class="role-picker-copy"><strong>{{ version.characterName }}</strong><small>第 {{ version.version_no }} 版 · {{ roleLabel(version.role_type) }}</small><em>{{ version.description || '暂无角色描述' }}</em></span>
            <i>{{ castPicker.character_version_id === version.id ? '当前角色' : '选择' }}</i>
          </button>
        </div>
        <div v-else class="role-picker-empty">{{ castFavoritesOnly ? '没有匹配的收藏角色' : lockedVersions.length ? '没有找到匹配的角色' : '角色库暂无可用角色' }}</div>
        <footer class="cost-modal__actions"><button v-if="castPicker.character_version_id" class="role-picker-unbind" :disabled="Boolean(bindingCastId)" type="button" @click="selectCastVersion('')">取消绑定</button><button class="cost-modal__cancel" :disabled="Boolean(bindingCastId)" type="button" @click="closeCastPicker">关闭</button></footer>
      </section>
    </div>

    <StylePickerDialog
      v-if="stylePicker"
      :versions="styleVersions"
      :selected-id="project.active_style_version_id || ''"
      :profile="creatorProfile"
      :busy="bindingStyleVersionId !== null"
      @select="bindProjectStyle"
      @close="closeStylePicker"
    />

    <SceneGenerationModal v-if="sceneGenerator" :project-id="project.id" :scene-id="sceneGenerator.sceneId"
      :reference-version-id="sceneGenerator.referenceVersionId" :aspect-ratio="project.aspect_ratio" :initial-name="sceneGenerator.name"
      :initial-description="sceneGenerator.description" :initial-prompt="sceneGenerator.prompt" @close="sceneGenerator = null" @created="handleProjectSceneCreated" />

    <WorkbenchOverlay v-if="showCreativeLoading" title="创作处理中" kind="loading" :busy="true"><StoryLoading :message="preparingJob ? '正在创建创作任务…' : activeJob.message || jobLabel(activeJob.job_type)" :progress="preparingJob ? null : activeJob.progress" action-label="后台运行" @action="backgroundJobId = loadingJobKey" /></WorkbenchOverlay>
    <StoryTaskStatus v-if="activeJob && ['PENDING','RUNNING'].includes(activeJob.status) && !showCreativeLoading && !error" :job="activeJob" :title="jobLabel(activeJob.job_type)" expandable @show="backgroundJobId = ''" />
    <ImagePreviewModal v-if="imagePreview" v-bind="imagePreview" @close="imagePreview = null" />
  </main>
</template>
