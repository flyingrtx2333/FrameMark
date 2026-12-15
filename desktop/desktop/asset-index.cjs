// @ts-check
/** @typedef {InstanceType<typeof import('./store.cjs').Store>} Store */
/** @import {AssetQuery} from '../shared/types/workbench' */

// The projection stores keys only. Detail and live shot/project names come from
// documents. Triggers also cover backup imports, bulk deletes and other writers.
const source = `kind IN ('media','character','scene-version','video')`
const projection = `SELECT id,
  CASE kind WHEN 'media' THEN CASE WHEN json_extract(body,'$.frame_library') IS NOT NULL THEN 'frame' ELSE 'media' END
    WHEN 'scene-version' THEN 'scene' ELSE kind END,
  coalesce(json_extract(body,'$.created_at'),updated),
  coalesce(json_extract(body,'$.frame_library.project_id'),json_extract(body,'$.project_id')),
  coalesce(json_extract(body,'$.frame_library.episode_id'),json_extract(body,'$.episode_id')),
  coalesce(json_extract(body,'$.frame_library.segment_id'),json_extract(body,'$.segment_id')),
  json_extract(body,'$.scene_id'),coalesce(json_extract(body,'$.reference_url'),json_extract(body,'$.url'))
  FROM documents WHERE ${source} AND (
    kind='character'
    OR (kind='media' AND json_extract(body,'$.mime_type') LIKE 'image/%' AND json_extract(body,'$.url')<>''
      AND NOT coalesce(json_extract(body,'$.shot_image_preview'),0))
    OR (kind='scene-version' AND json_extract(body,'$.reference_url')<>'' AND json_extract(body,'$.status')='LOCKED')
    OR (kind='video' AND json_extract(body,'$.status')='SUCCEEDED' AND json_extract(body,'$.output_url')<>''
      AND coalesce(json_extract(body,'$.copied_from_video_id'),'')=''))`

/** @param {Store} store */
function installAssetIndex(store) {
  const db = store.db
  db.exec('CREATE TABLE IF NOT EXISTS local_migrations(name TEXT PRIMARY KEY)')
  if (db.prepare("SELECT 1 FROM local_migrations WHERE name='assets-v1'").get()) return
  store.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS asset_index (
        id TEXT PRIMARY KEY, category TEXT, created TEXT, project TEXT, episode TEXT, shot TEXT, scene TEXT, url TEXT);
      CREATE INDEX IF NOT EXISTS asset_order ON asset_index(created DESC,id DESC);
      CREATE INDEX IF NOT EXISTS asset_category ON asset_index(category,created DESC,id DESC);
      CREATE INDEX IF NOT EXISTS asset_url ON asset_index(url,category);
      CREATE INDEX IF NOT EXISTS asset_scene_projects ON documents(json_extract(body,'$.scene_version_id'),json_extract(body,'$.project_id'))
        WHERE kind='segment';
      CREATE TRIGGER IF NOT EXISTS asset_insert AFTER INSERT ON documents WHEN NEW.${source}
        BEGIN INSERT OR REPLACE INTO asset_index ${projection} AND id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS asset_update AFTER UPDATE ON documents WHEN NEW.${source} OR OLD.${source}
        BEGIN DELETE FROM asset_index WHERE id=OLD.id; INSERT OR REPLACE INTO asset_index ${projection} AND id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS asset_delete AFTER DELETE ON documents WHEN OLD.${source}
        BEGIN DELETE FROM asset_index WHERE id=OLD.id; END;
      INSERT OR REPLACE INTO asset_index ${projection};
      INSERT OR IGNORE INTO local_migrations VALUES ('assets-v1');`)
  })
}

const project = "coalesce(a.project,json_extract(s.body,'$.project_id'),e.parent)"
const joins = ` LEFT JOIN documents s ON s.id=a.shot AND s.kind='segment'
  LEFT JOIN documents e ON e.id=coalesce(a.episode,s.parent) AND e.kind='episode'
  LEFT JOIN documents p ON p.id=${project} AND p.kind='project'
  LEFT JOIN documents scene ON scene.id=a.scene AND scene.kind='scene'
  LEFT JOIN documents d ON d.id=a.id`
const visible = `(a.category<>'scene' OR EXISTS (SELECT 1 FROM documents WHERE id=a.scene AND kind='scene'))
  AND (a.category<>'character' OR EXISTS (SELECT 1 FROM documents WHERE kind='character-version' AND parent=a.id
    AND (json_extract(body,'$.face_url')<>'' OR json_extract(body,'$.contact_sheet_url')<>'')))
  AND (a.category<>'media' OR NOT EXISTS (SELECT 1 FROM asset_index v WHERE v.url=a.url AND v.category='scene'))`

/** @param {Store} store @param {AssetQuery} query */
function assetKeys(store, {category, limit=48, cursor, keyword, projectId, sceneKey, favorites}) {
  const clauses = [visible]
  /** @type {string[]} */
  const args = []
  if (category === 'all') clauses.push("a.category<>'video'")
  else {
    clauses.push('a.category=?')
    args.push(category)
  }
  if (projectId) {
    clauses.push(`(${project}=? OR (a.category='scene' AND (json_extract(scene.body,'$.project_id')=?
      OR EXISTS (SELECT 1 FROM documents WHERE kind='segment' AND json_extract(body,'$.scene_version_id')=a.id
        AND json_extract(body,'$.project_id')=?))))`)
    args.push(projectId,projectId,projectId)
  }
  if (sceneKey) {
    clauses.push("coalesce(nullif(json_extract(s.body,'$.scene_key'),''),json_extract(s.body,'$.location'))=?")
    args.push(sceneKey)
  }
  if (favorites) {
    clauses.push('coalesce(a.scene,a.id) IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(favorites))
  }
  if (keyword) {
    clauses.push(`instr(lower(concat_ws(' ',json_extract(d.body,'$.name'),json_extract(d.body,'$.description'),
      json_extract(d.body,'$.frame_library.title'),json_extract(d.body,'$.prompt'),json_extract(d.body,'$.model_name'),
      json_extract(scene.body,'$.name'),json_extract(scene.body,'$.description'),json_extract(p.body,'$.title'),
      json_extract(s.body,'$.location'),json_extract(s.body,'$.video_prompt'),'镜头 '||json_extract(s.body,'$.segment_index'))),lower(?))>0`)
    args.push(keyword)
  }
  if (cursor) {
    clauses.push('(a.created,a.id)<(?,?)')
    args.push(cursor.created,cursor.id)
  }
  const from = ' FROM asset_index a' + (projectId || keyword || sceneKey ? joins : '')
  const sql = 'SELECT a.id,a.created,a.category' + from + ' WHERE ' + clauses.join(' AND ') + ' ORDER BY a.created DESC,a.id DESC LIMIT ?'
  const rows = store.db.prepare(sql).all(...args,limit+1)
  const page = rows.slice(0,limit)
  const last = page.at(-1)
  return {page,nextCursor:rows.length>limit ? {created:String(last.created),id:String(last.id)} : null}
}

module.exports = { installAssetIndex, assetKeys }
