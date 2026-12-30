// @ts-check
/** @import * as T from '../shared/types/domain.d.ts' */
const { DatabaseSync } = require('node:sqlite')
const { mkdirSync, chmodSync } = require('node:fs')
const path = require('node:path')
const { ProjectReads } = require('./project-reads.cjs')
const { randomUUID } = require('node:crypto')

// Keep archived takes out of startup. The service checks active providers and
// decides which tasks can resume. Do not exclude copies or historical reviews.
const recoveryWhere = `kind='video' AND (
  json_extract(body,'$.status') NOT IN ('SUCCEEDED','FAILED','CANCELLED','STALE','REJECTED')
  OR json_extract(body,'$.continuity_review.status')='pending'
  OR json_extract(body,'$.appearance_review.verdict')='pending')`

const visibleMedia = "kind='media' AND NOT coalesce(json_extract(body,'$.shot_image_preview'),0)"

class Store {
  /** @param {string} directory */
  constructor(directory) {
    this.directory = directory
    mkdirSync(path.join(directory, 'media'), { recursive: true, mode:0o700 })
    this.db = new DatabaseSync(path.join(directory, 'story.sqlite'))
    chmodSync(path.join(directory,'story.sqlite'),0o600)
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, kind TEXT NOT NULL, parent TEXT, body TEXT NOT NULL, updated TEXT NOT NULL); CREATE INDEX IF NOT EXISTS documents_kind_parent ON documents(kind,parent);')
    this.db.exec(`CREATE INDEX IF NOT EXISTS documents_video_project
      ON documents(json_extract(body, '$.project_id'), updated DESC) WHERE kind='video'`)
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS documents_media_url ON documents(json_extract(body,'$.url'),updated DESC) WHERE kind='media';
      CREATE INDEX IF NOT EXISTS documents_media_page ON documents(updated DESC) WHERE ${visibleMedia};
      CREATE INDEX IF NOT EXISTS documents_video_history ON documents(updated DESC,json_extract(body,'$.status'))
        WHERE kind='video' AND coalesce(json_extract(body,'$.copied_from_video_id'),'')='';
      CREATE INDEX IF NOT EXISTS documents_video_resume ON documents(updated DESC) WHERE ${recoveryWhere};
      CREATE INDEX IF NOT EXISTS documents_revision_list ON documents(parent,updated,id,json_extract(body,'$.scope'),
        json_extract(body,'$.label'),json_extract(body,'$.version_no'),json_extract(body,'$.created_at')) WHERE kind='revision';
    `)
    this.readSets = new Map()
    require('./project-research-reads.cjs').installResearchIndex(this)
    /** @type {{projects:number,characters:number,styles:number,generations:number} | null} */
    this.cachedCounts = null
    this.episodeCards = this.db.prepare(`SELECT e.id, json_extract(e.body,'$.episode_no') AS episode_no,
      json_extract(e.body,'$.title') AS title, length(trim(json_extract(e.body,'$.script'))) > 0 AS has_script,
      max(e.updated, coalesce((SELECT updated FROM documents WHERE id='workbench-' || e.id), ''),
          coalesce((SELECT max(updated) FROM documents WHERE kind='segment' AND parent=e.id), '')) AS edited_at,
      (SELECT count(*) FROM documents s WHERE s.kind='segment' AND s.parent=e.id) AS segment_count
      FROM documents e WHERE e.kind='episode' AND e.parent=? ORDER BY CAST(episode_no AS INTEGER), e.rowid`)
    /** @type {any} */
    this.search = null
    /** @type {any} */
    this.reading = null
    this.version = 0
    this.externalVersion = this.db.prepare('PRAGMA data_version')
    this.mediaByUrl = this.db.prepare(`SELECT body FROM documents WHERE kind='media' AND json_extract(body,'$.url')=? ORDER BY updated DESC LIMIT 1`)
    this.history = this.db.prepare(`SELECT id,json_extract(body,'$.scope') AS scope,json_extract(body,'$.label') AS label,
      json_extract(body,'$.version_no') AS version_no,json_extract(body,'$.created_at') AS created_at,updated AS updated_at
      FROM documents INDEXED BY documents_revision_list WHERE kind='revision' AND parent=? ORDER BY updated`)
    this.historyByScope = this.db.prepare(`SELECT id,json_extract(body,'$.scope') AS scope,json_extract(body,'$.label') AS label,
      json_extract(body,'$.version_no') AS version_no,json_extract(body,'$.created_at') AS created_at,updated AS updated_at
      FROM documents INDEXED BY documents_revision_list WHERE kind='revision' AND parent=? AND json_extract(body,'$.scope')=? ORDER BY updated`)
    this.byId = this.db.prepare('SELECT kind, body FROM documents WHERE id=?')
    this.kindById = this.db.prepare('SELECT kind FROM documents WHERE id=?')
    this.byKind = this.db.prepare('SELECT body FROM documents WHERE kind=? ORDER BY updated DESC')
    this.byParent = this.db.prepare('SELECT body FROM documents WHERE kind=? AND parent=? ORDER BY updated ASC')
    this.countByKind = this.db.prepare('SELECT count(*) AS total FROM documents WHERE kind=?')
    this.parentCount = this.db.prepare('SELECT count(*) AS total FROM documents WHERE kind=? AND parent=?')
    this.mediaPageCount = this.db.prepare('SELECT count(*) AS total FROM documents INDEXED BY documents_media_page WHERE ' + visibleMedia)
    this.mediaPageRows = this.db.prepare('SELECT body FROM documents INDEXED BY documents_media_page WHERE ' + visibleMedia + ' ORDER BY updated DESC,rowid LIMIT ? OFFSET ?')
    this.recoveryVideos = this.db.prepare(`SELECT body FROM documents INDEXED BY documents_video_resume WHERE ${recoveryWhere} ORDER BY updated DESC`)
    this.styleCount = this.db.prepare(`SELECT count(*) AS n FROM documents
      WHERE kind='style' AND NOT coalesce(json_extract(body,'$.is_preset'),0)`)
    this.generationCount = this.db.prepare(`SELECT count(*) AS n FROM documents INDEXED BY documents_video_history
      WHERE kind='video' AND coalesce(json_extract(body,'$.copied_from_video_id'),'')=''`)
    this.putDoc = this.db.prepare('INSERT INTO documents(id,kind,parent,body,updated) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,parent=excluded.parent,body=excluded.body,updated=excluded.updated')
    this.deleteDoc = this.db.prepare('DELETE FROM documents WHERE id=?')
    this.projectQueries = new ProjectReads(this.db)
  }
  get projectReads() {
    // SQL summaries also participate in creative assistant poll invalidation.
    if (this.reading) for (const kind of ['episode','segment','video','cover']) this.reading.lists.add(kind)
    return this.projectQueries
  }
  checkExternalWrites() {
    const { data_version } = this.externalVersion.get()
    const nextVersion = Number(data_version)
    if (this.version !== nextVersion) {
      this.version = nextVersion
      this.changed()
    }
  }
  /** @param {string} id @param {string} since @param {() => { messages: T.CreativeChatMessage[] }} read */
  poll(id, since, read) {
    this.checkExternalWrites()
    const previous = this.readSets.get(id)
    if (previous && previous.stamp === since && previous.expires > Date.now()) return {stamp:since}
    const reads = {ids:new Set([id]), lists:new Set(), stamp:randomUUID(), expires:Infinity}
    this.reading = reads
    try {
      const chat = read()
      if (chat.messages.some(message => message.actions?.some(action => action.autoStarting))) reads.expires = Date.now()+1500
      this.readSets.set(id,reads)
      if (this.readSets.size > 16) this.readSets.delete(this.readSets.keys().next().value)
      return {stamp:reads.stamp,chat}
    } finally { this.reading = null }
  }
  /** @param {T.DocumentKind} [kind] @param {string} [id] @param {string} [parent] */
  changed(kind,id,parent) {
    for (const [key,reads] of this.readSets) {
      if (!kind || reads.ids.has(id) || reads.lists.has(kind) || reads.lists.has(kind+':'+parent)) this.readSets.delete(key)
    }
    if (!kind || ['project','character','style','video'].includes(kind)) this.cachedCounts = null
    this.search?.changed(kind,id)
  }
  /**
   * @param {string | null | undefined} id
   * @param {import('../shared/types/domain.d.ts').DocumentKind} [kind]
   * @returns {any}
   */
  get(id, kind) {
    this.reading?.ids.add(id)
    if (typeof id !== 'string' || !id) return null
    const row = this.byId.get(id)
    return row && (!kind || row.kind === kind) ? JSON.parse(String(row.body)) : null
  }
  /**
   * @param {string | null | undefined} url
   * @returns {import('../shared/types/domain.d.ts').MediaAssetRecord | null}
   */
  mediaForUrl(url) {
    const row = url && this.mediaByUrl.get(url)
    return row ? JSON.parse(String(row.body)) : null
  }
  /** @param {number} limit @param {number} offset */
  mediaPage(limit, offset) {
    const total = Number(this.mediaPageCount.get().total)
    const rows = this.mediaPageRows.all(limit, offset)
    return { items:rows.map(row => JSON.parse(String(row.body))), total }
  }
  /** @param {string} id @param {string} scope */
  revisionList(id, scope) {
    return scope ? this.historyByScope.all(id, scope) : this.history.all(id)
  }
  /** @param {string} state @param {number} offset @param {number} limit @param {string} keyword @param {string} [range] @param {string} [source] */
  videoHistory(state, offset, limit, keyword, range = 'all', source = '') {
    const { rangeCutoffIso } = require('./history-overview.cjs')
    let where = `kind='video' AND coalesce(json_extract(body,'$.copied_from_video_id'),'')=''`
    const args = []
    if (state === 'ACTIVE') where += ` AND json_extract(body,'$.status') IN ('PENDING','SUBMITTING','QUEUED','RUNNING')`
    else if (state !== 'ALL') {
      where += ` AND json_extract(body,'$.status')=?`
      args.push(state)
    }
    if (source === '__quick__') where += ` AND coalesce(json_extract(body,'$.segment_id'),'')=''`
    else if (source) {
      where += ` AND coalesce(json_extract(body,'$.segment_id'),'')!=''
        AND 'project:' || coalesce(nullif(json_extract(body,'$.project_id'),''),
          (SELECT json_extract(s.body,'$.project_id') FROM documents s WHERE s.id=json_extract(documents.body,'$.segment_id')),
          '__unknown_project__')=?`
      args.push(source)
    }
    const cutoffIso = rangeCutoffIso(range)
    if (cutoffIso) {
      where += ` AND coalesce(json_extract(body,'$.created_at'), updated) >= ?`
      args.push(cutoffIso)
    }
    if (keyword) {
      this.checkExternalWrites()
      this.search ||= require('./history-search.cjs').historySearch(this.db)
      const filter = this.search.filter(keyword,/** @param {string} id */ id => this.get(id))
      where += ' AND rowid IN (SELECT rowid FROM temp.video_text WHERE ' + filter.sql + ')'
      args.push(...filter.args)
    }
    const base = ' FROM documents INDEXED BY documents_video_history WHERE ' + where
    const total = this.db.prepare('SELECT count(*) AS total' + base).get(...args).total
    const query = 'SELECT body' + base + ' ORDER BY updated DESC LIMIT ? OFFSET ?'
    args.push(limit, offset)
    const projects = new Map(), segments = new Map()
    const lookup = /** @param {Map<string, T.StoreDocument>} cache @param {string} id */ (cache, id) => {
      if (!id) return null
      if (!cache.has(id)) cache.set(id, this.get(id))
      return cache.get(id)
    }
    const items = []
    for (const row of this.db.prepare(query).iterate(...args)) {
      const video = JSON.parse(String(row.body))
      const segment = lookup(segments, video.segment_id)
      const title = lookup(projects, video.project_id || segment?.project_id)?.title
      const prompt = video.prompt_snapshot || video.prompt || segment?.video_prompt || ''
      items.push({...video, prompt_snapshot:prompt, source_type:video.segment_id ? 'SEGMENT' : 'QUICK',
        episode_id:video.episode_id || segment?.episode_id, project_title:title, segment_index:segment?.segment_index})
    }
    return {items, total}
  }
  /** @param {string} id */
  kindOf(id) { return /** @type {string} */ (this.kindById.get(id)?.kind) }
  /**
   * @param {import('../shared/types/domain.d.ts').DocumentKind} kind
   * @param {string | null} [parent]
   * @returns {any[]}
   */
  list(kind, parent) {
    if (this.reading) this.reading.lists.add(parent === undefined ? kind : kind+':'+parent)
    const rows = parent === undefined ? this.byKind.all(kind) : this.byParent.all(kind, parent)
    return rows.map(row => {
      const item = JSON.parse(String(row.body))
      this.reading?.ids.add(item.id)
      return item
    })
  }
  /** @param {string} kind @param {string} [parent] */
  count(kind, parent) {
    return Number(parent === undefined ? this.countByKind.get(kind).total
      : this.parentCount.get(kind, parent).total)
  }
  /** @param {string} projectId */
  entryEpisodes(projectId, episodes = this.projectEpisodes(projectId)) {
    return episodes.map(({id,segment_count}) => ({id,segment_count}))
  }
  /** @param {string} projectId */
  projectEpisodes(projectId) {
    this.reading?.lists.add('episode:'+projectId)
    this.reading?.lists.add('segment')
    return this.episodeCards.all(projectId).map(row => ({
      id:String(row.id), episode_no:Number(row.episode_no), segment_count:Number(row.segment_count),
      title:String(row.title || ''), has_script:Boolean(row.has_script), edited_at:String(row.edited_at),
    }))
  }
  /** @returns {T.VideoTakeRecord[]} */
  videosForRecovery() {
    return this.recoveryVideos.all().map(row => JSON.parse(String(row.body)))
  }
  profileCounts() {
    this.checkExternalWrites()
    if (!this.cachedCounts) {
      this.cachedCounts = {
        projects: this.count('project'), characters: this.count('character'),
        styles: Number(this.styleCount.get().n),
        generations: Number(this.generationCount.get().n),
      }
    }
    return { ...this.cachedCounts }
  }
  /** @template {T.DocumentInput} D
   * @param {T.DocumentKind} kind
   * @param {D} body
   * @param {string} [parent]
   * @returns {D & T.StoreDocument}
   */
  put(kind, body, parent = null) {
    const now = new Date().toISOString()
    const value = { ...body, id: body.id || randomUUID(), created_at: body.created_at || now, updated_at: now }
    this.putDoc.run(value.id, kind, parent, JSON.stringify(value), now)
    this.changed(kind,value.id,parent)
    return value
  }
  /** @param {string} id */
  delete(id) { this.deleteDoc.run(id); this.changed() }
  /** @template Result
   * @param {() => Result} action
   */
  transaction(action) { this.db.exec('BEGIN IMMEDIATE'); try { const result = action(); this.db.exec('COMMIT'); return result } catch (error) { this.db.exec('ROLLBACK'); this.changed(); throw error } }
  close() { this.db.close() }
}
module.exports = { Store }
