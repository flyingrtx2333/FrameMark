<script setup>
import WorkbenchIcon from './WorkbenchIcon.vue'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

defineProps({
  tenantName: { type: String, default: '' },
  compact: Boolean,
})
defineEmits(['logout', 'navigate'])
const route = useRoute()
const router = useRouter()
const active = computed(() => route.name === 'profile')

function openSettings() {
  router.push({ name: 'profile' })
}
</script>

<template>
  <div class="library-account is-compact">
    <button
      class="library-account__settings"
      type="button"
      aria-label="设置"
      title="设置"
      :aria-current="active ? 'page' : undefined"
      @click="openSettings"
    >
      <WorkbenchIcon name="settings" />
    </button>
  </div>
</template>
