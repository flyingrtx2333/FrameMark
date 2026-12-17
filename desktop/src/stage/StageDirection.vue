<script setup>
import { computed } from 'vue'
import { reactions, vowels, framing, lightRoles, focalPlanes, directed, armAvailable } from '../../desktop/stage/direction-schema.mjs'

const props = defineProps(['node', 'nodes', 'frame', 'gestures'])
const emit = defineEmits(['edit', 'inspect'])
const d = computed(() => props.node.direction)
const subjects = computed(() => props.nodes.filter((n) => n.id !== props.node.id && !n.hidden && n.kind === 'model'))
const targets = computed(() => props.nodes.filter((n) => n.id !== props.node.id && !n.hidden))
const arms = computed(() => props.gestures?.filter(a => armAvailable(props.node, a.chain)) ?? [])
const hands = computed(() => arms.value.filter(a => a.curl).map(a =>
  [a.side + 'Curl', a.side === 'left' ? '左手收拢' : '右手收拢']))
const actor = computed(() => props.node.kind === 'model')
const camera = computed(() => props.node.kind === 'camera')
const tick = computed(() => Math.round(props.frame))
const current = computed(() => d.value?.cues?.findLast((k) => k.f <= tick.value))
const state = computed(() => current.value || d.value)
function valueAt(key, initial) {
  return d.value.cues?.findLast((c) => c.f <= tick.value && c[key] != null)?.[key] ?? d.value[key] ?? initial
}
const support = computed(() => valueAt('support', .5))
const rack = computed(() => d.value?.racks?.findLast((k) => k.f <= tick.value))
function setRack(focus) {
  const racks = (d.value.racks || []).filter((k) => k.f !== tick.value)
  if (focus) racks.push({ f: tick.value, focus })
  set({ racks: racks.sort((a, b) => a.f - b.f) })
}
function set(patch) {
  emit('edit', { direction: patch && { ...d.value, ...patch } })
}
function enable(on) {
  if (d.value) return set({ enabled: on })
  if (actor.value) return set({ amount: 0.85, head: 0.42, blink: true, listen: true })
  const target = subjects.value[0]?.id
  if (target)
    set(
      camera.value
        ? { target, mode: 'focus', damping: 0.5, amount: 1 }
        : { target, role: props.node.fillLight ? 'fill' : 'key', amount: 0.75 },
    )
}
function cue(patch) {
  const { target, mood, vowel, support, leftCurl, rightCurl } = state.value
  const f = tick.value
  if (f === 0 && !current.value) return set(patch)
  const cues = (d.value.cues || []).filter((k) => k.f !== f)
  if (patch) cues.push({ f, target, mood, vowel, support, leftCurl, rightCurl, ...patch })
  set({ cues: cues.sort((a, b) => a.f - b.f) })
}
function bind(target, mode = d.value.mode) {
  const partner =
    subjects.value.find((n) => n.id === d.value.partner && n.id !== target) ||
    subjects.value.find((n) => n.id !== target)
  set({ target, mode, partner: mode === 'pair' ? partner?.id : undefined })
}
</script>

