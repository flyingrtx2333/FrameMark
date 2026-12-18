// @ts-check
/** @import {JobRecord} from '../shared/types/domain' */

// Keep resumable jobs, the most recent full export and usable fallback, plus the
// last comparison per clip and the most recent writing proposal per shot.
const relevant = `kind='job' AND (
  json_extract(body,'$.status') IN ('PENDING','RUNNING','SUBMITTING','QUEUED','SUBMITTED')
  OR json_extract(body,'$.job_type') IN ('COMIC_ANALYSIS','VIDEO_EXPORT','SEGMENT_AI_WRITE','COVER_POSTER')
  OR json_extract(body,'$.result_json.comparison.clipId') IS NOT NULL)`

/** @param {import('node:sqlite').DatabaseSync} db */
function studioJobReader(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS documents_studio_jobs ON documents(parent,updated DESC) WHERE ${relevant}`)
  const rows = db.prepare(`SELECT body FROM documents INDEXED BY documents_studio_jobs
    WHERE ${relevant} AND parent=? ORDER BY updated DESC,rowid DESC`)
  /** @param {string} id @returns {JobRecord[]} */
  return function studioJobs(id) {
    const seen = new Set()
    /** @param {string} key */
    function newest(key) {
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }
    const items = []
    for (const row of rows.iterate(id)) {
      /** @type {JobRecord} */
      const job = JSON.parse(String(row.body))
      const {status,job_type:type,result_json:result} = job
      let keep = ['PENDING','RUNNING','SUBMITTING','QUEUED','SUBMITTED'].includes(status)
      if (type === 'COMIC_ANALYSIS' || type === 'COVER_POSTER') keep = newest(type) || keep
      if (type === 'VIDEO_EXPORT' && !job.payload_json?.export_range) {
        keep = newest('export') || keep
        if (status === 'DONE' && result?.output_url) keep = newest('saved') || keep
      }
      if (status === 'DONE' && result?.comparison?.clipId) keep = newest('clip:'+result.comparison.clipId) || keep
      if (type === 'SEGMENT_AI_WRITE' && status === 'DONE' && result?.proposals?.length) {
        const proposals = result.proposals.slice().reverse().filter(item=>newest('shot:'+item.segment_id)).reverse()
        if (proposals.length) {
          job.result_json = {proposals}
          keep = true
        }
      }
      if (keep) items.push(job)
    }
    return items.reverse()
  }
}
/** @param {import('node:sqlite').DatabaseSync} db @returns {JobRecord[]} */
function interruptedJobs(db) {
  return db.prepare(`SELECT body FROM documents INDEXED BY documents_studio_jobs WHERE ${relevant}
    AND json_extract(body,'$.status') IN ('PENDING','RUNNING')`).all()
    .map(row=>JSON.parse(String(row.body)))
    .filter(job=>job.job_type !== 'STAGE_RENDER' && !job.payload_json?.production)
}
/** @param {InstanceType<typeof import('./store.cjs').Store>} store */
function markInterrupted(store) {
  for (const existingJob of store.projectReads.interruptedJobs()) {
    store.put('job', {
      ...existingJob, status: 'FAILED',
      error_message: existingJob.job_type === 'VOICE_GENERATE'
        ? '音声生成已中断，重新生成将复用已完成的片段。'
        : existingJob.job_type === 'VIDEO_EXPORT' && existingJob.payload_json?.film_revision
        ? '导出中断，重新导出将复用可用的片段缓存。'
        : '上次任务随应用退出中断。请先检查服务商任务，避免重复生成。',
    }, existingJob.episode_id || null)
  }
}
module.exports = {studioJobReader,interruptedJobs,markInterrupted}
