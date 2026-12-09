<script setup>
import { computed } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'
import { videoModelIcon, videoModelLogo } from '@/utils/labels.js'

const props = defineProps({ model: Object })
const logo = computed(() => videoModelLogo(props.model))
</script>

<template>
  <img v-if="logo" :src="logo" alt="" class="model-option-logo" />
  <WorkbenchIcon v-else :name="videoModelIcon(model)" class="model-option-icon" />
</template>