<template>
  <details
    v-if="actor || ((camera || (node.kind === 'area' && node.lightMode !== 'flag')) && (subjects.length || d))"
    :open="!!d"
  >
    <summary>{{ actor ? '角色表演' : camera ? '人物摄影' : '人物动态布光' }}</summary>
    <label>启用<input type="checkbox" :checked="directed(node)" @change="enable($event.target.checked)" /></label>
    <template v-if="directed(node)">
      <template v-if="actor">
        <label
          >注视<select :value="state.target || ''" @change="cue({ target: $event.target.value || null })">
            <option value="">原视线</option>
            <option v-for="n in targets" :key="n.id" :value="n.id">{{ n.name }}</option>
          </select></label
        >
        <label
          >表情<select :value="state.mood || 'neutral'" @change="cue({ mood: $event.target.value })">
            <option v-for="(name, id) in reactions" :key="id" :value="id">{{ name }}</option>
          </select></label
        >
        <label
          >口型<select :value="state.vowel || ''" @change="cue({ vowel: $event.target.value })">
            <option v-for="(name, id) in vowels" :key="id" :value="id">{{ name }}</option>
          </select></label
        >
        <button v-if="current?.f === tick" class="s3-wide" @click="cue(null)">删除表演点 · {{ tick }}</button>
        <button v-else-if="tick" class="s3-wide" @click="cue({})">◇ 表演点 · {{ tick }}</button>
        <label v-for="[key, name, initial] in [
          ['eyes', '视线幅度', 1], ['head', '头部跟随', .42], ['torso', '躯干跟随', 0]
        ]" :key="key">{{ name }}
          <input type="range" min="0" max="1" step=".01" :value="d[key] ?? initial"
            @change="set({ [key]: +$event.target.value })" />
        </label>
        <label v-if="arms.length || d.gesture">手臂联动
          <input type="range" min="0" max="1" step=".01" :value="d.gesture ?? 0"
            @change="set({ gesture: +$event.target.value })" />
        </label>
        <template v-if="d.gesture">
          <span v-if="gestures && !arms.length">{{ gestures.length ? '手臂已手动控制' : '缺少手臂骨链' }}</span>
          <label v-if="arms.length">肩指联动
            <input type="range" min="0" max="1" step=".01" :value="d.articulation ?? 0"
              @change="set({ articulation: +$event.target.value })" />
          </label>
          <label v-for="[key, name] in hands" :key="key">
            {{ name }}
            <input type="range" min="0" max="1" step=".01" :value="valueAt(key, .32)"
              @change="cue({ [key]: +$event.target.value })" />
          </label>
        </template>
        <label>双脚定点<input type="checkbox" :checked="d.plant" @change="set({ plant: $event.target.checked })" /></label>
        <label v-if="d.plant">左脚承重 {{ Math.round(support * 100) }}%
          <input type="range" min="0" max="1" step=".01" :value="support"
            @change="cue({ support: +$event.target.value })" />
        </label>
        <label
          >自然眨眼<input type="checkbox" :checked="d.blink" @change="set({ blink: $event.target.checked })"
        /></label>
        <label
          >倾听反应<input type="checkbox" :checked="d.listen" @change="set({ listen: $event.target.checked })"
        /></label>
        <label
          >反向前轴<input type="checkbox" :checked="d.reverse" @change="set({ reverse: $event.target.checked })"
        /></label>
      </template>
      <template v-else>
        <label
          >主体<select :value="d.target" @change="bind($event.target.value)">
            <option v-for="n in subjects" :key="n.id" :value="n.id">{{ n.name }}</option>
          </select></label
        >
        <template v-if="camera">
          <label
            >构图<select :value="d.mode" @change="bind(d.target, $event.target.value)">
              <option
                v-for="(name, id) in framing"
                :key="id"
                :value="id"
                :disabled="id === 'pair' && subjects.length < 2"
              >
                {{ name }}
              </option>
            </select></label
          >
          <label v-if="d.mode === 'pair'"
            >搭档<select :value="d.partner" @change="set({ partner: $event.target.value })">
              <option v-for="n in subjects" :key="n.id" :value="n.id" :disabled="n.id === d.target">
                {{ n.name }}
              </option>
            </select></label
          >
          <template v-if="d.mode === 'pair'">
            <label
              >焦点<select :value="rack?.focus || 'both'" @change="setRack($event.target.value)">
                <option v-for="(label, id) in focalPlanes" :key="id" :value="id">{{ label }}</option>
              </select></label
            >
            <button v-if="rack?.f === tick" class="s3-wide" @click="setRack(null)">删除移焦点 · {{ tick }}</button>
          </template>
          <label v-if="d.mode !== 'focus'"
            >跟随阻尼<input
              type="range"
              min="0"
              max="1"
              step=".01"
              :value="d.damping ?? 0.5"
              @change="set({ damping: +$event.target.value })"
          /></label>
          <button v-if="!node.aperture" class="s3-wide" @click="emit('edit', { aperture: 4 })">启用景深 · f/4</button>
          <button class="s3-wide" @click="emit('inspect')">检查当前帧遮挡</button>
        </template>
        <label v-else
          >灯位<select :value="d.role" @change="set({ role: $event.target.value })">
            <option v-for="(name, id) in lightRoles" :key="id" :value="id">{{ name }}</option>
          </select></label
        >
      </template>
      <label v-if="!camera || d.mode !== 'focus'"
        >强度<input
          type="range"
          min="0"
          max="1"
          step=".01"
          :value="d.amount ?? (actor ? 0.85 : camera ? 1 : 0.75)"
          @change="set({ amount: +$event.target.value })"
      /></label>
    </template>
  </details>
</template>
