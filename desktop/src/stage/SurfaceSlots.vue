<script setup>
import { computed, ref, watch } from 'vue'
const props = defineProps(['node', 'materials'])
const emit = defineEmits(['change'])
const slot = ref(0)
watch(
  () => props.node.asset,
  () => (slot.value = 0),
)
const finish = computed(() => props.node.finishes?.find((s) => s.slot === slot.value))
function changeStyle(event) {
  const style = event.target.value
  const list = (props.node.finishes || []).filter((s) => s.slot !== slot.value)
  if (style) list.push({ slot: slot.value, style, weight: 0.54, simulate: false, pin: 0.12 })
  props.node.finishes = list
  emit('change', '局部材质')
}
</script>
<template>
  <details v-if="materials?.length">
    <summary>材质槽</summary>
    <label
      >原材质<select v-model="slot">
        <option v-for="(m, i) in materials" :key="i" :value="i">{{ i + 1 }} · {{ m }}</option>
      </select></label
    >
    <label
      >着色<select :value="finish?.style || ''" @change="changeStyle">
        <option value="">原始</option>
        <option value="skin">皮肤</option>
        <option value="cloth">织物</option>
        <option value="hair">发片</option>
        <option value="collision">碰撞体</option>
      </select></label
    >
    <template v-if="finish && finish.style !== 'collision'">
      <label
        >强度<input
          type="range"
          min="0"
          max="1"
          step=".01"
          v-model.number="finish.weight"
          @change="emit('change', '着色强度')"
      /></label>
      <label v-if="finish.style === 'cloth'"
        >离线布料<input type="checkbox" v-model="finish.simulate" @change="emit('change', '布料模拟')"
      /></label>
      <label v-if="finish.simulate"
        >顶部固定<input
          type="range"
          min=".01"
          max=".9"
          step=".01"
          v-model.number="finish.pin"
          @change="emit('change', '固定范围')"
      /></label>
    </template>
  </details>
</template>
