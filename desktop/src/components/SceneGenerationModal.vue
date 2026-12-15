<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { computed, onBeforeUnmount, ref } from 'vue'

import { storyApi } from '@/api/story.js'
import { waitForJob, requireCompleted } from '@/api/jobs.js'
import { useDialogFocus } from '@/composables/useDialogFocus.js'

const props = defineProps({
  sceneId: { type: String, default: '' },
  projectId: { type: String, default: '' },
  referenceVersionId: { type: String, default: '' },
  aspectRatio: { type: String, default: '9:16' },
  initialName: { type: String, default: '' },
  initialDescription: { type: String, default: '' },
  initialPrompt: { type: String, default: '' },
})

const emit = defineEmits(['close', 'created'])
const draft = ref({
  name: props.initialName,
  description: props.initialDescription,
  prompt: props.initialPrompt,
  aspectRatio: props.aspectRatio === '16:9' ? '16:9' : '9:16',
})
const busy = ref(false)
const dialog = ref(null)
const dialogKeydown = useDialogFocus(dialog, { busy: () => busy.value, close: discardAndClose })
const error = ref('')
const job = ref(null)
const createdScene = ref(null)
const draftVersion = ref(null)
const previewUrl = ref('')
const methodLabel = computed(() => ({
  SEARCH_EDIT:'查找参考后绘制', EDIT:'编辑参考图', DRAW:'按画风绘制', REUSE:'沿用场景图',
})[job.value?.result_json?.scene_method] || '')

const canGenerate = computed(() => (
  draft.value.name.trim()
  && draft.value.prompt.trim()
  && !busy.value
))

async function discardAndClose() {
  if (busy.value) return
  busy.value = true
  try {
    if (draftVersion.value?.id) {
      await storyApi.deleteSceneVersion(draftVersion.value.id)
      draftVersion.value = null
      createdScene.value = null
    }
    emit('close')
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    busy.value = false
  }
}

const lifetime = new AbortController()
onBeforeUnmount(() => lifetime.abort())
async function followScene(nextJob) {
  const result = await waitForJob(nextJob, {signal:lifetime.signal, onUpdate(next) { job.value = next }})
  if (!result) return
  requireCompleted(result, '场景图片生成失败')
  const outputUrl = String(job.value.result_json?.output_url || '').trim()
  if (!outputUrl) throw new Error('图片生成完成，但没有返回预览图')
  previewUrl.value = outputUrl
}

async function ensureDraftVersion() {
  if (draftVersion.value) {
    const sceneId = props.sceneId || createdScene.value?.id
    if (sceneId) {
      await storyApi.updateLibraryScene(sceneId, {
        name: draft.value.name.trim(),
        description: draft.value.description.trim(),
      })
    }
    await storyApi.updateSceneVersion(draftVersion.value.id, {
      prompt: draft.value.prompt.trim(),
      aspectRatio: draft.value.aspectRatio,
    })
    return draftVersion.value
  }
  if (props.sceneId) {
    await storyApi.updateLibraryScene(props.sceneId, {
      name: draft.value.name.trim(),
      description: draft.value.description.trim(),
    })
    draftVersion.value = await storyApi.createSceneVersion(props.sceneId, {
      prompt: draft.value.prompt.trim(),
      aspectRatio: draft.value.aspectRatio,
      source: 'AI_GENERATED',
    })
    return draftVersion.value
  }
  createdScene.value = await storyApi.createLibraryScene({
    name: draft.value.name.trim(),
    description: draft.value.description.trim(),
    prompt: draft.value.prompt.trim(),
    aspectRatio: draft.value.aspectRatio,
    source: 'AI_GENERATED',
  })
  draftVersion.value = createdScene.value.versions?.[0] || null
  if (!draftVersion.value?.id) throw new Error('场景版本创建失败')
  return draftVersion.value
}

async function generatePreview() {
  if (!canGenerate.value) return
  busy.value = true
  error.value = ''
  previewUrl.value = ''
  try {
    const version = await ensureDraftVersion()
    await followScene(await storyApi.generateScene(version.id,{projectId:props.projectId,referenceVersionId:props.referenceVersionId}))
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    busy.value = false
  }
}

