// Called inside the transaction that accepts the scene or imports an old acceptance.
function archiveScene(store, domain, action, media, chatId) {
  const episode = store.get(action.episodeId)
  if (!episode?.project_id || !media?.url) return null
  const id = 'workbench-' + episode.id
  const wb = store.get(id) || { id, episode_id: episode.id, revision: 0, data: {} }
  const scenes = { ...wb.data.scenes }
  const name = action.name || '场景图'
  const entries = Object.values(scenes)
  const saved = entries.find(item => item.selectedScene?.reference_url === media.url
    || item.variants?.some(v => v.actionId === action.id || v.url === media.url))
  if (saved) return saved.sceneKey

  const entry = entries.find(item => item.agentArchive && item.name === name && !item.hidden)
  const scene = store.get(entry?.selectedScene?.sceneId) || store.put('scene', {
    name, project_id: episode.project_id, description: action.text, aliases: [], is_preset: false,
  })
  const draft = domain.version('scene', scene.id, {
    projectId: episode.project_id, episodeId: episode.id, prompt: action.text, referenceMediaId: media.id,
    referenceUrl: media.url, agentActionId: action.id, agentChatId: chatId, aspectRatio: action.ratio || store.get(episode.project_id)?.aspect_ratio,
  })
  const version = store.put('scene-version', { ...draft, status: 'LOCKED' }, scene.id)
  const key = entry?.sceneKey || 'custom:' + scene.id
  scenes[key] = {
    ...entry, sceneKey: key, custom: true, agentArchive: true, name, location: name, description: action.text,
    selectedScene: { id: version.id, sceneId: scene.id, sceneName: name, reference_url: media.url },
    variants: [...(entry?.variants || []), {
      id: media.id, sceneId: scene.id, sceneVersionId: version.id, name: '版本 ' + version.version_no,
      actionId: action.id, chatId, url: media.url, prompt: action.text,
    }],
  }
  store.put('workbench', { ...wb, revision: wb.revision + 1, data: { ...wb.data, scenes } }, episode.id)
  return key
}

function backfillScenes(store, domain) {
  const pending = []
  for (const chat of store.list('creative-agent-chat')) {
    for (const message of chat.messages) {
      for (const action of message.actions || []) {
        if (action.tool !== 'scene' || action.reviewStatus !== 'ACCEPTED' || action.archivedSceneKey) continue
        const task = store.get(action.task?.id)
        if (task?.status !== 'DONE' || task.episode_id !== action.episodeId) continue
        const media = store.get(task.result_json?.id)
        if (media?.url) pending.push({ chat, action, media })
      }
    }
  }
  if (!pending.length) return
  store.transaction(() => {
    const changed = new Set()
    for (const { chat, action, media } of pending.sort((a,b) => a.media.created_at.localeCompare(b.media.created_at))) {
      const key = archiveScene(store, domain, action, media, chat.id)
      if (!key) continue
      action.archivedSceneKey = key
      changed.add(chat)
    }
    for (const chat of changed) store.put('creative-agent-chat', chat)
  })
}

module.exports = { archiveScene, backfillScenes }
