<script setup>
import AssetFavoriteButton from '@/components/AssetFavoriteButton.vue'
import { isFavorite } from '@/composables/assetFavorites.js'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { clearStorySession } from '@/api/story.js'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import { builtInMusic, musicMoods, referenceMusic } from '@/musicLibrary.js'

const router = useRouter()
const scope = ref('built-in')
const mood = ref('')
const keyword = ref('')
const favoritesOnly = ref(false)
const feedback = ref('')
const player = ref(null)
const trackUrl = ref('')
const playing = ref(false)
const elapsed = ref(0)
const tracks = computed(() => scope.value === 'built-in' ? builtInMusic : referenceMusic)
const moods = computed(() => musicMoods.filter(value => tracks.value.some(track => track.mood === value)))
const musicId = track => track.id || `${track.artist}/${track.title}`
const matches = computed(() => tracks.value
  .filter(track => (!favoritesOnly.value || isFavorite('music', musicId(track)))
    && (!mood.value || track.mood === mood.value)
    && [track.title, track.artist, track.mood, track.use].join(' ').toLowerCase().includes(keyword.value.trim().toLowerCase())))

function selectScope(value) {
  scope.value = value
  mood.value = ''
  feedback.value = ''
}

async function togglePreview(track) {
  const audio = player.value
  if (trackUrl.value !== track.url) {
    elapsed.value = 0
    trackUrl.value = track.url
    audio.src = track.url
  } else if (!audio.paused) {
    audio.pause()
    return
  }
  feedback.value = ''
  try {
    await audio.play()
  } catch (error) {
    if (error.name !== 'AbortError') feedback.value = '试听加载失败'
  }
}

watch(matches, visible => {
  if (trackUrl.value && !visible.some(track => track.url === trackUrl.value)) player.value?.pause()
})
onBeforeUnmount(() => player.value?.pause())

function logout() {
  clearStorySession()
  router.replace({ name: 'home' })
}
</script>

<template>
  <main class="library-page app-chrome-page">
    <StoryAppChrome @logout="logout" />
    <section class="library-main">
      <div class="library-content music-library">
        <AssetLibraryNav />
        <header class="music-library-heading">
          <h1>配乐库</h1>
          <div class="music-library-heading-tools">
            <button class="asset-favorite-filter" type="button" :aria-pressed="favoritesOnly" @click="favoritesOnly = !favoritesOnly">收藏</button>
            <input v-model="keyword" type="search" placeholder="搜索曲名、作者或场景" aria-label="搜索配乐" />
          </div>
        </header>
        <nav class="music-library-scopes" aria-label="曲库来源">
          <button type="button" :aria-pressed="scope === 'built-in'" @click="selectScope('built-in')">内置配乐</button>
          <button type="button" :aria-pressed="scope === 'reference'" @click="selectScope('reference')">热门参考</button>
        </nav>
        <nav class="music-library-moods" aria-label="配乐情绪">
          <button type="button" :aria-pressed="mood === ''" @click="mood = ''">全部</button>
          <button
            v-for="item in moods"
            :key="item" type="button" :aria-pressed="mood === item" @click="mood = item"
          >{{ item }}</button>
        </nav>
        <p class="music-library-note" v-if="scope === 'built-in'">
          20 秒试听
          <span role="status">{{ feedback }}</span>
        </p>
        <p class="music-library-note" v-else>
          2026 年 11 月选录 ·
          <a href="https://m.douyin.com/qishui/playlist/7472935564443158579" target="_blank" rel="noopener noreferrer">汽水音乐</a> ·
          <a href="https://www.kugou.com/yy/special/single/9808123.html" target="_blank" rel="noopener noreferrer">酷狗短剧歌单</a>
        </p>
        <audio ref="player" preload="none" @play="playing = true" @pause="playing = false" @ended="playing = false; elapsed = 0" @timeupdate="elapsed = $event.currentTarget.ended ? 0 : $event.currentTarget.currentTime"></audio>
        <ul v-if="matches.length" class="music-library-list">
          <li v-for="track in matches" :key="track.title" class="music-library-track asset-favorite-card">
            <AssetFavoriteButton kind="music" :asset-id="musicId(track)" :title="track.title" />
            <span class="music-track-mood">{{ track.mood }}</span>
            <div class="music-track-details">
              <h2>{{ track.title }}</h2>
              <p>{{ track.artist }} · {{ track.use }}</p>
            </div>
            <div v-if="track.url" class="music-track-preview">
              <button type="button" :aria-label="`${playing && trackUrl === track.url ? '暂停' : '试听'} ${track.title}`" @click="togglePreview(track)">
                {{ playing && trackUrl === track.url ? '暂停' : '试听' }}
              </button>
              <progress max="20" :value="trackUrl === track.url ? elapsed : 0" :aria-label="`${track.title} 试听进度`"></progress>
            </div>
            <div v-if="track.url" class="music-track-actions">
              <a :href="track.download" target="_blank" rel="noopener noreferrer">下载原曲</a>
            </div>
          </li>
        </ul>
        <p v-else class="music-library-note">没有匹配的配乐</p>
      </div>
    </section>
  </main>
</template>
