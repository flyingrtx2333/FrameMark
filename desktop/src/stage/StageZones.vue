<script setup>
import { computed, ref, watch } from 'vue'
import { looks, zones, zoneMix } from '../../desktop/stage/light-zones.mjs'
import { lightTargets } from '../../desktop/stage/lighting.mjs'

const props = defineProps(['node', 'shot'])
const emit = defineEmits(['edit', 'mix'])
const mix = computed(() => props.shot.lightMix ?? { ...zoneMix('cinema'), enabled: false })
const preset = computed(() => Object.keys(looks).find(key => {
  const values = zoneMix(key)
  return Object.keys(zones).every(role => values[role].every((v, i) => v === (mix.value[role]?.[i] ?? 0)))
}) ?? '')
const inherited = computed(() => {
  const nodes = new Map(props.shot.nodes.map(n => [n.id, n]))
  let parent = nodes.get(props.node?.parent)
  while (parent && !parent.lightZone) {
    nodes.delete(parent.id)
    parent = nodes.get(parent.parent)
  }
  return zones[parent?.lightZone] ?? '原光'
})
const local = ref(false)
watch(() => [props.node?.id, props.node?.bypassZones, props.node?.receiver, props.node?.lightMode], () => { local.value = false }, { flush: 'sync' })
function reset(role) {
  const values = { ...props.node.zoneOverride }
  delete values[role]
  emit('edit', { zoneOverride: Object.keys(values).length ? values : undefined })
}
function pair(role) {
  return (local.value && props.node?.zoneOverride?.[role]) || mix.value[role] || [0, 0]
}
function trim(role, i, input) {
  const values = [...pair(role)]
  if (Number.isFinite(input.valueAsNumber)) values[i] = Math.max(-4, Math.min(4, input.valueAsNumber))
  input.value = values[i]
  if (local.value) return emit('edit', { zoneOverride: { ...props.node.zoneOverride, [role]: values } })
  emit('mix', { ...mix.value, [role]: values })
}
</script>

<template>
  <details>
    <summary>分区布光 · Cycles</summary>
    <label v-if="node && lightTargets.includes(node.kind) && !node.lightRig && !node.air">
      对象分区
      <select :disabled="node.locked" :value="node.lightZone ?? ''"
        @change="emit('edit', { lightZone: $event.target.value || undefined })">
        <option value="">继承 · {{ inherited }}</option>
        <option v-for="(name, role) in zones" :key="role" :value="role">{{ name }}</option>
        <option value="neutral">保持原光</option>
      </select>
    </label>
    <label v-if="node?.kind === 'area' && !node.receiver && node.lightMode !== 'flag'">
      跳过此灯<input type="checkbox" :disabled="node.locked" :checked="node.bypassZones"
        @change="emit('edit', { bypassZones: $event.target.checked })" />
    </label>
    <label>全场面光<input type="checkbox" :checked="mix.enabled"
      @change="emit('mix', { ...mix, enabled: $event.target.checked })" /></label>
    <label v-if="node?.kind === 'area' && !node.receiver && node.lightMode !== 'flag' && !node.bypassZones">
      单灯微调<input type="checkbox" v-model="local" />
    </label>
    <label v-if="!local">光比预设
      <select :value="preset" @change="emit('mix', zoneMix($event.target.value))">
        <option disabled value="">自定义</option>
        <option v-for="(look, key) in looks" :key="key" :value="key">{{ look[0] }}</option>
      </select>
    </label>
    <template v-for="(name, role) in zones" :key="role">
      <div>{{ name }} · EV
        <button v-if="local && node.zoneOverride?.[role]" :disabled="node.locked" @click="reset(role)">恢复继承</button>
      </div>
      <div class="s3-pair">
        <label v-for="(channel, i) in ['直射', '反射']" :key="channel">{{ channel }}
          <input :aria-label="name + channel + ' EV'" type="number" min="-4" max="4" step="0.05"
            :disabled="!mix.enabled || (local && node.locked)" :value="pair(role)[i]" @change="trim(role, i, $event.target)" />
        </label>
      </div>
    </template>
  </details>
</template>
