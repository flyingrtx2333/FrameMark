import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { aiSettingsRevision } from './aiSettings.js'

const keyFields = ['videoApiKey', 'compshareApiKey', 'autodlApiKey', 'vgenvApiKey', 'minimaxApiKey', 'voiceApiKey']
const machineFields = ['videoBackend', 'h3EncodeHost', 'h3EncodePort', 'h3RenderHost', 'h3RenderPort']

function clearSaved(drafts, submitted) {
  for (const [field, value] of Object.entries(submitted)) {
    if (drafts[field] === value) delete drafts[field]
  }
}

export function useAiSettingsSave({ config, form, error, textDrafts, imageDrafts }) {
  const notice = ref('')
  const machineStatusRevision = ref(0)
  let timer, pending, savedMachine
  let dirty = false
  let syncing = false
  const machine = settings => machineFields.map(field => settings[field]).join('|')

  function schedule() {
    clearTimeout(timer)
    if (dirty) timer = setTimeout(() => flush(), 400)
  }

  watch([config, textDrafts, imageDrafts], (_, [previous]) => {
    if (!previous) {
      savedMachine = machine(config.value)
      return
    }
    if (syncing) return
    dirty = true
    error.value = ''
    notice.value = ''
    schedule()
  }, { deep: true, flush: 'sync' })

  // A pause while typing a key is not a completed edit. Paste, blur or closing commits it.
  function onInput(event) {
    if (event.isComposing || (event.target.closest('.desktop-ai-key') && event.inputType !== 'insertFromPaste')) {
      clearTimeout(timer)
    }
  }

  async function persist() {
    const submitted = { ...config.value, textKeys: { ...textDrafts.value }, imageKeys: { ...imageDrafts.value } }
    dirty = false
    notice.value = '正在保存…'
    try {
      const { saved, ...keyState } = await storyApi.saveAiSettings(submitted)
      syncing = true
      Object.assign(config.value, keyState)
      clearSaved(textDrafts.value, submitted.textKeys)
      clearSaved(imageDrafts.value, submitted.imageKeys)
      for (const field of keyFields) {
        if (config.value[field] === submitted[field]) config.value[field] = ''
      }
      if (savedMachine !== machine(submitted)) {
        savedMachine = machine(submitted)
        machineStatusRevision.value++
      }
      aiSettingsRevision.value++
      notice.value = dirty ? '' : '已自动保存'
      return true
    } catch (reason) {
      dirty = true
      error.value = reason.message
      notice.value = ''
      return false
    } finally {
      syncing = false
      pending = null
    }
  }

  async function flush(closing = false) {
    clearTimeout(timer)
    if (pending) {
      if (!closing) return schedule()
      if (!await pending) return false
    }
    if (!dirty) return true
    if (form.value && !form.value.checkValidity()) {
      error.value = '请检查未填或格式有误的设置'
      if (closing) form.value.reportValidity()
      return false
    }
    error.value = ''
    pending = persist()
    return pending
  }

  function beforeUnload(event) {
    delete window.frameMarkSettingsSave
    if (!dirty && !pending) return
    event.preventDefault()
    event.returnValue = true
    window.frameMarkSettingsSave = flush(true)
  }
  onMounted(() => window.addEventListener('beforeunload', beforeUnload))
  onBeforeUnmount(() => {
    clearTimeout(timer)
    if (dirty || pending) flush(true)
    window.removeEventListener('beforeunload', beforeUnload)
    delete window.frameMarkSettingsSave
  })
  return { notice, machineStatusRevision, onInput, schedule, flush }
}
