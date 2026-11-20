<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { clearStorySession } from '@/api/story.js'
import AssetLibraryNav from '@/components/AssetLibraryNav.vue'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import { builtInMusic, musicLicense, musicMoods, referenceMusic } from '@/musicLibrary.js'
import { copyPlainText } from '@/utils/clipboard.js'

const router = useRouter()
const scope = ref('built-in')
const mood = ref('')
const keyword = ref('')
const feedback = ref('')
const player = ref(null)
const trackUrl = ref('')
const playing = ref(false)
const elapsed = ref(0)
const tracks = computed(() => scope.value === 'built-in' ? builtInMusic : referenceMusic)
const moods = computed(() => musicMoods.filter(value => tracks.value.some(track => track.mood === value)))
const matches = computed(() => tracks.value
  .filter(track => (!mood.value || track.mood === mood.value)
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

async function copyCredit(track) {
  try {
    await copyPlainText(`“${track.title}” — ${track.artist} (incompetech.com)\n${track.source}\nCC BY 4.0 · ${musicLicense}`)
    feedback.value = '署名已复制'
  } catch {
    feedback.value = '复制失败，可从原曲页面复制署名'
  }
}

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
          <input v-model="keyword" type="search" placeholder="搜索曲名、作者或场景" aria-label="搜索配乐" />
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
          20 秒试听 · <a :href="musicLicense" target="_blank" rel="noopener noreferrer">CC BY 4.0</a> · 使用时注明曲名和作者
          <span role="status">{{ feedback }}</span>
        </p>
        <p class="music-library-note" v-else>
          2026 年 11 月选录 ·
          <a href="https://m.douyin.com/qishui/playlist/7472935564443158579" target="_blank" rel="noopener noreferrer">汽水音乐</a> ·
          <a href="https://www.kugou.com/yy/special/single/9808123.html" target="_blank" rel="noopener noreferrer">酷狗短剧歌单</a>
        </p>
        <audio ref="player" preload="none" @play="playing = true" @pause="playing = false" @ended="playing = false; elapsed = 0" @timeupdate="elapsed = $event.currentTarget.ended ? 0 : $event.currentTarget.currentTime"></audio>
        <ul v-if="matches.length" class="music-library-list">
          <li v-for="track in matches" :key="track.title" class="music-library-track">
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
            <div class="music-track-actions">
              <template v-if="track.url">
                <button type="button" @click="copyCredit(track)">复制署名</button>
                <a :href="track.download" target="_blank" rel="noopener noreferrer">下载原曲</a>
              </template>
              <a :href="track.source" target="_blank" rel="noopener noreferrer">查看来源</a>
            </div>
          </li>
        </ul>
        <p v-else class="music-library-note">没有匹配的配乐</p>
      </div>
    </section>
  </main>
</template>
