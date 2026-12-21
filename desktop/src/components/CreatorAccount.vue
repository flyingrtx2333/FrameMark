<script setup>
import WorkbenchIcon from './WorkbenchIcon.vue'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { settingsReturnPath } from '@/composables/settingsNavigation.js'

defineProps({
  tenantName: { type: String, default: '' },
  compact: Boolean,
})
defineEmits(['logout', 'navigate'])
const route = useRoute()
const router = useRouter()
const active = computed(() => route.name === 'profile')

function openSettings() {
  if (!active.value) {
    router.push({ name: 'profile' })
    return
  }
  const target = settingsReturnPath.value
  settingsReturnPath.value = ''
  if (target) router.push(target)
  else router.push({ name: 'home' })
}
</script>

<template>
  <div class="library-account is-compact">
    <button
      class="library-account__settings"
      type="button"
      :aria-label="active ? '返回上一页' : '设置'"
      :title="active ? '返回上一页' : '设置'"
      :aria-current="active ? 'page' : undefined"
      @click="openSettings"
    >
      <WorkbenchIcon :name="active ? 'back' : 'settings'" />
    </button>
  </div>
</template>
