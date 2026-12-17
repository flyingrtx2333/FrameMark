// @ts-check
/** @import * as T from '@/studio/ports' */
import { creativeAgentContext } from '@/composables/creativeAgent.js'
import { onBeforeUnmount, onMounted, watchEffect } from 'vue'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'jobs' | 'script' | 'pickers' | 'shots' | 'film'>} deps */
export function useAgentSync({ session, drafts, jobs, script, pickers, shots, film }) {
  const { episode, route, activeStep, currentShot, wb, project, error, segments, load, sceneFilter } = session
  const { scriptDraft } = script
  const { storyboardPromptText, segmentSettings, segmentDraftChanged, segmentDrafts } = drafts
  const { aiWriterSegmentContext } = shots
  const { refreshEpisodeInPlace, refreshChanges } = jobs
  const { shotImageTab, selectedShotImageNumber } = pickers

  watchEffect(() => {
    const value = episode.value
    if (!value || value.id !== route.params.episodeId) {
      creativeAgentContext.value = null
      return
    }
    const clip = activeStep.value === 'film' ? film.currentFilmClip.value : null
    const shot = clip
      ? segments.value.find(item => item.id === (clip.segment?.id || clip.segmentId))
      : ['shots','stage3d'].includes(activeStep.value) ? currentShot.value : null
    const shotLabel = shot ? `镜头 ${wb.shotLabel(shot)}` : ''
    const episodeTitle = value.title || `第${value.episode_no}集`
    creativeAgentContext.value = {
      episodeId: value.id, projectId: project.value.id, segmentId: shot?.id || null, step:activeStep.value, hasShots:value.segments.length>0, stage3d: activeStep.value === 'stage3d',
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

  /** @param {CustomEvent} event */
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
    if (action.tool === 'bind_prop' || (action.tool === 'create_prop' && action.reviewStatus === 'ACCEPTED')) {
      await wb.loadDocument()
      return
    }
    if (action.tool === 'score_film') {
      if (action.status === 'DONE') await wb.loadDocument()
      return
    }
    if (['transcribe_subtitles', 'align_subtitles'].includes(action.tool) || action.titleRanges) {
      if (action.status === 'DONE' && action.subtitleCount) await wb.loadDocument()
      return
    }
    const id = action.episodeId
    if (['storyboard', 'insert_shots', 'revise_scene'].includes(action.tool)) {
      const script = scriptDraft.value !== episode.value.script ? scriptDraft.value : null
      const drafts = segments.value.filter(segmentDraftChanged).map(item => /** @type {const} */ ([item.id, segmentDrafts.value[item.id]]))
      await load()
      if (route.params.episodeId !== id) return
      if (script !== null) scriptDraft.value = script
      for (const [segmentId, draft] of drafts) {
        if (segmentDrafts.value[segmentId]) segmentDrafts.value[segmentId] = draft
      }
      return
    }
    const scriptBefore = episode.value.script
    const segment = segments.value.find(item => item.id === action.segmentId)
    const promptBefore = segment?.video_prompt
    const framingBefore = segment?.framing
    const angleBefore = segment?.camera_angle
    try {
      if (segment && ['apply_shot_prompt','shot_image','post_shot'].includes(action.tool)) {
        await refreshChanges({segmentIds:[segment.id]})
      } else await refreshEpisodeInPlace()
      if (route.params.episodeId !== id) return
      if (action.tool === 'regroup_shots') sceneFilter.value = ''
      if (action.tool === 'scene' && action.reviewStatus === 'ACCEPTED') await wb.loadDocument()
      if (route.params.episodeId !== id) return
      if (action.tool === 'apply_script' && scriptDraft.value === (scriptBefore || '')) scriptDraft.value = episode.value.script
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
}
