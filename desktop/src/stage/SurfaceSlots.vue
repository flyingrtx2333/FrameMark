<script setup>
import { computed, ref, watch } from 'vue'
import ClothControls from './ClothControls.vue'
import SurfaceOptics from './SurfaceOptics.vue'
import SurfaceDetail from './SurfaceDetail.vue'
import { surfacePresets, presetFinish, portraitFields } from '../../desktop/stage/finish.mjs'
import { environmentPresets } from '../../desktop/stage/environment-material.mjs'
const props = defineProps(['environment', 'node', 'materials', 'maps', 'surfaces', 'spareMaps'])
const emit = defineEmits(['change', 'restoreMap'])
const slot = ref(0)
watch(
  () => props.node.asset,
  () => (slot.value = 0),
)
const finish = computed(() => props.node.finishes?.find((s) => s.slot === slot.value))
const mapsInfo = computed(() => props.surfaces?.[slot.value])
const diagnostic = computed(() => {
  const info = mapsInfo.value
  if (!info) return ''
  if (!info.used) return '未使用'
  if (!info.uv) return '缺少 UV0'
  const missing = [!info.color && '底色', !info.normal && '法线', !info.mr && '粗糙度 / 金属度'].filter(Boolean)
  return missing.length ? '原模型无' + missing.join('、') + '贴图' : '原模型含底色、法线、粗糙度 / 金属度'
})
function replace(next) {
  const list = (props.node.finishes || []).filter((s) => s.slot !== slot.value)
  if (next) list.push(next)
  props.node.finishes = list
  emit('change', '局部材质')
}
function changeStyle(event) {
  const style = event.target.value
  if (!style) return replace()
  const next = { replaceMaps: true, ...finish.value, slot: slot.value, style }
  delete next.fabric
  delete next.portrait
  delete next.iris
  delete next.glint
  if (style === 'collision') return replace({ slot: slot.value, style, weight: 0, simulate: false, pin: 0.12 })
  if (style === 'optics') {
    delete next.weight
    delete next.simulate
    delete next.pin
  } else Object.assign(next, { weight: 0.54, simulate: false, pin: 0.12 })
  replace(next)
}
function applyPreset(event) {
  const key = event.target.value
  const next = presetFinish(key, slot.value, finish.value, mapsInfo.value)
  if (!finish.value) next.replaceMaps = true
  replace(next)
  event.target.value = ''
}
function changeOptics(optics) {
  finish.value.optics = optics
  emit('change', '光学材质')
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
    <small v-if="diagnostic">{{ diagnostic }}</small>
    <template v-if="mapsInfo?.used && mapsInfo.uv && finish?.style !== 'collision'">
      <button v-if="spareMaps?.normal != null && !mapsInfo.normal && !finish?.normal"
        @click="emit('restoreMap', { slot, type: 'normal' })">接入内嵌法线</button>
      <button v-if="spareMaps?.orm != null && !mapsInfo.mr && !finish?.roughMap && !finish?.metalMap && !finish?.occlusionMap"
        @click="emit('restoreMap', { slot, type: 'orm' })">接入内嵌 ORM</button>
    </template>
    <label>预设<select value="" @change="applyPreset">
      <option value="" disabled>选择材质</option>
      <optgroup v-if="environment" label="环境材质">
        <option v-for="([title], key) in environmentPresets" :key="key" :value="key">{{ title }}</option>
      </optgroup>
      <option v-for="([title], key) in surfacePresets" :key="key" :value="key">{{ title }}</option>
    </select></label>
    <label
      >着色<select :value="finish?.style || ''" @change="changeStyle">
        <option value="">原始</option>
        <option value="optics">光学材质</option>
        <option value="skin">皮肤</option>
        <option value="cloth">织物</option>
        <option value="hair">发片</option>
        <option value="collision">碰撞体</option>
      </select></label
    >
    <template v-if="finish?.portrait">
      <small>Cycles · {{ finish.style === 'skin' ? '皮肤散射' : '双高光发束' }}</small>
      <template v-for="([title,min,max,step,initial],key) in portraitFields[finish.style]" :key="key">
        <label v-if="key === 'curves'">独立发丝
          <input type="checkbox" :checked="!!finish.portrait.curves" :disabled="mapsInfo?.uv === false"
            @change="finish.portrait.curves = $event.target.checked ? 7800 : 0; emit('change', '独立发丝')" />
        </label>
        <label v-if="!['curves', 'lift', 'taper', 'sway', 'fit'].includes(key) || finish.portrait.curves">
          {{ title }}
          <input type="number" :min="min" :max="max" :step="step"
            :value="finish.portrait[key] ?? (['zones', 'taper', 'sway'].includes(key) ? 0 : initial)"
            @change="finish.portrait[key] = Number($event.target.value); emit('change', title)" />
        </label>
      </template>
    </template>
    <template v-if="finish?.iris">
      <label>虹膜色<input type="color" v-model="finish.iris.tint" @change="emit('change', '虹膜色')" /></label>
      <label v-for="[key, label] in [['pupil', '瞳孔半径'], ['lift', '暗部提亮'], ['curve', '眼表曲率'], ['fibres', '虹膜纹理']]" :key="key">
        {{ label }}
        <input type="range" :min="key === 'pupil' ? .1 : 0" :max="key === 'pupil' ? .6 : 1" step=".01"
          v-model.number="finish.iris[key]" @change="emit('change', label)" />
      </label>
    </template>
    <label v-if="finish?.glint != null">贴片可见度
      <input type="range" min="0" max="1" step=".01" v-model.number="finish.glint" @change="emit('change', '贴片可见度')" />
    </label>
    <template v-if="finish && !['collision', 'optics'].includes(finish.style)">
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
      <ClothControls v-if="finish.simulate" :finish="finish" @change="emit('change','衣料约束')" />
      <label v-if="finish.simulate && !finish.fabric?.pinBone"
        >顶部固定<input
          type="range"
          min=".01"
          max=".9"
          step=".01"
          v-model.number="finish.pin"
          @change="emit('change', '固定范围')"
      /></label>
    </template>
    <template v-if="finish && finish.style !== 'collision'">
      <SurfaceDetail :node="finish" :maps="maps" @change="emit('change', $event)" />
      <SurfaceOptics :environment="environment && finish.style === 'optics' && !finish.iris && finish.glint == null" :value="finish.optics" :imported="true" @change="changeOptics" />
    </template>
  </details>
</template>