function returnToEdit() {
  if (busy.value) return
  previewUrl.value = ''
  job.value = null
  error.value = ''
}

async function confirmImport() {
  if (!previewUrl.value || !draftVersion.value?.id || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const lockedVersion = await storyApi.lockScene(draftVersion.value.id)
    const scene = createdScene.value || {
      id: props.sceneId,
      name: draft.value.name.trim(),
      description: draft.value.description.trim(),
    }
    draftVersion.value = null
    emit('created', {
      scene: { ...scene, versions: [lockedVersion] },
      version: lockedVersion,
    })
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="create-project-layer scene-ai-layer">
    <div class="create-project-backdrop" aria-hidden="true"></div>
    <section ref="dialog" class="create-project-panel create-scene-panel scene-ai-panel" tabindex="-1" @keydown="dialogKeydown" role="dialog" aria-modal="true" aria-labelledby="scene-ai-title">
      <header><div><h2 id="scene-ai-title">{{ sceneId ? '重新生成场景' : 'AI 生成场景' }}</h2></div><button type="button" aria-label="关闭场景生成弹窗" :disabled="busy" @click="discardAndClose"><StoryCloseIcon /></button></header>
      <form @submit.prevent="generatePreview">
        <template v-if="!previewUrl">
          <label><span>场景名称 *</span><input v-model="draft.name" maxlength="120" placeholder="例如：雨夜地铁站台" autofocus /></label>
          <label><span>画面比例</span><span class="scene-ratio-switch"><button :class="{ active: draft.aspectRatio === '9:16' }" type="button" :disabled="busy" @click="draft.aspectRatio = '9:16'">9:16</button><button :class="{ active: draft.aspectRatio === '16:9' }" type="button" :disabled="busy" @click="draft.aspectRatio = '16:9'">16:9</button></span></label>
          <label class="wide"><span>场景简介</span><textarea v-model="draft.description" maxlength="1000" placeholder="填写地点、时间、空间用途和环境特点"></textarea></label>
          <label class="wide"><span>图片生成提示词 *</span><textarea v-model="draft.prompt" maxlength="3000" placeholder="描述空间布局、陈设、环境、光线、色调和材质，不需要描述人物。"></textarea></label>
          <div v-if="job" class="scene-generation-progress wide"><div><span>{{ job.message || '正在生成场景图片' }}</span><b>{{ job.progress || 0 }}%</b></div><i><em :style="{ width: `${job.progress || 0}%` }"></em></i></div>
        </template>
        <template v-else>
          <div class="scene-ai-preview wide" :class="`ratio-${draft.aspectRatio.replace(':','-')}`"><img :src="previewUrl" :alt="`${draft.name}预览图`" /></div>
          <div class="scene-ai-preview-meta wide"><div><span>场景名称</span><strong>{{ draft.name }}</strong></div><div v-if="methodLabel"><span>处理方式</span><strong>{{ methodLabel }}</strong></div><p v-if="draft.description">{{ draft.description }}</p></div>
          <p v-if="job?.result_json?.scene_source?.page" class="wide">
            参考图 <a :href="job.result_json.scene_source.page" target="_blank" rel="noreferrer">{{ job.result_json.scene_source.title }}</a>
            · {{ job.result_json.scene_source.author }} · {{ job.result_json.scene_source.license }}
          </p>
        </template>
        <p v-if="error" class="create-project-error wide">{{ error }}</p>
        <footer class="wide">
          <button type="button" :disabled="busy" @click="previewUrl ? returnToEdit() : discardAndClose()">{{ previewUrl ? '返回修改' : '取消' }}</button>
          <button v-if="previewUrl" type="button" :disabled="busy" @click="generatePreview">{{ busy ? '正在生成…' : '重新生成' }}</button>
          <button v-if="previewUrl" class="primary" :disabled="busy" type="button" @click="confirmImport">{{ busy ? '正在入库…' : (sceneId ? '确认使用新版本' : '确认入库') }}</button>
          <button v-else class="primary" :disabled="!canGenerate" type="submit">{{ busy ? '正在生成…' : '生成预览' }}</button>
        </footer>
      </form>
    </section>
  </div>
</template>
