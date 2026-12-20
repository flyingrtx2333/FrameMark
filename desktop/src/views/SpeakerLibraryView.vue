<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { clearStorySession } from '@/api/story.js'
import { voiceApi } from '@/api/voice.js'
import { isFavorite } from '@/composables/assetFavorites.js'
import AssetFavoriteButton from '@/components/AssetFavoriteButton.vue'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import SpeakerTraining from '@/components/SpeakerTraining.vue'
import SpeakerEditor from '@/components/SpeakerEditor.vue'
import Icon from '@/components/WorkbenchIcon.vue'

const router = useRouter()
const items = ref([])
const query = ref('')
const favorites = ref(false)
const error = ref('')
const dialog = ref(null)
const playing = ref('')
const progress = ref(0)
const loading = ref(true)
const sources = {builtin:'内置',design:'文字设计',import:'克隆'}
const filtered = computed(()=>items.value.filter(s=>
  (!favorites.value || isFavorite('speaker',s.id)) &&
  [s.name,s.description].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
const player = new Audio()
let request, sample
function logout() {
  clearStorySession()
  router.replace({name:'home'})
}
async function load() {
  loading.value = true
  error.value = ''
  try { items.value = (await voiceApi.speakers()).items }
  catch (reason) { error.value = reason.message }
  finally { loading.value = false }
}
function stop() {
  request?.abort()
  player.pause()
  playing.value = ''
  progress.value = 0
}
player.onended = stop
player.ontimeupdate = ()=>{ progress.value = player.currentTime/player.duration || 0 }
async function preview(item) {
  const active = playing.value===item.id
  stop()
  if (active) return
  playing.value = item.id
  error.value = ''
  const controller = request = new AbortController()
  try {
    if (item.source==='builtin' && !sample) {
      const {wav} = await voiceApi.speakerSample({builtin:true},controller.signal)
      if (controller.signal.aborted) return
      sample = URL.createObjectURL(new Blob([Uint8Array.from(atob(wav),c=>c.charCodeAt(0))],{type:'audio/wav'}))
    }
    player.src = item.url || sample
    await player.play()
  } catch (reason) {
    if (!controller.signal.aborted) {
      error.value = reason.message
      stop()
    }
  }
}
function edit(mode,item) {
  stop()
  dialog.value = {mode,item}
}
function saved(item) {
  if (dialog.value.mode==='import' && item?.id) {
    edit('train',item)
    load()
    return
  }
  dialog.value = null
  query.value = ''
  favorites.value = false
  load()
}
onMounted(load)
onBeforeUnmount(()=>{
  stop()
  if (sample) URL.revokeObjectURL(sample)
})
</script>

<template>
  <main class="library-page app-chrome-page">
    <StoryAppChrome @logout="logout" />
    <section class="library-main">
      <div class="library-content">
        <AssetLibraryNav />
        <section class="sound-library speaker-library">
          <header class="music-library-heading">
            <h1>声线库 <small>{{ items.length }}</small></h1>
            <button @click="edit('design')"><Icon name="sparkles" />设计声线</button>
            <button class="sound-upload" @click="edit('import')"><Icon name="plus" />克隆声线</button>
          </header>
          <div class="sound-filters">
            <input v-model="query" type="search" placeholder="搜索声线" aria-label="搜索声线" />
            <button :aria-pressed="favorites" @click="favorites=!favorites">收藏</button>
          </div>
          <p v-if="error" role="alert" class="wb-error">{{ error }}</p>
          <ul v-if="filtered.length" class="sound-list">
            <li v-for="item in filtered" :key="item.id">
              <button class="sound-play" :aria-label="(playing===item.id?'停止':'试听')+item.name"
                :aria-pressed="playing===item.id" @click="preview(item)"><Icon :name="playing===item.id?'pause':'play'" /></button>
              <div class="sound-title">
                <strong :title="item.name">{{ item.name }}</strong>
                <small :title="item.description">{{ item.version || sources[item.source] }} · {{ item.duration.toFixed(1) }} 秒 {{ item.description }}</small>
              </div>
              <svg v-if="item.peaks" class="speaker-peaks" viewBox="0 0 192 32" aria-hidden="true">
                <rect v-for="(peak,i) in item.peaks" :key="i" :x="i*3" :y="15-peak*.14" width="2" :height="2+peak*.28"
                  rx="1" :class="{heard:playing===item.id && i/item.peaks.length<progress}"/>
              </svg>
              <AssetFavoriteButton kind="speaker" :asset-id="item.id" :title="item.name" />
              <button v-if="item.source!=='builtin'" title="编辑" :aria-label="'编辑'+item.name" @click="edit('rename',item)"><Icon name="edit" /></button>
              <button @click="edit('train',item)">训练与版本</button>
              <button @click="router.push({name:'voice',query:{speaker:item.id}})">用于音声</button>
            </li>
          </ul>
          <p v-else-if="!loading && !error" class="music-library-note">暂无匹配声线</p>
        </section>
      </div>
    </section>
    <SpeakerTraining v-if="dialog?.mode==='train'" :item="dialog.item" @close="dialog=null" @changed="load" />
    <SpeakerEditor v-else-if="dialog" v-bind="dialog" @close="dialog=null" @saved="saved" />
  </main>
</template>
