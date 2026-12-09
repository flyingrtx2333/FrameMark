<script setup>
import { computed, ref, useId, watch } from 'vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { useDialogFocus } from '@/composables/useDialogFocus.js'
import { styleLabel } from '@/utils/labels.js'

const props = defineProps({
  versions: { type: Array, required: true },
  selectedId: { type: String, default: '' },
  profile: { type: Object, default: () => ({}) },
  busy: Boolean,
})
const emit = defineEmits(['select', 'close'])
const panel = ref(null)
const titleId = useId()
const search = ref('')
const category = ref('all')
const categories = [
  { key: 'mine', label: '我的风格' },
  { key: 'all', label: '全部' },
  { key: 'favorites', label: '收藏' },
  { key: 'real', label: '真人' },
  { key: '3d', label: '3D' },
  { key: '2d', label: '2D' },
  { key: 'anime', label: '日漫' },
]
const favoritesKey = computed(() => `story-style-favorites:${props.profile.tenant_id || ''}:${props.profile.id || ''}`)
const favorites = ref([])
watch(favoritesKey, (key) => {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '[]')
    favorites.value = Array.isArray(saved) ? saved : []
  } catch {
    favorites.value = []
  }
}, { immediate: true })

function toggleFavorite(id) {
  favorites.value = favorites.value.includes(id)
    ? favorites.value.filter((value) => value !== id)
    : [...favorites.value, id]
  try { localStorage.setItem(favoritesKey.value, JSON.stringify(favorites.value)) } catch {}
}

const query = computed(() => search.value.trim().toLocaleLowerCase('zh-CN'))
const filteredVersions = computed(() => props.versions.filter((version) => {
  if (category.value === 'mine' && version.isPreset) return false
  if (category.value === 'favorites' && !favorites.value.includes(version.id)) return false
  if (['real', '3d', '2d'].includes(category.value) && version.category !== category.value) return false
  if (category.value === 'anime' && version.family !== 'anime') return false
  return !query.value || [
    version.styleName,
    version.family === 'anime' ? '日漫 日系动画 日本动画 anime' : '',
    version.styleDescription,
    version.prompt,
    styleLabel(version.preset_key),
    `第 ${version.version_no} 版`,
  ].some((value) => String(value || '').toLocaleLowerCase('zh-CN').includes(query.value))
}))
const showNoStyle = computed(() => category.value === 'all' && !query.value)

function close() {
  if (!props.busy) emit('close')
}

const onKeydown = useDialogFocus(panel, { close, busy: () => props.busy })
</script>

<template>
  <Teleport to="body">
    <div class="cost-modal style-picker-modal" @keydown="onKeydown">
      <div class="cost-modal__backdrop" aria-hidden="true" @click="close"></div>
      <section ref="panel" tabindex="-1" role="dialog" aria-modal="true" :aria-labelledby="titleId">
        <h2 :id="titleId" class="sr-only">选择风格</h2>
        <header class="wb-style-picker-toolbar">
          <nav aria-label="风格分类">
            <button v-for="item in categories" :key="item.key" :class="{ active: category === item.key }" :aria-pressed="category === item.key" type="button" @click="category = item.key">{{ item.label }}</button>
          </nav>
          <label class="role-picker-search"><span aria-hidden="true"></span><input v-model="search" type="search" autocomplete="off" placeholder="搜索风格" aria-label="搜索风格" /></label>
          <button :disabled="busy" type="button" aria-label="关闭风格选择" @click="close"><WorkbenchIcon name="close" /></button>
        </header>
        <div v-if="filteredVersions.length || showNoStyle" class="wb-style-picker-grid">
          <article v-for="version in filteredVersions" :key="version.id" :class="{ active: selectedId === version.id }">
            <button class="wb-style-picker-select" :disabled="busy" :aria-pressed="selectedId === version.id" type="button" :aria-label="`选择${version.styleName}`" @click="emit('select', version.id)">
              <img v-if="version.reference_url" :src="version.reference_url" alt="" loading="lazy" decoding="async" />
              <WorkbenchIcon v-else name="image" />
              <strong :title="version.styleName">{{ version.styleName }}</strong>
            </button>
            <button class="wb-style-picker-favorite" type="button" :aria-label="`${favorites.includes(version.id) ? '取消收藏' : '收藏'}${version.styleName}`" :aria-pressed="favorites.includes(version.id)" @click="toggleFavorite(version.id)"><WorkbenchIcon name="star" /></button>
          </article>
          <article v-if="showNoStyle" :class="{ active: !selectedId }">
            <button class="wb-style-picker-select" :disabled="busy" :aria-pressed="!selectedId" type="button" @click="emit('select', '')"><WorkbenchIcon name="close" /><strong>不使用风格</strong></button>
          </article>
        </div>
        <div v-else class="role-picker-empty">{{ versions.length ? '没有找到匹配的风格' : '风格库暂无可用风格' }}</div>
      </section>
    </div>
  </Teleport>
</template>
