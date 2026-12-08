import { ref, shallowRef } from 'vue'

export const creativeAgentOpen = ref(false)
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
