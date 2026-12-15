// @ts-check
/** @import * as W from './types' */
import { storyApi } from '@/api/story.js'

/** @param {W.Session} session @param {W.DocumentActions['loadDocument']} loadDocument */
export function useWorkbenchHistory({ state, context, episodeId, projectId, guard, ask }, loadDocument) {
  let request = 0

  /** @param {W.RevisionInput['scope']} scope @param {string} label */
  function saveRevision(scope, label) {
    return storyApi.saveWorkbenchRevision(episodeId(), {scope,label})
  }

  async function openHistory(scope = 'shots') {
    const current = ++request
    state.historyScope = scope
    state.modal = 'history'
    state.menu = state.error = ''
    state.history = []
    state.historyPreview = null
    state.historyLoading = true
    try {
      const result = await storyApi.workbenchHistory(episodeId(), scope)
      if (current === request) state.history = result.items
    } catch (error) {
      if (current === request) state.error = error.message
    } finally {
      if (current === request) state.historyLoading = false
    }
  }

  /** @param {{id:string}} item */
  async function previewHistory(item) {
    const current = ++request
    state.historyPreview = null
    state.error = ''
    try {
      const detail = await storyApi.workbenchRevision(episodeId(), item.id)
      if (current !== request) return
      state.historyPreview = state.historyScope === 'script' ? {...detail, script:detail.content} : detail
    } catch (error) {
      if (current === request) state.error = error.message
    }
  }

  /** @param {string} id */
  async function restore(id) {
    await storyApi.restoreWorkbenchRevision(episodeId(), id)
    await context.reload()
    await loadDocument()
    if (!state.ready) throw new Error(state.syncError || '工作台数据尚未同步')
  }

  /** @param {W.Revision} item */
  function restoreHistory(item) {
    ask('恢复历史版本', item.scene_layout ? '仅恢复分场和镜号，保留当前镜头内容和剪辑。' : '将当前内容替换为所选版本？当前分镜会先保存到历史版本。', async () => {
      await restore(item.id)
      state.modal = ''
      context.notice('历史版本已恢复')
    })
  }

  /** @param {File} file */
  async function previewImport(file) {
    if (!file) return
    await guard(async () => {
      const result = await storyApi.previewShotImport(episodeId(), file)
      state.importRows = result.rows
      state.importFilename = file.name
    })
  }

  function importShots() {
    ask('导入分镜脚本', `将覆盖对应场次原有分镜，共 ${state.importRows.length} 个镜头。`, async () => {
      const result = await storyApi.importShots(episodeId(), state.importRows)
      state.importUndoId = result.undoRevisionId
      await context.reload()
      state.modal = ''
      context.notice('分镜已导入，可撤销本次导入')
    })
  }

  async function undoImport() {
    await guard(async () => {
      await restore(state.importUndoId)
      state.importUndoId = ''
      context.notice('已撤销导入')
    })
  }

  function newEpisode() {
    state.assetName = ''
    state.modal = 'episode'
  }

  async function createEpisode() {
    await guard(async () => {
      const result = await storyApi.createEpisode(projectId(), state.assetName.trim())
      state.modal = ''
      await context.openEpisode(result.id)
    })
  }

  /** @param {{id:string}} shot */
  async function copyShot(shot) {
    await guard(async () => {
      const result = await storyApi.copySegment(shot.id)
      await context.reload()
      context.selectShot(result.id)
      state.menu = ''
      context.notice('镜头已复制')
    })
  }

  return { saveRevision, openHistory, previewHistory, restoreHistory, previewImport, importShots,
    undoImport, newEpisode, createEpisode, copyShot }
}
