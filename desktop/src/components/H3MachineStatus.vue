<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

const machines = ref([])
const starting = ref(false)
const startError = ref('')
const roles = { single: '编码及生成', encode: '编码', render: '生成' }
let timer
let active = true
let refreshId = 0

async function refresh() {
  clearTimeout(timer)
  if (!active || starting.value) return
  const id = ++refreshId
  try {
    const response = await fetch('/api/local/h3-machines')
    if (!response.ok) throw new Error()
    const { items } = await response.json()
    if (active && id === refreshId) machines.value = items
  } catch {
    if (active && id === refreshId) machines.value = machines.value.map(machine => ({ ...machine, online: false }))
  } finally {
    if (active && id === refreshId && machines.value.length) timer = window.setTimeout(refresh, 5000)
  }
}

async function startService() {
  if (starting.value) return
  clearTimeout(timer)
  refreshId++
  starting.value = true
  startError.value = ''
  try {
    const response = await fetch('/api/local/h3-machines/start', { method: 'POST' })
    if (!response.ok) {
      const data = await response.json()
      throw new Error(data.detail || '启动失败')
    }
  } catch (error) {
    startError.value = error.message
  } finally {
    starting.value = false
    await refresh()
  }
}

onMounted(refresh)
onBeforeUnmount(() => {
  active = false
  window.clearTimeout(timer)
})
</script>

<template>
  <section v-if="machines.length" class="h3-machine-status" aria-label="生成机器">
    <article v-for="machine in machines" :key="machine.role">
      <strong>{{ machine.host }}</strong>
      <span>{{ roles[machine.role] }}</span>
      <span class="h3-machine-indicator" :class="{ 'is-online': machine.online }">{{ machine.online ? '在线' : '离线' }}</span>
      <span v-if="machine.online">{{ machine.running }} 运行 · {{ machine.pending }} 排队</span>
      <button v-if="machine.role !== 'encode' && (!machine.online || starting)" class="h3-start-button" type="button"
        :disabled="starting" @click="startService">{{ starting ? '启动中…' : '启动服务' }}</button>
    </article>
    <p v-if="startError" class="h3-start-error" role="alert">{{ startError }}</p>
  </section>
</template>
