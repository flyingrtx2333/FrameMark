<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

const machines = ref([])
const roles = { single: '编码及生成', encode: '编码', render: '生成' }
let timer
let active = true

async function refresh() {
  try {
    const response = await fetch('/api/local/h3-machines')
    if (!response.ok) throw new Error()
    machines.value = (await response.json()).items
  } catch {
    machines.value = machines.value.map(machine => ({ ...machine, online: false }))
  } finally {
    if (active && machines.value.length) timer = window.setTimeout(refresh, 5000)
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
      <span v-if="machine.online">{{ machine.running }} 运行 · {{ machine.pending }} 排队</span>
      <span v-else>连接中断</span>
    </article>
  </section>
</template>
