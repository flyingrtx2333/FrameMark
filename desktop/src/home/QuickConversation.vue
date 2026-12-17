<script setup>
import { computed, nextTick, ref, toRef, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { formatSeconds } from '@/utils/labels.js'
import { useVisiblePoll } from '@/composables/previewVisibility.js'
import { orderQuickConversationVideos, upsertQuickConversationVideo, quickConversationRequestAssets } from '@/utils/quickConversation.js'
import QuickConversationVideo from '@/components/QuickConversationVideo.vue'
import QuickVideoProgress from '@/components/QuickVideoProgress.vue'

const props = defineProps({ active:Boolean, busy:Boolean })
const emit = defineEmits(['reference','running','error'])
const active = toRef(props, 'active')
const quickVideo = ref(null)
const quickConversationVideos = ref([])
const quickConversation = ref(null)
const quickConversationLoaded = ref(false)
const quickConversationLoadingOlder = ref(false)
const quickConversationHasMore = ref(false)
const quickConversationCursor = ref(null)
const quickVideoActive = computed(() => ['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(String(quickVideo.value?.status || '')))
const quickConversationEmpty = computed(() => !quickConversationVideos.value.length)
const showQuickWelcome = computed(() => quickConversationEmpty.value && (!active.value || quickConversationLoaded.value))
const { schedule: queueQuickPoll, stop: stopQuickPolling } = useVisiblePoll(refreshQuickVideo, 4000)
watch(quickVideoActive, value => emit('running', value))

function quickVideoStatusLabel(video = quickVideo.value) {
  const status = String(video?.status || '')
  if (status === 'SUCCEEDED') return '视频已生成'
  if (status === 'FAILED') return '生成失败'
  if (status === 'QUEUED') return '正在排队'
  if (status === 'RUNNING') return '正在生成视频'
  return '正在准备视频任务'
}

function quickVideoPrompt(video) {
  return String(video?.original_prompt_snapshot || video?.originalPrompt || video?.prompt_snapshot || video?.prompt || '').trim()
}

function quickVideoMeta(video) {
  return [
    video?.model_name,
    video?.duration_seconds ? `${formatSeconds(video.duration_seconds)} 秒` : '',
    video?.resolution ? String(video.resolution).toUpperCase() : '',
    video?.aspect_ratio,
  ].filter(Boolean)
}

function scrollQuickConversation() {
  nextTick(() => {
    if (quickConversation.value) quickConversation.value.scrollTop = quickConversation.value.scrollHeight
  })
}

function mergeQuickConversationVideo(video) {
  const container = quickConversation.value
  const previousHeight = container?.scrollHeight || 0
  const wasNearBottom = !container || previousHeight - container.clientHeight - container.scrollTop <= 48
  quickConversationVideos.value = upsertQuickConversationVideo(quickConversationVideos.value, video)
  if (wasNearBottom) {
    nextTick(() => {
      const current = quickConversation.value
      if (current && Math.abs(current.scrollHeight - previousHeight) > 1) current.scrollTop = current.scrollHeight
    })
  }
}

function scheduleQuickPolling() {
  if (active.value && quickVideoActive.value && quickVideo.value?.id) queueQuickPoll()
  else stopQuickPolling()
}

let refreshing = false
async function refreshQuickVideo() {
  const id = quickVideo.value?.id
  if (!id || refreshing) return
  refreshing = true
  try {
    const previousStatus = String(quickVideo.value.status || '')
    const current = await storyApi.quickVideo(id)
    if (!active.value || quickVideo.value?.id !== id) return
    quickVideo.value = current
    mergeQuickConversationVideo(quickVideo.value)
    if (String(quickVideo.value.status || '') !== previousStatus) {
      window.dispatchEvent(new CustomEvent('story:quick-videos-updated'))
    }
    if (quickVideo.value.status === 'FAILED') emit('error', quickVideo.value.error_message || '视频生成失败')
  } catch (requestError) {
    emit('error', requestError.message)
  } finally {
    refreshing = false
    scheduleQuickPolling()
  }
}

let fetchingLatest = false
async function loadLatestQuickVideo() {
  if (!active.value || fetchingLatest) return
  fetchingLatest = true
  try {
    const page = await storyApi.quickVideoConversation({ limit: 1 })
    const videos = Array.isArray(page?.items) ? page.items : []
    quickConversationVideos.value = orderQuickConversationVideos(videos)
    quickConversationHasMore.value = Boolean(page?.has_more)
    quickConversationCursor.value = page?.next_cursor || null
    scrollQuickConversation()
    const latest = videos?.[0] || null
    if (!latest) return
    quickVideo.value = latest
    scheduleQuickPolling()
  } catch (error) {
    emit('error', error.message)
  } finally {
    fetchingLatest = false
    quickConversationLoaded.value = true
  }
}

async function loadOlderQuickVideos() {
  if (!active.value || quickConversationLoadingOlder.value || !quickConversationHasMore.value || !quickConversationCursor.value) return
  const container = quickConversation.value
  const previousHeight = container?.scrollHeight || 0
  const previousTop = container?.scrollTop || 0
  quickConversationLoadingOlder.value = true
  try {
    const page = await storyApi.quickVideoConversation({ limit: 3, cursor: quickConversationCursor.value })
    const olderVideos = Array.isArray(page?.items) ? page.items : []
    quickConversationVideos.value = orderQuickConversationVideos([...olderVideos, ...quickConversationVideos.value])
    quickConversationHasMore.value = Boolean(page?.has_more)
    quickConversationCursor.value = page?.next_cursor || null
    await nextTick()
    if (container) container.scrollTop = Math.max(0, container.scrollHeight - previousHeight + previousTop)
  } catch (requestError) {
    emit('error', requestError.message)
  } finally {
    quickConversationLoadingOlder.value = false
  }
}

function onQuickConversationScroll() {
  if ((quickConversation.value?.scrollTop || 0) <= 48) void loadOlderQuickVideos()
}


watch(active, visible => {
  if (!visible) stopQuickPolling()
  else if (!quickConversationLoaded.value) void loadLatestQuickVideo()
  else if (quickVideoActive.value) void refreshQuickVideo()
}, { immediate:true })
</script>

<template>
  <section ref="quickConversation" class="story-quick-chat" aria-label="快速生成对话" aria-live="polite" @scroll.passive="onQuickConversationScroll">
    <div v-if="quickConversationVideos.length && quickConversationHasMore" class="story-quick-chat-history-loader">
      <button type="button" :disabled="quickConversationLoadingOlder" @click="loadOlderQuickVideos">
        <i v-if="quickConversationLoadingOlder"></i>
        <span>{{ quickConversationLoadingOlder ? '读取中' : '加载更早记录' }}</span>
      </button>
    </div>
    <article v-if="showQuickWelcome" class="story-quick-chat-message is-assistant is-welcome">
      <div>
        <strong>这一幕，想拍什么？</strong>
      </div>
    </article>

    <template v-for="video in quickConversationVideos" :key="video.id">
      <article class="story-quick-chat-message is-user">
        <div>
          <section v-if="quickConversationRequestAssets(video).length" class="story-quick-chat-request-assets" aria-label="本次请求参考素材">
            <header><strong>参考素材</strong><small>{{ quickConversationRequestAssets(video).length }} 项</small></header>
            <div>
              <a v-for="(asset, index) in quickConversationRequestAssets(video)" :key="`${asset.id}-${index}`" :href="asset.url" target="_blank" rel="noopener noreferrer" :title="`查看${asset.typeLabel}：${asset.label}`">
                <img v-if="asset.mediaType === 'image'" :src="asset.url" :alt="asset.label" loading="lazy" decoding="async" />
                <video v-else-if="asset.mediaType === 'video'" :src="asset.url" muted playsinline preload="metadata"></video>
                <span v-else class="story-quick-chat-request-assets__audio" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13M9 8l11-2" /><ellipse cx="6" cy="18" rx="3" ry="2" /><ellipse cx="17" cy="16" rx="3" ry="2" /></svg>
                </span>
                <span><small>{{ asset.typeLabel }}</small><strong>{{ asset.label }}</strong><em v-if="asset.durationSeconds">{{ formatSeconds(asset.durationSeconds) }} 秒</em></span>
              </a>
            </div>
          </section>
          <p>{{ quickVideoPrompt(video) }}</p>
          <span v-if="quickVideoMeta(video).length">{{ quickVideoMeta(video).join(' · ') }}</span>
        </div>
      </article>
      <article class="story-quick-chat-message is-assistant">
        <span class="story-quick-chat-avatar" aria-hidden="true">✦</span>
        <div class="story-quick-chat-reply">
          <div v-if="['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'].includes(String(video.status || ''))" class="story-quick-chat-processing">
            <header><i></i><strong>{{ quickVideoStatusLabel(video) }}</strong></header>
            <QuickVideoProgress :video="video" />
          </div>
          <QuickConversationVideo v-else-if="video.status === 'SUCCEEDED' && video.output_url" :video="video" :disabled="busy || quickVideoActive" @reference-tail="emit('reference', $event)" />
          <div v-else class="story-quick-chat-failed">
            <strong>{{ quickVideoStatusLabel(video) }}</strong>
            <span>{{ video.error_message || '请调整描述后重试' }}</span>
          </div>
        </div>
      </article>
    </template>


  </section>
</template>
