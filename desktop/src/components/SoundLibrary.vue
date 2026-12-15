<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { storyApi } from '@/api/story.js'
import { isFavorite } from '@/composables/assetFavorites.js'
import AssetFavoriteButton from './AssetFavoriteButton.vue'
import WorkbenchIcon from './WorkbenchIcon.vue'

const props = defineProps({ episodeId: String, local: Array, playing: Boolean })
const emit = defineEmits(['add', 'preview', 'import'])
const shared = ref(true)
const items = ref([])
const query = ref('')
const category = ref('')
const collection = ref('')
const favorites = ref(false)
const player = ref(null)
const current = ref('')
const progress = ref(0)
const input = ref(null)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const edit = ref(null)
const removing = ref(false)
const categories = computed(() => [...new Set(items.value.map(s => s.category))].sort())
const collections = computed(() => [...new Set(items.value.map(s => s.collection).filter(Boolean))].sort())
const indexed = computed(() => new Set(items.value.map(s => s.url)))
const visible = computed(() => {
  const key = query.value.trim().toLocaleLowerCase()
  return (shared.value ? items.value : props.local || []).filter(item =>
    (!shared.value || ((!favorites.value || isFavorite('sound', item.id))
      && (!category.value || category.value === item.category)
      && (!collection.value || collection.value === item.collection)))
    && [item.name, item.category, item.collection, item.source].join(' ').toLocaleLowerCase().includes(key))
})
function stop() {
  player.value?.pause()
  current.value = ''
  progress.value = 0
}
watch(() => props.playing, value => { if (value) stop() })
watch(visible, rows => { if (!rows.some(row => row.id === current.value)) stop() })
function preview(item) {
  const same = current.value === item.id
  stop()
  if (same) return
  emit('preview')
  error.value = ''
  current.value = item.id
  player.value.src = item.url
  player.value.play().catch(reason => {
    if (reason.name !== 'AbortError') {
      stop()
      error.value = '试听失败，请检查音频'
    }
  })
}
async function run(action) {
  if (busy.value) return
  busy.value = true
  notice.value = error.value = ''
  try { await action() }
  catch (reason) { error.value = reason.message }
  finally { busy.value = false }
}
onMounted(() => run(async () => { items.value = (await storyApi.sounds()).items }))
function remember(item) {
  const index = items.value.findIndex(row => row.id === item.id)
  if (index < 0) items.value.unshift(item)
  else items.value[index] = item
  return index < 0
}
function reset() {
  category.value = collection.value = query.value = ''
  favorites.value = false
}
async function importFiles(event) {
  const files = [...event.target.files]
  event.target.value = ''
  await run(async () => {
    reset()
    let count = 0
    const failed = []
    for (const file of files) {
      try { if (remember(await storyApi.uploadSound(file))) count++ }
      catch (reason) { failed.push(file.name + ' · ' + reason.message) }
    }
    notice.value = '新增 ' + count + ' 条，重复 ' + (files.length - count - failed.length) + ' 条'
    error.value = failed.join('、')
  })
}
function share(item) {
  run(async () => {
    const saved = await storyApi.shareSound(item.id)
    notice.value = remember(saved) ? '已加入共享库' : '共享库已有此音频'
  })
}
function add(item) {
  stop()
  run(async () => {
    const asset = shared.value ? await storyApi.useSound(item.id, props.episodeId) : item
    emit('add', asset)
  })
}
function save() {
  run(async () => {
    const { id, name, category, collection } = edit.value
    remember(await storyApi.editSound(id, { name, category, collection }))
    edit.value = null
    reset()
  })
}
function remove() {
  run(async () => {
    await storyApi.removeSound(edit.value.id)
    items.value = items.value.filter(row => row.id !== edit.value.id)
    edit.value = null
    reset()
  })
}
</script>

