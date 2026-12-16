// @ts-check
/** @import {VideoTakeRecord, SegmentRecord} from '../shared/types/domain.d.ts' */

// Keep filters identical between each partial index and its query. Archived takes
// can carry large prompts and review data that are never needed for statistics.
const generated = `kind='video' AND coalesce(json_extract(body,'$.copied_from_video_id'),'')=''
  AND coalesce(json_extract(body,'$.upscale'),0) IN (0,'')
  AND coalesce(json_extract(body,'$.edit'),0) IN (0,'')
  AND json_extract(body,'$.model_name') IS NOT '本机导入'
  AND coalesce(json_extract(body,'$.output_url'),'')<>''
  AND json_extract(body,'$.status') IS NOT 'FAILED'`
const playable = `kind='video' AND coalesce(json_extract(body,'$.output_url'),'')<>''
  AND (json_extract(body,'$.status') IN ('SUCCEEDED','STALE')
    OR (json_extract(body,'$.credential_mode')='LOCAL_COMPSHARE'
      AND lower(json_extract(body,'$.usage_json.provider_status'))='succeeded'))`
const active = `kind='video' AND json_extract(body,'$.status') IN ('PENDING','SUBMITTING','QUEUED','RUNNING')
  AND (json_extract(body,'$.billing_mode')='LOCAL_H3' OR coalesce(json_extract(body,'$.cloud_h3_provider'),'')<>'')`

class ProjectReads {
  /** @param {import('node:sqlite').DatabaseSync} db */
  constructor(db) {
    const {studioJobReader,interruptedJobs} = require('./studio-jobs.cjs')
    this.studioJobs = studioJobReader(db)
    this.interruptedJobs = () => interruptedJobs(db)
    db.exec(`
      CREATE INDEX IF NOT EXISTS documents_shot_summary ON documents(parent,
        json_extract(body,'$.segment_index'),updated,id,json_extract(body,'$.duration_seconds'),
        json_extract(body,'$.current_video_id'),json_extract(body,'$.frame_url')) WHERE kind='segment';
      CREATE INDEX IF NOT EXISTS documents_generated ON documents(json_extract(body,'$.project_id'),
        json_extract(body,'$.duration_seconds')) WHERE ${generated};
      CREATE INDEX IF NOT EXISTS documents_playable ON documents(id,json_extract(body,'$.status'),parent)
        WHERE ${playable};
      CREATE INDEX IF NOT EXISTS documents_active_h3 ON documents(parent,updated) WHERE ${active};
    `)
    this.stats = db.prepare(`SELECT count(*) AS n, total(json_extract(body,'$.duration_seconds')) AS seconds
      FROM documents INDEXED BY documents_generated WHERE ${generated} AND json_extract(body,'$.project_id')=?`)
    this.totals = db.prepare(`SELECT s.parent, count(*) AS n, total(json_extract(s.body,'$.duration_seconds')) AS planned,
        total(json_extract(s.body,'$.duration_seconds')) FILTER (WHERE v.id IS NOT NULL) AS produced
      FROM documents s INDEXED BY documents_shot_summary
      LEFT JOIN (SELECT id FROM documents INDEXED BY documents_playable WHERE ${playable}) v
        ON v.id=json_extract(s.body,'$.current_video_id')
      WHERE s.kind='segment' AND s.parent IN (SELECT id FROM documents WHERE kind='episode' AND parent=?)
      GROUP BY s.parent`)
    this.directory = db.prepare(`SELECT id, json_extract(body,'$.title') AS title,
      json_extract(body,'$.episode_no') AS episode_no, json_extract(body,'$.status') AS status
      FROM documents WHERE kind='episode' AND parent=? ORDER BY CAST(episode_no AS INTEGER),rowid`)
    this.episodePoster = db.prepare(`SELECT json_extract(body,'$.url') AS url FROM documents
      WHERE kind='cover' AND parent=? AND coalesce(json_extract(body,'$.url'),'')<>''
      ORDER BY updated DESC,rowid DESC LIMIT 1`)
    this.poster = db.prepare(`SELECT json_extract(body,'$.url') AS url FROM (
      SELECT body, row_number() OVER (PARTITION BY parent ORDER BY updated DESC,rowid DESC) AS position
      FROM documents WHERE kind='cover' AND parent IN (SELECT id FROM documents WHERE kind='episode' AND parent=?)
        AND coalesce(json_extract(body,'$.url'),'')<>''
      ) WHERE position=1 ORDER BY json_extract(body,'$.created_at') DESC LIMIT 1`)
    // The caller supplies episode IDs in display order. Stop at the first
    // playable current take, but still find a fallback frame further down.
    this.coverShots = db.prepare(`WITH shots AS (
      SELECT row_number() OVER (ORDER BY e.key,json_extract(s.body,'$.segment_index'),s.updated,s.rowid) AS seq,
        v.id, json_extract(s.body,'$.frame_url') AS frame,
        EXISTS(SELECT 1 FROM documents INDEXED BY documents_active_h3 WHERE ${active} AND parent=s.id
          AND json_extract(body,'$.billing_mode')='LOCAL_H3' AND json_extract(body,'$.status')<>'SUBMITTING') AS pending
      FROM json_each(?) e CROSS JOIN documents s INDEXED BY documents_shot_summary
      LEFT JOIN (SELECT id,parent FROM documents INDEXED BY documents_playable WHERE ${playable}
        AND json_extract(body,'$.status') IN ('SUCCEEDED','STALE')) v
        ON v.id=json_extract(s.body,'$.current_video_id') AND v.parent=s.id
      WHERE s.kind='segment' AND s.parent=e.value
    ), firsts AS (
      SELECT min(seq) FILTER (WHERE id IS NOT NULL) AS video,
        min(seq) FILTER (WHERE frame<>'') AS image, min(seq) FILTER (WHERE pending) AS waiting FROM shots
    )
    SELECT (SELECT id FROM shots WHERE seq=video) AS id, (SELECT frame FROM shots WHERE seq=image) AS frame,
      waiting IS NOT NULL AND (video IS NULL OR waiting<=video) AS pending FROM firsts`)
    this.coverVideo = db.prepare(`SELECT json_extract(body,'$.output_url') AS output_url,
      json_extract(body,'$.first_frame_url') AS first_frame_url FROM documents WHERE id=?`)
    this.takes = db.prepare(`SELECT shot.key AS shot, v.body AS current,
        (SELECT body FROM documents INDEXED BY documents_active_h3
          WHERE ${active} AND parent=shot.key ORDER BY updated LIMIT 1) AS pending
      FROM json_each(?) shot LEFT JOIN documents v ON v.id=shot.value AND v.kind='video' AND v.parent=shot.key`)
  }

