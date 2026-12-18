// @ts-check
/** @import * as T from '@/studio/ports' */
import { nextShotImageNumber } from '../../../desktop/shot-image-mention.mjs'
import { savedCharacterReferences } from './restoreShotDrafts.js'
import { ref } from 'vue'
import { storyApi } from '@/api/story.js'
import { formatSeconds } from '@/utils/labels.js'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'catalog' | 'jobs' | 'script' | 'pickers' | 'roles' | 'inputs'>} deps */
export function useShotCommands({ session, drafts, catalog, jobs, script, pickers, roles, inputs }) {
  const { wb, agentPanel, jobRunning, error, notice, segments, episode, project, load, selectedShotId,
    activeStep, currentShot } = session
  const { scriptDraft, aiInstruction } = script
  const { storyboardPromptText, segmentSettings, savingSegmentDurationId, supportedVideoDurations,
    modelForSegment, savingFilmParticipation, segmentDrafts, frameSettings,
    promptOptimizationErrors, recentlyAiWritten, savingSegmentId, aiWritingScope, usesCloudVideo,
    usesCompshareH3Direct, aiPromptProposalDialog, frameConfirmation, onCurrentFrameChange,
    savingCombatId } = drafts
  const { applyEpisodePayloadInPlace, run } = jobs
  const { sceneSelections, shotImageTask } = catalog
  const { pastingPromptImages, extraShotImageReferences, shotImageBusy, shotImages, shotImageTab,
    selectedShotImageNumber } = pickers
  const { shotVideoPromptRequest } = inputs
  const { persistPromptFrameRoles } = roles

  const addingSegmentAfterId = ref('')
  const savingSceneLayout = ref(false)
  const segmentRemoval = ref(null)
  const segmentMerge = ref(null)

  /** @param {T.Shot} segment */
  function adjustShotPrompt(segment) {
    const text = `请调优分镜 ${wb.shotLabel(segment)} 的提示词。结合项目原稿、当前剧本和已有成片，保留原对白、素材引用及原稿指定的调度。按原稿明确标出的整镜时长同步更新秒数，未标明则沿用工作台时长。按该时长重新设计看不清的动作、景别和剪接，把新提示词应用到这一镜。`
    return agentPanel.value.sendShotRequest(text, {
      episodeId: segment.episode_id, segmentId: segment.id,
      scriptDraft: scriptDraft.value, sourcePrompt: storyboardPromptText(segment),
      shotSettings: segmentSettings.value[segment.id] && aiWriterSegmentContext(segment),
    })
  }

  /** @param {T.Shot} [afterSegment] */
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

  /** @param {T.Shot} segment @param {string | number} value */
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
      notice.value = `分镜 ${wb.shotLabel(segment)} 已调整为 ${formatSeconds(duration)} 秒`
    } catch (requestError) {
      notice.value = ''
      error.value = requestError.message || '调整分镜时长失败'
    } finally {
      savingSegmentDurationId.value = ''
    }
  }

  /** @param {T.Shot} segment */
  function shotDurationOptions(segment) {
    const supported = supportedVideoDurations(modelForSegment(segment.id))
    /** @type {Array<{value: number, label: string, disabled?:boolean}>} */
    const options = supported.map(value => ({ value, label:`${formatSeconds(value)} 秒` }))
    const value = segmentSettings.value[segment.id]?.durationSeconds
    if (value > 0 && !supported.includes(value)) options.unshift({ value, label:`${formatSeconds(value)} 秒`, disabled:true })
    return options
  }

  /** @param {T.Shot} segment */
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

  /** @param {T.Shot} segment @param {string} direction */
  function canMergeSegment(segment, direction) {
    const index = segments.value.findIndex((item) => item.id === segment.id)
    return direction === 'PREVIOUS' ? index > 0 : index >= 0 && index < segments.value.length - 1
  }

  /** @param {T.Shot} segment @param {string} direction */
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

  /** @param {T.Shot} segment */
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

  /** @param {T.Shot} segment */
  async function saveSegment(segment) {
    if (pastingPromptImages.value === segment.id) {
      error.value = '正在添加参考图，请稍后保存'
      return false
    }
    error.value = ''
    savingSegmentId.value = segment.id
    try {
      const draft = segmentDrafts.value[segment.id]
      const submittedPrompt = draft.videoPrompt
      const promptChanged = String(submittedPrompt || '').trim() !== String(segment.video_prompt || '').trim()
      const updatedSegment = await storyApi.updateSegment(segment.id, draft)
      if (draft.videoPrompt === submittedPrompt) draft.videoPrompt = updatedSegment.video_prompt
      const settings = segmentSettings.value[segment.id]
      const useReferences = savedCharacterReferences(updatedSegment)
      if (settings && useReferences != null) settings.useCharacterReferences = useReferences
      for (const key of [
        'framing', 'camera_angle', 'movement', 'video_prompt', 'script_text', 'dialogue', 'action_text',
        'first_frame_description', 'image_prompt', 'negative_prompt', 'continuity_note', 'status',
        'frame_review_status', 'updated_at', 'characters', 'video_settings_json',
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

  /** @param {T.Shot} segment */
  function aiWriterSegmentContext(segment) {
    /** @type {Partial<T.Settings>} */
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
      deoil:settings.deoil, combatEnhancement:settings.combatEnhancement, motionSpeed:settings.motionSpeed,
      generateAudio:settings.generateAudio, referenceAudioUrls:settings.referenceAudioUrls, seed:settings.seed,
    }
  }

  /** @param {T.Shot} [segment] */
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

  /** @param {T.Shot} segment */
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

  /** @param {T.Shot} segment @param {T.Data} changes */
  async function saveCombat(segment, changes) {
    if (savingCombatId.value) return
    savingCombatId.value = segment.id
    try {
      const saved = await storyApi.updateSegmentVideoSettings(segment.id, changes)
      segment.video_settings_json = saved.video_settings_json
      if (segmentSettings.value[segment.id]) Object.assign(segmentSettings.value[segment.id], changes)
    } catch (reason) {
      error.value = reason.message || '视频设置保存失败'
    } finally {
      savingCombatId.value = ''
    }
  }

  /** @param {T.Payload} payload @param {string} [successMessage] */
  async function applySceneLayout(payload, successMessage = '场次编排已更新（可在历史版本恢复）') {
    if (savingSceneLayout.value || jobRunning.value || !episode.value?.id) return false
    savingSceneLayout.value = true
    error.value = ''
    try {
      const updated = await storyApi.updateSceneLayout(episode.value.id, {
        ...payload,
        expectedOrder: segments.value.map(item => item.id),
      })
      applyEpisodePayloadInPlace(updated)
      notice.value = successMessage
      return true
    } catch (requestError) {
      error.value = requestError.message || '更新场次编排失败'
      return false
    } finally {
      savingSceneLayout.value = false
    }
  }

  /** @param {T.Shot} segment */
  function splitSceneBefore(segment) {
    if (!segment?.id) return Promise.resolve(false)
    const label = wb.shotLabel(segment)
    return applySceneLayout({ splitBefore: [segment.id] }, `已从分镜 ${label} 拆分为新场（可在历史版本恢复）`)
  }

  /** @param {T.Shot} segment */
  function mergeSceneBefore(segment) {
    if (!segment?.id) return Promise.resolve(false)
    const label = wb.shotLabel(segment)
    return applySceneLayout({ mergeBefore: [segment.id] }, `已将分镜 ${label} 所在场次并入前场（可在历史版本恢复）`)
  }

  return {
    openFrameConfirmation, saveSegment, aiWriterSegmentContext, segmentRemoval, segmentMerge,
    toggleShotFilmParticipation, adjustShotPrompt, shotDurationOptions, updateSegmentDuration,
    addingSegmentAfterId, savingSceneLayout, addSegment, canMergeSegment, openSegmentMerge,
    openSegmentRemoval, saveCombat, confirmSegmentRemoval, confirmSegmentMerge,
    confirmFrameGeneration, acceptAiPromptProposal, applySceneLayout, splitSceneBefore, mergeSceneBefore,
  }
}
