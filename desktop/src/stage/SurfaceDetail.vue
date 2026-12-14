<script setup>
const props = defineProps(['node', 'maps'])
const emit = defineEmits(['change'])
const slots = {
  map: '基础色',
  roughMap: '粗糙度',
  metalMap: '金属度',
  occlusionMap: '环境遮蔽',
  normal: '法线',
  microNormal: '微法线',
  heightMap: '高度',
  coatRoughMap: '漆面粗糙度',
  absorptionMap: '吸收',
  contactMap: '介质接触遮罩',
  scratchMap: '划痕遮罩',
}
function changeValue(key, label, input) {
  props.node[key] = input === '' ? undefined : Number(input)
  emit('change', label)
}
</script>
<template>
  <details>
    <summary>微距细节</summary>
    <template v-if="maps">
      <label v-for="(title, key) in slots" :key="key"
        >{{ title }}
        <select v-model="node[key]" @change="emit('change', title)">
          <option value="">无</option>
          <option v-for="m in maps" :key="m.id" :value="m.id">{{ m.name }}</option>
        </select>
      </label>
      <label v-if="node.roughMap || node.metalMap || node.coatRoughMap">
        贴图强度<select :value="!!node.replaceMaps" @change="node.replaceMaps = $event.target.value === 'true'; emit('change', '贴图强度')">
          <option :value="true">使用贴图值</option>
          <option :value="false">乘材质系数</option>
        </select>
      </label>
      <label
        >UV 重复<input
          type="number"
          min=".01"
          max="256"
          step=".1"
          :value="node.repeat ?? 1"
          @change="changeValue('repeat', 'UV 重复', $event.target.value || '1')"
      /></label>
    </template>
    <label
      v-for="[k, name, max, step] in [
        ['normalStrength', '法线强度', 4, 0.01],
        ['microStrength', '细节强度', 4, 0.01],
        ['displacement', '位移 m', 0.1, 0.00001],
        ['subdivision', '细分', 4, 1],
        ['scratches', '微划痕', 1, 0.01],
      ]"
      :key="k"
    >
      {{ name
      }}<input
        type="number"
        min="0"
        :max="max"
        :step="step"
        :value="node[k] ?? (k === 'scratches' && node.scratchMap ? 0.15 : undefined)"
        @change="changeValue(k, name, $event.target.value)"
      />
    </label>
  </details>
</template>
