const { researchReads } = require('./project-research-reads.cjs')
const { shotNumbers } = require('./shot-numbers.mjs')
const { characterReferenceUrl } = require('./domain.cjs')

// Old chats store scope on the user message or on the action that created the episode.
function projectTurns(chat, episodeIds) {
  const turns = []
  for (let index = 0; index < chat.messages.length; index++) {
    const user = chat.messages[index]
    if (user.role !== 'user') continue
    const next = chat.messages[index + 1]
    const reply = next?.role === 'assistant' ? next : null
    const actions = reply?.actions || []
    const target = actions.find(action => action.result?.episodeId || action.episodeId)
    const episodeId = user.workspace?.episodeId || target?.result?.episodeId || target?.episodeId
    if (!episodeIds.has(episodeId)) continue
    const scoped = actions.filter(a => (!a.episodeId || episodeIds.has(a.episodeId))
      && (!a.result?.episodeId || episodeIds.has(a.result.episodeId)))
    turns.push({ user, reply: reply && scoped.length === actions.length ? reply : null, episodeId, index })
  }
  return turns
}

function projectResearch({ store, episode, chat, scriptDraft, readable, cues = [], stage = null, currentShot = null }) {
  const catalog = researchReads(store)
  const episodes = new Map(catalog.episodes(episode.project_id).map(item => [item.id, item]))
  const episodeIds = new Set(episodes.keys())
  const rows = []
  const images = new Map()
  const byUrl = new Map()
  function imageFor(url, supplied) {
    if (!url) return null
    if (!supplied && byUrl.has(url)) return byUrl.get(url)
    const item = supplied || store.mediaForUrl(url)
    const valid = item && ['image/png','image/jpeg','image/webp'].includes(item.mime_type)
      && !(item.size > 10 * 1024 * 1024) && readable(item)
    byUrl.set(url, valid ? item : null)
    return byUrl.get(url)
  }
  const bodyOf = row => {
    if (typeof row.body === 'function') row.body = row.body() || ''
    return row.body
  }
  const currentTurns = projectTurns(chat, episodeIds)
  const add = (kind, id, title, body, scope, url, source) => {
    const item = imageFor(url)
    const row = { kind, id, title, body: body || '', episode: episodes.get(scope)?.title, episodeId: scope, source }
    if (item) {
      row.imageId = item.id
      if (!images.has(item.id)) images.set(item.id, { id: item.id, label: [row.episode, title].filter(Boolean).join(' · '), url })
    }
    rows.push(row)
  }

  // Only the planning snapshot is condensed. The original selected review and
  // previous version notes remain readable by their scoped version IDs.
  const reviews = new Set()
  for (const take of [currentShot?.selectedVideo, ...(currentShot?.videoVersions || [])]) {
    if (!take?.review || reviews.has(take.version)) continue
    reviews.add(take.version)
    add('review', 'review:V' + take.version, currentShot.number + ' V' + take.version,
      () => typeof take.review === 'string' ? take.review : JSON.stringify(take.review), episode.id)
  }
  for (const cue of cues) {
    add('subtitle', 'cue:'+cue.number, '字幕 '+cue.number, cue.text, episode.id, null,
      {number:cue.number, startSeconds:cue.startSeconds, endSeconds:cue.endSeconds})
  }
  for (const layout of stage?.layouts || []) {
    add('stage', 'layout:'+layout.shot, '三维镜头 '+layout.shot, () => JSON.stringify(layout), episode.id)
  }
  for (const asset of stage?.assets || []) add('stage',asset.id,asset.name,() => JSON.stringify(asset),episode.id)
  for (const ep of episodes.values()) {
    add('script', ep.id, ep.title, () => (ep.id === episode.id ? scriptDraft : null) ?? store.get(ep.id,'episode')?.script, ep.id)
    const shots = catalog.shots(ep.id)
    const labels = shotNumbers(shots)
    for (const shot of shots) {
      const title = '镜头 ' + labels.get(shot.id)
      add('shot', shot.id, title, () => {
        const detail = store.get(shot.id,'segment')
        if (detail?.episode_id && detail.episode_id !== ep.id) return ''
        return [shot.location, detail?.time_of_day, detail?.video_prompt || detail?.description].filter(Boolean).join('\n')
      }, ep.id)
      for (const frame of [{ number: 1, url: shot.frame_url }, ...(shot.shot_images || [])]) {
        if (frame.url) add('frame', shot.id + ':' + frame.number, title + ' · 分镜图 ' + frame.number, shot.location, ep.id, frame.url)
      }
      if (shot.scene_version_id) {
        const version = store.get(shot.scene_version_id)
        if (version) add('scene', version.id, store.get(version.scene_id)?.name || shot.location,
          version.prompt || version.description, ep.id, version.reference_url, title)
      }
    }
    const workbench = store.get('workbench-' + ep.id)?.data || {}
    for (const [kind, entries] of [['scene', Object.values(workbench.scenes || {})], ['prop', workbench.props || []]]) {
      for (const entry of entries) {
        if (entry.hidden) continue
        const title = entry.name || entry.location || entry.sceneKey
        const currentUrl = entry.selectedScene?.reference_url || entry.url
        const currentVersion = entry.variants?.find(item => currentUrl && item.url === currentUrl)?.name
        const id = entry.id || entry.sceneKey
        add(kind, id, [title, currentVersion].filter(Boolean).join(' · '), entry.description, ep.id, currentUrl)
        for (const [i, version] of (entry.variants || []).entries()) {
          add(kind, version.sceneVersionId || id + ':v' + i, title + ' · ' + (version.name || '版本 ' + (i + 1)),
            version.prompt || entry.description, ep.id, version.url, version.actionId)
        }
      }
    }
    for (const [castId, entry] of Object.entries(workbench.cast || {})) {
      const name = episode.cast.find(person => person.id === castId)?.extracted_name
      if (name) for (const [i, variant] of (entry.variants || []).entries()) {
        add('character', castId + ':v' + i, name + ' · ' + (variant.name || '造型'), variant.prompt, ep.id, variant.url)
      }
    }
  }
  for (const person of episode.cast) {
    const title = [person.extracted_name, person.library_name && person.library_name !== person.extracted_name && '绑定素材 ' + person.library_name].filter(Boolean).join(' · ')
    add('character', person.id, title, [person.description || person.identity_prompt, ...(person.aliases || [])].filter(Boolean).join('，'), null, characterReferenceUrl(person))
    for (const look of person.looks || []) add('character', look.id, person.extracted_name + ' · ' + look.name,
      look.description, null, characterReferenceUrl(look))
  }
  for (const item of catalog.frames(episode.project_id)) {
    const frame = item.frame_library
    if (!images.has(item.id) && imageFor(item.url,item)) {
      add('frame', item.id, frame.title, '', frame.episode_id, item.url, '项目分镜图库')
    }
  }
  for (const version of catalog.scenes(episode.project_id)) {
    add('scene', version.id, version.name + ' · 版本 ' + version.version_no,
      () => store.get(version.id,'scene-version')?.prompt || store.get(version.scene_id,'scene')?.description,
      version.episode_id, version.reference_url, version.agent_action_id)
  }
  const histories = catalog.history(episode.project_id)
  if (currentTurns.length && !histories.some(item => item.id === chat.id)) histories.push(chat)
  for (const history of histories) {
    const turns = history.id === chat.id ? currentTurns : projectTurns(history, episodeIds)
    for (const { user, reply, episodeId, index } of turns.toReversed()) {
      const firstAction = reply?.actions?.[0]
      const date = user.sentAt || store.get(firstAction?.task?.id)?.created_at || history.created_at
      const source = { chatId: history.id, messageId: user.id, turn: index + 1, date, shot: user.workspace?.shot }
      const where = [episodes.get(episodeId)?.title, user.workspace?.shot && '镜头 ' + user.workspace.shot].filter(Boolean).join(' · ')
      add('memory', user.id, where, user.text, episodeId, null, source)
      const withdrawn = reply?.actions?.length && reply.actions.every(action =>
        action.status === 'CANCELLED' || action.reviewStatus === 'REJECTED')
      if (reply?.text && !withdrawn) {
        const decisions = (reply.actions || []).map(action => [action.label, action.reviewStatus || action.status].join(' '))
        add('memory', reply.id, where + ' · 助手回复', [reply.text, ...decisions].join('\n'), episodeId, null,
          { ...source, messageId: reply.id, role: 'assistant' })
      }
      for (const item of user.attachments?.length ? user.attachments : [user.attachment].filter(Boolean)) {
        add('upload', user.id + ':' + item.id, '历史附图 · ' + where, user.text, episodeId, item.url, source)
      }
      for (const action of reply?.actions || []) {
        if (action.reviewStatus !== 'ACCEPTED' || !action.task?.id) continue
        const result = store.get(action.task.id)?.result_json
        if (result) add('result', action.id, '已接受 · ' + (action.name || action.label), action.text,
          episodeId, result.output_url || result.face_url || result.reference_url || result.url, source)
      }
    }
  }

  function search(request = {}) {
    const kinds = Array.isArray(request.kinds) ? request.kinds : []
    const terms = Array.isArray(request.terms) ? request.terms.filter(term => typeof term === 'string' && term.trim())
      .slice(0, 8).map(term => term.trim().toLowerCase()) : []
    const offset = Math.max(0, Number.isSafeInteger(request.offset) ? request.offset : 0)
    const matches = rows.filter(row => !kinds.length || kinds.includes(row.kind)).map(row => {
      if (!terms.length) return {row,score:0}
      const text = [row.title, row.episode, bodyOf(row)].join(' ').toLowerCase()
      return { row, score: terms.filter(term => text.includes(term)).length }
    }).filter(match => !terms.length || match.score).sort((a,b) => {
      const priority = b.score - a.score || Number(b.row.episodeId === episode.id) - Number(a.row.episodeId === episode.id)
      if (priority || a.row.kind !== 'memory' || b.row.kind !== 'memory') return priority
      if (a.row.source.chatId === b.row.source.chatId) return b.row.source.turn - a.row.source.turn
      return String(b.row.source.date).localeCompare(String(a.row.source.date))
    })
    const seen = new Set()
    const distinct = matches.map(match => match.row).filter(row => {
      const key = row.kind + ':' + (row.imageId || row.id) + ':' + (row.episodeId || '')
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    return { total: distinct.length, items: distinct.slice(offset, offset + 16).map(item => {
      const {body, ...row} = item
      return { ...row, excerpt: bodyOf(item).slice(0, 220) }
    }) }
  }

  function read(ids, offset = 0) {
    const selected = Array.isArray(ids) ? [...new Set(ids)].slice(0, 5) : []
    const start = Math.max(0, Number.isSafeInteger(offset) ? offset : 0)
    return selected.map(id => {
      const row = rows.find(row => row.id === id) || rows.find(row => row.imageId === id)
      if (!row) return { id, missing: true }
      const text = bodyOf(row)
      const { body, ...meta } = row
      const size = row.kind === 'script' ? 14000 : row.kind === 'shot' ? 4500 : 3500
      return { ...meta, length: text.length, text: text.slice(start, start + size) }
    })
  }
  return { search, read, images, currentMessages: currentTurns.flatMap(turn => [turn.user, turn.reply].filter(Boolean)) }
}

module.exports = { projectResearch }
