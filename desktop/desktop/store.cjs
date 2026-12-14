const { DatabaseSync } = require('node:sqlite')
const { mkdirSync, chmodSync } = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

class Store {
  constructor(directory) {
    this.directory = directory
    mkdirSync(path.join(directory, 'media'), { recursive: true, mode:0o700 })
    this.db = new DatabaseSync(path.join(directory, 'story.sqlite'))
    chmodSync(path.join(directory,'story.sqlite'),0o600)
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, kind TEXT NOT NULL, parent TEXT, body TEXT NOT NULL, updated TEXT NOT NULL); CREATE INDEX IF NOT EXISTS documents_kind_parent ON documents(kind,parent);')
    this.db.exec(`CREATE INDEX IF NOT EXISTS documents_video_project
      ON documents(json_extract(body, '$.project_id'), updated DESC) WHERE kind='video'`)
    this.byId = this.db.prepare('SELECT kind, body FROM documents WHERE id=?')
    this.kindById = this.db.prepare('SELECT kind FROM documents WHERE id=?')
    this.byKind = this.db.prepare('SELECT body FROM documents WHERE kind=? ORDER BY updated DESC')
    this.byParent = this.db.prepare('SELECT body FROM documents WHERE kind=? AND parent=? ORDER BY updated ASC')
    this.parentCount = this.db.prepare('SELECT count(*) AS total FROM documents WHERE kind=? AND parent=?')
    this.videos = this.db.prepare(`SELECT body FROM documents
      WHERE kind='video' AND json_extract(body, '$.project_id')=? ORDER BY updated DESC`)
  }
  get(id, kind) {
    if (typeof id !== 'string' || !id) return null
    const row = this.byId.get(id)
    return row && (!kind || row.kind === kind) ? JSON.parse(row.body) : null
  }
  kindOf(id) { return this.kindById.get(id)?.kind }
  list(kind, parent) {
    const rows = parent === undefined ? this.byKind.all(kind) : this.byParent.all(kind, parent)
    return rows.map(row => JSON.parse(row.body))
  }
  count(kind, parent) { return this.parentCount.get(kind, parent).total }
  projectVideos(projectId) { return this.videos.all(projectId).map(row => JSON.parse(row.body)) }
  put(kind, body, parent = null) {
    const now = new Date().toISOString()
    const value = { ...body, id: body.id || randomUUID(), created_at: body.created_at || now, updated_at: now }
    this.db.prepare('INSERT INTO documents(id,kind,parent,body,updated) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,parent=excluded.parent,body=excluded.body,updated=excluded.updated').run(value.id, kind, parent, JSON.stringify(value), now)
    return value
  }
  delete(id) { this.db.prepare('DELETE FROM documents WHERE id=?').run(id) }
  transaction(action) { this.db.exec('BEGIN IMMEDIATE'); try { const result = action(); this.db.exec('COMMIT'); return result } catch (error) { this.db.exec('ROLLBACK'); throw error } }
  close() { this.db.close() }
}
module.exports = { Store }
