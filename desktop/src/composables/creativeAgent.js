import { ref, shallowRef } from 'vue'
import { storyApi, storySession } from '@/api/story.js'

export const creativeAgentOpen = ref(false)
export const creativeAgentUnreadCount = ref(0)
export const creativeAgentTrigger = shallowRef(null)
export const creativeAgentContext = shallowRef(null)
export const creativeAgentAttachments = ref([])
export const filmstripReferenceMime = 'application/x-framemark-filmstrip-reference'
export const draggedFilmstripPreview = shallowRef(null)

export function addCreativeAgentAttachment(attachment) {
  if (!attachment?.id) return false
  if (creativeAgentAttachments.value.some(item => item.id === attachment.id)) return true
  if (creativeAgentAttachments.value.length >= 4) return false
  creativeAgentAttachments.value = [...creativeAgentAttachments.value, attachment]
  return true
}

export function openCreativeAgent(attachment) {
  if (attachment?.id) addCreativeAgentAttachment(attachment)
  creativeAgentOpen.value = true
}


export const creativeAgentHandoff = shallowRef(null)
export const creativeAgentTaskChat = shallowRef(null)
export const quickPromptDraft = shallowRef(null)

export async function submitCreativeAgentTask(tool, text, prepare) {
  if (creativeAgentHandoff.value?.status === 'submitting') throw new Error('另一项创作正在提交')
  const requestId = crypto.randomUUID()
  const session = storySession()
  creativeAgentHandoff.value = { tool, text, status: 'submitting' }
  creativeAgentOpen.value = true
  try {
    const options = await prepare(requestId)
    const current = storySession()
    if (current.id !== session.id || current.tenant_id !== session.tenant_id) throw new Error('创作账号已切换')
    const storageKey = 'framemark-creative-agent-chat'
    const previous = localStorage.getItem(storageKey)
    localStorage.setItem(storageKey, requestId)
    try {
      const chat = await storyApi.submitAgentTask({ requestId, tool, text, options })
      creativeAgentTaskChat.value = chat
      creativeAgentHandoff.value = null
      return chat
    } catch (error) {
      if (error.status && error.status < 500 && localStorage.getItem(storageKey) === requestId) {
        if (previous === null) localStorage.removeItem(storageKey)
        else localStorage.setItem(storageKey, previous)
      }
      throw error
    }
  } catch (error) {
    creativeAgentHandoff.value = { tool, text, status: 'failed', error: error.message || '提交失败' }
    throw error
  }
}
