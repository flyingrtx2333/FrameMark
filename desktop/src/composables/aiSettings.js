import { ref } from 'vue'

export const aiSettingsOpen = ref(false)
export const aiSettingsRevision = ref(0)

export function openAiSettings() {
  aiSettingsOpen.value = true
}
