// @ts-check
/** @import * as W from '../studio/workbench/types' */
import { reactive } from 'vue'
import { workbenchDocument } from '../studio/session/workbenchDocument.js'
import { storyApi } from '@/api/story.js'
import { useWorkbenchHistory } from '../studio/workbench/useWorkbenchHistory.js'
import { useWorkbenchJobs } from '../studio/workbench/useWorkbenchJobs.js'
import { useAssetEditor } from '../studio/workbench/useAssetEditor.js'
import { useAssetLibrary } from '../studio/workbench/useAssetLibrary.js'
import { useShotAssets } from '../studio/workbench/useShotAssets.js'

/** @param {W.Context} context */
export function useWorkbench(context) {
  /** @type {W.State} */
  const state = reactive({
    data: {}, revision: 0, ready: false, syncError: '', busy: false, confirming: false, error: '', modal: '', menu: '',
    historyScope: 'shots', history: [], historyPreview: null, historyLoading: false, historyPreviewLoading: false,
    batchAssetKind: '', batchAssets: [], importBase:'', importRemoved:[], importRows: [], importFilename: '', importUndoId: '', selected: [], batchType: 'video',
    asset: null, assetKind: 'character', assetVariantName: '', assetName: '', assetPrompt: '', assetMedia: null,
    voiceTab: 'library', voiceSearch: '', voiceGender: '', voiceAge: '', voiceSelection: null,
    presetTab: '光影', presetSearch: '', presetSelection: [],
    imageEditor: null, filmEditor: false, fullPrompt: false, confirm: null,
    libraryFocus: null, libraryCategory: 'all', librarySearch: '', libraryScope: 'project',
    modelSearch: '', modelTab: 'all', modelName: '', resolution: '', duration: 8,
    sceneScope: '', pendingJobs: [], appearanceSelection: [],
  })
  const { persist, loadDocument, attachDocument, persistAppearances, restoreDocument } = workbenchDocument(state, () => context.episode()?.id, storyApi)
  /** @param {W.Action} action */
  async function guard(action) {
    if (state.busy) return
    state.busy = true
    state.error = ''
    try { return await action() }
    catch (error) {
      if (error.code === 'JOB_CANCELLED') context.notice(error.message)
      else if (error.message === '用户已取消') context.notice('生成已取消')
      else { state.error = error.message; context.error(error.message) }
    }
    finally { state.busy = false }
  }
  const episodeId = () => context.episode().id
  const projectId = () => context.episode().project.id
  function close() { if (!state.busy) { state.modal = ''; state.menu = ''; state.error = ''; state.confirm = null } }
  /** @param {string} menu */
  function toggleMenu(menu) { state.menu = state.menu === menu ? '' : menu }
  /** @type {W.Session['ask']} */
  function ask(title, message, action, danger = false) { state.confirm = { title, message, action, danger }; state.menu = '' }
  async function confirm() {
    const action = state.confirm?.action
    if (!action || state.confirming) return
    state.confirming = true; state.error = ''
    try {
      await action()
      if (!state.error && state.confirm?.action === action) state.confirm = null
    } catch (error) {
      if (error.code === 'JOB_CANCELLED') context.notice(error.message)
      else { state.error = error.message; context.error(error.message) }
    }
    finally { state.confirming = false }
  }

  const session = { state, context, episodeId, projectId, guard, ask }
  const jobs = useWorkbenchJobs(session)
  const history = useWorkbenchHistory(session, restoreDocument)
  const editor = useAssetEditor(session, persist)
  const library = useAssetLibrary(session)
  const shots = useShotAssets(session, persist, persistAppearances)

  // Existing templates bind directly to wb.* and rely on Vue's ref unwrapping.
  return reactive(Object.assign(state, {
    ...jobs, ...history, ...editor, ...library, ...shots,
    guard, persist, loadDocument, attachDocument, restoreDocument, close, toggleMenu, ask, confirmAction:confirm,
  }))
}
