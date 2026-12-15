// @ts-check
/** @import * as W from './types' */
/** @import {JobRecord, SegmentRecord} from '../../../shared/types/domain' */
import { storyApi } from '@/api/story.js'
import { waitForJob, requireCompleted } from '@/api/jobs.js'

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
    const targetEpisode = job.episode_id || context.episode()?.id
    const active = () => !context.signal.aborted && context.episode()?.id === targetEpisode
    if (!active()) throw new Error('已切换剧集，请返回原剧集查看结果')
    state.pendingJobs.push(job)
    // The server accepted the job; release its submission confirmation so
    // progress and the separate cancellation confirmation stay usable.
    state.confirm = null
    state.confirming = false
    try {
      const result = await waitForJob(job, {
        signal: context.signal, active,
        onUpdate(next) {
          const index = state.pendingJobs.findIndex(item => item.id === next.id)
          if (index >= 0) state.pendingJobs[index] = next
        },
      })
      if (!result) throw new Error('已切换剧集，请返回原剧集查看结果')
      return requireCompleted(result, '素材处理失败').result_json || {}
    } finally { state.pendingJobs = state.pendingJobs.filter(item => item.id !== job.id) }
  }

  function cancelPending() {
    const target = episodeId()
    const ids = state.pendingJobs.filter(item => ['PENDING','RUNNING'].includes(item.status)).map(item => item.id)
    state.confirm = {
      title:'取消生成', message:'停止本次生成？已提交给模型的任务可能继续计费。', allowWhileBusy:true,
      async action() {
        const results = await Promise.allSettled(ids.map(id => storyApi.cancelWorkbenchMedia(target,id)))
        if (context.signal.aborted || target !== context.episode()?.id) return
        const stopped = results.filter(row => row.status === 'fulfilled')
        const failed = results.filter(row => row.status === 'rejected')
        if (stopped.length) context.notice([...new Set(stopped.map(row => row.value.message))].join('，'))
        if (failed.length) throw new Error(failed[0].reason.message || '取消失败')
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
