<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { storyApi } from '@/api/story.js'
import { openAiSettings } from '@/composables/aiSettings.js'
import {
  creativeAgentAttachment, creativeAgentContext, creativeAgentOpen, openCreativeAgent,
} from '@/composables/creativeAgent.js'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import StorySelect from '@/components/StorySelect.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'

const route = useRoute()
const router = useRouter()
const context = computed(() => route.name === 'studio' && route.params.episodeId === creativeAgentContext.value?.episodeId
  ? creativeAgentContext.value : null)
const chat = ref(null)
const chats = ref([])
const chatOptions = computed(() => chats.value.map(item => ({ value: item.id, label: item.title })))
const entry = ref('')
const confirmationMode = ref('manual')
const confirmationModes = [
  { value: 'manual', label: '手动确认' },
  { value: 'all', label: '全部确认' },
]
const optimistic = ref(null)
const loading = ref(false)
const sending = ref(false)
const compacting = ref(false)
const uploading = ref(false)
const confirming = ref('')
const error = ref('')
const failedSend = ref(null)
const retryableSend = computed(() => failedSend.value?.chatId === (chat.value?.id || null) ? failedSend.value : null)
const feedback = computed(() => error.value || retryableSend.value?.error || '')
const preview = ref(null)
const transcript = ref(null)
const composer = ref(null)
const fileInput = ref(null)
const launcher = ref(null)
const actions = computed(() => chat.value?.messages.flatMap(item => item.actions || []) || [])
const hasPending = computed(() => actions.value.some(item => item.status === 'RUNNING'))
const busy = computed(() => loading.value || sending.value || compacting.value || Boolean(confirming.value))
const statusLabels = { RUNNING: '处理中', DONE: '已完成', CANCELLED: '已取消', FAILED: '失败' }
const proposals = message => message.actions?.filter(action => action.status === 'PROPOSED') || []

async function scrollToLatest() {
  await nextTick()
  if (transcript.value) transcript.value.scrollTop = transcript.value.scrollHeight
}

function applyChat(next, { notify = false, replyTo } = {}) {
  if (notify) {
    const previous = new Map(actions.value.map(item => [item.id, item.status]))
    const requestIndex = replyTo ? next.messages.findIndex(message => message.id === replyTo) : -1
    const submitted = new Set(requestIndex < 0 ? [] : next.messages[requestIndex + 1]?.actions?.map(action => action.id))
    for (const action of next.messages.flatMap(item => item.actions || [])) {
      if (action.status === 'DONE' && (previous.has(action.id) || submitted.has(action.id)) && previous.get(action.id) !== 'DONE') {
        window.dispatchEvent(new CustomEvent('story:agent-updated', { detail: action }))
        window.dispatchEvent(new CustomEvent('story:projects-updated'))
      }
    }
  }
  chat.value = next
  localStorage.setItem('framemark-creative-agent-chat', next.id)
  chats.value = [{ id: next.id, title: next.title }, ...chats.value.filter(item => item.id !== next.id)]
}

async function loadChat(id) {
  loading.value = true
  error.value = ''
  try {
    const switched = (id || null) !== (chat.value?.id || null)
    if (id) applyChat(await storyApi.agentChat(id))
    else {
      chat.value = null
      localStorage.setItem('framemark-creative-agent-chat', '')
    }
    if (switched) confirmationMode.value = 'manual'
    void scrollToLatest()
  } catch (reason) { error.value = reason.message }
  finally { loading.value = false }
}

async function start() {
  await nextTick()
  composer.value?.focus()
  if (chat.value) { void scrollToLatest(); return }
  loading.value = true
  try {
    chats.value = await storyApi.agentChats()
    const saved = localStorage.getItem('framemark-creative-agent-chat')
    const savedChat = chats.value.find(item => item.id === saved)
    const latest = savedChat || (saved !== '' ? chats.value[0] : null)
    if (latest) await loadChat(latest.id)
  } catch (reason) { error.value = reason.message }
  finally { loading.value = false }
}

function close() {
  creativeAgentOpen.value = false
  void nextTick(() => launcher.value?.focus())
}

function newChat() {
  if (busy.value) return
  entry.value = ''
  confirmationMode.value = 'manual'
  creativeAgentAttachment.value = null
  void loadChat('')
  composer.value?.focus()
}

