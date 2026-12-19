// Completion notifications for creative-agent chats and their background jobs.
function agentNotifier({ store, onAgentCompleted, isClosing }) {
  function notifyAgentCompleted(payload) {
    if (!onAgentCompleted || isClosing()) return
    try { onAgentCompleted(payload) } catch (error) { console.warn('Agent 通知发送失败', error.message) }
  }

  function notifyAgentJob(jobId, status, errorMessage) {
    for (const chat of require('./project-research-reads.cjs').researchReads(store).jobs(jobId)) {
      for (const message of chat.messages || []) {
        const matched = (message.actions || []).find((item) => item.task?.kind === 'job' && item.task?.id === jobId)
        if (matched) {
          const summary = status === 'FAILED'
            ? `${matched.label || '任务'}失败${errorMessage ? `：${errorMessage}` : ''}`
            : `${matched.label || '任务'}已完成${matched.scope ? `（${matched.scope}）` : ''}`
          notifyAgentCompleted({ chatId: chat.id, title: chat.title, summary, status })
          return
        }
      }
    }
  }
  return { notifyAgentCompleted, notifyAgentJob }
}

module.exports = { agentNotifier }
