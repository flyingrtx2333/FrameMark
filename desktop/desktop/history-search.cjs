// Per-connection index. Use literal substring matching for short Chinese terms
// and when the packaged SQLite lacks the trigram tokenizer.
function historySearch(db) {
  let indexed = true
  try {
    db.exec("CREATE VIRTUAL TABLE temp.video_text USING fts5(title,prompt,original,tokenize='trigram case_sensitive 1')")
  } catch {
    indexed = false
    db.exec('CREATE TEMP TABLE video_text(title TEXT,prompt TEXT,original TEXT)')
  }
  const insert = db.prepare('INSERT INTO temp.video_text(rowid,title,prompt,original) VALUES(?,?,?,?)')
  const remove = db.prepare('DELETE FROM temp.video_text WHERE rowid=?')
  const columns = "SELECT rowid,id,body FROM documents WHERE kind='video'"
  const lookup = db.prepare(columns + ' AND id=?')
  const rows = new Map(), dirty = new Set()
  let rebuild = true
  function refresh(get) {
    if (!rebuild && !dirty.size) return
    const related = new Map()
    function read(id) {
      if (!id) return
      if (!related.has(id)) related.set(id,get(id))
      return related.get(id)
    }
    function add(row) {
      const video = JSON.parse(row.body)
      if (video.copied_from_video_id) return
      const segment = read(video.segment_id)
      const project = video.project_id || segment?.project_id
      const fields = [read(project)?.title, video.prompt_snapshot || video.prompt || segment?.video_prompt, video.original_prompt_snapshot]
      insert.run(row.rowid,...fields.map(text => String(text || '').toLowerCase()))
      rows.set(row.id,{rowid:row.rowid,project,segment:video.segment_id})
    }
    db.exec('SAVEPOINT refresh_history')
    try {
      if (rebuild) {
        db.exec('DELETE FROM temp.video_text')
        rows.clear()
        for (const row of db.prepare(columns).iterate()) add(row)
      } else {
        for (const id of dirty) {
          if (rows.has(id)) remove.run(rows.get(id).rowid)
          rows.delete(id)
        }
        for (const id of dirty) {
          const row = lookup.get(id)
          if (row) add(row)
        }
      }
      db.exec('RELEASE refresh_history')
      dirty.clear()
      rebuild = false
    } catch (error) {
      rebuild = true
      db.exec('ROLLBACK TO refresh_history; RELEASE refresh_history')
      throw error
    }
  }
  return {
    changed(kind,id) {
      if (rebuild) return
      if (!kind) rebuild = true
      else if (kind === 'video') dirty.add(id)
      else if (kind === 'project' || kind === 'segment') {
        for (const [video,refs] of rows) if (refs[kind] === id) dirty.add(video)
      }
    },
    filter(keyword,get) {
      refresh(get)
      if (indexed && [...keyword].length >= 3 && !keyword.includes('\0')) {
        return {sql:'video_text MATCH ?',args:['"' + keyword.replaceAll('"','""') + '"']}
      }
      return {sql:'instr(title,?) OR instr(prompt,?) OR instr(original,?)',args:[keyword,keyword,keyword]}
    },
  }
}
module.exports = {historySearch}
