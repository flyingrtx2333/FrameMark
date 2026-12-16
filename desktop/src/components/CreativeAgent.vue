<script setup>
import { agentWorkspace, scriptExcerptLength } from '../../shared/contracts/agent-context.mjs'
import { estimateTokens } from '../../desktop/estimate-tokens.mjs'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useVisiblePoll } from '@/composables/previewVisibility.js'
import { storyApi } from '@/api/story.js'
import { openAiSettings } from '@/composables/aiSettings.js'
import {
  addCreativeAgentAttachment, creativeAgentAttachments, creativeAgentContext, creativeAgentOpen, openCreativeAgent,
  creativeAgentTaskChat, creativeAgentHandoff, quickPromptDraft,
  draggedFilmstripPreview, filmstripReferenceMime,
} from '@/composables/creativeAgent.js'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import FrameLibraryGrid from '@/components/FrameLibraryGrid.vue'
import StorySelect from '@/components/StorySelect.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import CreativeAgentTaskCard from './CreativeAgentTaskCard.vue'
import { vFloatingDrag } from '@/utils/floatingDrag.js'

const AgentReply = shallowRef(null)
const route = useRoute()
const router = useRouter()
const context = computed(() => route.name === 'studio' && route.params.episodeId === creativeAgentContext.value?.episodeId
  ? creativeAgentContext.value : null)
const activeProjectId = computed(() => route.name === 'studio'
  ? context.value?.projectId || null : String(route.params.projectId || ''))
const selectionScope = ref(null)
const scopePending = computed(() => activeProjectId.value === null || selectionScope.value !== activeProjectId.value)
const selectionKey = projectId => projectId ? `framemark-creative-agent-chat:${projectId}` : 'framemark-creative-agent-chat'
const projectDrafts = new Map()
let selectionRequest = 0
let conversationRevision = 0
const chat = ref(null)
const chats = ref([])
const chatOptions = computed(() => [...chats.value]
  .sort((a, b) => Number(b.projectId === activeProjectId.value) - Number(a.projectId === activeProjectId.value))
  .map(item => ({ value: item.id, label: item.title, projectTitle: item.projectTitle || '未关联项目', cover: item.projectCoverUrl })))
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
const unreadCount = ref(0)
const addMenuOpen = ref(false)
const libraryPickerOpen = ref(false)
const addMenuWrap = ref(null)
const retryableSend = computed(() => failedSend.value?.scope === selectionScope.value
  && failedSend.value?.chatId === (chat.value?.id || null) ? failedSend.value : null)
const feedback = computed(() => error.value || retryableSend.value?.error || '')
const preview = ref(null)
const transcript = ref(null)
const composer = ref(null)
const fileInput = ref(null)
const launcher = ref(null)
const contextMeter = ref(null)
const contextPinned = ref(false)
const ringRadius = 7.5
const ringCircumference = Number((2 * Math.PI * ringRadius).toFixed(3))

const contextMaxTokens = computed(() => chat.value?.contextUsage?.maxTokens || 128000)
const budget = shallowRef()
const contextUsedTokens = computed(() => {
  const usage = chat.value?.contextUsage, value = context.value
  if (usage?.usedTokens > 0) return usage.inputTokens ?? usage.usedTokens
  const scope = agentWorkspace(!!value?.episodeId,value?.hasShots,value?.step)
  return (budget.value?.[scope] || 0) + estimateTokens(entry.value)
    + estimateTokens(value?.scriptDraft?.slice(0,scriptExcerptLength(!!value.segmentId)))
    + estimateTokens(value?.sourcePrompt?.slice(0,4000))
})
const contextUsageLabel = computed(() => chat.value?.contextUsage?.inputTokens != null
  ? '上轮输入' : chat.value?.contextUsage?.source === 'api' ? '上轮用量' : '估算')
const contextRawPercent = computed(() => {
  const max = contextMaxTokens.value
  if (!max) return 0
  return Math.min(100, Math.max(0, (contextUsedTokens.value / max) * 100))
})
const contextPercentLabel = computed(() => {
  const value = contextRawPercent.value
  if (value <= 0) return '0%'
  if (value < 1) return `${value.toFixed(1)}%`
  return `${Math.round(value)}%`
})
const ringDashOffset = computed(() => {
  const ratio = contextRawPercent.value <= 0 ? 0 : Math.max(contextRawPercent.value / 100, 0.03)
  return Number((ringCircumference * (1 - ratio)).toFixed(3))
})
const contextToneClass = computed(() => {
  if (contextRawPercent.value >= 90) return 'is-danger'
  if (contextRawPercent.value >= 75) return 'is-warning'
  return ''
})

