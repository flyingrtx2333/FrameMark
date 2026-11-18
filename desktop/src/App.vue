<script setup>
import { onBeforeUnmount, onMounted } from 'vue'
import { RouterView, useRouter } from 'vue-router'

const router = useRouter()

function handleUnauthorized() {
  const redirect = router.currentRoute.value.fullPath
  router.replace({ name: 'home', query: { auth: 'login', expired: '1', redirect } })
}

onMounted(() => window.addEventListener('story:unauthorized', handleUnauthorized))
onBeforeUnmount(() => window.removeEventListener('story:unauthorized', handleUnauthorized))
</script>

<template>
  <RouterView />
</template>
