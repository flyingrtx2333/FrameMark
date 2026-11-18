<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { parseAudioReferences, parseVideoSeed } from '@/utils/videoInputs.js'

const props = defineProps({
  audioUrls: { type: Array, default: () => [] },
  seed: { type: Number, default: null },
  editor: { type: String, default: '' },
  disabled: Boolean,
})
const emit = defineEmits(['update:audioUrls', 'update:seed', 'update:editor'])
const audioDraft = ref('')
const seedDraft = ref('')
const error = ref('')
const dialog = ref(null)
const title = computed(() => props.editor === 'audio' ? '参考音频' : '随机种子')
let returnFocus = null

function close() { emit('update:editor', '') }
function edit(kind) { if (!props.disabled) emit('update:editor', kind) }
function audioName(url, index) {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop()) || `音频 ${index + 1}` }
  catch { return `音频 ${index + 1}` }
}
function save() {
  if (props.disabled) return
  try {
    if (props.editor === 'audio') emit('update:audioUrls', parseAudioReferences(audioDraft.value))
    else emit('update:seed', parseVideoSeed(seedDraft.value))
    close()
  } catch (err) { error.value = err.message }
}
function onDialogKeydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); close(); return }
  if (event.key !== 'Tab') return
  const items = [...dialog.value.querySelectorAll('button:not(:disabled), textarea, input')]
  const first = items[0], last = items.at(-1)
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
}
watch(() => props.editor, async (value) => {
  error.value = ''
  if (!value) { await nextTick(); returnFocus?.focus(); return }
  const active = document.activeElement
  returnFocus = active?.closest('.story-quick-resource-menu-wrap, .prompt-reference-menu-wrap')?.querySelector('button') || active
  audioDraft.value = props.audioUrls.join('\n')
  seedDraft.value = props.seed == null ? '' : String(props.seed)
  await nextTick()
  dialog.value?.querySelector('textarea, input')?.focus()
})
watch(() => props.disabled, (disabled) => { if (disabled) close() })
</script>

<template>
  <div v-if="audioUrls.length || seed !== null" class="autodl-selected-inputs" aria-label="已添加音频与种子">
    <div v-for="(url, index) in audioUrls" :key="url" class="autodl-input-chip">
      <button type="button" :disabled="disabled" :title="url" :aria-label="`编辑参考音频 ${index + 1}`" @click="edit('audio')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l11-2v13M9 8l11-2" /><ellipse cx="6" cy="18" rx="3" ry="2" /><ellipse cx="17" cy="16" rx="3" ry="2" /></svg>
        <span>{{ audioName(url, index) }}</span>
      </button>
      <button type="button" :disabled="disabled" :aria-label="`移除参考音频 ${index + 1}`" @click="emit('update:audioUrls', audioUrls.filter((_, i) => i !== index))"><StoryCloseIcon /></button>
    </div>
    <div v-if="seed !== null" class="autodl-input-chip">
      <button type="button" :disabled="disabled" aria-label="编辑随机种子" @click="edit('seed')"><span>种子 {{ seed }}</span></button>
      <button type="button" :disabled="disabled" aria-label="移除随机种子" @click="emit('update:seed', null)"><StoryCloseIcon /></button>
    </div>
  </div>
  <Teleport to="body">
    <div v-if="editor" class="autodl-input-overlay" @click.self="close" @keydown="onDialogKeydown">
      <section ref="dialog" class="autodl-input-dialog" role="dialog" aria-modal="true" :aria-label="title">
        <header><h2>{{ title }}</h2><button type="button" aria-label="关闭设置" @click="close"><StoryCloseIcon /></button></header>
        <form @submit.prevent="save">
          <label v-if="editor === 'audio'">
            <span>音频链接 · 最多 3 条，每行一条</span>
            <textarea v-model="audioDraft" rows="4" placeholder="https://…" :disabled="disabled" spellcheck="false" />
          </label>
          <label v-else>
            <span>随机种子</span>
            <input v-model="seedDraft" type="text" inputmode="numeric" placeholder="留空随机" :disabled="disabled" />
          </label>
          <p v-if="error" class="autodl-input-error" role="alert">{{ error }}</p>
          <footer><button type="button" @click="close">取消</button><button type="submit" :disabled="disabled">保存</button></footer>
        </form>
      </section>
    </div>
  </Teleport>
</template>
