// @ts-check
/** @import * as T from '@/studio/ports' */
import { onMounted, nextTick, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { restoreShotDrafts } from '../shots/restoreShotDrafts.js'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'status' | 'catalog' | 'script' | 'resume'>} deps */
export function useEpisodeLoad({ session, drafts, status, catalog, script, resume }) {
  const { route, wb, signal, syncCreatorProfile, syncProjectUpdate, loading, error, episode,
    activeStep, studioStepKeys, scrollToRequestedShot } = session
  const { syncCompshareH3Mode, withCompshareH3VideoOption, videoOptions, imageOptions } = drafts
  const { sceneSelections, invalidateLibraries } = catalog
  const { scriptDraft, storyBrief, aiInstruction, DEFAULT_AI_INSTRUCTION, targetDuration, segmentDuration,
    scriptMode } = script
  const id = String(route.params.episodeId)
  let sequence = 0
  let resolvingProvider = false

  // Adding or copying shots also inserts timeline clips and advances the workbench
  // revision. Compact episode refreshes omit that document. Skip initial entry,
  // which already includes it, and ordinary video progress updates.
  watch([() => episode.value?.segments.map(shot => shot.id).join(','), activeStep],
    ([layout, step], [previous, previousStep]) => {
      if (previous === undefined || signal.aborted || episode.value?.id !== id || route.params.episodeId !== id) return
      if (layout !== previous || (step === 'film' && previousStep !== step)) void wb.loadDocument()
    })

  // Refetches and completed background jobs must never change the user's cursor.
  watch([() => episode.value?.id, activeStep], ([episodeId, step]) => {
    if (signal.aborted || episodeId !== id || route.params.episodeId !== id || !studioStepKeys.has(step)) return
    storyApi.resumeEpisode(episode.value.project_id, id, step).catch(() => {
      if (!signal.aborted) error.value = '未能保存上次编辑位置'
    })
  })

  function updateVideoMode() {
    if (!resolvingProvider) void syncCompshareH3Mode()
  }

  onMounted(() => {
    window.addEventListener('story:profile-updated', syncCreatorProfile, { signal })
    window.addEventListener('story:compshare-h3-updated', updateVideoMode, { signal })
    window.addEventListener('story:project-updated', syncProjectUpdate, { signal })
    load({ showLoading: true })
  })

  async function load({ showLoading = false, preserveDrafts = false } = {}) {
    if (signal.aborted || route.params.episodeId !== id) return
    const request = ++sequence
    const current = () => !signal.aborted && request === sequence && route.params.episodeId === id
    if (showLoading) loading.value = true
    error.value = ''
    try {
      resolvingProvider = true
      const [view, videoOptionsPayload, frameOptions] = await Promise.all([
        wb.ready ? storyApi.studioEpisode(id).then(episode => ({ episode, workbench:/** @type {null} */ (null) })) : storyApi.studioEntry(id),
        storyApi.videoOptions().catch(() => videoOptions.value),
        storyApi.imageOptions().catch(() => imageOptions.value),
        storyApi.compshareH3Provider().catch(() => {}),
      ])
      if (!current()) return
      const payload = view.episode
      const previous = episode.value
      const keepScript = preserveDrafts && previous && scriptDraft.value !== (previous.script || '')
      const previousDrafts = drafts.segmentDrafts.value
      const edits = preserveDrafts ? (previous?.segments || []).filter(drafts.segmentDraftChanged) : []
      if (previous?.segments.length && !payload.segments.some(shot => previousDrafts[shot.id])) {
        session.notice.value = ''
        session.sceneFilter.value = ''
        session.selectedShotId.value = payload.segments[0]?.id || ''
      }
      episode.value = payload
      if (view.workbench) wb.attachDocument(view.workbench)
      invalidateLibraries()
      const options = withCompshareH3VideoOption(videoOptionsPayload)
      videoOptions.value = options
      imageOptions.value = frameOptions
      if (!keepScript) scriptDraft.value = payload.script || ''
      storyBrief.value = payload.project?.idea || payload.script_record?.story_brief || payload.project?.summary || ''
      aiInstruction.value = String(payload.project?.ai_writer_instruction ?? DEFAULT_AI_INSTRUCTION).trim()
      targetDuration.value = Number(payload.project?.target_duration_seconds || 60)
      segmentDuration.value = Number(payload.project?.segment_duration_seconds || 8)
      scriptMode.value = !payload.script?.trim() && payload.project?.entry_mode === 'AI_CREATE' ? 'AI_CREATE' : 'IMPORT'
      activeStep.value = (studioStepKeys.has(String(route.query.step)) ? String(route.query.step) : '') || (['segments', 'storyboard', 'video'].includes(payload.project?.active_step)
        ? 'shots'
        : (payload.project?.active_step || 'script'))
      restoreShotDrafts(payload, options, frameOptions, drafts, status)
      for (const { id } of edits) {
        if (drafts.segmentDrafts.value[id]) drafts.segmentDrafts.value[id] = previousDrafts[id]
      }
      sceneSelections.value = Object.fromEntries((payload.segments || []).map((segment) => [segment.id, segment.scene_version_id || '']))
      resume(payload)
      if (!preserveDrafts && activeStep.value === 'shots' && route.query.segment && drafts.segmentDrafts.value[String(route.query.segment)]) {
        nextTick(() => { if (current()) scrollToRequestedShot(String(route.query.segment)) })
      }
    } catch (requestError) {
      if (current()) error.value = requestError.message
    } finally {
      if (current()) {
        resolvingProvider = false
        loading.value = false
      }
    }
  }

  return { load }
}
