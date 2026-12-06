import { ref, shallowRef } from 'vue'

export const creativeAgentOpen = ref(false)
export const creativeAgentContext = shallowRef(null)
export const creativeAgentAttachment = shallowRef(null)
export const filmstripReferenceMime = 'application/x-framemark-filmstrip-reference'
export const draggedFilmstripPreview = shallowRef(null)

export function openCreativeAgent(attachment) {
  if (attachment?.id) creativeAgentAttachment.value = attachment
  creativeAgentOpen.value = true
}
