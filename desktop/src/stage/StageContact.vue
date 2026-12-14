<script setup>
import { computed } from 'vue'
import { captureSupportPin, lightSubjects } from '../../desktop/stage/lighting.mjs'
import { physics } from '../../desktop/stage/timeline.mjs'

const props = defineProps(['node', 'nodes', 'shot', 'frame'])
const emit = defineEmits(['edit', 'issue'])
const canLand = computed(() => lightSubjects.includes(props.node.kind) && !props.node.lightRig)
const surfaces = computed(() => {
  const byId = new Map(props.nodes.map(n => [n.id, n]))
  function ancestor(item, matches) {
    let depth = 0
    for (let n = item; n; n = byId.get(n.parent)) {
      if (++depth > 65 || matches(n)) return true
    }
    return false
  }
  const selected = n => n.id === props.node.id
  const blocked = item => ancestor(item, n => n.support || selected(n) || n.hidden)
  if (!props.node.support && (blocked(byId.get(props.node.parent)) ||
    props.nodes.some(n => n.support && (ancestor(n, selected) || ancestor(byId.get(n.support.target), selected)))))
    return []
  return props.nodes.filter(n => n.id === props.node.support?.target ||
    (['plane', 'box', 'model', 'terrain'].includes(n.kind) && !blocked(n)))
})
function update(key, patch) {
  emit('edit', { [key]: patch ? { ...props.node[key], ...patch } : undefined })
}
function choose(target) {
  update('support', target && { ...(props.node.support || { reach: 0.08, gap: 0, shareLight: true }), target, pin: undefined })
}
function read(event, min, max) {
  return Math.max(min, Math.min(max, Number(event.target.value) || 0))
}
function setReach(event) {
  const reach = read(event, 1, 10000) / 1000
  update('support', { reach, gap: Math.min(props.node.support.gap || 0, reach - 0.001) })
}
function setAxis(field, i, event) {
  const point = [...props.node.support[field]]
  point[i] = read(event, -1e6, 1e6)
  update('support', { [field]: point })
}
function pinHere() {
  try {
    const sim = physics(props.shot, Math.ceil(props.frame) + 1)
    update('support', { pin: captureSupportPin(props.shot, props.node.id, props.frame, sim) })
  } catch (error) {
    emit('issue', error.message)
  }
}
</script>

<template>
  <details v-if="canLand && (node.support || surfaces.length)" :key="'support-' + node.id" :open="!!node.support">
    <summary>接触阴影 · Cycles</summary>
    <label>承托面
      <select :value="node.support?.target || ''" @change="choose($event.target.value)">
        <option value="">自由</option>
        <option v-for="o in surfaces" :key="o.id" :value="o.id">{{ o.name }}</option>
      </select>
    </label>
    <template v-if="node.support">
      <label>范围 mm<input type="number" min="1" max="10000" :value="+(node.support.reach * 1000).toFixed(3)"
        @change="setReach" /></label>
      <label>间隙 mm<input type="number" min="0" step="0.1" :max="node.support.reach * 1000 - 1"
        :value="+((node.support.gap || 0) * 1000).toFixed(3)"
        @change="update('support', { gap: read($event, 0, node.support.reach * 1000 - 1) / 1000 })" /></label>
      <label>共享直射<input type="checkbox" :checked="node.support.shareLight"
        @change="update('support', { shareLight: $event.target.checked })" /></label>
      <label>手动锚点<input type="checkbox" :checked="!!node.support.anchor"
        @change="update('support', { anchor: $event.target.checked ? [0, 0, 0] : undefined, pin: undefined })" /></label>
      <div v-if="node.support.anchor" class="s3-vector">
        <span>局部</span>
        <input v-for="(v, i) in node.support.anchor" :key="i" :aria-label="'接触点 ' + 'XYZ'[i]"
          type="number" :value="v" step="0.01" @change="setAxis('anchor', i, $event)" />
      </div>
      <div v-if="node.support.anchor" class="s3-row">
        <button @click="pinHere">{{ node.support.pin ? '重新锁定' : '锁定承托点' }}</button>
        <button v-if="node.support.pin" @click="update('support', { pin: undefined })">解除</button>
      </div>
      <div v-if="node.support.pin" class="s3-vector">
        <span>承托点</span>
        <input v-for="(v, i) in node.support.pin" :key="i" :aria-label="'承托点 ' + 'XYZ'[i]"
          type="number" :value="+v.toFixed(5)" step="0.001" @change="setAxis('pin', i, $event)" />
      </div>
    </template>
  </details>
  <details v-if="node.kind === 'group' && !node.lightRig" :key="'air-' + node.id" :open="!!node.air">
    <summary>局部体积光 · Cycles</summary>
    <label>椭球雾区<input type="checkbox" :checked="!!node.air"
      @change="update('air', $event.target.checked && { distance: 25, color: '#c1d4eb', falloff: 0.5, anisotropy: 0.3 })" /></label>
    <template v-if="node.air">
      <label>散射色<input type="color" :value="node.air.color" @change="update('air', { color: $event.target.value })" /></label>
      <label v-for="[key, label, min, max, step] in [
        ['distance', '衰减距 m', 0.05, 10000, 0.05],
        ['falloff', '边缘柔化', 0.05, 1, 0.05],
        ['anisotropy', '各向异性', -0.9, 0.9, 0.01],
      ]" :key="key">{{ label }}
        <input type="number" :min="min" :max="max" :step="step" :value="node.air[key]"
          @change="update('air', { [key]: read($event, min, max) })" />
      </label>
    </template>
  </details>
</template>
