// @ts-check
/** @import * as T from '@/studio/ports' */
import { computed, nextTick, ref } from 'vue'
import { storyApi } from '@/api/story.js'

/** @param {Pick<T.Modules, 'session' | 'catalog' | 'jobs'>} deps */
export function useScriptEditor({ session, catalog, jobs }) {
  const { project, episode, route, router, error, wb, segments, splittingScript, jobRunning, agentPanel,
    notice } = session
  const { run } = jobs
  const { selectedVersionIds } = catalog

  const scriptMode = ref('IMPORT')
  const scriptDraft = ref('')
  const storyBrief = ref('')
  const targetDuration = ref(60)
  const segmentDuration = ref(8)
  const requestedSegmentCount = ref(null)

  const DEFAULT_AI_INSTRUCTION = '关闭后期字幕、标题和水印，保留画面中明确指定的招牌、服装字样与标识。对白只通过声音表达。'
  const aiInstruction = ref(DEFAULT_AI_INSTRUCTION)

  const savingProjectAspect = ref(false)
  const savingProjectTitle = ref(false)

  const originalIdea = computed(() => project.value.idea || episode.value?.script_record?.story_brief || '')

  const scriptOverview = computed(() => route.query.view === 'overview')

  const showPlan = ref(false)

  /** @param {T.SceneGroup} group */
  async function focusScriptScene(group) {
    if (scriptOverview.value) { await router.replace({query:{...route.query,view:undefined}}); await nextTick() }
    const editor = document.querySelector('.script-editor-panel > textarea')
    if (!(editor instanceof HTMLTextAreaElement)) return
    const index = scriptDraft.value.indexOf(group.location)
    editor.focus()
    if (index >= 0) { editor.setSelectionRange(index, index); editor.scrollTop = Math.max(0, scriptDraft.value.slice(0, index).split('\n').length * 30 - 60) }
  }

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
  const durationPlanValid = computed(() => (
    plannedSegmentCount.value > 0
    && Number(targetDuration.value) >= 4
    && Number(targetDuration.value) <= 600
    && Number(segmentDuration.value) >= 4
    && Number(segmentDuration.value) <= 15
  ))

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

  /** @param {T.Cast[]} casts */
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

  /** @param {string} aspectRatio */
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

  /** @param {string} nextTitle */
  async function updateProjectTitle(nextTitle) {
    const id = project.value.id
    const title = String(nextTitle || '').trim().slice(0, 120)
    if (!id || !title || title === project.value.title || savingProjectTitle.value) return false
    savingProjectTitle.value = true
    error.value = ''
    try {
      const updated = await storyApi.updateProject(id, { title })
      const finalTitle = updated?.title || title
      if (project.value.id === id) {
        project.value.title = finalTitle
        if (episode.value?.project && episode.value.project !== project.value) {
          episode.value.project.title = finalTitle
        }
        notice.value = '项目名称已更新'
      }
      return true
    } catch (requestError) {
      if (project.value.id === id) error.value = requestError.message || '更新项目名称失败'
      return false
    } finally {
      savingProjectTitle.value = false
    }
  }

  return {
    aiInstruction, scriptDraft, storyBrief, DEFAULT_AI_INSTRUCTION, targetDuration, segmentDuration,
    scriptMode, analyzeScript, generateCharacterImages, savingProjectAspect, savingProjectTitle,
    updateProjectAspectRatio, updateProjectTitle, scriptOverview, focusScriptScene, showPlan, originalIdea, saveScript,
    durationPlanValid, plannedSegmentCount, customSegmentCount, minCustomSegmentCount,
    maxCustomSegmentCount, confirmScriptCreation, confirmInitialStoryboard, generateCharacterDraft,
    run,
  }
}
