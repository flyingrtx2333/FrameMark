<script setup>
import { computed, ref } from 'vue'
import { at, cameraAt, defaultCurve } from '../../desktop/stage/timeline.mjs'
const props = defineProps(['shot', 'node', 'frame', 'total', 'playing', 'ease', 'audio', 'auto', 'continuous'])
const emit = defineEmits(['seek', 'play', 'select', 'change', 'key', 'ease', 'auto', 'continuous', 'preview'])
const graphs = ref(false),
  axis = ref(0),
  property = ref('p')
const span = computed(() => Math.max(props.total - 1, 1))
const pct = (n) => Math.max(0, Math.min(100, (100 * n) / span.value)) + '%'
const tracks = computed(() =>
  props.shot.nodes.filter(
    (n) =>
      n.id === props.node?.id ||
      n.keys?.length ||
      n.actions?.length ||
      n.ik?.length ||
      n.direction?.cues?.length ||
      n.direction?.racks?.length ||
      Object.keys(n.bones || {}).length ||
      Object.keys(n.faces || {}).length ||
      n.kind === 'camera',
  ),
)
const rows = computed(() =>
  tracks.value.flatMap((n) => [
    { label: n.name, id: n.id, track: n },
    ...(n.direction?.cues?.length ? [{ label: '表演 · ' + n.name, id: n.id, track: { keys: n.direction.cues } }] : []),
    ...(n.direction?.racks?.length && n.direction.mode === 'pair'
      ? [{ label: '移焦 · ' + n.name, id: n.id, track: { keys: n.direction.racks } }] : []),
    ...Object.entries(n.bones || {}).map(([label, track]) => ({ label, id: n.id, track })),
    ...Object.entries(n.faces || {}).map(([label, track]) => ({ label, id: n.id, track })),
    ...(n.ik || []).map((track) => ({ label: track.tip + ' · IK', id: n.id, track })),
  ]),
)
const chosen = computed(() => props.node?.keys?.find((k) => k.f === props.frame))
function seek(event, dragKey, track) {
  event.preventDefault()
  const ruler = event.currentTarget.closest('.s3-lane')
  const bounds = ruler.getBoundingClientRect()
  const move = (e) => {
    const f = Math.min(span.value, Math.max(0, Math.round(((e.clientX - bounds.x) / bounds.width) * span.value)))
    if (dragKey && !track.some((k) => k !== dragKey && k.f === f)) {
      dragKey.f = f
      track.sort((a, b) => a.f - b.f)
    }
    emit('seek', f)
  }
  if (!dragKey) move(event)
  else emit('seek', dragKey.f)
  const end = () => {
    if (dragKey) emit('change', '移动关键帧')
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
}
function moveClip(event, clip, id) {
  if (props.shot.nodes.find((n) => n.id === id)?.locked) return
  const lane = event.currentTarget.closest('.s3-lane').getBoundingClientRect()
  const start = clip.start ?? 0,
    end = clip.end ?? span.value
  emit('select', id)
  emit('seek', start)
  const move = (e) => {
    const delta = Math.max(
      -start,
      Math.min(span.value - end, Math.round(((e.clientX - event.clientX) / lane.width) * span.value)),
    )
    clip.start = start + delta
    clip.end = end + delta
    emit('seek', clip.start)
  }
  const done = () => {
    window.removeEventListener('pointermove', move)
    emit('change', '移动动作')
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', done, { once: true })
}
function remove(arr, k) {
  arr.splice(arr.indexOf(k), 1)
  emit('change', '移除关键帧')
}
function setEase(value) {
  emit('ease', value)
  if (value === 'bezier') graphs.value = true
  if (chosen.value && !props.node.locked) {
    chosen.value.ease = value
    emit('change', '插值')
  }
}
const channels = [
  ['p', '位置'],
  ['r', '旋转'],
  ['s', '缩放'],
  ['target', '目标'],
  ['offset', '跟踪点'],
  ['focusOffset', '对焦点'],
  ['lens', '焦距'],
  ['focus', '焦点'],
  ['aperture', '光圈'],
  ['power', '强度'],
  ['opacity', '透明度'],
  ['glow', '自发光'],
]
const read = (value) => (Array.isArray(value) ? value[axis.value] : value)
const graph = computed(() => {
  const n = props.node,
    k = property.value
  if (!n) return null
  const samples = Array.from({ length: 151 }, (_, i) => read(at(n, (span.value * i) / 150)[k]) ?? 0)
  const keys = (n.keys || []).filter((key) => key[k] !== undefined)
  const values = samples.concat(keys.map((key) => read(key[k])))
  const lo = Math.min(...values),
    hi = Math.max(...values),
    range = hi - lo || 1
  const y = (v) => (hi === lo ? 50 : 92 - (84 * (v - lo)) / range)
  const points = keys.map((key) => ({ key, x: (100 * key.f) / span.value, y: y(read(key[k])) }))
  const path = samples.map((v, i) => i * 4 + ',' + y(v)).join(' ')
  const handles = []
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i]
    if (a.key.ease !== 'bezier' || a.y === b.y) continue
    const curve = a.key.curve || defaultCurve
    for (const j of [0, 2]) {
      const origin = j ? b : a
      handles.push({ a, b, j, origin, x: a.x + (b.x - a.x) * curve[j], y: a.y + (b.y - a.y) * curve[j + 1] })
    }
  }
  return { lo, hi, range, path, points, handles }
})
function dragCurve(event, point) {
  if (props.node.locked) return
  const rect = event.currentTarget.parentElement.getBoundingClientRect()
  const { range } = graph.value,
    field = property.value
  const key = point.key || point.a.key
  const value = read(key[field])
  emit('seek', key.f)
  const unit = (x) => Math.max(0, Math.min(1, x))
  const move = (e) => {
    if (point.key) {
      let v = value + ((event.clientY - e.clientY) * range) / (rect.height * 0.84)
      if (field === 's' || field === 'focus' || field === 'lens') v = Math.max(0.001, v)
      if (['power', 'glow', 'opacity'].includes(field)) v = Math.max(0, v)
      if (field === 'opacity') v = Math.min(1, v)
      if (field === 'aperture') v = Math.max(0, Math.min(64, v))
      if (Array.isArray(key[field])) key[field][axis.value] = v
      else key[field] = v
    } else {
      const { a, b, j } = point
      const curve = (key.curve ??= [...defaultCurve])
      curve[j] = unit(((100 * (e.clientX - rect.x)) / rect.width - a.x) / (b.x - a.x))
      curve[j + 1] = unit(((100 * (e.clientY - rect.y)) / rect.height - a.y) / (b.y - a.y))
    }
    emit('preview')
  }
  const done = () => {
    window.removeEventListener('pointermove', move)
    emit('change', '调整曲线')
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', done, { once: true })
}
</script>
<template>
  <div class="s3-timeline">
    <div class="s3-row s3-transport">
      <button aria-label="首帧" @click="emit('seek', 0)">|◀</button>
      <button aria-label="上一帧" @click="emit('seek', Math.max(0, frame - 1))">‹</button>
      <button :class="{ active: playing }" :aria-label="playing ? '暂停' : '播放'" @click="emit('play')">
        {{ playing ? 'Ⅱ' : '▶' }}
      </button>
      <button aria-label="下一帧" @click="emit('seek', Math.min(total - 1, frame + 1))">›</button>
      <span class="s3-time">{{ (frame / 30).toFixed(2) }}s　{{ frame }} / {{ total - 1 }}</span>
      <button :class="{ active: continuous }" @click="emit('continuous')">连播</button>
      <span class="s3-flex"></span>
      <button :class="{ record: auto }" @click="emit('auto')">● 自动打帧</button>
      <button :disabled="!node || node.locked" @click="chosen ? remove(node.keys, chosen) : emit('key')">
        {{ chosen ? '◆ 移除' : '◇ 打帧' }}
      </button>
      <select :value="chosen?.ease || ease" aria-label="插值" @change="setEase($event.target.value)">
        <option value="linear">线性</option>
        <option value="smooth">缓入缓出</option>
        <option value="hold">保持</option>
        <option value="bezier">贝塞尔</option>
      </select>
      <button :class="{ active: graphs }" @click="graphs = !graphs">曲线</button>
    </div>
    <div class="s3-lanes">
      <div class="s3-track s3-ruler">
        <span>轨道 · 30 fps</span>
        <div class="s3-lane" @pointerdown="seek">
          <small
            v-for="i in Math.min(10, Math.ceil(total / 15))"
            :key="i"
            :style="{ left: pct(((i - 1) * span) / Math.min(10, Math.ceil(total / 15))) }"
            >{{ Math.round(((i - 1) * span) / Math.min(10, Math.ceil(total / 15))) }}</small
          >
          <i class="s3-cursor" :style="{ left: pct(frame) }"></i>
        </div>
      </div>
      <div class="s3-track">
        <button @click="emit('select', cameraAt(shot, frame))">机位</button>
        <div class="s3-lane" @pointerdown="seek">
          <button
            v-for="c in [{ f: 0, id: shot.camera, base: true }, ...shot.cuts]"
            :key="c.id + '-' + c.f + '-' + c.base"
            class="s3-cut"
            :style="{ left: pct(c.f) }"
            @pointerdown.stop="
              emit('seek', c.f);
              emit('select', c.id)
            "
            @contextmenu.prevent="!c.base && remove(shot.cuts, c)"
          >
            {{ shot.nodes.find((n) => n.id === c.id)?.name }}
          </button>
          <i class="s3-cursor" :style="{ left: pct(frame) }"></i>
        </div>
      </div>
      <div v-if="graphs && graph" class="s3-track s3-graph">
        <div>
          <select v-model="property" aria-label="曲线属性">
            <option v-for="[value, title] in channels.filter(([k]) => node[k] != null)" :key="value" :value="value">
              {{ title }}
            </option>
          </select>
          <select v-if="Array.isArray(node[property])" v-model="axis" aria-label="坐标轴">
            <option v-for="(v, i) in ['X', 'Y', 'Z']" :key="v" :value="i">{{ v }}</option>
          </select>
          <p>{{ graph.lo.toFixed(2) }} — {{ graph.hi.toFixed(2) }}</p>
        </div>
        <div class="s3-lane" @pointerdown="seek">
          <svg viewBox="0 0 600 100" width="100%" height="100%" preserveAspectRatio="none">
            <polyline
              :points="graph.path"
              stroke="#e9b858"
              stroke-width="2"
              fill="none"
              vector-effect="non-scaling-stroke"
            />
            <line
              v-for="(h, i) in graph.handles"
              :key="i"
              :x1="h.origin.x * 6"
              :x2="h.x * 6"
              :y1="h.origin.y"
              :y2="h.y"
              stroke="#85bbff"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <button
            v-for="(h, i) in graph.handles"
            :key="'h' + i"
            class="s3-handle"
            aria-label="贝塞尔手柄"
            :style="{ left: h.x + '%', top: h.y + '%' }"
            @pointerdown.stop.prevent="dragCurve($event, h)"
          ></button>
          <button
            v-for="p in graph.points"
            :key="p.key.f"
            class="s3-handle value"
            :title="p.key.f + ' · ' + read(p.key[property]).toFixed(3)"
            :style="{ left: p.x + '%', top: p.y + '%' }"
            @pointerdown.stop.prevent="dragCurve($event, p)"
          ></button>
          <i class="s3-cursor" :style="{ left: pct(frame) }"></i>
        </div>
      </div>
      <div class="s3-track" v-for="(row, i) in rows" :key="i" :class="{ picked: row.id === node?.id }">
        <button @click="emit('select', row.id)">{{ row.label }}</button>
        <div class="s3-lane" @pointerdown="seek">
          <span
            class="s3-strip motion"
            v-for="(c, j) in row.track.actions"
            :key="j"
            :style="{ left: pct(c.start || 0), width: pct((c.end ?? span) - (c.start || 0)) }"
            @pointerdown.stop.prevent="moveClip($event, c, row.id)"
            >{{ c.clip }}</span
          >
          <button
            class="s3-diamond"
            v-for="key in row.track.keys"
            :key="key.f"
            :class="{ exact: key.f === frame }"
            :title="row.label + ' · ' + key.f"
            :style="{ left: pct(key.f) }"
            @pointerdown.stop="
              emit('select', row.id);
              !shot.nodes.find((n) => n.id === row.id).locked && seek($event, key, row.track.keys)
            "
            @contextmenu.prevent="!shot.nodes.find((n) => n.id === row.id).locked && remove(row.track.keys, key)"
          >
            ◆
          </button>
          <i class="s3-cursor" :style="{ left: pct(frame) }"></i>
        </div>
      </div>
      <div class="s3-track" v-for="(a, i) in audio" :key="'audio-' + i">
        <span>{{ a.name }}</span>
        <div class="s3-lane" @pointerdown="seek">
          <span class="s3-strip sound" :style="{ left: pct(a.from), width: pct(a.to - a.from) }">{{ a.name }}</span
          ><i class="s3-cursor" :style="{ left: pct(frame) }"></i>
        </div>
      </div>
    </div>
  </div>
</template>
