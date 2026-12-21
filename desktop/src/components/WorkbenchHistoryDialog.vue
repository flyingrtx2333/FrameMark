<script setup>
import { computed } from 'vue'
import { shotNumbers, shotSceneKey } from '../../desktop/shot-numbers.mjs'
import { formatSeconds } from '@/utils/labels.js'
import WorkbenchIcon from './WorkbenchIcon.vue'
import WorkbenchOverlay from './WorkbenchOverlay.vue'

const props = defineProps({ wb: { type: Object, required: true } })
const titles = {
  script: '场次历史版本',
  shots: '分镜历史版本',
  film: '剪辑历史版本',
  assets: '素材历史版本',
  canvas: '画布历史版本',
}
const title = computed(() => titles[props.wb.historyScope] || '历史版本')
const historyItems = computed(() => [...(props.wb.history || [])].reverse())
const preview = computed(() => props.wb.historyPreview)
const historyFilm = computed(() => preview.value?.workbench?.data?.film || preview.value?.data?.document?.data?.film || preview.value?.snapshot?.film)
const historySegments = computed(() => preview.value?.data?.segments || preview.value?.snapshot?.segments || [])
const historyLabels = computed(() => shotNumbers(historySegments.value))
const sceneGroups = computed(() => {
  const labels = historyLabels.value
  const groups = []
  for (const item of historySegments.value) {
    const key = shotSceneKey(item)
    let group = groups.find((entry) => entry.key === key)
    if (!group) {
      group = { key, index: groups.length + 1, name: item.location || '', shots: [] }
      groups.push(group)
    }
    group.shots.push({ id: item.id, label: labels.get(item.id) || '', item })
  }
  return groups
})
const totalDuration = computed(() => historySegments.value.reduce((sum, item) => sum + Number(item.duration_seconds || 0), 0))
const scriptText = computed(() => preview.value?.script || preview.value?.content || '')
const scriptStats = computed(() => {
  const text = scriptText.value
  return {
    chars: text.replace(/\s+/g, '').length,
    lines: text.split(/\r?\n/).filter((line) => line.trim()).length,
  }
})
const stats = computed(() => {
  if (props.wb.historyScope === 'script') {
    return [
      { label: '字数', value: formatCount(scriptStats.value.chars) },
      { label: '段落', value: formatCount(scriptStats.value.lines) },
    ]
  }
  if (props.wb.historyScope === 'film') {
    const clips = historyFilm.value?.clips || []
    const duration = clips.reduce((sum, clip) => sum + Math.max(0, Number(clip.end || 0) - Number(clip.start || 0)), 0)
    return [
      { label: '片段', value: formatCount(clips.length) },
      { label: '总时长', value: `${formatSeconds(duration)}s` },
      { label: '画幅', value: historyFilm.value?.ratio || '默认' },
    ]
  }
  if (props.wb.historyScope === 'shots') {
    return [
      { label: '镜头', value: formatCount(historySegments.value.length) },
      { label: '总时长', value: `${formatSeconds(totalDuration.value)}s` },
      { label: '场次', value: formatCount(sceneGroups.value.length) },
    ]
  }
  return []
})
const previewTitle = computed(() => preview.value?.label || `第 ${preview.value?.version_no ?? '?'} 版`)

function formatCount(value) {
  return Number(value || 0).toLocaleString('zh-CN')
}

function pad(value) {
  return String(value).padStart(2, '0')
}

function formatHistoryTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value || '')
  const now = new Date()
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  if (sameDay) return `今天 ${time}`
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate()) {
    return `昨天 ${time}`
  }
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`
}

function formatFullTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value || '')
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(date)
}
</script>

<template>
  <WorkbenchOverlay v-if="wb.modal === 'history'" :title="title" kind="drawer" width="min(1080px, 94vw)" @close="wb.close">
    <div class="wb-history-shell">
      <div v-if="wb.historyLoading" class="wb-history-state" role="status">
        <i class="wb-history-spinner" aria-hidden="true"></i>
        <span>正在加载历史版本…</span>
      </div>
      <div v-else-if="!historyItems.length" class="wb-history-state">
        <WorkbenchIcon name="history" />
        <strong>暂无历史版本</strong>
        <span>生成或调整内容后，旧版本会自动保存在这里。</span>
      </div>
      <div v-else class="wb-history-layout">
        <aside class="wb-history-side">
          <header class="wb-history-side__head">
            <strong>{{ historyItems.length }} 个版本</strong>
            <span>最新在前</span>
          </header>
          <nav class="wb-history-list" aria-label="历史版本列表">
            <button
              v-for="(item, index) in historyItems"
              :key="item.id"
              type="button"
              class="wb-history-item"
              :class="{ active: wb.historyPreview?.id === item.id }"
              :aria-current="wb.historyPreview?.id === item.id ? 'true' : undefined"
              @click="wb.previewHistory(item)"
            >
              <i class="wb-history-item__dot" aria-hidden="true"></i>
              <span class="wb-history-item__body">
                <span class="wb-history-item__meta">
                  <em v-if="item.version_no != null">V{{ item.version_no }}</em>
                  <span v-if="index === 0" class="wb-history-item__latest">最新</span>
                </span>
                <strong :title="item.label || `第 ${item.version_no} 版`">{{ item.label || `第 ${item.version_no} 版` }}</strong>
                <time :datetime="item.created_at">{{ formatHistoryTime(item.created_at) }}</time>
              </span>
            </button>
          </nav>
        </aside>

        <section class="wb-history-preview" aria-live="polite">
          <div v-if="wb.historyPreviewLoading" class="wb-history-preview__empty is-loading" role="status">
            <i class="wb-history-spinner" aria-hidden="true"></i>
            <span>正在读取版本内容…</span>
          </div>
          <template v-else-if="preview">
            <header class="wb-history-preview__head">
              <div class="wb-history-preview__title">
                <span class="wb-history-preview__eyebrow">{{ title }}</span>
                <h3>{{ previewTitle }}</h3>
                <p>{{ formatFullTime(preview.created_at) }}</p>
              </div>
              <dl v-if="stats.length" class="wb-history-stats">
                <div v-for="stat in stats" :key="stat.label">
                  <dt>{{ stat.label }}</dt>
                  <dd>{{ stat.value }}</dd>
                </div>
              </dl>
            </header>

            <div class="wb-history-preview__body">
              <pre v-if="wb.historyScope === 'script'" class="wb-history-script">{{ scriptText || '（空剧本）' }}</pre>
              <div v-else-if="wb.historyScope === 'film'" class="wb-revision-film">
                <div class="wb-revision-film__head">
                  <strong>{{ historyFilm?.ratio || '默认画幅' }}</strong>
                  <span>剪辑快照</span>
                </div>
                <p v-if="historyFilm?.text">{{ historyFilm.text }}</p>
                <ol v-if="historyFilm?.clips?.length">
                  <li v-for="(clip, index) in historyFilm.clips" :key="clip.id || index">
                    <em>{{ index + 1 }}</em>
                    <strong>片段 {{ index + 1 }}</strong>
                    <span>{{ formatSeconds(clip.start) }}—{{ formatSeconds(clip.end) }} 秒</span>
                  </li>
                </ol>
                <div v-else class="wb-history-preview__empty is-inline">此版本没有剪辑片段</div>
              </div>
              <div v-else-if="sceneGroups.length" class="wb-revision-shots">
                <section v-for="group in sceneGroups" :key="group.key" class="wb-revision-scene">
                  <header class="wb-revision-scene__head">
                    <strong>第 {{ group.index }} 场</strong>
                    <span v-if="group.name">{{ group.name }}</span>
                    <span>{{ group.shots.length }} 个镜头</span>
                  </header>
                  <article v-for="entry in group.shots" :key="entry.id" class="wb-revision-shot">
                    <header>
                      <strong class="wb-revision-shot__no">镜头 {{ entry.label }}</strong>
                      <span class="wb-revision-shot__duration">{{ formatSeconds(entry.item.duration_seconds) }}s</span>
                      <span v-if="entry.item.location && entry.item.location !== group.name" class="wb-revision-shot__place" :title="entry.item.location">{{ entry.item.location }}</span>
                    </header>
                    <p>{{ entry.item.video_prompt || '（未填写分镜脚本）' }}</p>
                  </article>
                </section>
              </div>
              <div v-else class="wb-history-preview__empty is-inline">此版本没有可预览的内容</div>
            </div>

            <footer class="wb-history-preview__foot">
              <span>恢复前会自动备份当前版本</span>
              <button class="primary" type="button" :disabled="wb.busy" @click="wb.restoreHistory(preview)">恢复此版本</button>
            </footer>
          </template>
          <div v-else class="wb-history-preview__empty">
            <WorkbenchIcon name="history" />
            <strong>选择一个历史版本</strong>
            <span>左侧选择后在这里预览当时的内容</span>
          </div>
        </section>
      </div>
      <p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p>
    </div>
  </WorkbenchOverlay>
</template>