<template>
  <section class="sound-library" :class="{ compact: episodeId }" @keydown.stop>
    <audio ref="player" preload="none" @ended="stop" @timeupdate="progress = player.currentTime / player.duration || 0"></audio>
    <input ref="input" type="file" hidden multiple accept=".mp3,.wav,.flac,.ogg,.opus,.m4a,.aac" @change="importFiles" />
    <nav v-if="episodeId" class="wb-film-media-types">
      <button type="button" :class="{ active: shared }" @click="shared = true; reset()">共享库</button>
      <button type="button" :class="{ active: !shared }" @click="shared = false; reset()">我的音频</button>
      <button type="button" :disabled="busy" @click="shared ? input.click() : emit('import')">导入</button>
    </nav>
    <header v-else class="music-library-heading">
      <h1>音效库 <small>{{ items.length }}</small></h1>
      <button type="button" class="sound-upload" :disabled="busy" @click="input.click()">＋ 导入音频</button>
    </header>
    <div class="sound-filters">
      <input v-model="query" type="search" placeholder="搜索音效或角色" aria-label="搜索音效或角色" />
      <template v-if="shared">
        <select v-model="category" aria-label="音效分类">
          <option value="">全部分类</option><option v-for="tag in categories" :key="tag">{{ tag }}</option>
        </select>
        <select v-if="collections.length" v-model="collection" aria-label="音效分组">
          <option value="">全部分组</option><option v-for="tag in collections" :key="tag">{{ tag }}</option>
        </select>
        <button type="button" :aria-pressed="favorites" @click="favorites = !favorites">收藏</button>
      </template>
    </div>
    <p v-if="error" role="alert" class="wb-error">{{ error }}</p>
    <p v-if="notice || busy" class="music-library-note" role="status">{{ busy ? '处理中…' : notice }}</p>
    <ul v-if="visible.length" class="sound-list">
      <li v-for="item in visible" :key="item.id">
        <form v-if="edit?.id === item.id" class="sound-edit" @submit.prevent="save">
          <template v-if="removing">
            <span>从共享库移除「{{ item.name }}」？已添加的音轨会保留。</span>
            <button type="button" :disabled="busy" @click="remove">确认移除</button>
          </template>
          <template v-else>
            <input v-model.trim="edit.name" required maxlength="180" aria-label="音效名" placeholder="名称" />
            <input v-model.trim="edit.category" required maxlength="32" aria-label="分类" placeholder="分类" list="sound-categories" />
            <input v-model.trim="edit.collection" maxlength="80" aria-label="分组" placeholder="分组" list="sound-collections" />
            <button type="submit" :disabled="busy">保存</button>
            <button type="button" :disabled="busy" @click="removing = true">移除</button>
          </template>
          <button type="button" :disabled="busy" @click="edit = null">取消</button>
        </form>
        <template v-else>
          <button class="sound-play" type="button" :aria-label="(current === item.id ? '停止' : '试听') + item.name"
            :aria-pressed="current === item.id" @click="preview(item)">
            <span v-if="current === item.id">■</span><WorkbenchIcon v-else name="play" />
          </button>
          <div class="sound-title">
            <strong :title="item.name">{{ item.name }}</strong>
            <small>{{ [item.category, item.collection, Number(item.duration).toFixed(2) + ' 秒'].filter(Boolean).join(' · ') }}</small>
            <progress v-if="current === item.id" max="1" :value="progress" aria-label="试听进度"></progress>
          </div>
          <AssetFavoriteButton v-if="shared" kind="sound" :asset-id="item.id" :title="item.name" />
          <button v-else :disabled="busy || indexed.has(item.url)" type="button" @click="share(item)">{{ indexed.has(item.url) ? '已共享' : '共享' }}</button>
          <button v-if="episodeId" type="button" :disabled="busy" :aria-label="'添加至音轨 ' + item.name" title="添加至音轨" @click="add(item)"><WorkbenchIcon name="plus" /></button>
          <button v-else type="button" :aria-label="'编辑 ' + item.name" title="编辑" @click="edit = { ...item }; removing = false"><WorkbenchIcon name="edit" /></button>
        </template>
      </li>
    </ul>
    <p v-else-if="!busy && !error" class="music-library-note">暂无匹配音频</p>
    <datalist id="sound-categories"><option v-for="tag in categories" :key="tag" :value="tag"></option></datalist>
    <datalist id="sound-collections"><option v-for="tag in collections" :key="tag" :value="tag"></option></datalist>
  </section>
</template>
