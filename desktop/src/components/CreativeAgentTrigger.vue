<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import {
  creativeAgentOpen, creativeAgentTrigger, creativeAgentUnreadCount as unreadCount,
} from '@/composables/creativeAgent.js'

const button = ref(null)

function toggle() {
  creativeAgentOpen.value = !creativeAgentOpen.value
}

onMounted(() => { creativeAgentTrigger.value = button.value })
onBeforeUnmount(() => { if (creativeAgentTrigger.value === button.value) creativeAgentTrigger.value = null })
</script>

<template>
  <button ref="button" type="button" class="creative-agent-trigger" :aria-expanded="creativeAgentOpen" aria-controls="creative-agent-panel" title="创作 Agent" @click="toggle">
    <WorkbenchIcon name="sparkles" /><span class="creative-agent-trigger-label">创作 Agent</span>
    <span v-if="unreadCount" class="creative-agent-trigger-badge" :aria-label="`${unreadCount} 条未读消息`">{{ unreadCount > 99 ? '99+' : unreadCount }}</span>
  </button>
</template>
