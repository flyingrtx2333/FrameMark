// @ts-check
/** @import * as T from '@/studio/ports' */
import { computed, ref, shallowRef, watch } from 'vue'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'status' | 'catalog'>} deps */
export function useReferenceSelection({ session, drafts, status, catalog }) {
  const { segments, sceneFilter, jobRunning, currentShot, wb, project } = session
  const { shotImageTask } = catalog
  const { segmentSettings, previousSegment, usesCloudVideo, modelForSegment } = drafts
  const { previousTailReady } = status

  const filmstripDrag = shallowRef(null)
  const filmstripDropIndex = ref(-1)
  const savingFilmstripOrder = ref(false)
  const draggingShotImage = ref(false)
  const addingFilmstripFrame = ref('')
  const savingShotImageReference = ref('')
  const pastingPromptImages = ref('')

  const continuityFramePicker = ref(null)
  const continuityFrameVideo = ref(null)
  const videoReferencePicker = ref(null)
  const videoReferenceDialog = ref(null)
  const videoReferencePlayer = ref(null)
  const videoReferenceFileInput = ref(null)
  const customReferenceUploader = ref(null)
  const customReferenceFileInput = ref(null)
  const customReferenceDragSegmentId = ref('')

  const shotStrip = ref(null)
  const canSortFilmstrip = computed(() => !sceneFilter.value && segments.value.length > 1 && !savingFilmstripOrder.value && !jobRunning.value)
  watch([shotStrip, () => currentShot.value?.id], ([track]) => {
    track?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' })
  }, { flush: 'post' })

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

  const shotImageBusy = computed(() => wb.busy || jobRunning.value || Boolean(shotImageTask.value))

  const shotSettingsOpen = ref(false)
  watch(() => currentShot.value?.id, () => { shotSettingsOpen.value = false })

  const videoReferenceProjectOptions = computed(() => referenceProjectOptions(videoReferencePicker.value))
  const continuityFrameProjectOptions = computed(() => referenceProjectOptions(continuityFramePicker.value))
  /** @param {T.Picker | T.VideoPicker} picker */
  function referenceProjectOptions(picker) {
    if (!picker) return []
    const currentProjectId = String(project.value.id || '')
    return [
      { value: currentProjectId, label: `当前项目 · ${project.value.title || '未命名项目'}` },
      { value: '__all__', label: '所有项目' },
      ...(picker.projects || [])
        .filter((item) => String(item.id) !== currentProjectId)
        .map((item) => ({ value: String(item.id), label: item.title })),
    ]
  }

  /** @param {T.Settings} settings */
  function syncLegacyPreviousFrameFields(settings) {
    const frames = Array.isArray(settings?.previousFrames) ? settings.previousFrames : []
    const latest = frames[frames.length - 1] || null
    settings.previousFrameAssetId = latest?.id || ''
    settings.previousFrameUrl = latest?.url || ''
    settings.previousFrameTimeSeconds = latest?.timeSeconds ?? null
    settings.previousFrameSourceVideoId = latest?.sourceVideoId || ''
    settings.previousFrameSourceSegmentIndex = Number(latest?.sourceSegmentIndex || 0)
  }

  /** @param {T.Shot} segment */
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

  /** @param {T.Shot} segment */
  function shotImages(segment) {
    return [...(segment?.frame_url ? [{ number:1, url:segment.frame_url }] : []), ...(segment?.shot_images || [])]
  }

  /** @param {T.ShotImageRef} image */
  function shotImageKey(image) {
    return image.number === 1 ? 'current' : `shot-image:${image.number}`
  }

  /** @param {T.Shot} segment @param {Partial<T.Settings>} [settings] */
  function extraShotImageReferences(segment, settings = segmentSettings.value[segment?.id]) {
    if (!segment || !settings || settings.continuityMode === 'STRICT_FIRST_FRAME'
      || !(usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3')) return []
    return (segment.shot_images || []).filter(image => settings.shotImageReferenceIds?.includes(image.media_id))
  }

  return {
    shotImages, shotImageKey, currentShotImages, shotImageTab, selectedShotImageNumber,
    selectedShotImage, shotImageBusy, savingShotImageReference, extraShotImageReferences,
    promptPreviousFrameReferences, syncLegacyPreviousFrameFields, pastingPromptImages,
    videoReferencePicker, continuityFramePicker, customReferenceUploader, continuityFrameVideo,
    customReferenceFileInput, customReferenceDragSegmentId, videoReferenceDialog,
    videoReferencePlayer, videoReferenceFileInput, shotStrip, canSortFilmstrip, filmstripDrag,
    filmstripDropIndex, savingFilmstripOrder, draggingShotImage, addingFilmstripFrame,
    shotImageTabLabel, shotImageUrl, shotImageUsageLabels, shotImageGenerateLabel,
    shotSettingsOpen, continuityFrameProjectOptions, videoReferenceProjectOptions,
  }
}
