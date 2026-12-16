<script setup>
import { computed, nextTick, onBeforeUnmount, ref, useId } from 'vue'
import { storyApi } from '@/api/story.js'
import { episodeStatus, episodeTitle } from '@/home/episodeLabels.js'
import { useProjectCover } from '@/home/useProjectCover.js'
import WorkbenchIcon from './WorkbenchIcon.vue'

const props = defineProps({ episode: { type:Object, required:true } })
const emit = defineEmits(['select'])
const { projectCoverImage, markProjectMediaFailed } = useProjectCover()
const panelId = useId()
const panel = ref(null)
const trigger = ref(null)
const open = ref(false)
const rows = ref([])
const saving = ref('')
const error = ref('')
let sequence = 0
const currentCover = computed(() => {
  const { segments = [], cover_posters = [] } = props.episode
  return projectCoverImage({
    cover_url:cover_posters.find(item => item.url)?.url,
    auto_cover:{
      video:segments.find(item => item.video?.output_url)?.video,
      frame_url:segments.find(item => item.frame_url)?.frame_url,
    },
  })
})
const lengths = computed(() => new Map(props.episode.project.episodes.map(item => [item.id, Math.round(item.planned_duration_seconds * 10) / 10])))
function position() {
  const rect = trigger.value.getBoundingClientRect()
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - 468))
  panel.value.style.left = left + 'px'
  panel.value.style.top = rect.bottom + 8 + 'px'
  panel.value.style.maxHeight = Math.max(120, Math.min(670, window.innerHeight - rect.bottom - 24)) + 'px'
}

function focusRow(index) {
  const buttons = panel.value.querySelectorAll('.episode-row-open')
  const target = buttons[index] || buttons[0]
  target?.focus({ preventScroll:true })
  target?.scrollIntoView({ block:'nearest' })
}
function move(event) {
  const keys = ['ArrowUp', 'ArrowDown', 'Home', 'End']
  if (!keys.includes(event.key)) return
  event.preventDefault()
  const index = Number(event.target.closest('[data-index]')?.dataset.index || 0)
  const end = rows.value.length - 1
  focusRow(event.key === 'Home' ? 0 : event.key === 'End' ? end
    : Math.max(0, Math.min(end, index + (event.key === 'ArrowDown' ? 1 : -1))))
}

async function toggle(event) {
  open.value = event.newState === 'open'
  const request = ++sequence
  if (!open.value) {
    window.removeEventListener('resize', position)
    return
  }
  position()
  window.addEventListener('resize', position)
  error.value = ''
  rows.value = []
  try {
    const list = await storyApi.episodePicker(props.episode.project_id)
    if (request !== sequence) return
    rows.value = list
    await nextTick()
    if (request === sequence) focusRow(list.findIndex(item => item.id === props.episode.id))
  } catch (err) {
    if (request === sequence) error.value = err.message || '读取剧集失败'
  }
}

function select(item) {
  panel.value.hidePopover()
  trigger.value.focus()
  if (item.id !== props.episode.id) emit('select', item.id)
}
async function toggleCompletion(item) {
  if (saving.value) return
  saving.value = item.id
  error.value = ''
  const completed = item.production_status !== 'COMPLETED'
  try {
    await storyApi.completeEpisode(props.episode.project_id, item.id, completed)
    const row = rows.value.find(row => row.id === item.id)
    if (row) row.production_status = completed ? 'COMPLETED' : 'WORKING'
    window.dispatchEvent(new CustomEvent('story:projects-updated'))
  } catch (err) {
    error.value = err.message || '更新剧集状态失败'
  } finally {
    saving.value = ''
  }
}
onBeforeUnmount(() => {
  sequence++
  window.removeEventListener('resize', position)
})
</script>

<template>
  <div class="episode-picker">
    <button ref="trigger" class="episode-trigger" type="button" :popovertarget="panelId" aria-haspopup="dialog"
      :aria-expanded="open" :aria-label="`切换剧集，当前第${episode.episode_no}集`" :title="episode.title"
      @keydown.down.prevent="panel.showPopover()" @keydown.up.prevent="panel.showPopover()">
      <img v-if="currentCover" :src="currentCover" alt="" @error="markProjectMediaFailed($event.target.getAttribute('src'))" />
      <span>第{{ episode.episode_no }}集</span><WorkbenchIcon name="chevron" />
    </button>
    <Teleport to="body">
      <div :id="panelId" ref="panel" popover="auto" role="dialog" aria-label="选集" class="episode-panel"
        @beforetoggle="toggle" @keydown.stop="move">
        <header><strong>选集</strong><span>共 {{ episode.project.episodes.length }} 集</span></header>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-else-if="!rows.length" role="status">正在读取剧集…</p>
        <div class="episode-list">
          <div v-for="(item,index) in rows" :key="item.id" class="episode-row" :data-index="index"
            :class="{ current:item.id === episode.id }">
            <button type="button" class="episode-row-open" :aria-current="item.id === episode.id ? 'true' : undefined"
              :title="item.title" @click="select(item)">
              <span class="episode-thumb">
                <img v-if="projectCoverImage(item)" :src="projectCoverImage(item)" loading="lazy" alt=""
                  @error="markProjectMediaFailed($event.target.getAttribute('src'))" />
                <span v-else>{{ String(item.episode_no).padStart(2, '0') }}</span>
              </span>
              <span class="episode-info">
                <strong>第{{ item.episode_no }}集<span v-if="episodeTitle(item)"> · {{ episodeTitle(item) }}</span></strong>
                <small>{{ item.segment_count }} 个分镜<template v-if="lengths.get(item.id)"> · {{ lengths.get(item.id) }} 秒</template></small>
              </span>
              <svg v-if="item.id === episode.id" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4 10-10" /></svg>
            </button>
            <button type="button" class="episode-completion" :data-status="item.production_status" :disabled="!!saving"
              :aria-label="`第${item.episode_no}集，${episodeStatus[item.production_status]}，${item.production_status === 'COMPLETED' ? '恢复制作' : '标记完成'}`"
              @click="toggleCompletion(item)">
              <span>{{ episodeStatus[item.production_status] }}</span>
              <span>{{ item.production_status === 'COMPLETED' ? '恢复制作' : '标记完成' }}</span>
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
