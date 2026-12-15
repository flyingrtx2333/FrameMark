// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { computed, nextTick, ref, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { isFavorite, libraryFavoriteId } from '@/composables/assetFavorites.js'

/** @param {T.MediaLibraryPanelDeps} deps */
export function useMediaLibraryPanel({ session, drafts, catalog, script, pickers, frames, references, confirmation }) {
  const { project, episode, segments, currentShot, selectedShotId, activeStep, sceneFilter, agentPanel,
    error, notice, wb, openWorkbenchStep, load } = session
  const { assetTab, filteredCast, filteredSceneGroups } = catalog
  const { segmentDrafts, segmentSettings, frameSettings, shotPromptEditor, savingVideoModelId, onModelChange } = drafts
  const { targetDuration, segmentDuration, analyzeScript, run, generateCharacterImages } = script
  const { shotImages } = pickers
  const { shotImageTarget, saveWorkbenchShotFrame, setShotImageReference } = frames
  const { openVideoReferencePicker } = references
  const { needsVideoPromptSave, openVideoConfirmation } = confirmation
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

  /** @param {T.Payload} item */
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

  /** @param {T.LibraryReference} input */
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

  /** @param {T.LibraryReference} input */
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

  /** @param {T.Payload} item */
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

  /** @param {{directorStyle?: string, adaptive?: boolean, planMode: string, targetDuration?: number, speed?: '舒缓' | '标准' | '紧凑' | '快节奏'}} plan */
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

  /** @param {T.Shot} segment */
  function restoreWorkbenchPrompt(segment) {
    wb.ask('恢复默认提示词', '将当前编辑内容替换为本镜头已保存的提示词。', async () => { segmentDrafts.value[segment.id].videoPrompt = segment.video_prompt || segment.script_text || '' })
  }

  /** @param {[string, string][]} items */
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

  /** @param {MouseEvent & {currentTarget: HTMLElement}} event */
  async function toggleWorkbenchModelMenu(event) {
    const trigger = event.currentTarget
    wb.toggleMenu('model')
    if (wb.menu === 'model') {
      await nextTick()
      const selected = trigger?.parentElement?.querySelector('[aria-checked="true"]')
      if (selected instanceof HTMLElement) selected.focus()
    }
  }

  /** @param {KeyboardEvent & {currentTarget: HTMLElement}} event */
  function onWorkbenchModelKeydown(event) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const choices = [...event.currentTarget.querySelectorAll('[role="menuitemradio"]')].filter(item => item instanceof HTMLElement)
    const index = choices.findIndex(item => item === document.activeElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
    event.preventDefault()
    choices[next]?.focus()
  }

  /** @param {T.Model} model */
  async function selectWorkbenchModel(model) {
    const shot = currentShot.value
    const settings = shot && segmentSettings.value[shot.id]
    if (!settings || settings.modelName === model.model_name || savingVideoModelId.value) return
    const previous = { ...settings }
    settings.modelName = model.model_name
    onModelChange(shot.id)
    wb.modal = ''
    savingVideoModelId.value = shot.id
    try {
      const updated = await storyApi.updateSegmentVideoSettings(shot.id, { modelName: settings.modelName, resolution: settings.resolution })
      shot.video_settings_json = updated.video_settings_json
    } catch (requestError) {
      Object.assign(settings, previous)
      error.value = requestError.message || '视频模型保存失败'
    } finally {
      savingVideoModelId.value = ''
    }
  }

  /** @param {T.Payload} item */
  async function selectWorkbenchLibrary(item) {
    await wb.guard(async () => {
      const attached = await storyApi.attachWorkbenchAsset(episode.value.id, { id: item.sourceId || item.id, category: item.sourceCategory || item.category, variantId: item.variantId || null, kind: wb.assetKind })
      wb.assetMedia = attached
      wb.modal = 'asset'
    })
  }

  function openWorkbenchImageEditor() {
    wb.imageEditor = { url: '', name: '未命名画布', kind: workbenchAssetKind.value, asset: null }
  }

  /** @param {File} file */
  async function saveWorkbenchImage(file) {
    const source = wb.imageEditor || {}
    const kind = source.kind || 'prop'
    wb.openAsset(kind, source.asset || null)
    if (!wb.assetName) wb.assetName = source.name || '画布图片'
    await wb.uploadAsset(file)
    if (wb.assetMedia) wb.imageEditor = null
    else source.saveError = wb.error || '图片保存失败，请重试'
  }

  /** @param {T.Payload} source */
  async function workbenchImageAi(source) {
    wb.openAsset(source.kind || 'prop', source.aiMode === 'generate' ? null : source.asset || null)
    if (source.aiMode === 'generate') wb.assetPrompt = ''
    if (source.imageFile) await wb.uploadAsset(source.imageFile)
    if (wb.assetMedia) wb.imageEditor = null
    else if (wb.imageEditor) wb.imageEditor.saveError = wb.error || '参考图片保存失败，请重试'
  }

  function openWorkbenchAssetBatch() {
    wb.batchType = 'asset'
    wb.batchAssetKind = workbenchAssetKind.value
    wb.batchAssets = workbenchAssets.value
    wb.selected = wb.batchAssets.filter(item => !item.face_url && !item.url && !item.selectedScene?.reference_url).map(item => item.id || item.sceneKey)
    wb.modal = 'batch'
  }

  /** @param {string} type */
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
          const job = await storyApi.workbenchMedia(episode.value.id, { operation: 'image', name: item.name || item.location, prompt, aspectRatio: project.value.aspect_ratio, targetKind: kind, target: item.id || item.sceneKey, referenceVersionId: item.selectedScene?.id, idempotencyKey: crypto.randomUUID(), confirm: true })
          const result = await wb.waitJob(job)
          wb.openAsset(kind, item)
          wb.assetMedia = result
          await wb.saveAsset()
          if (wb.error) throw new Error(wb.error)
        }
        wb.modal = ''
        notice.value = '批量素材生成完成'
      })
      return
    }
    if (type === 'video') {
      const selected = segments.value.filter(item => wb.selected.includes(item.id))
      if (!selected.length) return
      if (needsVideoPromptSave(selected, () => generateWorkbenchBatch(type))) return
      wb.modal = ''
      for (const item of selected) {
        if (wb.modelName) {
          segmentSettings.value[item.id].modelName = wb.modelName
          onModelChange(item.id)
        }
      }
      // Each provider request retains its existing cost review and immutable snapshot.
      await openVideoConfirmation(selected[0], selected.slice(1))
    } else {
      const selected = segments.value.filter(item => wb.selected.includes(item.id))
      wb.ask('批量生成图片', `确认生成 ${selected.length} 个${type === 'position' ? '站位图' : '分镜图'}？费用由当前图片模型结算。`, async () => {
        for (const segment of selected) {
          if (type === 'frame') {
            const settings = frameSettings.value[segment.id]
            if (!settings?.modelName) throw new Error('当前没有可用的图片模型')
            await wb.waitJob(await storyApi.regenerateSegment(segment.id, false, { ...settings, append: true }))
            continue
          }
          const job = await storyApi.workbenchMedia(episode.value.id, { operation: 'image', segmentId: segment.id, prompt: `俯视站位图，标注人物站位关系。${segmentDrafts.value[segment.id].videoPrompt}`, aspectRatio: project.value.aspect_ratio, targetKind: 'position', target: segment.id, idempotencyKey: crypto.randomUUID(), confirm: true })
          const result = await wb.waitJob(job)
          await storyApi.bindWorkbenchImage(episode.value.id, segment.id, { kind: type, mediaId: result.id })
          await wb.loadDocument()
        }
        await load()
        wb.modal = ''
        notice.value = '批量图片生成完成'
      })
    }
  }

  return {
    workbenchAssetKind,
    isMediaLibraryTab,
    workbenchScenes,
    workbenchAssets,
    libraryFrames,
    libraryVideos,
    libraryMediaLoading,
    libraryProjectOnly,
    libraryFavoritesOnly,
    librarySearch,
    libraryVideoPreview,
    referencingLibraryItem,
    loadMediaLibrary,
    filteredLibraryFrames,
    filteredLibraryVideos,
    referenceLibraryFrameToShot,
    referenceLibraryVideoToShot,
    locateLibraryShot,
    confirmScriptAnalysis,
    reextractWorkbench,
    restoreWorkbenchPrompt,
    insertWorkbenchPresets,
    toggleWorkbenchModelMenu,
    onWorkbenchModelKeydown,
    selectWorkbenchModel,
    selectWorkbenchLibrary,
    openWorkbenchImageEditor,
    saveWorkbenchImage,
    workbenchImageAi,
    openWorkbenchAssetBatch,
    generateWorkbenchBatch,
  }
}