function send() {
  const text = entry.value.trim()
  if (!text || busy.value || uploading.value) return
  const attachment = creativeAgentAttachment.value
  const workspace = context.value
  const previous = retryableSend.value
  if (previous?.request.text === text && previous.request.attachmentId === (attachment?.id || null)
    && previous.request.context?.segmentId === workspace?.segmentId && previous.request.context?.episodeId === workspace?.episodeId) {
    return submitMessage(previous)
  }
  const request = {
    requestId: crypto.randomUUID(),
    confirmationMode: confirmationMode.value,
    text, attachmentId: attachment?.id || null,
    context: workspace ? {
      episodeId: workspace.episodeId, segmentId: workspace.segmentId,
      scriptDraft: workspace.scriptDraft, sourcePrompt: workspace.sourcePrompt,
    } : null,
  }
  return submitMessage({ request, attachment, chatId: chat.value?.id || null })
}

async function submitMessage(attempt) {
  if (busy.value || uploading.value) return
  const { request, attachment } = attempt
  let chatId = attempt.chatId
  const consumesDraft = entry.value.trim() === request.text
    && (creativeAgentAttachment.value?.id || null) === request.attachmentId
  optimistic.value = { text: request.text, attachment }
  if (consumesDraft) entry.value = ''
  error.value = ''
  if (failedSend.value?.chatId === chatId) failedSend.value = null
  sending.value = true
  void scrollToLatest()
  try {
    if (!chatId) {
      const next = await storyApi.createAgentChat()
      chatId = next.id
      applyChat(next)
    }
    applyChat(await storyApi.sendAgentMessage(chatId, request), {
      notify: true, replyTo: request.confirmationMode === 'all' ? request.requestId : undefined,
    })
    if (consumesDraft && !entry.value && creativeAgentAttachment.value?.id === attachment?.id) creativeAgentAttachment.value = null
  } catch (reason) {
    if (consumesDraft && !entry.value) entry.value = request.text
    failedSend.value = { request, attachment, chatId, error: reason.message }
  } finally {
    sending.value = false
    optimistic.value = null
    void scrollToLatest()
  }
}

async function decide(selected, decision, groupId) {
  if (busy.value || !chat.value) return
  const chatId = chat.value.id
  confirming.value = groupId || selected[0].id
  error.value = ''
  const failures = []
  try {
    for (const action of selected) {
      try {
        const updated = await storyApi.decideAgentAction(chatId, action.id, decision, action.retryToken)
        applyChat(updated, { notify: true })
      } catch (reason) {
        failures.push(groupId ? `${action.scope || action.label}：${reason.message}` : reason.message)
      }
    }
  } finally {
    error.value = failures.join('\n')
    confirming.value = ''
  }
}

async function compactChat() {
  if (busy.value || uploading.value || !chat.value?.compactableMessages) return
  compacting.value = true
  error.value = ''
  try { applyChat(await storyApi.compactAgentChat(chat.value.id), { notify: true }) }
  catch (reason) { error.value = reason.message }
  finally { compacting.value = false }
}

watch(creativeAgentOpen, open => { if (open) void start() })
watch(() => context.value?.shotLayout, async (layout, before) => {
  if (!layout || !before || !creativeAgentOpen.value || !chat.value || busy.value) return
  const current = chat.value
  try {
    const updated = await storyApi.agentChat(current.id)
    if (chat.value === current && !busy.value) applyChat(updated, { notify: true })
  } catch { /* The next refresh can recover from a transient request failure. */ }
})
watch(creativeAgentAttachment, value => { if (value && creativeAgentOpen.value) void nextTick(() => composer.value?.focus()) })
watch([hasPending, () => chat.value?.id], ([pending, id], _, onCleanup) => {
  if (!pending || !id) return
  let stopped = false
  let timer
  async function poll() {
    try {
      if (busy.value) return
      const previous = chat.value
      const updated = await storyApi.agentChat(id)
      if (!stopped && !busy.value && chat.value === previous) applyChat(updated, { notify: true })
    } catch { /* Transient failures can be retried while a generation is active. */ }
    finally { if (!stopped) timer = window.setTimeout(poll, 1700) }
  }
  timer = window.setTimeout(poll, 1400)
  onCleanup(() => { stopped = true; window.clearTimeout(timer) })
})

