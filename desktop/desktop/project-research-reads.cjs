// @ts-check
/** @typedef {InstanceType<typeof import('./store.cjs').Store>} Store */

// Only store references. projectTurns still decides which messages and actions can be shown.
const links = `SELECT DISTINCT d.id, ref.key, ref.value
  FROM documents d, json_each(d.body,'$.messages') m
  LEFT JOIN json_each(m.value,'$.actions') a
  JOIN json_each(json_array(
    json_extract(m.value,'$.workspace.episodeId'),
    json_extract(a.value,'$.episodeId'), json_extract(a.value,'$.result.episodeId'),
    CASE WHEN json_extract(a.value,'$.task.kind')='job' THEN json_extract(a.value,'$.task.id') END
  )) ref
  WHERE d.kind='creative-agent-chat' AND ref.type='text' AND ref.value<>''`

/** @param {Store} store */
function installResearchIndex(store) {
  const {db} = store
  db.exec('CREATE TABLE IF NOT EXISTS local_migrations(name TEXT PRIMARY KEY)')
  if (db.prepare("SELECT 1 FROM local_migrations WHERE name='research-v1'").get()) return
  store.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS agent_links (
        chat TEXT, slot INTEGER, target TEXT, PRIMARY KEY(chat,slot,target)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS agent_targets ON agent_links(target,slot,chat);
      CREATE TRIGGER IF NOT EXISTS agent_links_insert AFTER INSERT ON documents WHEN NEW.kind='creative-agent-chat'
        BEGIN INSERT INTO agent_links ${links} AND d.id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS agent_links_update AFTER UPDATE ON documents
        WHEN NEW.kind='creative-agent-chat' OR OLD.kind='creative-agent-chat'
        BEGIN DELETE FROM agent_links WHERE chat=OLD.id;
          INSERT INTO agent_links ${links} AND d.id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS agent_links_delete AFTER DELETE ON documents WHEN OLD.kind='creative-agent-chat'
        BEGIN DELETE FROM agent_links WHERE chat=OLD.id; END;
      INSERT OR IGNORE INTO agent_links ${links};
      CREATE INDEX IF NOT EXISTS research_frame ON documents(json_extract(body,'$.frame_library.project_id'))
        WHERE kind='media' AND json_extract(body,'$.frame_library.project_id') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS research_chat ON documents(json_extract(body,'$.project_id'))
        WHERE kind='creative-agent-chat';
      CREATE INDEX IF NOT EXISTS research_scene ON documents(json_extract(body,'$.project_id')) WHERE kind='scene';
      CREATE INDEX IF NOT EXISTS research_version ON documents(json_extract(body,'$.project_id'),json_extract(body,'$.scene_id'))
        WHERE kind='scene-version' AND json_extract(body,'$.status')='LOCKED';
      CREATE INDEX IF NOT EXISTS research_inherited_scene ON documents(json_extract(body,'$.scene_id'))
        WHERE kind='scene-version' AND json_extract(body,'$.status')='LOCKED' AND coalesce(json_extract(body,'$.project_id'),'')='';
      INSERT OR IGNORE INTO local_migrations VALUES ('research-v1');`)
  })
}

const locked = "v.kind='scene-version' AND json_extract(v.body,'$.status')='LOCKED'"
const sceneFields = `SELECT v.id AS id,v.updated AS updated, json_extract(s.body,'$.name') AS name, s.id AS scene_id,
    json_extract(v.body,'$.episode_id') AS episode_id, json_extract(v.body,'$.version_no') AS version_no,
    json_extract(v.body,'$.reference_url') AS reference_url, json_extract(v.body,'$.agent_action_id') AS agent_action_id`

/** @param {Store} store */
function createQueries(store) {
  const {db} = store
  const episodes = db.prepare(`SELECT id,json_extract(body,'$.title') AS title
    FROM documents WHERE kind='episode' AND parent=? ORDER BY updated`)
  const shots = db.prepare(`SELECT id,json_extract(body,'$.scene_key') AS scene_key,
      json_extract(body,'$.scene_order') AS scene_order,json_extract(body,'$.location') AS location,
      json_extract(body,'$.frame_url') AS frame_url,json_extract(body,'$.shot_images') AS images,
      json_extract(body,'$.scene_version_id') AS scene_version_id
    FROM documents WHERE kind='segment' AND parent=? ORDER BY json_extract(body,'$.segment_index'),updated`)
  const frames = db.prepare(`SELECT body FROM documents WHERE kind='media'
    AND json_extract(body,'$.frame_library.project_id')=? ORDER BY updated`)
  // A version can override its parent scene's project. Split the paths to allow both indexes.
  // Unary + drops the column affinity so SQLite can seek the JSON expression index.
  const scenes = db.prepare(`${sceneFields}
    FROM documents v JOIN documents s ON s.id=json_extract(v.body,'$.scene_id') AND s.kind='scene'
    WHERE ${locked} AND json_extract(v.body,'$.project_id')=?
    UNION ALL ${sceneFields}
    FROM documents s CROSS JOIN documents v INDEXED BY research_inherited_scene
    WHERE s.kind='scene' AND json_extract(s.body,'$.project_id')=? AND ${locked}
      AND coalesce(json_extract(v.body,'$.project_id'),'')='' AND json_extract(v.body,'$.scene_id')=+s.id
    ORDER BY updated`)
  const history = db.prepare(`SELECT body FROM documents WHERE id IN (
    SELECT id FROM documents WHERE kind='creative-agent-chat' AND json_extract(body,'$.project_id')=?
    UNION SELECT l.chat FROM documents e CROSS JOIN agent_links l
    WHERE e.kind='episode' AND e.parent=? AND l.target=e.id AND l.slot<3
  ) ORDER BY updated`)
  const jobs = db.prepare(`SELECT body FROM documents WHERE id IN (
    SELECT chat FROM agent_links WHERE target=? AND slot=3
  ) ORDER BY updated`)
  /** @param {{body?:unknown}} row */
  const parse = row => JSON.parse(String(row.body))
  return {
    /** @param {string} project */
    episodes: project => episodes.all(project),
    /** @param {string} episode */
    shots: episode => shots.all(episode).map(row => ({...row, shot_images: JSON.parse(String(row.images || '[]'))})),
    /** @param {string} project */
    frames: project => frames.all(project).map(parse),
    /** @param {string} project */
    scenes: project => scenes.all(project,project),
    /** @param {string} project */
    history: project => history.all(project,project).map(parse),
    /** @param {string} job */
    jobs: job => jobs.all(job).map(parse),
  }
}

/** @type {WeakMap<Store, ReturnType<typeof createQueries>>} */
const queries = new WeakMap()
/** @param {Store} store */
function researchReads(store) {
  if (!queries.has(store)) queries.set(store, createQueries(store))
  return queries.get(store)
}
module.exports = {installResearchIndex, researchReads}
