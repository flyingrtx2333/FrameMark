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
  }
  get(id) { if(typeof id!=='string'||!id)return null;const row = this.db.prepare('SELECT body FROM documents WHERE id=?').get(id); return row ? JSON.parse(row.body) : null }
  kindOf(id) { return this.db.prepare('SELECT kind FROM documents WHERE id=?').get(id)?.kind }
  list(kind, parent) {
    const rows = parent === undefined ? this.db.prepare('SELECT body FROM documents WHERE kind=? ORDER BY updated DESC').all(kind) : this.db.prepare('SELECT body FROM documents WHERE kind=? AND parent=? ORDER BY updated ASC').all(kind, parent)
    return rows.map(row => JSON.parse(row.body))
  }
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