  /** @param {string} projectId */
  generationStats(projectId) {
    const row = this.stats.get(projectId)
    return { count:Number(row.n), duration_seconds:Math.round(Number(row.seconds) * 10) / 10 }
  }

  /** @param {string} projectId @param {Array<{id:string,title:string}>} [episodes] */
  episodes(projectId, episodes) {
    const totals = new Map(this.totals.all(projectId).map(row => [row.parent,row]))
    return (episodes ?? this.directory.all(projectId)).map(item => {
      const row = totals.get(item.id)
      return { ...item, id:String(item.id), title:String(item.title ?? ''), segment_count:Number(row?.n ?? 0),
        planned_duration_seconds:Number(row?.planned ?? 0), produced_design_seconds:Number(row?.produced ?? 0) }
    })
  }

  /** @param {string} id */
  episodeCover(id) {
    const poster = this.episodePoster.get(id)
    return { cover_url:poster ? String(poster.url) : undefined, auto_cover:this.autoCover([id]) }
  }

  /** @param {string[]} episodeIds */
  autoCover(episodeIds) {
    const row = this.coverShots.get(JSON.stringify(episodeIds))
    const take = row.id && this.coverVideo.get(row.id)
    const video = take ? { id:String(row.id), output_url:String(take.output_url),
      first_frame_url:take.first_frame_url == null ? undefined : String(take.first_frame_url) } : null
    return { video, frame_url:String(row.frame || ''), pending:Boolean(row.pending) }
  }

  /** @param {SegmentRecord[]} shots */
  shotVideos(shots) {
    const ids = Object.fromEntries(shots.map(shot => [shot.id,shot.current_video_id || null]))
    /** @type {Map<string, {video:VideoTakeRecord|null, pending_local_video?:VideoTakeRecord}>} */
    const result = new Map()
    for (const row of this.takes.iterate(JSON.stringify(ids))) {
      result.set(String(row.shot), {
        video:row.current ? JSON.parse(String(row.current)) : null,
        pending_local_video:row.pending ? JSON.parse(String(row.pending)) : undefined,
      })
    }
    return result
  }
}
module.exports = { ProjectReads }
