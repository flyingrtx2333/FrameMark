<script setup>
import { computed } from 'vue'

const props = defineProps({
  cues: { type: Array, default: () => [] },
  area: Object,
})
const style = computed(() => {
  const { left, top, width, height } = props.area || {}
  if (!width || !height) return null
  return {
    left: `${left || 0}px`, top: `${top || 0}px`,
    width: `${width}px`, height: `${height}px`,
    fontSize: `${Math.min(width * .054, height * .031)}px`,
    '--caption-bottom': width < height ? '12%' : '8%',
  }
})
const lines = cue => cue.text.split('\n')
const isTranslation = (line, index) => index > 0 && !/\p{Script=Han}/u.test(line)
</script>

<template>
  <div v-if="style && cues.length" class="film-preview-captions" :style="style">
    <div class="film-preview-caption-stack">
      <div v-for="cue in cues" :key="cue.id">
        <span v-for="(line, index) in lines(cue)" :key="index" :class="{ 'is-translation': isTranslation(line, index) }">{{ line }}</span>
      </div>
    </div>
  </div>
</template>
