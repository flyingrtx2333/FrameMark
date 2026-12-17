// @ts-check
/** @import * as T from '../services/types' */
const { randomUUID } = require('node:crypto')
const { archiveScene } = require('../agent-scene-archive.cjs')
const { saveProp } = require('../shot-props.cjs')
const { drawsImage } = require('../agent-photo-research.cjs')

/** @param {T.DecisionHandlerDeps} deps */
function createDecisionHandler({
  kind,
  store,
  domain,
  failure,
  executing,
  visibleAction,
  visibleChat,
  filmProduction,
  bindGeneratedFrame,
  queueCastPortrait,
  execute,
  revertAction,
}) {
  /** @param {string} chatId @param {string} actionId @param {string} decision @param {string} [retryToken] @param {string} [referenceKey] @param {string[]} [portraitIds] */
  async function decide(chatId, actionId, decision, retryToken, referenceKey, portraitIds) {
    /** @type {T.Chat} */
    const chat = domain.require(chatId, kind)
    const messageIndex = chat.messages.findIndex(message => message.actions?.some(item => item.id === actionId))
    const action = chat.messages[messageIndex]?.actions.find(item => item.id === actionId)
    if (!action) throw failure('找不到这个操作', 404)
    if (decision === 'select_portraits') {
      if (action.portraitJobs) return visibleChat(chat)
      const task = action.task?.kind === 'job' && store.get(action.task.id)
      /** @type {T.Portrait[]} */
      const candidates = task?.status === 'DONE' && task.episode_id === action.episodeId && task.result_json?.portrait_candidates
      if (!candidates?.length) throw failure('没有待确认的角色设定图', 409)
      const selected = new Set(Array.isArray(portraitIds) ? portraitIds : [])
      if (!Array.isArray(portraitIds) || selected.size > candidates.length
        || [...selected].some(id => !candidates.some(person => person.id === id))) throw failure('选中的角色已失效', 422)
      return visibleChat(store.transaction(() => {
        const episode = domain.require(action.episodeId, 'episode')
        action.portraitJobs = candidates.filter(person => selected.has(person.id)).map(person => {
          try {
            const job = queueCastPortrait(episode, person.id, { instruction: person.instruction }, person)
            return { id: job.id, name: person.name }
          } catch (error) {
            if (!error.status) throw error
            return { name: person.name, error: error.message }
          }
        })
        return store.put(kind, chat)
      }))
    }
    if (!['confirm', 'cancel', 'retry', 'accept', 'reject', 'use_cover', 'remove_reference'].includes(decision)) throw failure('请选择有效操作', 422)
    if (decision === 'remove_reference') {
      if (action.status !== 'PROPOSED' || executing.has(actionId)) throw failure('仅可修改待确认的参考', 409)
      if (referenceKey === 'public' && drawsImage(action)) {
        const photoId = action.photoResearch?.image?.id
        if (photoId && action.sceneReferenceId === photoId) delete action.sceneReferenceId
        if (photoId && action.attachmentId === photoId) {
          for (const field of ['attachmentId', 'referencePurpose', 'referenceShotNumber', 'referenceSegmentId', 'referenceKind', 'referenceImageNumber', 'referenceLabel']) delete action[field]
        }
        delete action.photoResearch
        return visibleChat(store.put(kind, chat))
      }
      if (action.tool !== 'shot_image') throw failure('这张图片无法移除', 422)
      if (referenceKey === 'source' && action.referencePurpose !== 'edit') {
        if (action.photoResearch?.image?.id === action.attachmentId) delete action.photoResearch
        if (action.sceneReferenceId === action.attachmentId) delete action.sceneReferenceId
        for (const field of ['attachmentId', 'referencePurpose', 'referenceShotNumber', 'referenceSegmentId', 'referenceKind', 'referenceImageNumber', 'referenceLabel']) {
          delete action[field]
        }
      } else if (referenceKey === 'edit') {
        if (action.sceneReferenceId === action.editReferenceId) delete action.sceneReferenceId
        delete action.editReferenceId
      } else if (referenceKey === 'scene') {
        delete action.sceneReferenceId
      } else throw failure('这张图片无法移除', 422)
      return visibleChat(store.put(kind, chat))
    }
    if (executing.has(actionId)) return visibleChat(chat)
    const current = visibleAction(action)
    if (decision === 'cancel' && action.tool === 'produce_film' && current.status === 'RUNNING') {
      filmProduction.cancel(action.task.id)
      return visibleChat(chat)
    }
    if (decision === 'use_cover' || decision === 'accept' && action.destination === 'episode_cover') {
      if (action.coverId) return visibleChat(chat)
      if (action.tool !== 'image' || !action.episodeId || current.status !== 'DONE'
        || current.reviewStatus === 'REJECTED' || !current.asset?.id) {
        throw failure('这条操作没有可用于当前剧集的图片', 422)
      }
      const next = store.transaction(() => {
        const poster = domain.bindEpisodeCover(action.episodeId, current.asset.id)
        action.coverId = poster.id
        action.reviewStatus = 'ACCEPTED'
        return store.put(kind, chat)
      })
      return visibleChat(next)
    }
    if (decision === 'accept' || decision === 'reject') {
      if (current.status !== 'DONE' || current.canReview === false || current.reviewStatus) return visibleChat(chat)
      executing.add(actionId)
      try {
        const saveReview = () => {
          if (decision === 'accept' && ['video', 'post_shot'].includes(action.tool) && action.candidateOnly) {
            const take = domain.require(action.tool === 'post_shot' ? store.get(action.task.id)?.result_json?.video_id : action.task.id, 'video')
            const shot = domain.require(action.segmentId, 'segment')
            if (take.segment_id !== shot.id || !take.output_url || take.status !== 'SUCCEEDED') throw failure('试拍版本已不可用', 409)
            if (shot.current_video_id !== take.id) {
              if ((shot.current_video_id || null) !== action.rollback.currentVideoId) throw failure('采用版已更改，请在镜头历史中选择试拍版本', 409)
              domain.saveSegment(shot.id, { currentVideoId: take.id, status: 'READY' })
            }
          }
          /** @type {T.Chat} */
          const latest = domain.require(chatId, kind)
          const propId = decision === 'accept' && action.tool === 'create_prop'
            ? saveProp({ store, domain, failure }, action, current.asset?.id) : null
          const nextResult = propId ? { ...action.result, propId }
            : decision === 'reject' && action.rollback?.createdCast && action.result
            ? { ...action.result, characterId: null } : action.result
          const archivedSceneKey = decision === 'accept' && action.tool === 'scene'
            ? archiveScene(store, domain, action, store.get(current.asset?.id), chatId) : null
          /** @type {T.Message[]} */
          const messages = latest.messages.map(message => message.actions ? {
            ...message, actions: message.actions.map(item => item.id === actionId ? {
              ...item, ...(archivedSceneKey ? { archivedSceneKey } : {}), result: nextResult, reviewStatus: decision === 'accept' ? 'ACCEPTED' : 'REJECTED',
            } : item),
          } : message)
          return store.put(kind, { ...latest, messages })
        }
        if (current.deferredFrameBinding) {
          const reviewed = store.transaction(() => {
            if (decision === 'accept') {
              const task = store.get(action.task.id)
              bindGeneratedFrame(action.episodeId, action.segmentId, task.result_json?.id, {
                append: task.payload_json.append === true,
                expectedUrl: task.payload_json.expected_frame_url,
              })
            }
            return saveReview()
          })
          return visibleChat(reviewed)
        }
        if (decision === 'reject') revertAction(action, current)
        return visibleChat(store.transaction(saveReview))
      } finally {
        executing.delete(actionId)
      }
    }
    if (decision === 'retry') {
      if (!current.retryToken || current.retryToken !== retryToken) return visibleChat(chat)
    } else if (action.status !== 'PROPOSED') return visibleChat(chat)
    if (decision !== 'cancel' && action.tool === 'shot_image' && !action.shotNumber) {
      throw failure('这条确认卡缺少镜头绑定，请重新发送生成要求', 409)
    }
    executing.add(actionId)
    try {
      /** @type {Partial<T.Action>} */
      let outcome = { status: 'CANCELLED' }
      if (decision !== 'cancel') {
        const attemptId = randomUUID()
        try {
          if (action.submission) {
            action.status = 'RUNNING'
            action.task = null
            action.attemptId = attemptId
            action.error = null
            store.put(kind, chat)
          }
          const retryPortrait = current.status === 'FAILED' && action.tool === 'create_character' && action.generateSheet
          const result = await execute(decision === 'retry' && !retryPortrait ? { ...action, result: null } : action, created => {
            /** @type {T.Chat} */
            const latest = domain.require(chatId, kind)
            const saved = latest.messages[messageIndex].actions.find(item => item.id === actionId)
            Object.assign(saved, { episodeId: created.id, scope: created.project?.title, result: { episodeId: created.id, step: 'shots' } })
            store.put(kind, latest)
          })
          outcome = {
            attemptId, task: null, result: null, error: null, reviewStatus: null, rollback: null, ...result,
            status: result.task ? 'RUNNING' : result.error ? 'FAILED' : 'DONE',
          }
        } catch (error) {
          outcome = { attemptId, task: null, status: 'FAILED', error: error.message }
        }
      }
      /** @type {T.Chat} */
      const latest = domain.require(chatId, kind)
      const messages = latest.messages.map(message => message.actions ? {
        ...message, actions: message.actions.map(item => item.id === actionId ? { ...item, ...outcome } : item),
      } : message)
      return visibleChat(store.put(kind, { ...latest, messages }))
    } finally {
      executing.delete(actionId)
    }
  }

  return { decide }
}

module.exports = { createDecisionHandler }
