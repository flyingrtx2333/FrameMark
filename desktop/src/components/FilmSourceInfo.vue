<script setup>
import { computed } from 'vue'
import { rifeRates } from '../../desktop/film-target.mjs'
import { useFilmSourceInfo } from '@/composables/useFilmSourceInfo.js'
import StorySelect from './StorySelect.vue'

const props = defineProps({ url: String, videoId: String, progress: Number, disabled: Boolean, compact: Boolean, historyOnly: Boolean })
defineEmits(['interpolate', 'pause'])
const { info, failed } = useFilmSourceInfo(() => props.url)
const rates = computed(() => rifeRates.filter(rate => info.value?.fps && rate > info.value.fps)
  .map(value => ({ value, label: `${value} FPS · ${props.historyOnly ? '仅存入历史' : '补帧并采用'}` })))
</script>

<template>
  <span v-if="url && !compact" class="film-source-info" aria-label="当前视频参数">
    <template v-if="info">{{ info.width }} × {{ info.height }}<span>·</span>源帧率 {{ info.fps ? `${Number(info.fps.toFixed(2))} FPS` : '未知' }}</template>
    <template v-else>{{ failed ? '视频参数不可用' : '读取视频参数…' }}</template>
  </span>
  <template v-if="url && videoId">
    <button v-if="progress != null" type="button" disabled>补帧中 {{ progress }}%</button>
    <StorySelect v-else :key="videoId" class="film-source-rate" aria-label="补帧" :menu-min-width="184"
      :options="rates" :disabled="disabled || !rates.length" :title="info?.fps && !rates.length ? '已达到最高帧率' : '分镜补帧，保留原版'"
      @pointerdown.capture="$emit('pause')" @change="$emit('interpolate', $event)">
      <template #trigger><span><template v-if="compact && info?.fps">{{ Number(info.fps.toFixed(2)) }} FPS · </template>补帧</span><i aria-hidden="true"></i></template>
    </StorySelect>
  </template>
</template>
