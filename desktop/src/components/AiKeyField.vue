<script setup>
import { ref, watch } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'
import { storyApi } from '@/api/story.js'
import { copyPlainText } from '@/utils/clipboard.js'

const props = defineProps({
  kind: { type:String, required:true },
  baseUrl: String,
  label: { type:String, default:'API Key' },
  saved: Boolean,
  masked: { type:String, default:'' },
})
const draft = defineModel({ type:String, default:'' })
const visible = ref(false)
const revealed = ref('')
const busy = ref(false)
const copied = ref(false)
const error = ref('')
const inputId = `ai-${props.kind}-key`

function hide() {
  visible.value = false
  revealed.value = ''
}

async function readKey() {
  return draft.value || revealed.value || (await storyApi.readAiKey(props.kind, props.baseUrl)).key
}

async function run(operation) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await operation() }
  catch (reason) { error.value = reason.message }
  finally { busy.value = false }
}

function toggle() {
  if (visible.value) return hide()
  return run(async () => {
    if (!draft.value && props.saved) {
      const key = await readKey()
      if (!props.saved) return
      revealed.value = key
    }
    visible.value = true
  })
}

function copy() {
  return run(async () => {
    await copyPlainText(await readKey())
    copied.value = true
  })
}

watch(() => props.saved, hide)
watch(draft, value => {
  if (!value) hide()
  copied.value = false
  revealed.value = ''
  error.value = ''
})
</script>

<template>
  <div class="desktop-ai-key">
    <label :for="inputId">{{ label }}</label>
    <div class="desktop-ai-key-field">
      <input :id="inputId" :value="draft || (visible ? revealed : '')" :type="visible ? 'text' : 'password'"
        :placeholder="saved ? (masked || '已加密保存') : '填写接口密钥'" autocomplete="new-password" spellcheck="false"
        :disabled="busy || baseUrl === ''" @input="draft = $event.target.value" />
      <button type="button" :disabled="busy" :aria-label="visible ? '隐藏 ' + label : '显示 ' + label"
        :title="visible ? '隐藏' : '显示'" @click="toggle">
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
          <circle cx="12" cy="12" r="2.5" />
          <path v-if="visible" d="m4 4 16 16" />
        </svg>
      </button>
      <button type="button" :disabled="busy || (!draft && !saved)" :aria-label="'复制 ' + label"
        :title="copied ? '已复制' : '复制'" @click="copy">
        <WorkbenchIcon name="copy" />
      </button>
    </div>
    <span v-if="copied" class="desktop-ai-key-copied" role="status">已复制</span>
    <p v-if="error" class="desktop-ai-text-feedback wb-error" role="alert">{{ error }}</p>
  </div>
</template>
