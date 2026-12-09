<script setup>
import { computed, ref } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'
import { isFavorite, toggleFavorite } from '@/composables/assetFavorites.js'

const props = defineProps({
  kind: { type:String, required:true },
  assetId: { type:String, default:'' },
  title: { type:String, default:'' },
  aliases: { type:Array, default:()=>[] },
})
const selected = computed(() => isFavorite(props.kind, props.assetId, props.aliases))
const label = computed(() => (selected.value ? '取消收藏' : '收藏') + (props.title ? ` ${props.title}` : ''))
const error = ref('')
function toggle() {
  error.value = ''
  try { toggleFavorite(props.kind, props.assetId, props.aliases) }
  catch { error.value = '无法保存收藏' }
}
</script>

<template>
  <button v-if="assetId" class="asset-favorite-button" type="button" :aria-label="label" :aria-pressed="selected"
    :title="error || label" @click.stop="toggle">
    <WorkbenchIcon name="star" />
  </button>
  <span v-if="error" class="sr-only" role="status">{{ error }}</span>
</template>
