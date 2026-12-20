// Top-level /api dispatcher: stage, voice, creative agent, then domain route modules.
function createRouter({
  store, domain, failure, UNHANDLED, stage, voiceRoute, agent, notifyAgentCompleted,
  handleStudioRoute, handleSettingsRoute, handleProjectsRoute, handleLibraryRoute,
  handleEpisodesRoute, handleSegmentsRoute, handleQuickAndMiscRoute,
}) {
  async function route(method, url, data, { deferFrameBinding = false, searchPublic = true, importMedia, response } = {}) {
    const p = url.pathname
    const parts = p.split('/').filter(Boolean)
    if ((parts[2] === 'episodes' && parts[4] === 'stage3d') || (parts[2] === 'projects' && parts[4] === 'assets-3d')) {
      return stage.route(method, parts, data)
    }
    if (parts[1] === 'story' && parts[2] === 'voice') return voiceRoute(method,parts,data,response)
    if (parts[2] === 'creative-agent') {
      const [, , , chatId, action, actionId] = parts
      if (chatId === 'prompt-budget' && !action && method === 'GET') return require('./creative-agent/tool-guide.cjs').prefixEstimates()
      if (chatId === 'submissions' && !action && method === 'POST') return agent.submit(data)
      if (!chatId) {
        if (method === 'GET') return agent.list()
        if (method === 'POST') return agent.create(data)
      }
      if (chatId && !action && method === 'GET') {
        if (!url.searchParams.has('since')) return agent.get(chatId)
        return store.poll(chatId, url.searchParams.get('since'), () => agent.get(chatId))
      }
      if (chatId && action === 'messages' && method === 'POST') {
        const result = await agent.turn(chatId, data)
        const reply = [...(result?.messages || [])].reverse().find((message) => message.role === 'assistant')
        if (reply && !reply.actions?.some((item) => item.status === 'RUNNING')) {
          notifyAgentCompleted({ chatId, title: result.title, summary: reply.text?.slice(0, 120) })
        }
        return result
      }
      if (chatId && action === 'compact' && method === 'POST') return agent.compact(chatId)
      if (chatId && action === 'actions' && actionId && method === 'POST') return agent.decide(chatId, actionId, data.decision, data.retryToken, data.referenceKey, data.portraitIds, data.timing)
      throw failure('对话操作不存在', 404)
    }
    const studio = handleStudioRoute(method, parts, data, { store, domain, failure })
    if (studio !== undefined) return studio
    const settingsResult = await handleSettingsRoute(method, p, data, { importMedia })
    if (settingsResult !== UNHANDLED) return settingsResult
    const projectResult = await handleProjectsRoute(method, url, p, parts, data)
    if (projectResult !== UNHANDLED) return projectResult
    const libraryResult = await handleLibraryRoute(method, url, p, parts, data, { response })
    if (libraryResult !== UNHANDLED) return libraryResult
    const episodeResult = await handleEpisodesRoute(method, url, parts, data, { deferFrameBinding, searchPublic })
    if (episodeResult !== UNHANDLED) return episodeResult
    const segmentResult = await handleSegmentsRoute(method, url, parts, data, { deferFrameBinding })
    if (segmentResult !== UNHANDLED) return segmentResult
    const miscResult = await handleQuickAndMiscRoute(method, url, p, parts, data)
    if (miscResult !== UNHANDLED) return miscResult
    throw failure(method === 'GET' ? '本地版没有此数据接口' : '此功能暂未接入本地引擎，当前数据未修改', method === 'GET' ? 404 : 501)
  }
  return route
}

module.exports = { createRouter }
