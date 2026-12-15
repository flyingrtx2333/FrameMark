// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { nextTick } from 'vue'
import { storyApi } from '@/api/story.js'

/** @param {T.Shot} segment */
export function trustedFrameReady(segment) {
  return segment.provider_metadata_json?.seedance_input_trusted === true
    && Boolean(segment.frame_url) && segment.status === 'READY'
}

/** @param {T.Settings} settings */
export function promptFrameRoleSettings(settings) {
  return {
    continuityMode: settings.continuityMode || 'REFERENCE',
    firstFrameKey: settings.firstFrameKey || '',
    firstFrameUrl: settings.firstFrameUrl || '',
    lastFrameKey: settings.lastFrameKey || '',
    lastFrameUrl: settings.lastFrameUrl || '',
  }
}

/** @param {T.FrameRoles} settings @param {string} key */
export function clearPromptFrameRoleForKey(settings, key) {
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

/** @param {T.Settings} settings */
export function clearPromptFrameRoles(settings) {
  if (!settings) return
  settings.continuityMode = 'REFERENCE'
  settings.firstFrameKey = ''
  settings.firstFrameUrl = ''
  settings.lastFrameKey = ''
  settings.lastFrameUrl = ''
}

/** @param {number} seconds */
export function continuityFrameTimeLabel(seconds) {
  const value = Math.max(0, Number(seconds || 0))
  const minutes = Math.floor(value / 60)
  const remaining = value - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${remaining.toFixed(2).padStart(5, '0')}`
}

/** @param {T.Frame} frame */
export function continuityFrameSourceLabel(frame) {
  const sourceIndex = Number(frame?.sourceSegmentIndex ?? frame?.previousFrameSourceSegmentIndex ?? 0)
  return sourceIndex ? `分镜 ${sourceIndex}` : '历史视频'
}

/** @param {T.Video} video */
export function continuityVideoPoster(video) {
  return video?.last_frame_url || video?.first_frame_url || ''
}

/** @param {T.ContinuityFrameModalDeps} deps */
export function useContinuityFrameModal({ session, drafts, pickers, continuity }) {
  const { project, segments, error, notice } = session
  const { segmentSettings, supportsFrameInputs, previousSegment } = drafts
  const { continuityFramePicker, continuityFrameVideo, promptPreviousFrameReferences, shotImageKey,
    syncLegacyPreviousFrameFields } = pickers
  const { closeContinuityFramePicker } = continuity
  /** @param {T.Shot} segment @param {string} key @param {string} role */
  function frameRoleActive(segment, key, role) {
    const settings = segmentSettings.value[segment.id]
    return String(settings?.[role === 'first_frame' ? 'firstFrameKey' : 'lastFrameKey'] || '') === key
  }

  /** @param {T.Shot} segment @param {string} key */
  function canSetPromptLastFrame(segment, key) {
    const settings = segmentSettings.value[segment.id]
    return Boolean(settings?.firstFrameUrl && settings.firstFrameKey !== key)
  }

  /** @param {T.Shot} segment @param {string} key @param {string} url @param {string} role */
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

  /** @param {T.Shot} segment */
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

  /** @param {T.Shot} segment @param {string} key @param {string} url @param {string} role */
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

  /** @param {string} segmentId @param {string} mode */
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

  /** @param {T.Shot} segment */
  function hasSelectedPreviousFrame(segment) {
    const settings = segmentSettings.value[segment.id]
    return Boolean(Array.isArray(settings?.previousFrames) && settings.previousFrames.some((frame) => (
      frame?.id && frame?.url && frame?.sourceVideoId
    )))
  }

  /** @param {T.Shot} segment */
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

  /** @param {T.Video} video */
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

  /** @param {T.VideoEvent} event */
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

  /** @param {T.VideoEvent} event */
  function onContinuityVideoTimeUpdate(event) {
    if (!continuityFramePicker.value || continuityFramePicker.value.saving) return
    continuityFramePicker.value.timeSeconds = Number(event.target.currentTime || 0)
  }

  /** @param {T.InputEvent} event */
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

  return {
    frameRoleActive,
    canSetPromptLastFrame,
    promptFrameInput,
    persistPromptFrameRoles,
    setPromptFrameRole,
    setContinuityMode,
    hasSelectedPreviousFrame,
    openContinuityFramePicker,
    selectContinuitySourceVideo,
    onContinuityVideoMetadata,
    onContinuityVideoTimeUpdate,
    seekContinuityFrame,
    resetContinuityFrameSelection,
    confirmContinuityFrameSelection,
  }
}
