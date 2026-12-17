<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
defineProps({ asset: { type: Object, required: true }, thumbnail: String, local: Boolean })
const emit = defineEmits(['attach', 'remove', 'inspect'])
</script>

<template>
  <div class="s3-card">
    <button type="button" :title="asset.name + '  ' + (asset.source || '')" draggable="true"
      @dragstart="$event.dataTransfer.setData('application/x-framemark-object', asset.id)" @click="emit('attach')">
      <img v-if="asset.type === 'texture' || thumbnail" :src="thumbnail || asset.url" alt="" draggable="false" />
      <span v-else>{{ asset.type === 'prefab' ? '❖' : asset.joints?.length ? '♙' : asset.type === 'environment' ? '☼' : '⬡' }}</span>
      <small>{{ asset.name }}</small>
    </button>
    <button v-if="asset.type === 'prefab' && local" type="button" class="s3-del" aria-label="移除预制件" @click="emit('remove')">
      <StoryCloseIcon />
    </button>
    <button v-if="asset.type === 'model' && !asset.motionOnly" type="button" class="s3-inspect"
      :aria-label="'检视 ' + asset.name" @click="emit('inspect')">检视</button>
  </div>
</template>
