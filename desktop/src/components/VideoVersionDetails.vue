<script setup>
import { computed, ref } from 'vue'
import { storyApi } from '@/api/story.js'
import { useFilmSourceInfo } from '@/composables/useFilmSourceInfo.js'

const props = defineProps({ video: { type: Object, required: true }, time: String })
const { info, failed } = useFilmSourceInfo(() => props.video.output_url)
const fps = computed(() => info.value?.fps || props.video.edit?.fps)
const duration = computed(() => info.value?.duration || props.video.actual_duration_seconds || props.video.duration_seconds)
const saved = ref(props.video.version_note || '')
const draft = ref(saved.value)
const saving = ref(false)
const error = ref('')

function onKey(event) {
  if (event.isComposing) return
  if (event.key === 'Escape') draft.value = saved.value
  if (event.key === 'Enter' || event.key === 'Escape') event.target.blur()
}

async function saveNote() {
  draft.value = draft.value.trim()
  error.value = ''
  if (saving.value || draft.value === saved.value) return
  saving.value = true
  try {
    const { note } = await storyApi.saveVideoNote(props.video.segment_id, props.video.id, draft.value)
    saved.value = note
  } catch (reason) {
    error.value = reason.message
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div>
    <div class="version-title">
      <strong>第 {{ video.version_no }} 版
        <i v-if="video.edit?.mode === 'PERSON_REPLACEMENT'">人物替换 · 源 V{{ video.edit.source_version }}</i>
        <i v-else-if="video.edit?.mode === 'POST'">后期版 · 源 V{{ video.edit.source_version }}</i>
        <i v-else-if="video.edit?.mode === 'RIFE'">补帧 · 源 V{{ video.edit.source_version }}</i>
        <i v-else-if="video.edit">剪辑版</i>
        <i v-else-if="video.upscale">超分版</i>
      </strong>
      <input v-model="draft" maxlength="200" :readonly="saving" :aria-label="`第 ${video.version_no} 版备注`"
        :title="draft" :placeholder="saving ? '保存中…' : '＋ 备注'" @keydown.stop="onKey" @blur="saveNote" />
    </div>
    <span>
      {{ info?.height ? `${info.height}P` : video.resolution?.toUpperCase() }}
      <template v-if="video.output_url"> · {{ fps ? `${Number(fps.toFixed(2))} FPS` : (failed || info ? '帧率未知' : '读取中…') }}</template>
      <template v-if="duration"> · {{ Number(Number(duration).toFixed(2)) }} 秒</template> · {{ time }}
    </span>
    <em v-if="video.prompt_outdated">与当前提示词不同</em>
    <small v-if="error" role="alert">{{ error }}</small>
  </div>
</template>
