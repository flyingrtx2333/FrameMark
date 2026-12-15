// @ts-check
/** @import * as W from './types' */
/** @import {JobRecord, SegmentRecord} from '../../../shared/types/domain' */
import { storyApi } from '@/api/story.js'

/** @param {W.Session} session */
export function useWorkbenchJobs({ state, context, episodeId, projectId, guard }) {
  async function generateAsset() {
    const job = await storyApi.workbenchMedia(episodeId(), {
      operation:'image', name:state.assetName, prompt:state.assetPrompt,
      target:state.asset?.id || state.assetName, targetKind:state.assetKind,
      aspectRatio:context.episode().project.aspect_ratio,
      referenceVersionId:state.assetKind === 'scene' ? state.asset?.selectedScene?.id : undefined,
      referenceMediaIds:state.assetMedia?.id ? [state.assetMedia.id] : [],
      idempotencyKey:crypto.randomUUID(), confirm:true,
    })
    state.assetMedia = await waitJob(job)
  }

  /** @param {JobRecord} job @returns {Promise<W.Variant>} */
  async function waitJob(job) {
    const targetEpisode = context.episode()?.id
    const active = () => !context.signal.aborted && context.episode()?.id === targetEpisode
    state.pendingJobs.push(job)
    // The server accepted the job; release its submission confirmation so
    // progress and the separate cancellation confirmation stay usable.
    state.confirm = null
    state.confirming = false
    try {
      while (['PENDING', 'RUNNING'].includes(job.status)) {
        if (!active()) throw new Error('已切换剧集，原剧集的任务仍在后台执行')
        await new Promise(resolve => setTimeout(resolve, 1200))
        context.signal.throwIfAborted()
        job = await storyApi.job(job.id)
        const index = state.pendingJobs.findIndex(item => item.id === job.id)
        if (index >= 0) state.pendingJobs[index] = job
      }
      if (!active()) throw new Error('任务已完成，请返回原剧集查看结果')
      if (job.status === 'CANCELLED') throw new Error('用户已取消')
      if (job.status !== 'DONE') throw new Error(job.error_message || '素材处理失败')
      return job.result_json || {}
    } finally { state.pendingJobs = state.pendingJobs.filter(item => item.id !== job.id) }
  }

  function cancelPending() {
    const target = episodeId()
    const ids = state.pendingJobs.filter(item => ['PENDING','RUNNING'].includes(item.status)).map(item => item.id)
    state.confirm = {
      title:'取消生成', message:'停止本次生成？已提交给模型的任务可能继续计费。', allowWhileBusy:true,
      async action() {
        for (const id of ids) await storyApi.cancelWorkbenchMedia(target,id)
      },
    }
  }

  function openBatch(type = 'video') {
    state.batchType = type
    state.selected = context.episode().segments
      .filter(item => type === 'video' ? !item.video?.output_url : !item.frame_url)
      .map(item => item.id)
    state.modal = 'batch'
    state.menu = ''
  }

  /** @param {string} id */
  function toggleSelection(id) {
    state.selected = state.selected.includes(id) ? state.selected.filter(item => item !== id) : [...state.selected, id]
  }

  /** @param {string} segmentId @param {string} videoId */
  async function cancelVideo(segmentId, videoId) {
    await guard(async () => {
      try {
        await storyApi.cancelVideo(projectId(), segmentId, videoId)
        context.notice('视频生成已取消')
      } finally {
        await context.reload()
      }
    })
  }

  /** @param {'extract_audio'|'remove_subtitles'} operation @param {SegmentRecord} shot
   * @param {{rectangle?:[number,number,number,number]}} [extra] */
  async function mediaOperation(operation, shot, extra = {}) {
    await guard(async () => {
      const job = await storyApi.workbenchMedia(episodeId(), {
        operation, segmentId:shot.id, videoId:shot.video?.id, target:shot.id,
        idempotencyKey:crypto.randomUUID(), confirm:true, ...extra,
      })
      state.assetMedia = await waitJob(job)
      state.modal = 'mediaResult'
    })
  }

  async function applyMedia() {
    await guard(async () => {
      await storyApi.applyWorkbenchMedia(episodeId(), state.assetMedia.id)
      await context.reload()
      state.modal = ''
      context.notice('已应用处理结果，原视频保留在历史版本中')
    })
  }

  return { generateAsset, waitJob, cancelPending, openBatch, toggleSelection, cancelVideo, mediaOperation, applyMedia }
}
