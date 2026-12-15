// @ts-check
/** @import * as T from '@/studio/ports' */
import { storyApi } from '@/api/story.js'
import { styleLabel } from '@/utils/labels.js'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'status' | 'catalog' | 'jobs'>} deps */
export function useAssetBindings({ session, drafts, status, catalog, jobs }) {
  const { selectedVersionIds, castPicker, castSearch, bindingCastId, creatingCastAssetId, stylePicker,
    bindingStyleVersionId, styleVersions, sceneSelections, bindingSceneId, availableScenes,
    scenePicker, referenceActionMenuSegmentId, sceneGenerator, sceneGroups, sceneLibrary,
    currentStyle } = catalog
  const { error, project, load, activeStep, notice, jobRunning, episode, wb, segments, imagePreview } = session
  const { run } = jobs
  const { segmentSettings, supportsFrameInputs } = drafts
  const { videoUsesPreviousTail } = status

  /** @param {string} versionId */
  function toggleVersion(versionId) {
    selectedVersionIds.value = selectedVersionIds.value.includes(versionId)
      ? selectedVersionIds.value.filter((id) => id !== versionId)
      : [...selectedVersionIds.value, versionId]
  }

  /** @param {T.Cast} cast @param {string} versionId */
  async function bindCast(cast, versionId) {
    error.value = ''
    try {
      await storyApi.bindCast(project.value.id, cast.id, versionId)
      await jobs.refreshCast(cast.id)
      activeStep.value = 'assets'
      notice.value = '角色绑定已更新'
      return true
    } catch (requestError) {
      error.value = requestError.message
      return false
    }
  }

  /** @param {T.Cast} cast */
  function openCastPicker(cast) {
    castPicker.value = cast
    castSearch.value = ''
  }

  function closeCastPicker() {
    if (bindingCastId.value) return
    castPicker.value = null
    castSearch.value = ''
  }

  /** @param {T.Cast} cast */
  function castHasTrustedAsset(cast) {
    const assetIds = Array.isArray(cast?.ark_asset_ids) ? cast.ark_asset_ids.filter(Boolean) : []
    return Boolean(cast?.ark_asset_id || assetIds.length)
  }

  /** @param {T.Cast} cast */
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

  /** @param {T.Cast} cast */
  function canCreateCastVirtualAsset(cast) {
    return Boolean(
      cast?.character_version_id
      && cast?.identity_source === 'VIRTUAL'
      && !castHasTrustedAsset(cast),
    )
  }

  /** @param {string} versionId */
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

  /** @param {T.Cast} cast */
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

  /** @param {string} versionId */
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

  /** @param {T.Shot} segment @param {string} [mediaId] */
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

  /** @param {T.SceneGroup} group */
  function openScenePicker(group) {
    scenePicker.value = { ...group, pickerMode: 'group', error: '' }
  }

  /** @param {T.Shot} segment */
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

  /** @param {T.SceneGroup} group */
  function sceneGenerationPrompt(group) {
    // 场景图是无人空镜：只能使用 AI 规划的场景视觉描述，不能拼接分镜动作或对白。
    return [
      group?.location,
      group?.timeOfDay,
      group?.sceneImagePrompt || group?.sceneDescription,
    ].filter(Boolean).join('，').slice(0, 3000)
  }

  /** @param {T.SceneGroup} [group] */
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

  /** @param {T.Shot} segment */
  function processShotScene(segment) {
    const group = sceneGroups.value.find(item=>item.segments.some(shot=>shot.id===segment.id))
    if (group && group.segments.every(shot=>shot.scene_version_id===segment.scene_version_id)) {
      openSceneGenerator({...group,versionId:segment.scene_version_id})
    } else {
      openSegmentScenePicker(segment)
      openSceneGenerator(scenePicker.value)
    }
  }

  /** @param {string} versionId @param {string} [mediaId] */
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

  /** @param {T.SceneGroup} group @param {string} versionId @param {string} [mediaId] */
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

  /** @param {{version:{id:string}}} result */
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

  /** @param {T.SceneGroup} group */
  function openProjectScenePreview(group) {
    if (!group.selectedScene?.reference_url) return
    imagePreview.value = {
      src: group.selectedScene.reference_url,
      title: group.selectedScene.sceneName,
      meta: `场景 ${group.sceneOrder} 参考图`,
    }
  }

  /** @param {T.Shot} segment */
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

  /** @param {T.Shot} segment */
  function openSegmentScenePreview(segment) {
    if (!segment.scene?.reference_url) return
    imagePreview.value = {
      src: segment.scene.reference_url,
      title: segment.scene.name || '场景参考图',
      meta: `分镜 ${wb.shotLabel(segment)} 场景参考`,
    }
  }

  return {
    bindSegmentScene, closeScenePicker, applyScenePickerSelection, openSegmentScenePicker,
    closeStylePicker, openStylePicker, toggleVersion, processShotScene, openSegmentScenePreview,
    openSceneGenerator, closeCastPicker, selectCastVersion, bindProjectStyle,
    handleProjectSceneCreated,
  }
}
