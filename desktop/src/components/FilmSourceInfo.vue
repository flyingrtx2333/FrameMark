<script setup>
import { shallowRef, watch } from 'vue'
import { storyApi } from '@/api/story.js'

const props = defineProps({ url: String })
const info = shallowRef(null)
const failed = shallowRef(false)
const cache = new Map()

watch(() => props.url, async (url, _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  info.value = null
  failed.value = false
  if (!url) return
  if (!cache.has(url)) cache.set(url, storyApi.videoInfo(url).catch(error => {
    cache.delete(url)
    throw error
  }))
  try {
    const result = await cache.get(url)
    if (current) info.value = result
  } catch {
    if (current) failed.value = true
  }
}, { immediate: true })
</script>

<template>
  <span v-if="url" class="film-source-info" aria-label="当前视频参数">
    <template v-if="info">{{ info.width }} × {{ info.height }}<span>·</span>源帧率 {{ info.fps ? `${Number(info.fps.toFixed(2))} FPS` : '未知' }}</template>
    <template v-else>{{ failed ? '视频参数不可用' : '读取视频参数…' }}</template>
  </span>
</template>