async function upload(file) {
  if (!file || uploading.value) return
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
    error.value = '请选择 10 MB 以内的 PNG、JPG 或 WebP 图片'
    return
  }
  uploading.value = true
  error.value = ''
  try {
    const media = await storyApi.uploadMedia(file, 'creative_agent_reference', context.value?.projectId)
    creativeAgentAttachment.value = { id: media.id, url: media.url, label: file.name }
  } catch (reason) { error.value = reason.message }
  finally { uploading.value = false }
}

function chooseFile(event) {
  void upload(event.target.files[0])
  event.target.value = ''
}

function paste(event) {
  const file = event.clipboardData?.files[0]
  if (file) { event.preventDefault(); void upload(file) }
}

function submitOnEnter(event) {
  if (!event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void send()
  }
}

function openResult(action) {
  if (!action.episodeId) return
  const step = action.step || (['character', 'scene', 'cast'].includes(action.tool) ? 'assets' : 'shots')
  router.push({ name: 'studio', params: { episodeId: action.episodeId },
    query: { step, ...(action.segmentId ? { segment: action.segmentId } : {}) } })
  close()
}
</script>

<template>
  <Teleport to="body">
    <button v-if="!creativeAgentOpen" ref="launcher" class="creative-agent-launcher" type="button" @click="openCreativeAgent()">
      <WorkbenchIcon name="sparkles" />创作 Agent
    </button>
    <aside v-else class="creative-agent-panel" aria-label="创作 Agent" @keydown.esc.stop="close" @dragover.prevent @drop.prevent="upload($event.dataTransfer.files[0])">
      <header class="creative-agent-heading">
        <div class="creative-agent-toolbar">
          <h2><WorkbenchIcon name="sparkles" />创作 Agent</h2>
          <button type="button" aria-label="新对话" title="新对话" :disabled="busy" @click="newChat"><WorkbenchIcon name="plus" /></button>
          <button type="button" aria-label="收起创作 Agent" title="收起" @click="close"><WorkbenchIcon name="close" /></button>
        </div>
        <div v-if="chatOptions.length" class="creative-agent-thread">
          <StorySelect class="creative-agent-history" :model-value="chat?.id || ''" aria-label="切换创作对话" placeholder="新对话"
            :options="chatOptions" :disabled="busy" @update:model-value="loadChat" />
        </div>
        <details class="creative-agent-context">
          <summary>
            <span>上下文</span>
            <small :title="context?.label">{{ context?.label || '未关联项目' }}</small>
            <WorkbenchIcon name="chevron" />
          </summary>
          <div class="creative-agent-context-content">
            <dl v-if="context">
              <dt>项目</dt><dd>{{ context.projectTitle }}</dd>
              <dt>剧集</dt><dd>{{ context.episodeTitle }}</dd>
              <template v-if="context.shotLabel"><dt>分镜</dt><dd>{{ context.shotLabel }}</dd></template>
              <template v-if="context.sceneName"><dt>场景</dt><dd>{{ context.sceneName }}</dd></template>
              <template v-if="context.castNames"><dt>出镜角色</dt><dd>{{ context.castNames }}</dd></template>
            </dl>
            <div class="creative-agent-memory" :aria-busy="compacting">
              <span aria-live="polite">{{ chat?.contextSummary ? `已压缩 ${chat.contextSummary.messageCount} 条消息` : '对话摘要' }}</span>
              <button type="button" :disabled="busy || uploading || !chat?.compactableMessages"
                :title="chat?.compactableMessages ? undefined : '保留最近 10 条消息'" @click="compactChat">{{ compacting ? '压缩中…' : '压缩对话' }}</button>
            </div>
            <p v-if="chat?.contextSummary">{{ chat.contextSummary.text }}</p>
          </div>
        </details>
      </header>
      <div ref="transcript" class="creative-agent-transcript" role="log" aria-live="polite">
        <div v-if="!chat?.messages.length && !optimistic" class="creative-agent-welcome">
          <WorkbenchIcon name="sparkles" /><h2>今天想做什么？</h2>
        </div>
        <article v-for="message in chat?.messages" :key="message.id" class="creative-agent-message" :class="`is-${message.role}`">
          <button v-if="message.attachment" class="creative-agent-attachment-preview" type="button" aria-label="查看参考图" @click="preview = message.attachment">
            <img :src="message.attachment.url" alt="" />
          </button>
          <p>{{ message.text }}</p>
          <section v-for="action in message.actions" :key="action.id" class="creative-agent-action">
            <header>
              <div><strong>{{ action.label }}</strong><small v-if="action.scope">{{ action.scope }}</small></div>
              <span v-if="statusLabels[action.status]" class="creative-agent-status" :data-status="action.status">{{ statusLabels[action.status] }}</span>
            </header>
            <details v-if="action.text && (action.status === 'PROPOSED' || action.retryToken)"><summary>查看内容</summary><p>{{ action.text }}</p></details>
            <p v-if="action.error" class="creative-agent-error">{{ action.error }}</p>
            <button v-if="action.asset?.mediaType === 'image'" class="creative-agent-result-image" type="button" :aria-label="`查看${action.label}结果`" @click="preview = action.asset">
              <img :src="action.asset.url" alt="" loading="lazy" />
            </button>
            <video v-if="action.asset?.mediaType === 'video'" :src="action.asset.url" controls playsinline preload="metadata"></video>
            <footer v-if="action.status === 'PROPOSED'">
              <button type="button" :disabled="busy" @click="decide([action], 'cancel')">取消</button>
              <button class="primary" type="button" :disabled="busy" @click="decide([action], 'confirm')">{{ confirming === action.id ? '正在提交…' : `确认${action.label}` }}</button>
            </footer>
            <footer v-else-if="action.retryToken">
              <button class="primary" type="button" :disabled="busy" @click="decide([action], 'retry')">{{ confirming === action.id ? '正在重试…' : '重试' }}</button>
            </footer>
            <footer v-else-if="action.status === 'DONE' && (action.episodeId || action.asset?.id)">
              <button v-if="action.asset?.mediaType === 'image' && action.asset.id" type="button" @click="openCreativeAgent({ ...action.asset, label: action.label })">引用这张图</button>
              <button v-if="action.episodeId" type="button" @click="openResult(action)">打开工作台</button>
            </footer>
          </section>
          <footer v-if="proposals(message).length > 1 || confirming === message.id" class="creative-agent-confirm-all">
            <button class="primary" type="button" :disabled="busy" @click="decide(proposals(message), 'confirm', message.id)">{{ confirming === message.id ? '正在提交…' : '全部确认' }}</button>
          </footer>
        </article>
        <article v-if="optimistic" class="creative-agent-message is-user">
          <img v-if="optimistic.attachment" class="creative-agent-pending-image" :src="optimistic.attachment.url" alt="" />
          <p>{{ optimistic.text }}</p>
        </article>
        <p v-if="sending" class="creative-agent-thinking" role="status">正在思考…</p>
      </div>
      <div v-if="feedback" class="creative-agent-feedback" role="alert">
        <p class="creative-agent-error">{{ feedback }}</p>
        <div class="creative-agent-feedback-actions">
          <button v-if="retryableSend" class="creative-agent-retry" type="button" :disabled="busy || uploading" @click="submitMessage(retryableSend)">重试</button>
          <button v-if="feedback.includes('AI 接口')" class="ai-settings-link" type="button" @click="openAiSettings">打开 AI 接口</button>
        </div>
      </div>
      <form class="creative-agent-composer" @submit.prevent="send">
        <div v-if="creativeAgentAttachment" class="creative-agent-attachment">
          <img :src="creativeAgentAttachment.url" alt="" /><span>{{ creativeAgentAttachment.label }}</span>
          <button type="button" aria-label="移除参考图" @click="creativeAgentAttachment = null"><WorkbenchIcon name="close" /></button>
        </div>
        <textarea ref="composer" v-model="entry" rows="2" maxlength="4000" placeholder="输入创作要求，或拖入参考图…" aria-label="输入创作要求"
          @paste="paste" @keydown.enter="submitOnEnter"></textarea>
        <footer>
          <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="chooseFile" />
          <button type="button" :disabled="uploading" aria-label="添加参考图" title="添加参考图" @click="fileInput?.click()"><WorkbenchIcon name="plus" /></button>
          <StorySelect v-model="confirmationMode" class="creative-agent-confirmation-mode" aria-label="确认方式"
            :options="confirmationModes" :disabled="busy" :menu-min-width="106" @keydown.esc.stop />
          <button class="primary creative-agent-send" type="submit" :disabled="busy || uploading || !entry.trim()" aria-label="发送" title="发送"><WorkbenchIcon name="arrowUp" /></button>
        </footer>
      </form>
    </aside>
    <ImagePreviewModal v-if="preview" :src="preview.url" @close="preview = null" />
  </Teleport>
</template>
