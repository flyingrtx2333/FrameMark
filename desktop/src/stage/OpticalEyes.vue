<script setup>
import { reactive } from 'vue'
const props = defineProps(['asset', 'locked'])
const emit = defineEmits(['create'])
const materials = props.asset.materials
const find = (pattern) => {
  const matches = materials.flatMap((m, i) => (pattern.test(m) ? [i] : []))
  return matches.length === 1 ? matches[0] : null
}
const colours = {
  rose: { tint: '#e4a699', pupil: 0.255, bulge: 0.265, lift: 0.39 },
  blue: { tint: '#93b6d1', pupil: 0.278, bulge: 0.255, lift: 0.38 },
}
const options = reactive({
  slot: find(/(?:^|[_ .-])(eye|eyes|iris)(?:$|[_ .-])|瞳|虹彩/i),
  glintSlot: find(/catch[ _-]?light|eye[ _-]?highlight|眼神光/i),
  tint: '#e8aaa1',
  bulge: 0.22,
  depth: 0.085,
  pupil: 0.245,
  lift: 0.48,
  roughness: 0.055,
})
</script>

<template>
  <details>
    <summary>光学眼</summary>
    <label
      >虹膜槽
      <select v-model="options.slot">
        <option :value="null" disabled>选择虹膜</option>
        <option v-for="(name, i) in materials" :key="i" :value="i">{{ i + 1 }} · {{ name }}</option>
      </select>
    </label>
    <label
      >隐藏高光贴片
      <select v-model="options.glintSlot">
        <option :value="null">无独立槽</option>
        <option v-for="(name, i) in materials" :key="i" :value="i" :disabled="options.slot === i">
          {{ i + 1 }} · {{ name }}
        </option>
      </select>
    </label>
    <div class="s3-wide">
      <button @click="Object.assign(options, colours.rose)">玫瑰棕</button>
      <button @click="Object.assign(options, colours.blue)">雾蓝</button>
    </div>
    <label>虹膜色<input type="color" v-model="options.tint" /></label>
    <label
      v-for="[key, name, min, max] of [
        ['pupil', '瞳孔半径', 0.1, 0.5],
        ['bulge', '角膜隆起', 0.08, 0.36],
        ['depth', '虹膜纵深', 0.01, 0.2],
        ['roughness', '眼表粗糙度', 0.015, 0.3],
        ['lift', '暗部提亮', 0, 1],
      ]"
      :key="key"
      >{{ name }}
      <input type="number" step=".001" :min="min" :max="max" v-model.number="options[key]" />
    </label>
    <button
      class="s3-wide"
      :disabled="locked || options.slot == null || options.slot === options.glintSlot"
      @click="emit('create', { ...options })"
    >
      创建并应用副本
    </button>
  </details>
</template>