function formatTokenCount(tokens) {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1)}k`
  return String(tokens)
}

function toggleContextPopover() {
  contextPinned.value = !contextPinned.value
  if (!contextPinned.value && contextMeter.value?.contains(document.activeElement)) {
    document.activeElement.blur()
  }
}

function closeContextOnOutside(event) {
  if (contextPinned.value && !contextMeter.value?.contains(event.target)) contextPinned.value = false
}

function handlePanelEscape() {
  if (contextPinned.value) {
    contextPinned.value = false
    if (contextMeter.value?.contains(document.activeElement)) document.activeElement.blur()
    return
  }
  close()
}

onMounted(() => document.addEventListener('pointerdown', closeContextOnOutside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeContextOnOutside))
const actions = computed(() => chat.value?.messages.flatMap(item => item.actions || []) || [])
const hasPending = computed(() => actions.value.some(item => item.status === 'RUNNING' || item.autoStarting || item.continuityReview?.status === 'pending' || item.inspection?.verdict === 'pending'))
const busy = computed(() => scopePending.value || creativeAgentHandoff.value?.status === 'submitting' || loading.value || sending.value || compacting.value || Boolean(confirming.value))
const statusLabels = { RUNNING: '处理中', DONE: '已完成', CANCELLED: '已取消', FAILED: '失败' }
const actionStatusLabel = action => action.status === 'DONE'
    ? (action.upscale?.failures.length ? '部分完成' : action.coverId ? '已设为封面' : action.reviewStatus === 'REJECTED' ? '已拒绝' : action.tool === 'apply_shot_prompt' ? '已应用' : action.reviewStatus === 'ACCEPTED' ? '已接受' : action.canReview ? '待确认结果' : '已完成')
    : statusLabels[action.status] || ''
const proposals = message => message.actions?.filter(action => action.status === 'PROPOSED' && !action.autoStarting) || []
const pendingReviews = message => message.actions?.filter(action => action.status === 'DONE' && action.canReview && !action.reviewStatus) || []
async function scrollToLatest() {
  await nextTick()
  if (transcript.value) transcript.value.scrollTop = transcript.value.scrollHeight
}

function applyChat(next, { notify = false, replyTo, activate = true } = {}) {
  const previousMessages = new Set((chat.value?.messages || []).map(item => item.id))
  const previous = new Map(actions.value.map(item => [item.id, item]))
  let unreadDelta = 0
  if (notify) {
    const requestIndex = replyTo ? next.messages.findIndex(message => message.id === replyTo) : -1
    const submitted = new Set(requestIndex < 0 ? [] : next.messages[requestIndex + 1]?.actions?.map(action => action.id))
    for (const action of next.messages.flatMap(item => item.actions || [])) {
      const before = previous.get(action.id)
      const completed = action.status === 'DONE' && before?.status !== 'DONE'
      const splitChanged = action.splitStoryboard && action.status !== before?.status
        && ['RUNNING', 'DONE', 'FAILED'].includes(action.status) && (before || submitted.has(action.id))
      const reviewed = action.reviewStatus && action.reviewStatus !== before?.reviewStatus
      const coverApplied = action.coverId && action.coverId !== before?.coverId
      const savedCharacter = action.characterId && action.characterId !== before?.characterId
      const workspaceChanged = !action.deferredFrameBinding || action.reviewStatus === 'ACCEPTED'
      if (workspaceChanged && (completed || reviewed || savedCharacter || coverApplied || splitChanged) && (before || submitted.has(action.id))) {
        window.dispatchEvent(new CustomEvent('story:agent-updated', { detail: action }))
        window.dispatchEvent(new CustomEvent('story:projects-updated'))
      }
      if (!creativeAgentOpen.value && before?.status === 'RUNNING' && (action.status === 'DONE' || action.status === 'FAILED')) {
        unreadDelta += 1
      }
    }
    if (!creativeAgentOpen.value) {
      for (const message of next.messages || []) {
        if (message.role === 'assistant' && !previousMessages.has(message.id) && !message.actions?.some(item => item.status === 'RUNNING')) {
          unreadDelta += 1
        }
      }
    }
  }
  if (activate) chat.value = next
  if (unreadDelta > 0) unreadCount.value += unreadDelta
  if (activate) {
    if (next.projectId) localStorage.setItem(selectionKey(next.projectId), next.id)
    if (!selectionScope.value) localStorage.setItem(selectionKey(''), next.id)
  }
  const { id, title, projectId, episodeId, projectTitle, projectCoverUrl, updatedAt } = next
  chats.value = [{ id, title, projectId, episodeId, projectTitle, projectCoverUrl, updatedAt }, ...chats.value.filter(item => item.id !== id)]
}

async function loadChat(id) {
  conversationRevision += 1
  const request = ++selectionRequest
  const scope = activeProjectId.value
  if (scope === null) return
  loading.value = true
  error.value = ''
  try {
    const switched = (id || null) !== (chat.value?.id || null)
    const next = id ? await storyApi.agentChat(id) : null
    if (request !== selectionRequest || scope !== activeProjectId.value) return
    if (next) applyChat(next)
    else {
      chat.value = null
      localStorage.setItem(selectionKey(scope), '')
    }
    if (switched) confirmationMode.value = 'manual'
    void scrollToLatest()
  } catch (reason) { if (request === selectionRequest) error.value = reason.message }
  finally { if (request === selectionRequest) loading.value = false }
}

async function start() {
  await nextTick()
  composer.value?.focus()
  const scope = activeProjectId.value
  if (scope === null) return false
  const request = ++selectionRequest
  loading.value = true
  error.value = ''
  try {
    if (!budget.value) void storyApi.agentBudget().then(value=>{budget.value=value}).catch(()=>{})
    const [available, reply] = await Promise.all([storyApi.agentChats(), import('./AgentReply.vue').catch(() => null)])
    if (reply) AgentReply.value = reply.default
    if (request !== selectionRequest || scope !== activeProjectId.value) return false
    chats.value = available
    if (chat.value || creativeAgentHandoff.value?.status === 'submitting') return true
    const candidates = scope ? available.filter(item => item.projectId === scope) : available
    const saved = localStorage.getItem(selectionKey(scope))
    const legacy = localStorage.getItem(selectionKey(''))
    const savedChat = candidates.find(item => item.id === (saved ?? legacy))
    const latest = savedChat || (saved !== '' ? candidates[0] : null)
    const next = latest ? await storyApi.agentChat(latest.id) : null
    if (request !== selectionRequest || scope !== activeProjectId.value) return false
    if (next) applyChat(next)
    void scrollToLatest()
    return !error.value
  } catch (reason) { if (request === selectionRequest) error.value = reason.message; return false }
  finally { if (request === selectionRequest) loading.value = false }
}

function close() {
  creativeAgentOpen.value = false
  void nextTick(() => launcher.value?.focus())
}

function newChat() {
  if (busy.value) return
  entry.value = ''
  unreadCount.value = 0
  confirmationMode.value = 'manual'
  creativeAgentAttachments.value = []
  void loadChat('')
  composer.value?.focus()
}

function attachmentIdList(items) {
  return (items || []).map(item => item.id).filter(Boolean)
}

function sameIds(a, b) {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function messageAttachments(message) {
  if (Array.isArray(message?.attachments) && message.attachments.length) return message.attachments
  return message?.attachment ? [message.attachment] : []
}

function removeAttachment(id) {
  creativeAgentAttachments.value = creativeAgentAttachments.value.filter(item => item.id !== id)
}

function send() {
  const text = entry.value.trim()
  if (!text || busy.value || uploading.value) return
  if (text.length > 100000) { error.value = '剧本超过 100000 字，请分集发送'; return }
  const attachments = [...creativeAgentAttachments.value]
  const workspace = context.value || (route.name === 'studio' ? { episodeId: route.params.episodeId } : null)
  return sendText(text, attachments, workspace)
}

function sendText(text, attachments, workspace, preserveDraft = false) {
  const attachmentIds = attachmentIdList(attachments)
  const previous = retryableSend.value
  if (previous?.request.text === text && sameIds(previous.request.attachmentIds || [], attachmentIds)
    && previous.request.context?.step === workspace?.step
    && previous.request.context?.sourcePrompt === workspace?.sourcePrompt
    && previous.request.context?.scriptDraft === workspace?.scriptDraft
    && JSON.stringify(previous.request.context?.selectedCharacters) === JSON.stringify(workspace?.selectedCharacters)
    && previous.request.context?.segmentId === workspace?.segmentId && previous.request.context?.episodeId === workspace?.episodeId) {
    return submitMessage(previous)
  }
  const request = {
    requestId: crypto.randomUUID(),
    confirmationMode: confirmationMode.value,
    text,
    attachmentId: attachmentIds[0] || null,
    attachmentIds,
    context: workspace ? {
      episodeId: workspace.episodeId, projectId: workspace.projectId || activeProjectId.value, segmentId: workspace.segmentId,
      scriptDraft: workspace.scriptDraft, sourcePrompt: workspace.sourcePrompt,
      shotSettings:workspace.shotSettings, step:workspace.step, stage3d:workspace.stage3d,
      selectedCharacters:workspace.selectedCharacters,
      ...(workspace.reviewShot ? { reviewShot:true } : {}),
    } : null,
  }
  return submitMessage({ request, attachments, chatId: chat.value?.id || null, preserveDraft })
}

let panelReady
const startingShortcut = ref(false)
const shortcutBusy = computed(() => startingShortcut.value || busy.value || uploading.value)
async function sendWorkspaceRequest(text, workspace, attachments = []) {
  if (shortcutBusy.value) return
  startingShortcut.value = true
  try {
    if (!creativeAgentOpen.value) {
      openCreativeAgent()
      if (!await panelReady) return
    } else if (!chat.value && error.value && !await start()) return
    await sendText(text, attachments, workspace, true)
  } finally { startingShortcut.value = false }
}
function sendShotRequest(text, workspace) {
  return sendWorkspaceRequest(text, { ...workspace, reviewShot:true })
}
function workspaceChatId() {
  return chat.value?.projectId === activeProjectId.value ? chat.value?.id : undefined
}
defineExpose({ sendShotRequest, sendWorkspaceRequest, shortcutBusy, workspaceChatId })

async function submitMessage(attempt) {
  if (busy.value || uploading.value) return
  const { request, attachments = [] } = attempt
  const viewRevision = conversationRevision
  const scope = selectionScope.value
  const stillSelected = () => viewRevision === conversationRevision && scope === activeProjectId.value
  let chatId = attempt.chatId
  const consumesDraft = !attempt.preserveDraft && entry.value.trim() === request.text
    && sameIds(attachmentIdList(creativeAgentAttachments.value), request.attachmentIds || [])
  optimistic.value = { text: request.text, attachments }
  if (consumesDraft) {
    entry.value = ''
    creativeAgentAttachments.value = []
  }
  error.value = ''
  if (failedSend.value?.chatId === chatId) failedSend.value = null
  sending.value = true
  void scrollToLatest()
  try {
    if (!chatId) {
      const next = await storyApi.createAgentChat({ episodeId: request.context?.episodeId, projectId: request.context?.projectId || scope })
      chatId = next.id
      applyChat(next, { activate: stillSelected() })
    }
    applyChat(await storyApi.sendAgentMessage(chatId, request), {
      notify: true, replyTo: request.confirmationMode === 'all' ? request.requestId : undefined,
      activate: stillSelected(),
    })
  } catch (reason) {
    if (stillSelected() && consumesDraft && !entry.value && !creativeAgentAttachments.value.length && !uploading.value) {
      entry.value = request.text
      creativeAgentAttachments.value = attachments
    } else if (!stillSelected() && consumesDraft) {
      const draft = projectDrafts.get(scope)
      if (!draft?.text && !draft?.attachments?.length) projectDrafts.set(scope, { text: request.text, attachments })
    }
    failedSend.value = { request, attachments, chatId, scope, error: reason.message }
    if (!creativeAgentOpen.value) unreadCount.value += 1
  } finally {
    sending.value = false
    if (stillSelected()) { optimistic.value = null; void scrollToLatest() }
  }
}

async function decide(selected, decision, groupId, referenceKey, portraitIds) {
  if (busy.value || !chat.value) return
  const chatId = chat.value.id
  confirming.value = groupId || (referenceKey ? `reference-${selected[0].id}` : selected[0].id)
  error.value = ''
  const failures = []
  try {
    for (const action of selected) {
      try {
        const updated = await storyApi.decideAgentAction(chatId, action.id, decision, action.retryToken, referenceKey, portraitIds)
        applyChat(updated, { notify: true, activate: chat.value?.id === chatId })
      } catch (reason) {
        failures.push(groupId ? `${action.scope || action.label}：${reason.message}` : reason.message)
      }
    }
  } finally {
    if (chat.value?.id === chatId) error.value = failures.join('\n')
    confirming.value = ''
  }
}

async function compactChat() {
  if (busy.value || uploading.value || !chat.value?.compactableMessages) return
  compacting.value = true
  error.value = ''
  const chatId = chat.value.id
  try { applyChat(await storyApi.compactAgentChat(chatId), { notify: true, activate: chat.value?.id === chatId }) }
  catch (reason) { if (chat.value?.id === chatId) error.value = reason.message }
  finally { compacting.value = false }
}

watch(creativeAgentTaskChat, next => {
  if (!next) return
  applyChat(next, { notify: true, activate: activeProjectId.value === '' || next.projectId === activeProjectId.value })
  confirmationMode.value = 'manual'
  creativeAgentTaskChat.value = null
  void scrollToLatest()
})
watch(creativeAgentHandoff, handoff => {
  if (!handoff) return
  error.value = ''
  void scrollToLatest()
})

function useQuickPrompt(action) {
  quickPromptDraft.value = { prompt: action.rewrittenPrompt, auditId: action.auditId }
  if (route.name !== 'home') void router.push({ name: 'home', query: { mode: 'quick' } })
  openCreativeAgent()
}

watch([activeProjectId, creativeAgentOpen], ([scope, open]) => {
  if (scope === null) {
    selectionRequest += 1
    loading.value = false
    return
  }
  if (scope !== selectionScope.value) {
    selectionRequest += 1
    conversationRevision += 1
    if (selectionScope.value !== null) projectDrafts.set(selectionScope.value, {
      text: entry.value, attachments: [...creativeAgentAttachments.value],
    })
    selectionScope.value = scope
    chat.value = null
    optimistic.value = null
    error.value = ''
    loading.value = false
    confirmationMode.value = 'manual'
    const draft = projectDrafts.get(scope)
    entry.value = draft?.text || ''
    creativeAgentAttachments.value = draft?.attachments || []
  }
  if (open) {
    unreadCount.value = 0
    panelReady = start()
  }
  else contextPinned.value = false
}, { immediate: true, flush: 'sync' })
watch(() => context.value?.shotLayout, async (layout, before) => {
  if (!layout || !before || !creativeAgentOpen.value || !chat.value || busy.value) return
  const current = chat.value
  try {
    const updated = await storyApi.agentChat(current.id)
    if (chat.value === current && !busy.value) applyChat(updated, { notify: true })
  } catch { /* The next refresh can recover from a transient request failure. */ }
})
watch(() => creativeAgentAttachments.value.length, count => { if (count && creativeAgentOpen.value) void nextTick(() => composer.value?.focus()) })
let pollStamp = ''
const { schedule: scheduleChat, stop: stopChat } = useVisiblePoll(async () => {
  const previous = chat.value
  if (!previous || !hasPending.value) return
  try {
    if (busy.value) return
    const result = await storyApi.pollAgentChat(previous.id, pollStamp)
    if (busy.value || chat.value !== previous || !hasPending.value) return
    if (result.chat) applyChat(result.chat, { notify: true })
    pollStamp = result.stamp
  } catch { /* Retry while a job is active. */ }
  finally {
    if (hasPending.value && chat.value?.id === previous.id) scheduleChat()
  }
}, 1700)
watch([hasPending, () => chat.value?.id], ([pending, id]) => {
  pollStamp = ''
  stopChat()
  if (pending && id) scheduleChat(1400)
})

async function upload(filesOrPreviews) {
  const list = Array.isArray(filesOrPreviews) ? filesOrPreviews.filter(Boolean) : (filesOrPreviews ? [filesOrPreviews] : [])
  if (!list.length || uploading.value) return
  if (creativeAgentAttachments.value.length >= 4) {
    error.value = '单轮最多添加 4 张参考图'
    return
  }
  uploading.value = true
  const scope = selectionScope.value
  error.value = ''
  try {
    for (const fileOrPreview of list) {
      if (creativeAgentAttachments.value.length >= 4) {
        error.value = '单轮最多添加 4 张参考图'
        break
      }
      const file = typeof fileOrPreview === 'function' ? await fileOrPreview() : fileOrPreview
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
        throw new Error('请选择 10 MB 以内的 PNG、JPG 或 WebP 图片')
      }
      const media = await storyApi.uploadMedia(file, 'creative_agent_reference', scope || undefined)
      const attachment = { id: media.id, url: media.url, label: file.name }
      if (scope === activeProjectId.value) addCreativeAgentAttachment(attachment)
      else {
        const draft = projectDrafts.get(scope) || { text: '', attachments: [] }
        projectDrafts.set(scope, { ...draft, attachments: [...draft.attachments, attachment].slice(0, 4) })
      }
    }
  } catch (reason) { if (scope === activeProjectId.value) error.value = reason.message }
  finally { uploading.value = false }
}

function allowReferenceDrop(event) {
  const transfer = event.dataTransfer
  if (!transfer?.types.some(type => type === 'Files' || type === filmstripReferenceMime)) return
  event.preventDefault()
  transfer.dropEffect = uploading.value ? 'none' : 'copy'
}

async function encodePreviewFrame(canvas) {
  if (!canvas?.width || !canvas.height) return null
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset + 3] > 0 && Math.max(data[offset], data[offset + 1], data[offset + 2]) > 8) {
      return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92))
    }
  }
  return null
}

function dropReference(event) {
  const transfer = event.dataTransfer
  const preview = draggedFilmstripPreview.value
  if (!preview || transfer?.getData(filmstripReferenceMime) !== preview.id) {
    void upload([...(transfer?.files || [])])
    return
  }
  void upload(async () => {
    // A video frame event can leave the canvas black even when the stored thumbnail is usable.
    let image = await encodePreviewFrame(preview.canvas)
    if (!image) {
      if (!preview.url) throw new Error('无法读取镜头预览图')
      const response = await fetch(preview.url)
      if (!response.ok) throw new Error('无法读取镜头预览图')
      image = await response.blob()
    }
    const extension = image.type === 'image/jpeg' ? 'jpg' : image.type.split('/')[1]
    return new File([image], `${preview.label}.${extension}`, { type: image.type })
  })
}

function openLocalUpload() {
  addMenuOpen.value = false
  fileInput.value?.click()
}

function openLibraryPicker() {
  addMenuOpen.value = false
  libraryPickerOpen.value = true
}

function selectLibraryReference(item) {
  const mediaId = item?.media_id || item?.id
  if (!mediaId || !item?.url) {
    error.value = '该图片没有可用的本地文件'
    return
  }
  if (!addCreativeAgentAttachment({ id: mediaId, url: item.url, label: item.title || '资料库图片' })) {
    error.value = '单轮最多添加 4 张参考图'
    return
  }
  libraryPickerOpen.value = false
  void nextTick(() => composer.value?.focus())
}

function chooseFile(event) {
  void upload([...(event.target.files || [])])
  event.target.value = ''
}

function paste(event) {
  const text = event.clipboardData?.getData('text/plain')
  const file = event.clipboardData?.files[0]
  if (file && !text) { event.preventDefault(); void upload(file) }
}

function submitOnEnter(event) {
  if (!event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void send()
  }
}

function openResult(action) {
  if (!action.episodeId) return
  const step = action.coverId ? 'script' : action.step || (action.segmentId ? 'shots'
    : ['create_character', 'character', 'scene', 'cast'].includes(action.tool) ? 'assets' : 'shots')
  router.push({ name: 'studio', params: { episodeId: action.episodeId },
    query: { step, ...(action.segmentId ? { segment: action.segmentId } : {}) } })
  close()
}
</script>

<template>
  <Teleport to="body">
    <button v-if="!creativeAgentOpen" v-floating-drag:launcher ref="launcher" class="creative-agent-launcher" type="button" @click="openCreativeAgent()">
      <WorkbenchIcon name="sparkles" />创作 Agent
      <span v-if="unreadCount" class="creative-agent-launcher-badge" :aria-label="`${unreadCount} 条未读消息`">{{ unreadCount > 99 ? '99+' : unreadCount }}</span>
    </button>
    <aside v-show="creativeAgentOpen" :aria-hidden="!creativeAgentOpen" v-floating-drag:panel="'.creative-agent-heading'" class="creative-agent-panel" aria-label="创作 Agent" @keydown.esc.stop="handlePanelEscape" @dragover="allowReferenceDrop" @drop.prevent="dropReference">
      <header class="creative-agent-heading">
        <div class="creative-agent-toolbar">
          <span class="creative-agent-brand" aria-hidden="true"><WorkbenchIcon name="sparkles" /></span>
          <StorySelect v-if="chatOptions.length" class="creative-agent-history" :model-value="scopePending ? '' : chat?.id || ''" aria-label="切换创作对话" placeholder="新对话"
            :options="chatOptions" :menu-min-width="360" menu-class="creative-agent-chat-menu" :disabled="busy" @update:model-value="loadChat">
            <template #option="{ option }">
              <span class="creative-agent-chat-option">
                <img v-if="option.cover" :src="option.cover" alt="" loading="lazy" />
                <span v-else class="creative-agent-chat-cover"><WorkbenchIcon name="image" /></span>
                <span class="creative-agent-chat-copy"><strong>{{ option.projectTitle }}</strong><small>{{ option.label }}</small></span>
              </span>
            </template>
          </StorySelect>
          <h2 v-else class="creative-agent-title">创作 Agent</h2>
          <div class="creative-agent-toolbar-actions">
            <button type="button" aria-label="新对话" title="新对话" :disabled="busy" @click="newChat"><WorkbenchIcon name="edit" /></button>
            <button type="button" aria-label="收起创作 Agent" title="收起" @click="close"><WorkbenchIcon name="close" /></button>
          </div>
        </div>
      </header>
      <div ref="transcript" class="creative-agent-transcript" role="log" aria-live="polite">
        <div v-if="!chat?.messages.length && !optimistic" class="creative-agent-welcome">
          <span class="creative-agent-welcome-badge" aria-hidden="true"><WorkbenchIcon name="sparkles" /></span>
          <h2>今天想做什么？</h2>
          <p v-if="context?.label">{{ context.label }}</p>
        </div>
        <article v-for="message in scopePending ? [] : chat?.messages" :key="message.id" class="creative-agent-message" :class="`is-${message.role}`">
          <div v-if="messageAttachments(message).length" class="creative-agent-attachment-list">
            <button v-for="att in messageAttachments(message)" :key="att.id || att.url" class="creative-agent-attachment-preview" type="button" aria-label="查看参考图" @click="preview = att">
              <img :src="att.url" alt="" />
            </button>
          </div>
          <details v-if="message.role === 'user' && message.text?.length > 550" class="agent-transcript-long-message">
            <summary>{{ message.text.slice(0, 96) }}…</summary><p>{{ message.text }}</p>
          </details>
          <AgentReply v-else-if="AgentReply && message.role === 'assistant' && message.text" :text="message.text" />
          <p v-else-if="message.text">{{ message.text }}</p>
          <div v-if="message.choices?.length && message.id === chat.messages.at(-1)?.id && !optimistic"
            class="agent-reply-options">
            <button v-for="(choice, i) in message.choices" :key="choice" type="button" :class="{ primary:i === 0 }"
              :disabled="busy || uploading" @click="sendText(choice, [], context || { episodeId:chat.episodeId }, true)">{{ choice }}</button>
          </div>
          <div v-if="message.images?.length" class="creative-agent-message-images" :class="{ 'is-multi': message.images.length > 1 }">
            <button v-for="(image, index) in message.images" :key="image.url + index" class="creative-agent-message-image" type="button"
              :aria-label="`查看${image.label || '图片'}`" @click="preview = image">
              <img :src="image.url" alt="" loading="lazy" />
              <span v-if="image.label">{{ image.label }}</span>
            </button>
          </div>
          <CreativeAgentTaskCard v-for="action in message.actions" :key="action.id" class="creative-agent-action"
            :action="action" :status-label="actionStatusLabel(action)" :busy="busy" :submitting="confirming === action.id"
            @preview="image => preview = image" @remove-reference="key => decide([action], 'remove_reference', null, key)"
            @confirm="decide([action], 'confirm')" @cancel="decide([action], 'cancel')"
            @select-portraits="ids => decide([action], 'select_portraits', null, undefined, ids)" @open-shot="id => openResult({ ...action, segmentId: id, step: 'shots' })" @use-prompt="useQuickPrompt">
            <ul v-if="action.projects?.length" class="creative-agent-projects">
              <li v-for="project in action.projects" :key="project.id">
                <RouterLink :to="{ name: 'project-detail', params: { projectId: project.id } }">{{ project.title }}</RouterLink>
              </li>
            </ul>
            <p v-else-if="action.projects" class="creative-agent-empty-projects">暂无项目</p>
            <small v-if="action.characterId && action.status !== 'DONE'">角色档案已保存</small>
            <div v-if="action.photoResearch && (action.photoResearch.page || !action.sourceAsset || !['create_character','character'].includes(action.tool))" class="creative-agent-photo-source">
              <a v-if="action.photoResearch.page" :href="action.photoResearch.page" target="_blank" rel="noopener noreferrer"
                :title="[action.photoResearch.title, action.photoResearch.author, action.photoResearch.license].filter(Boolean).join(' · ')">实拍参考 · {{ action.photoResearch.title }}</a>
              <span v-else>{{ action.photoResearch.status === 'unavailable' ? '实拍检索暂不可用' : '未找到匹配的实拍参考' }}</span>
              <button v-if="action.photoResearch.page && action.status === 'PROPOSED'" type="button" :disabled="busy"
                aria-label="移除实拍参考" title="移除实拍参考"
                @click="decide([action], 'remove_reference', null, 'public')"><WorkbenchIcon name="close" /></button>
            </div>
            <p v-if="action.error" class="creative-agent-error">{{ action.error }}</p>
            <button v-if="action.asset?.mediaType === 'image'" class="creative-agent-result-image" type="button" :aria-label="`查看${action.label}结果`" @click="preview = action.asset">
              <img :src="action.asset.url" alt="" loading="lazy" />
            </button>
            <video v-if="action.asset?.mediaType === 'video'" :src="action.asset.url" controls playsinline preload="metadata"></video>
            <details v-if="action.continuityReview?.note" class="agent-continuity-review" :open="action.continuityReview.status === 'mismatch'">
              <summary>{{ { consistent:'画面衔接', mismatch:'接戏偏差', uncertain:'接戏待核对' }[action.continuityReview.status] }}</summary>
              <p>{{ action.continuityReview.note }}</p>
            </details>
            <small v-else-if="action.continuityReview?.status === 'pending'" role="status">正在审看接戏</small>
            <footer v-if="action.status === 'RUNNING' && action.episodeId">
              <button type="button" @click="openResult(action)">打开工作台</button>
            </footer>
            <footer v-else-if="action.status === 'DONE' && action.canReview && !action.reviewStatus" class="creative-agent-review-actions">
              <button type="button" class="creative-agent-reject" :disabled="busy" @click="decide([action], 'reject')">拒绝</button>
              <button class="primary" type="button" :disabled="busy" @click="decide([action], 'accept')">{{ action.tool === 'post_shot' ? '采用后期版' : action.candidateOnly ? '采用试拍版' : action.destination === 'episode_cover' ? '接受为封面' : '接受' }}</button>
            </footer>
            <footer v-else-if="action.retryToken">
              <button v-if="action.episodeId" type="button" @click="openResult(action)">打开工作台</button>
              <button v-if="action.characterId && action.reviewStatus !== 'REJECTED'" type="button" @click="openResult(action)">打开角色设定</button>
              <button class="primary" type="button" :disabled="busy" @click="decide([action], 'retry')">{{ confirming === action.id ? '正在重试…' : '重试' }}</button>
            </footer>
            <footer v-else-if="action.status === 'DONE' && action.reviewStatus !== 'REJECTED' && (action.episodeId || action.asset?.id)">
              <button v-if="action.tool === 'image' && action.episodeId && action.asset?.id && !action.coverId" type="button"
                :disabled="busy" @click="decide([action], 'use_cover')">{{ action.destination === 'episode_cover' ? '接受为封面' : '设为封面' }}</button>
              <button v-if="action.asset?.mediaType === 'image' && action.asset.id" type="button" @click="openCreativeAgent({ ...action.asset, label: action.label })">引用这张图</button>
              <button v-if="action.episodeId" type="button" @click="openResult(action)">打开工作台</button>
            </footer>
          </CreativeAgentTaskCard>
          <footer v-if="proposals(message).length > 1 || confirming === message.id" class="creative-agent-confirm-all">
            <button class="primary" type="button" :disabled="busy" @click="decide(proposals(message), 'confirm', message.id)">{{ confirming === message.id ? '正在提交…' : '全部确认' }}</button>
          </footer>
          <footer v-else-if="pendingReviews(message).length > 1" class="creative-agent-confirm-all">
            <button type="button" class="creative-agent-reject" :disabled="busy" @click="decide(pendingReviews(message), 'reject', `reject-${message.id}`)">全部拒绝</button>
            <button class="primary" type="button" :disabled="busy" @click="decide(pendingReviews(message), 'accept', `accept-${message.id}`)">全部接受</button>
          </footer>
        </article>
        <article v-if="optimistic" class="creative-agent-message is-user">
          <div v-if="optimistic.attachments?.length" class="creative-agent-attachment-list">
            <img v-for="att in optimistic.attachments" :key="att.id || att.url" class="creative-agent-pending-image" :src="att.url" alt="" />
          </div>
          <p>{{ optimistic.text }}</p>
        </article>
        <p v-if="creativeAgentHandoff?.status === 'submitting'" class="agent-task-handoff agent-task-running" role="status">
          <span class="agent-task-spinner" aria-hidden="true"></span>正在提交创作任务
        </p>
        <p v-else-if="creativeAgentHandoff?.status === 'failed'" class="agent-task-handoff creative-agent-error" role="alert">{{ creativeAgentHandoff.error }}</p>
        <p v-if="sending" class="creative-agent-thinking" role="status">
          正在思考<span class="creative-agent-thinking-dots" aria-hidden="true"><span v-for="dot in 3" :key="dot"></span></span>
        </p>
      </div>
      <div v-if="feedback" class="creative-agent-feedback" role="alert">
        <p class="creative-agent-error">{{ feedback }}</p>
        <div class="creative-agent-feedback-actions">
          <button v-if="retryableSend" class="creative-agent-retry" type="button" :disabled="busy || uploading" @click="submitMessage(retryableSend)">重试</button>
          <button v-if="(feedback || creativeAgentHandoff?.error || '').includes('AI 接口')" class="ai-settings-link" type="button" @click="openAiSettings">打开 AI 接口</button>
        </div>
      </div>
      <div id="agent-home-intake" class="agent-home-intake"></div>
      <form class="creative-agent-composer" @submit.prevent="send">
        <div v-if="creativeAgentAttachments.length" class="creative-agent-attachments">
          <div v-for="att in creativeAgentAttachments" :key="att.id" class="creative-agent-attachment">
            <img :src="att.url" alt="" /><span :title="att.label">{{ att.label }}</span>
            <button type="button" aria-label="移除参考图" @click="removeAttachment(att.id)"><WorkbenchIcon name="close" /></button>
          </div>
        </div>
        <textarea ref="composer" v-model="entry" rows="2" placeholder="输入创作要求，或拖入参考图…" aria-label="输入创作要求"
          @change="entry = $event.target.value" @paste="paste" @keydown.enter="submitOnEnter"></textarea>
        <footer>
          <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden @change="chooseFile" />
          <div ref="addMenuWrap" class="creative-agent-add-wrap">
            <button type="button" :disabled="uploading" aria-label="添加参考图" title="添加参考图"
              aria-haspopup="menu" :aria-expanded="addMenuOpen" @click="addMenuOpen = !addMenuOpen">
              <WorkbenchIcon name="plus" />
            </button>
            <div v-if="addMenuOpen" class="creative-agent-add-menu" role="menu" aria-label="添加参考图方式">
              <button type="button" role="menuitem" @click="openLocalUpload"><WorkbenchIcon name="upload" /><span>从本地上传</span></button>
              <button type="button" role="menuitem" @click="openLibraryPicker"><WorkbenchIcon name="image" /><span>从资料库选择</span></button>
            </div>
          </div>
          <StorySelect v-model="confirmationMode" class="creative-agent-confirmation-mode" aria-label="确认方式"
            :options="confirmationModes" :disabled="busy" :menu-min-width="106" @keydown.esc.stop />
          <div ref="contextMeter" class="creative-agent-context-meter" :class="{ 'is-open': contextPinned }">
            <div class="creative-agent-context-popover" role="region" aria-label="上下文占用详情">
              <div class="creative-agent-context-card">
                <div class="creative-agent-context-head">
                  <span>上下文</span>
                  <strong>{{ contextPercentLabel }}</strong>
                </div>
                <div class="creative-agent-context-bar" aria-hidden="true">
                  <span :class="contextToneClass" :style="{ width: `${contextRawPercent}%` }"></span>
                </div>
                <p class="creative-agent-context-tokens">{{ contextUsageLabel }} {{ contextUsedTokens.toLocaleString('zh-CN') }} / {{ formatTokenCount(contextMaxTokens) }} tokens</p>
                <p v-if="chat?.contextUsage?.planner?.totalRequests > 1" class="creative-agent-context-tokens">整轮已报输入 {{ chat.contextUsage.planner.inputTokens.toLocaleString() }} · {{ chat.contextUsage.planner.requests }}/{{ chat.contextUsage.planner.totalRequests }} 次</p>
                <p v-if="chat?.contextUsage?.cache" class="creative-agent-context-tokens">规划缓存命中 {{ chat.contextUsage.cache.cachedTokens.toLocaleString() }} / {{ chat.contextUsage.cache.inputTokens.toLocaleString() }} · 已统计 {{ chat.contextUsage.cache.requests }}/{{ chat.contextUsage.cache.totalRequests }} 次</p>
                <p v-if="chat?.contextUsage?.historyCount != null" class="creative-agent-context-tokens">历史消息 {{ chat.contextUsage.historyCount }} 条 · 图片 {{ chat.contextUsage.imageCount }} 张</p>
                <p v-if="context?.label" class="creative-agent-context-workspace" :title="context.label">{{ context.label }}</p>
                <div v-if="chat?.messages?.length || chat?.contextSummary" class="creative-agent-context-memory" :aria-busy="compacting">
                  <span aria-live="polite">{{ chat?.contextSummary ? `已压缩 ${chat.contextSummary.messageCount} 条消息` : '保留最近 10 条' }}</span>
                  <button type="button" :disabled="busy || uploading || !chat?.compactableMessages" @click="compactChat">{{ compacting ? '压缩中…' : '压缩对话' }}</button>
                </div>
              </div>
            </div>
            <button type="button" class="creative-agent-context-trigger" :class="contextToneClass"
              :aria-label="`上下文 ${contextPercentLabel}`" :aria-expanded="contextPinned" @click="toggleContextPopover">
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
                <circle class="creative-agent-context-track" cx="10" cy="10" :r="ringRadius" />
                <circle class="creative-agent-context-progress" cx="10" cy="10" :r="ringRadius"
                  :stroke-dasharray="ringCircumference" :stroke-dashoffset="ringDashOffset" />
              </svg>
            </button>
          </div>
          <button class="primary creative-agent-send" type="submit" :disabled="busy || uploading || !entry.trim()" aria-label="发送" title="发送"><WorkbenchIcon name="arrowUp" /></button>
        </footer>
      </form>
    </aside>
    <WorkbenchOverlay v-if="libraryPickerOpen" title="从资料库选择参考图" width="820px" @close="libraryPickerOpen = false">
      <FrameLibraryGrid picker-category="frame" :project-id="context?.projectId || ''" @select="selectLibraryReference" />
      <template #footer>
        <button type="button" @click="libraryPickerOpen = false">关闭</button>
      </template>
    </WorkbenchOverlay>
    <ImagePreviewModal v-if="preview" :src="preview.url" @close="preview = null" />
  </Teleport>
</template>
