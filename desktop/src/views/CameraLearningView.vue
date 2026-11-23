<script setup>
import { computed, onBeforeUnmount, ref, watchEffect } from 'vue'
import { useRouter } from 'vue-router'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { clearStorySession } from '@/api/story.js'
import { copyPlainText } from '@/utils/clipboard.js'
import { cameraLessons, cameraPose, lessonDuration } from '@/utils/cameraLessons.js'
import { drawCameraDemo } from '@/utils/cameraDemo.js'

const router = useRouter()
const selected = ref(cameraLessons[0])
const comparing = ref(false)
const time = ref(0)
const playing = ref(false)
const primary = ref(null)
const comparison = ref(null)
const copyStatus = ref('')
const alternate = computed(() => cameraLessons.find(lesson => lesson.id === selected.value.compare))
const pose = computed(() => cameraPose(selected.value.id, time.value))
const startPose = computed(() => cameraPose(selected.value.id, 0))
const endPose = computed(() => cameraPose(selected.value.id, lessonDuration))
const sideView = computed(() => ['tilt', 'rise'].includes(selected.value.id))
let animation
let startedAt

function coordinates(value) {
  return sideView.value ? [55 + value.z * 8, 104 - value.y * 20] : [112 + value.x * 12, 104 - value.z * 9]
}
const path = computed(() => Array.from({ length: 18 }, (_, index) => coordinates(cameraPose(selected.value.id, index * lessonDuration / 17)).join(',')).join(' '))
const cameraMarker = computed(() => {
  const [left, top] = coordinates(pose.value)
  return `translate(${left},${top}) rotate(${(sideView.value ? 90 - pose.value.pitch * 180 / Math.PI : pose.value.yaw * 180 / Math.PI)})`
})

watchEffect(() => {
  if (primary.value) drawCameraDemo(primary.value.getContext('2d'), pose.value)
  if (comparison.value) drawCameraDemo(comparison.value.getContext('2d'), cameraPose(alternate.value.id, time.value))
})

function pause() {
  playing.value = false
  cancelAnimationFrame(animation)
}
function tick(now) {
  time.value = Math.min(lessonDuration, (now - startedAt) / 1000)
  if (time.value >= lessonDuration) pause()
  else animation = requestAnimationFrame(tick)
}
function play() {
  if (playing.value) { pause(); return }
  if (time.value >= lessonDuration) time.value = 0
  startedAt = performance.now() - time.value * 1000
  playing.value = true
  animation = requestAnimationFrame(tick)
}
function choose(lesson) {
  pause()
  selected.value = lesson
  time.value = 0
  copyStatus.value = ''
}
function seek(event) {
  pause()
  time.value = Number(event.target.value)
}
async function copyPrompt() {
  const lesson = selected.value
  try {
    await copyPlainText(lesson.prompt)
    if (lesson === selected.value) copyStatus.value = '已复制'
  } catch {
    if (lesson === selected.value) copyStatus.value = '复制失败，可选中文字复制'
  }
}
function logout() {
  clearStorySession()
  router.replace({ name: 'home' })
}
onBeforeUnmount(pause)
</script>

<template>
  <main class="camera-learning app-chrome-page">
    <StoryAppChrome @logout="logout" />
    <section class="camera-learning__content">
      <header class="camera-learning__heading">
        <h1>运镜学习</h1>
      </header>
      <nav class="camera-learning__lessons" aria-label="运镜类型">
        <button v-for="lesson in cameraLessons" :key="lesson.id" type="button"
          :aria-pressed="selected.id === lesson.id" @click="choose(lesson)">{{ lesson.name }}</button>
      </nav>
      <div class="camera-learning__layout">
        <section class="camera-learning__viewer" aria-label="运镜示范">
          <header>
            <strong>画面示范</strong>
            <button type="button" :aria-pressed="comparing" @click="comparing = !comparing">对比{{ alternate.name }}</button>
          </header>
          <div class="camera-learning__screens" :class="{ 'is-comparing': comparing }">
            <figure>
              <canvas ref="primary" width="960" height="540" role="img" :aria-label="selected.name + '的画面示范'"></canvas>
              <figcaption>{{ selected.name }}</figcaption>
            </figure>
            <figure v-if="comparing">
              <canvas ref="comparison" width="960" height="540" role="img" :aria-label="alternate.name + '的画面示范'"></canvas>
              <figcaption>{{ alternate.name }}</figcaption>
            </figure>
          </div>
          <div class="camera-learning__transport">
            <button class="primary" type="button" @click="play">
              <WorkbenchIcon v-if="!playing" :name="time >= lessonDuration ? 'reset' : 'play'" />
              {{ playing ? '暂停' : time >= lessonDuration ? '重播' : '播放' }}
            </button>
            <input type="range" min="0" :max="lessonDuration" step="0.01" :value="time" aria-label="示范进度" @input="seek" />
            <span>{{ time.toFixed(1) }} / {{ lessonDuration }} 秒</span>
          </div>
        </section>
        <aside class="camera-learning__guide" :aria-label="selected.name + '要点'">
          <div class="camera-learning__definition">
            <div><h2>{{ selected.name }}</h2><span>{{ selected.type }}</span></div>
            <strong>{{ selected.action }}</strong>
            <p>{{ selected.cue }}</p>
          </div>
          <div class="camera-learning__diagram">
            <h3>机位{{ sideView ? '侧视' : '俯视' }}</h3>
            <svg viewBox="0 0 224 132" role="img" :aria-label="selected.action">
              <path class="camera-learning__diagram-grid" d="M8 32h208M8 56h208M8 80h208M8 104h208M32 16v104M72 16v104M112 16v104M152 16v104M192 16v104" />
              <template v-if="sideView">
              <path class="camera-learning__landmark" d="M16 104h192M175 104V20h18" />
              <circle class="camera-learning__person" cx="119" cy="81" r="5" />
                <text x="140" y="22">校门</text>
              </template>
              <template v-else>
                <path class="camera-learning__landmark" d="M48 20h31m66 0h31M79 20h66" />
                <circle class="camera-learning__person" :cx="112 + (-1.9 + pose.childX) * 12" cy="32" r="4" />
                <circle class="camera-learning__person is-adult" cx="135" cy="32" r="4" />
                <text x="112" y="14" text-anchor="middle">校门</text>
              </template>
              <polyline class="camera-learning__camera-path" :points="path" />
              <circle class="camera-learning__end" :cx="coordinates(startPose)[0]" :cy="coordinates(startPose)[1]" r="4" />
              <circle class="camera-learning__end" :cx="coordinates(endPose)[0]" :cy="coordinates(endPose)[1]" r="4" />
              <g :transform="cameraMarker" class="camera-learning__camera">
                <path :d="`M0 0L-${11 * 590 / pose.focal} -21H${11 * 590 / pose.focal}Z`" />
                <rect x="-6" y="-4" width="12" height="9" rx="2" />
              </g>
            </svg>
          </div>
          <section class="camera-learning__prompt" aria-label="AI 提示词">
            <h3>AI 提示词</h3>
            <p>{{ selected.prompt }}</p>
            <button type="button" @click="copyPrompt"><WorkbenchIcon name="copy" />复制提示词</button>
            <span role="status">{{ copyStatus }}</span>
          </section>
        </aside>
      </div>
    </section>
  </main>
</template>
