<script setup>
import { computed, ref, watch } from 'vue'
import { anchorNames, environmentLights, lightPresets, lightTargets, rigScopes } from '../../desktop/stage/lighting.mjs'

const props = defineProps(['node', 'nodes'])
const scope = ref('scene')
const bounce = ref(false)
const softEyes = ref(false)
const parentScope = computed(() => props.nodes.find(n => n.id === props.node.parent)?.lightRig?.scope)
const accentLights = computed(() => props.nodes.filter(n =>
  n.parent === props.node.id && n.kind === 'area' && (n.eyeLight || n.bounceLight)))
const emit = defineEmits(['place', 'edit'])
const preset = ref(props.node.kind === 'plane' ? 'street' : 'soft')
const environment = computed(() => Object.hasOwn(environmentLights, preset.value))
watch(environment, enabled => { scope.value = enabled ? 'subject' : 'scene' }, { immediate: true })
const reflectionStops = ref(0)
const side = ref('auto')
const follow = ref(false)
const manual = ref(false)
const stops = ref(0)
const fillStops = ref(0)
const span = ref(1)
const offset = ref([0, 0, 0])

function place() {
  const options = {
    preset: preset.value, follow: follow.value, side: side.value,
    stops: stops.value, fillStops: fillStops.value, scope: scope.value,
    reflectionStops: reflectionStops.value, bounce: !environment.value && bounce.value, softEyes: !environment.value && softEyes.value,
  }
  if (manual.value) Object.assign(options, { span: span.value, offset: [...offset.value] })
  emit('place', options)
}
</script>

