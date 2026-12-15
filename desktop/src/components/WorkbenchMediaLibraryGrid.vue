<script setup>
import WorkbenchIcon from './WorkbenchIcon.vue'
import AssetFavoriteButton from './AssetFavoriteButton.vue'
import { libraryFavoriteId } from '@/composables/assetFavorites.js'

const props = defineProps({
  wb: { type: Object, required: true },
  items: { type: Array, default: () => [] },
  kind: { type: String, required: true }, // 'frame' | 'video'
  shots: { type: Array, default: () => [] },
  currentShot: { type: Object, default: null },
  episodeId: { type: String, default: '' },
  loading: Boolean,
  more: Boolean,
  favoritesOnly: Boolean,
  busy: Boolean,
})

const emit = defineEmits(['more', 'preview', 'reference', 'locate', 'edit'])

function menuKey(item) {
  return `media-lib-ref-${props.kind}-${item.id}`
}

function shotLabel(shot) {
  return props.wb.shotLabel ? props.wb.shotLabel(shot) : String(shot.segment_index || '')
}

function hasLocalShot(item) {
  return Boolean(item.segment_id && props.shots.some(shot => shot.id === item.segment_id))
}

function cardTitle(item) {
  const matched = item.segment_id ? props.shots.find(shot => shot.id === item.segment_id) : null
  const label = matched ? shotLabel(matched) : (item.shot_label || item.segment_index || '')
  if (props.kind === 'video') {
    if (label) return `镜头 ${label} · V${item.version_no || 1}`
    return item.label || '历史视频'
  }
  return item.title || (label ? `镜头 ${label} · 分镜图` : '分镜图')
}

function cardSub(item) {
  const parts = []
  if (props.kind === 'video' && item.model_name) parts.push(item.model_name)
  if (item.location) parts.push(item.location)
  else if (item.project_title) parts.push(item.project_title)
  return parts.join(' · ')
}

function formatDuration(seconds) {
  const value = Number(seconds || 0)
  if (!value) return ''
  return `${Math.round(value * 10) / 10}s`
}

function chooseTargetShot(item, shot) {
  props.wb.menu = ''
  emit('reference', { item, shot })
}
</script>

<template>
  <p v-if="loading && !items.length" class="wb-media-library-empty" role="status">
    正在读取{{ kind === 'video' ? '历史分镜视频' : '分镜图' }}…
  </p>
  <p v-else-if="!items.length" class="wb-media-library-empty">
    暂无{{ favoritesOnly ? '收藏的' : '' }}{{ kind === 'video' ? '分镜视频' : '分镜图' }}
  </p>
  <div v-else class="wb-asset-grid">
    <article v-for="item in items" :key="`${kind}-${item.id}`" class="wb-asset-card wb-media-card">
      <div class="wb-asset-card-media" :class="{ 'is-video': kind === 'video' }">
        <button class="wb-asset-open" type="button" :aria-label="`预览${cardTitle(item)}`" @click="emit('preview', item)">
          <template v-if="kind === 'video'">
            <video :src="item.url" :poster="item.thumbnail_url || undefined" muted preload="metadata" playsinline />
            <span class="wb-media-play-badge" aria-hidden="true"><WorkbenchIcon name="play" /></span>
          </template>
          <img v-else :src="item.url" :alt="cardTitle(item)" loading="lazy" />
        </button>

        <div class="wb-media-card-badges">
          <span v-if="item.segment_index" class="wb-media-badge">镜头 {{ item.segment_index }}</span>
          <span v-if="kind === 'video' && item.version_no" class="wb-media-badge">V{{ item.version_no }}</span>
          <span v-if="kind === 'video' && formatDuration(item.duration_seconds)" class="wb-media-badge">{{ formatDuration(item.duration_seconds) }}</span>
          <span v-if="item.is_current" class="wb-media-badge is-current">当前</span>
        </div>

        <div class="wb-asset-card-tools">
          <button v-if="kind === 'frame' && item.url" type="button" aria-label="图片编辑" title="图片编辑" @click="emit('edit', item)">
            <WorkbenchIcon name="image" />
          </button>
          <button v-if="hasLocalShot(item)" type="button" aria-label="前往该分镜" title="前往该分镜" @click="emit('locate', item)">
            <WorkbenchIcon name="expand" />
          </button>
        </div>
      </div>

      <footer class="wb-media-card-footer">
        <div class="wb-media-card-meta">
          <strong :title="cardTitle(item)">{{ cardTitle(item) }}</strong>
          <small v-if="cardSub(item)" :title="cardSub(item)">{{ cardSub(item) }}</small>
        </div>

        <AssetFavoriteButton :kind="kind" :asset-id="libraryFavoriteId(item)" :title="cardTitle(item)" />
        <div v-if="shots.length" class="wb-media-ref-wrap" data-wb-menu>
          <button
            class="wb-media-ref-btn"
            type="button"
            :disabled="busy"
            :aria-expanded="wb.menu === menuKey(item)"
            @click="wb.toggleMenu(menuKey(item))"
          >
            <WorkbenchIcon name="plus" />
            <span>引用</span>
          </button>
          <div v-if="wb.menu === menuKey(item)" class="wb-dropdown wb-media-ref-menu" role="menu" aria-label="选择引用到的分镜">
            <button
              v-if="currentShot"
              type="button"
              role="menuitem"
              class="is-primary"
              @click="chooseTargetShot(item, currentShot)"
            >
              引用到当前镜头（镜头 {{ shotLabel(currentShot) }}）
            </button>
            <div v-if="currentShot && shots.length > 1" class="wb-media-ref-divider" role="separator" />
            <button
              v-for="shot in shots"
              :key="shot.id"
              type="button"
              role="menuitem"
              @click="chooseTargetShot(item, shot)"
            >
              镜头 {{ shotLabel(shot) }}{{ shot.location ? ` · ${shot.location}` : '' }}
            </button>
          </div>
        </div>
      </footer>
    </article>
    <button v-if="more" type="button" :disabled="loading" @click="emit('more')">加载更多</button>
  </div>
</template>