<template>
  <details v-if="node.kind === 'area'" open>
    <summary>控光 · Cycles</summary>
    <label>作用
      <select :value="node.lightMode || 'full'" @change="emit('edit', { lightMode: $event.target.value })">
        <option value="full">照明</option>
        <option value="reflection">仅反射</option>
        <option value="flag">负补光板</option>
      </select>
    </label>
    <label v-if="node.lightMode !== 'flag'">直射范围
      <select :value="node.receiver || ''" @change="emit('edit', {
        receiver: $event.target.value || undefined,
        excludeReceiver: $event.target.value ? node.excludeReceiver : undefined,
      })">
        <option value="">{{ parentScope && parentScope !== 'scene' ? '跟随灯组' : '全场' }}</option>
        <template v-for="o in nodes" :key="o.id">
          <option v-if="!o.lightRig && lightTargets.includes(o.kind)" :value="o.id">{{ o.name }}</option>
        </template>
      </select>
    </label>
    <label v-if="node.receiver && node.lightMode !== 'flag'">排除所选对象
      <input type="checkbox" :checked="node.excludeReceiver" @change="emit('edit', { excludeReceiver: $event.target.checked })" />
    </label>
    <label v-if="node.lightMode !== 'flag'">椭圆灯面
      <input type="checkbox" :checked="node.roundLight" @change="emit('edit', { roundLight: $event.target.checked })" />
    </label>
    <template v-if="!node.lightMode || node.lightMode === 'full'">
      <label>镜面贡献 %
        <input type="number" min="0" max="100" step="1" :value="node.indirectOnly ? 0 : +((node.reflectionGain ?? 1) * 100).toFixed(2)"
          @change="emit('edit', { reflectionGain: Math.min(100, Math.max(0, Number($event.target.value))) / 100,
            hideTransmission: node.indirectOnly || node.hideTransmission, indirectOnly: undefined })" />
      </label>
      <label>透过玻璃可见
        <input type="checkbox" :checked="!node.indirectOnly && !node.hideTransmission"
          @change="emit('edit', { hideTransmission: !$event.target.checked,
            reflectionGain: node.indirectOnly ? 0 : node.reflectionGain, indirectOnly: undefined })" />
      </label>
    </template>
  </details>
  <details v-else-if="node.lightRig" open>
    <summary>灯组 · {{ anchorNames[node.lightRig.source] }} · {{ +node.lightRig.span.toFixed(3) }} m</summary>
    <div class="s3-row">
      <span>整组</span>
      <button v-for="ev in [-0.5, 0.5]" :key="ev" @click="emit('place', { adjust: { stops: ev } })">{{ ev > 0 ? '+' : '' }}{{ ev }} EV</button>
    </div>
    <div v-if="nodes.some(o => o.parent === node.id && o.fillLight)" class="s3-row">
      <span>补光</span>
      <button v-for="ev in [-0.5, 0.5]" :key="ev" @click="emit('place', { adjust: { fillStops: ev } })">{{ ev > 0 ? '+' : '' }}{{ ev }} EV</button>
    </div>
    <div v-if="nodes.some(o => o.parent === node.id && o.lightMode === 'reflection')" class="s3-row">
      <span>反射</span>
      <button v-for="ev in [-0.5, 0.5]" :key="ev" @click="emit('place', { adjust: { reflectionStops: ev } })">{{ ev > 0 ? '+' : '' }}{{ ev }} EV</button>
    </div>
    <label v-for="lamp in accentLights" :key="lamp.id">{{ lamp.name }}
      <input type="checkbox" :checked="!lamp.hidden" :disabled="lamp.locked" @change="emit('place', { panel: lamp.id })" />
    </label>
    <label>直射范围
      <select :value="node.lightRig.scope || 'scene'" @change="emit('edit', { lightRig: { ...node.lightRig, scope: $event.target.value } })">
        <option v-for="(label, key) in rigScopes" :key="key" :value="key">{{ label }}</option>
      </select>
    </label>
    <label>绑定对象
      <select :value="node.track || ''" @change="emit('place', { subject: $event.target.value })">
        <option value="" disabled>未绑定</option>
        <template v-for="o in nodes" :key="o.id">
          <option v-if="!o.lightRig && lightTargets.includes(o.kind)" :value="o.id">{{ o.name }}</option>
        </template>
      </select>
    </label>
    <label v-if="node.track">跟随位置
      <input type="checkbox" :checked="node.follow" @change="emit('edit', { follow: $event.target.checked })" />
    </label>
    <button v-if="nodes.some((o) => o.id === node.track && o.kind === 'model')" class="s3-wide"
      @click="emit('place', { subject: node.track, capture: true })">
      {{ node.lightRig.path ? '更新头部跟随' : '烘焙头部跟随' }}
    </button>
  </details>
  <details v-else-if="lightTargets.includes(node.kind)">
    <summary>电影布光</summary>
    <label>灯组
      <select v-model="preset">
        <option v-for="(label, key) in lightPresets" :key="key" :value="key">{{ label }}</option>
      </select>
    </label>
    <label>主光方向
      <select v-model="side">
        <option value="auto">自动</option>
        <option value="left">画面左侧</option>
        <option value="right">画面右侧</option>
      </select>
    </label>
    <label>直射范围
      <select v-model="scope">
        <option v-for="(label, key) in rigScopes" :key="key" :value="key">{{ label }}</option>
      </select>
    </label>
    <label v-if="!environment">下方柔补<input type="checkbox" v-model="bounce" /></label>
    <label v-if="!environment">柔和眼神光<input type="checkbox" v-model="softEyes" /></label>
    <label>整组 EV<input v-model.number="stops" type="number" min="-4" max="4" step="0.05" /></label>
    <label>补光 EV<input v-model.number="fillStops" type="number" min="-4" max="4" step="0.05" /></label>
    <label>反射 EV<input v-model.number="reflectionStops" type="number" min="-4" max="4" step="0.05" /></label>
    <label>跟随位置<input v-model="follow" type="checkbox" /></label>
    <label>手动锚点<input v-model="manual" type="checkbox" /></label>
    <template v-if="manual">
      <div class="s3-vector">
        <span>局部</span>
        <input v-for="(_, i) in offset" :key="i" v-model.number="offset[i]" :aria-label="'锚点 ' + 'XYZ'[i]"
          type="number" step="0.01" />
      </div>
      <label>尺度 m<input v-model.number="span" type="number" min="0.01" max="20" step="0.01" /></label>
    </template>
    <button class="s3-wide" @click="place">添加灯组</button>
  </details>
</template>
