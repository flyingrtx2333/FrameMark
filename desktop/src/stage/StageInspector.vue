<script setup>
import { computed, ref, watch } from 'vue'
import { faceCapture } from '../../desktop/stage/capture.mjs'
import OpticalEyes from './OpticalEyes.vue'
import SurfaceSlots from './SurfaceSlots.vue'
import CharacterPhysics from './CharacterPhysics.vue'
import WindField from './WindField.vue'
import CharacterLook from './CharacterLook.vue'
import SurfaceDetail from './SurfaceDetail.vue'
import SurfaceOptics from './SurfaceOptics.vue'
import MaterialNodes from './MaterialNodes.vue'
import StageZones from './StageZones.vue'
import StageLighting from './StageLighting.vue'
import StageDirection from './StageDirection.vue'
import StageContact from './StageContact.vue'
import { fieldLimits, generators } from '../../desktop/stage/world.mjs'
import { at, kinds, opticalControls, upsertKey } from '../../desktop/stage/timeline.mjs'

const props = defineProps([
  'node', 'shot', 'pose', 'assets', 'info', 'frame', 'total', 'cast',
  'ease', 'showBones', 'pin', 'liveFocus', 'project', 'motionState',
])
const emit = defineEmits(['issue', 'edit', 'key', 'change', 'camera', 'capture', 'bones', 'pin', 'focus', 'restoreMap', 'previewLook', 'opticalEyes', 'swapModel', 'lighting', 'inspectEyes'])
const captureRate = ref(60)
const captureFile = ref()
async function captureFaces(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  const actor = props.node,
    start = props.frame
  try {
    if (file.size > 32 * 1024 ** 2) throw Error('表情数据超过 32 MB')
    const text = await file.text()
    if (actor !== props.node || actor.locked) return
    const tracks = faceCapture(text, faces.value, start, props.total, captureRate.value)
    const patches = {}
    for (const { name, keys } of tracks) {
      const track = actor.faces?.[name] || { value: 0 }
      const first = keys[0].f,
        last = keys.at(-1).f
      const kept = (track.keys || []).filter((k) => k.f < first || k.f > last)
      if (first > 0 && !kept.some((k) => k.f < first))
        kept.push({ f: first - 1, value: track.value || 0, ease: 'hold' })
      const next = [...kept, ...keys].sort((a, b) => a.f - b.f)
      if (next.length > 10000) throw Error('表情关键帧超过 10000 帧')
      patches[name] = { ...track, keys: next }
    }
    apply('导入表情捕捉', () => (actor.faces = { ...actor.faces, ...patches }))
  } catch (e) {
    emit('issue', e.message)
  }
}
function appendSpring() {
  apply('添加动力骨链', () => {
    ;(props.node.springs ??= []).push({
      bone: bone.value,
      length: 3,
      stiffness: 0.28,
      damping: 0.22,
      gravity: 4,
      wind: 1,
    })
  })
}
function appendDriver() {
  apply('添加形变驱动', () => {
    ;(props.node.drivers ??= []).push({ bone: bone.value, shape: face.value, angle: 90, weight: 1 })
  })
}
const models = computed(() => props.assets.filter((a) => a.type === 'model'))
const maps = computed(() => props.assets.filter((a) => a.type === 'texture'))
const reflectors = computed(() => props.shot.nodes.filter((n) => n.kind === 'plane' || n.kind === 'water'))
const asset = computed(() => models.value.find((a) => a.id === props.node?.asset))
const reference = ref(''),
  bone = ref(''),
  motion = ref(''),
  face = ref(''),
  mapped = ref('')
const source = computed(() => models.value.find((a) => a.id === (reference.value || asset.value?.id)))
const bones = computed(() => props.info[asset.value?.id]?.joints || asset.value?.joints || [])
const faces = computed(() => props.info[asset.value?.id]?.faces || asset.value?.shapes || [])
const clips = computed(() => props.info[source.value?.id]?.clips || source.value?.clips || [])
const joint = computed(() => at(props.node?.bones?.[bone.value] || { r: [0, 0, 0] }, props.frame))
const autoFocus = computed(() => props.node?.focusTarget || (props.node?.track && !props.node?.manualFocus))
function setFocus(value) {
  // Object IDs never contain a dot. Reserve these entries for camera modes.
  const focusTarget = value.startsWith('.') ? '' : value
  const patch = { focusTarget, manualFocus: value === '.manual' }
  if (focusTarget && !props.node.focusOffset) patch.focusOffset = [0, 0, 0]
  emit('edit', patch)
}
watch(
  () => props.node?.id,
  () => {
    reference.value = ''
    mapped.value = ''
  },
)
watch(
  bones,
  () => {
    if (!bones.value.includes(bone.value)) bone.value = bones.value[0] || ''
  },
  { immediate: true },
)
watch(
  faces,
  () => {
    if (!faces.value.includes(face.value)) face.value = faces.value[0] || ''
  },
  { immediate: true },
)
watch(
  clips,
  () => {
    if (!clips.value.includes(motion.value)) motion.value = clips.value[0] || ''
  },
  { immediate: true },
)
const vectors = computed(() =>
  [
    ['p', '位置'],
    ['r', '旋转'],
    ['s', '缩放'],
    ['target', '目标'],
    ['offset', '跟踪点'],
    ['focusOffset', '对焦点'],
    ['wind', '风速'],
  ].filter(
    ([k]) =>
      props.node[k] &&
      !(k === 'target' && props.node.track) &&
      !(k === 'r' && props.node.target) &&
      !(k === 'focusOffset' && !props.node.focusTarget) &&
      !(k === 'offset' && !props.node.track),
  ),
)
const numbers = computed(() =>
  [
    ['lens', '焦距 mm', 2, 500, 1],
    ['focus', '焦点 m', 0.01, 20000, 0.1],
    ['aperture', '光圈 ƒ', 0, 64, 0.1],
    ['power', '强度', 0, 100000, 0.1],
    ['angle', '锥角', 1, 180, 1],
    ['size', props.node?.kind === 'area' ? '宽度 m' : '大小', 0.0001, 100, 0.01],
    ['metal', '金属度', 0, 1, 0.01],
    ['rough', '粗糙度', 0, 1, 0.01],
    ['glow', '自发光', 0, 100, 0.1],
    ['opacity', props.node?.kind === 'smoke' ? '密度' : '不透明度', 0, 1, props.node?.kind === 'smoke' ? 0.001 : 0.01],
    ['count', '数量', 1, props.node?.kind === 'city' ? 1024 : props.node?.kind === 'forest' ? 3000 : 20000, 1],
    ['wear', '磨损', 0, 1, 0.01],
  ].filter(([k]) => props.node[k] != null && !(k === 'size' && props.node.kind === 'spot') &&
    !(k === 'power' && props.node.lightMode === 'flag')),
)
function number(event, min = -1e5, max = 1e5) {
  const v = Number(event.target.value)
  return Math.max(min, Math.min(max, Number.isFinite(v) ? v : 0))
}
function vector(k, i, event) {
  const values = (props.pose[k] || props.node[k]).slice()
  values[i] = number(event, k === 's' ? 0.0001 : -1e5)
  emit('edit', { [k]: values })
}
function apply(label, fn) {
  fn()
  emit('change', label)
}
function addClip() {
  if (!motion.value) return
  apply('添加动作', () => {
    const act = {
      clip: motion.value,
      start: props.frame,
      end: props.total - 1,
      speed: 1,
      offset: 0,
      fade: 0,
      out: 0,
      loop: true,
    }
    if (reference.value && reference.value !== props.node.asset) act.asset = reference.value
    ;(props.node.actions ??= []).push(act)
  })
}
function adjustClip(c, k, e) {
  const start = c.start ?? 0,
    end = c.end ?? props.total - 1
  if (k === 'start') c.start = Math.round(number(e, 0, end))
  else if (k === 'end') c.end = Math.round(number(e, start, props.total - 1))
  else c[k] = number(e, k === 'speed' ? 0.05 : 0, props.total)
  emit('change', '调整动作')
}
function fine(i, event) {
  apply('骨骼关键帧', () => {
    const all = (props.node.bones ??= {})
    const track = (all[bone.value] ??= { r: [0, 0, 0] })
    const r = joint.value.r.slice()
    r[i] = number(event)
    upsertKey(track, props.frame, { r }, props.ease)
  })
}
function expression(event) {
  apply('表情关键帧', () => {
    const track = ((props.node.faces ??= {})[face.value] ??= { value: 0 })
    upsertKey(track, props.frame, { value: number(event, 0, 1) }, props.ease)
  })
}
function addIK(gaze) {
  apply('添加约束', () => {
    ;(props.node.ik ??= []).push({ tip: bone.value, chain: 2, p: [0, 1, 1], gaze })
  })
  emit('pin', props.node.ik.length - 1)
}
function moveIK(track, i, event) {
  const p = at(track, props.frame).p.slice()
  p[i] = number(event)
  apply('定位关键帧', () => upsertKey(track, props.frame, { p }, props.ease))
}
function override(e) {
  apply('材质', () => {
    if (e.target.checked) Object.assign(props.node, { color: '#a5acb4', metal: 0, rough: 0.5, glow: 0, opacity: 1 })
    else
      for (const key of [
        'color', 'metal', 'rough', 'glow', 'opacity',
        'map',
        'normal',
        'roughMap',
        'metalMap',
        'occlusionMap',
        'emissionMap',
        'coatRoughMap',
        'microNormal',
        'heightMap',
        'absorptionMap',
        'contactMap',
        'scratchMap',
        'normalStrength',
        'microStrength',
        'scratches',
        'displacement',
        'subdivision',
        'layers',
        'repeat',
        'skin',
        'optics',
      ])
        delete props.node[key]
  })
}
function changeMap(k) {
  if (props.node[k] && k === 'metalMap' && !props.node.metal) props.node.metal = 1
  if (props.node[k] && k === 'emissionMap' && !props.node.glow) props.node.glow = 1
  emit('change', '贴图')
}
const material = computed(() => props.node?.color && !['area', 'point', 'sun', 'spot'].includes(props.node.kind))
</script>
<template>
  <div class="s3-inspector">
    <fieldset v-if="node" :disabled="node.locked">
      <div class="s3-prop-head">
        <span>{{ kinds[node.kind] }}</span
        ><input
          v-model.trim="node.name"
          aria-label="对象名称"
          maxlength="80"
          @change="emit('change', '重命名')"
        /><button @click="emit('focus')" title="聚焦 F">◎</button>
      </div>
      <details open>
        <summary>变换</summary>
        <label
          >父级<select v-model="node.parent" @change="emit('change', '层级')">
            <option value="">场景</option>
            <option
              v-for="o in shot.nodes.filter((o) => o.kind === 'group' && o.id !== node.id)"
              :key="o.id"
              :value="o.id"
            >
              {{ o.name }}
            </option>
          </select></label
        >
        <div class="s3-vector" v-for="[k, title] in vectors" :key="k">
          <span>{{ title }}</span>
          <input
            v-for="(v, i) in pose[k]"
            :key="i"
            type="number"
            :title="title + ' · ' + 'XYZ'[i]"
            :aria-label="title + 'XYZ'[i]"
            :value="+v.toFixed(4)"
            :step="k === 'r' ? 1 : 0.05"
            @change="vector(k, i, $event)"
          />
        </div>
        <label v-if="!node.parent && ['sphere', 'box', 'cylinder', 'model'].includes(node.kind)"
          >刚体<select v-model="node.physics" @change="emit('change', '刚体')">
            <option value="">关闭</option>
            <option value="static">静态碰撞</option>
            <option value="dynamic">动态</option>
          </select></label
        >
        <button class="s3-wide" @click="emit('key')">◇ 插入关键帧</button>
      </details>
      <StageDirection :key="'direction-'+node.id" :node="node" :nodes="shot.nodes" :frame="frame" :gestures="info[node.asset]?.gestures"
        @edit="emit('edit', $event)" @inspect="emit('inspectEyes')" />
      <StageLighting :key="node.id" :node="node" :nodes="shot.nodes" @place="emit('lighting', $event)" @edit="emit('edit', $event)" />
      <StageContact :node="node" :nodes="shot.nodes" :shot="shot" :frame="frame"
        @edit="emit('edit', $event)" @issue="emit('issue', $event)" />
      <details v-if="generators[node.kind]" open>
        <summary>{{ kinds[node.kind] }}</summary>
        <label v-if="['forest', 'city'].includes(node.kind)"
          >散布模型
          <select v-model="node.scatterAsset" @change="emit('change', '散布模型')">
            <option :value="undefined">内置</option>
            <option
              v-for="a in models.filter((a) => a.meshes && !a.joints?.length && !a.clips?.length)"
              :value="a.id"
              :key="a.id"
            >
              {{ a.name }}
            </option>
          </select>
        </label>
        <button
          v-if="node.kind === 'terrain' && node.relief == null"
          class="s3-wide"
          @click="apply('程序地形', () => Object.assign(node, { seed: 7, relief: 1.6, frequency: 3, steps: 96 }))"
        >
          启用程序地形
        </button>
        <template v-for="([label, min, max, step], key) in fieldLimits" :key="key">
          <label v-if="node[key] != null"
            >{{ label }}
            <input
              type="number"
              :value="node[key]"
              :min="min"
              :max="max"
              :step="step"
              @change="
                apply(
                  label,
                  () => (node[key] = step === 1 ? Math.round(number($event, min, max)) : number($event, min, max)),
                )
              "
            />
          </label>
        </template>
      </details>
      <details v-if="node.kind === 'camera'" open>
        <summary>摄影机</summary>
        <div class="s3-row">
          <button @click="emit('camera')">切入此机位</button><button @click="emit('capture')">对齐视口</button>
        </div>
        <label
          >瞄准<select
            :value="node.track || ''"
            @change="emit('edit', { track: $event.target.value, offset: [0, 0, 0], follow: false })"
          >
            <option value="">手动</option>
            <option v-for="o in shot.nodes.filter((o) => o !== node)" :key="o.id" :value="o.id">{{ o.name }}</option>
          </select></label
        >
        <label v-if="node.track"
          >随目标移动<input type="checkbox" v-model="node.follow" @change="emit('change', '跟拍')"
        /></label>
        <label
          >对焦
          <select
            :value="node.focusTarget || (node.track && !node.manualFocus ? '.aim' : '.manual')"
            @change="setFocus($event.target.value)"
          >
            <option value=".manual">手动</option>
            <option v-if="node.track" value=".aim">跟随瞄准点</option>
            <option v-for="o in shot.nodes.filter((o) => o.id !== node.id)" :key="o.id" :value="o.id">
              {{ o.name }}
            </option>
          </select>
        </label>
        <label
          >传感器 mm<input
            type="number"
            :value="node.sensor || 36"
            min="5"
            max="100"
            @change="emit('edit', { sensor: number($event, 5, 100) })"
        /></label>
        <label
          >手持<input
            type="range"
            :value="node.shake || 0"
            min="0"
            max="1"
            step=".01"
            @change="emit('edit', { shake: number($event, 0, 1) })"
        /></label>
      </details>
      <details open v-if="node.kind === 'model' || node.color || numbers.length">
        <summary>{{ node.kind === 'camera' ? '镜头' : node.kind === 'model' || material ? '表面' : '灯光' }}</summary>
        <template v-if="node.kind === 'model'">
          <label
            >模型<select
              :value="node.asset"
              @change="emit('swapModel', $event.target.value)"
            >
              <option v-for="a in models.filter((a) => !a.motionOnly)" :key="a.id" :value="a.id">{{ a.name }}</option>
            </select></label
          >
          <label
            >角色<select v-model="node.castId" @change="emit('change', '绑定角色')">
              <option value="">无</option>
              <option v-for="c in cast" :key="c.id" :value="c.id">{{ c.extracted_name }}</option>
            </select></label
          >
          <label>发丝避让<input type="checkbox" v-model="node.hairGuard" @change="emit('change', '发丝避让')" /></label>
          <label>平滑曲面<input type="checkbox" v-model="node.smooth" @change="emit('change', '平滑')" /></label>
          <label>覆盖材质<input type="checkbox" :checked="!!node.color" @change="override" /></label>
        </template>
        <label v-if="node.color && node.lightMode !== 'flag'"
          >颜色<input type="color" v-model="node.color" @change="emit('change', '颜色')"
        /></label>
        <label v-if="node.kind === 'smoke'">上升 m/s<input type="number" min="0" max="100" step=".01" :value="node.rise ?? 0"
          @change="apply('上升速度', () => (node.rise = number($event, 0, 100)))" /></label>
        <label v-if="node.kind === 'smoke'">
          湍流频率
          <input
            type="number"
            min="0"
            max="100"
            step="0.25"
            :value="node.turbulence ?? 0"
            @change="apply('湍流频率', () => (node.turbulence = number($event, 0, 100)))"
          />
        </label>
        <label v-for="[k, l, min, max, step] in numbers" :key="k"
          >{{ l }}
          <input
            type="number"
            :disabled="k === 'focus' && !!autoFocus"
            :value="+(k === 'focus' && autoFocus ? (liveFocus ?? pose[k]) : pose[k]).toFixed(4)"
            :step="step"
            :min="min"
            :max="max"
            @change="
              emit('edit', { [k]: k === 'count' ? Math.round(number($event, min, max)) : number($event, min, max) })
            "
          />
        </label>
        <label v-if="node.kind === 'camera'">
          光圈叶片
          <select :value="node.blades ?? 0" @change="emit('edit', { blades: Number($event.target.value) })">
            <option :value="0">圆形</option>
            <option v-for="i in 14" :key="i" :value="i + 2">{{ i + 2 }}</option>
          </select>
        </label>
        <label v-for="([label, min, max, step, fallback], key) in opticalControls[node.kind]" :key="key"
          v-show="key !== 'spread' || node.lightMode !== 'flag'">
          {{ label }}
          <input
            type="number"
            :min="min"
            :max="max"
            :step="step"
            :placeholder="String(fallback ?? pose.size)"
            :value="node[key] ?? ''"
            :disabled="key === 'bladeAngle' && !node.blades"
            @change="emit('edit', { [key]: $event.target.value === '' ? undefined : number($event, min, max) })"
          />
        </label>
        <template v-if="material">
          <label
            v-for="[k, title] in [
              ['map', '贴图'],
              ['normal', '法线'],
              ['roughMap', '粗糙贴图'],
              ['metalMap', '金属贴图'],
              ['occlusionMap', '遮蔽贴图'],
              ['emissionMap', '发光贴图'],
              ['coatRoughMap', '漆面粗糙度'], ['microNormal','微法线'], ['heightMap','高度'], ['absorptionMap','吸收'],
              ['contactMap', '介质接触遮罩'], ['scratchMap', '划痕遮罩'],
            ]"
            :key="k"
            >{{ title
            }}<select v-model="node[k]" :disabled="k === 'map' && !!node.layers?.length" @change="changeMap(k)">
              <option value="">无</option>
              <option v-for="a in maps" :key="a.id" :value="a.id">{{ a.name }}</option>
            </select></label
          >
          <label
            >UV 重复<input
              type="number"
              min=".01"
              max="256"
              step=".25"
              :value="node.repeat ?? 1"
              @change="emit('edit', { repeat: number($event, 0.01, 256) })"
          /></label>
          <label
            >次表面<input
              type="range"
              min="0"
              max="1"
              step=".01"
              :value="node.skin || 0"
              @change="emit('edit', { skin: number($event, 0, 1) })"
          /></label>
        </template>
      </details>
      <details v-if="material && !['smoke', 'particles', 'forest', 'city', 'snow', 'rain'].includes(node.kind)">
        <summary>光学材质</summary>
        <SurfaceDetail :node="node" @change="emit('change', $event)" />
        <SurfaceOptics :environment="!node.characterLook && !node.skin && !asset?.joints?.length" :source="node" :value="node.optics" @change="emit('edit', { optics: $event })" />
      </details>
      <CharacterLook
        v-if="node.kind === 'model' && !node.color && asset"
        :node="node"
        :asset="asset"
        :report="info[node.asset]?.character || asset.character"
        @preview="emit('previewLook', $event)"
        @edit="emit('edit', $event)"
      />
      <OpticalEyes v-if="node.kind === 'model' && !node.color && asset?.joints?.length && asset.materials?.length && !asset.source?.startsWith('cornea:')"
        :key="node.asset" :asset="asset" :locked="node.locked" @create="emit('opticalEyes', $event)" />
      <SurfaceSlots
        v-if="node.kind === 'model' && !node.color"
        :node="node"
        :maps="maps"
        :materials="info[node.asset]?.materials || asset?.materials"
        :surfaces="info[node.asset]?.surfaces || asset?.surfaces"
        :spare-maps="info[node.asset]?.spareMaps" :environment="!node.characterLook && !asset?.joints?.length"
        @restore-map="emit('restoreMap', $event)"
        @change="emit('change', $event)"
      />
      <MaterialNodes
        v-if="material && !['smoke', 'particles', 'rain', 'snow'].includes(node.kind)"
        :node="node"
        @change="emit('change', $event)"
      />
      <details v-if="node.kind === 'model'" :open="!!bones.length">
        <summary>角色表演</summary>
        <label
          >动作源<select v-model="reference">
            <option value="">当前模型</option>
            <option v-for="a in models.filter((a) => a.clips?.length && a.id !== node.asset)" :key="a.id" :value="a.id">
              {{ a.name }}
            </option>
          </select></label
        >
        <div class="s3-row">
          <select v-model="motion" aria-label="动作">
            <option v-for="m in clips" :key="m">{{ m }}</option></select
          ><button :disabled="!motion" @click="addClip">＋ 动作</button>
        </div>
        <section v-for="(c, j) in node.actions" :key="j" class="s3-clip">
          <div class="s3-row">
            <strong>{{ c.clip }}</strong
            ><button @click="apply('移除动作', () => node.actions.splice(j, 1))">移除</button>
          </div>
          <div
            class="s3-pair"
            v-for="row in [
              [
                ['start', '起帧'],
                ['end', '止帧'],
              ],
              [
                ['fade', '淡入'],
                ['out', '淡出'],
              ],
              [
                ['speed', '速度'],
                ['offset', '偏移秒'],
              ],
            ]"
            :key="row[0][0]"
          >
            <label v-for="[k, title] in row" :key="k"
              >{{ title
              }}<input
                type="number"
                :min="k === 'speed' ? 0.05 : 0"
                :step="k === 'speed' || k === 'offset' ? 0.05 : 1"
                :value="c[k] ?? (k === 'end' ? total - 1 : 0)"
                @change="adjustClip(c, k, $event)"
            /></label>
          </div>
          <label>循环<input type="checkbox" v-model="c.loop" @change="emit('change', '循环')" /></label>
          <template v-if="c.asset">
            <label
              >源骨骼<select v-model="mapped">
                <option v-for="v in models.find((a) => a.id === c.asset)?.joints" :key="v">{{ v }}</option>
              </select></label
            >
            <label v-if="mapped"
              >重定向<select
                :value="c.map?.[mapped] || mapped"
                @change="apply('重定向', () => (c.map = { ...c.map, [mapped]: $event.target.value }))"
              >
                <option v-for="v in bones" :key="v">{{ v }}</option>
              </select></label
            >
          </template>
        </section>
        <template v-if="bones.length">
          <button class="s3-wide" :class="{ active: showBones }" @click="emit('bones')">显示骨架</button>
          <label
            >骨骼<select v-model="bone">
              <option v-for="b in bones" :key="b">{{ b }}</option>
            </select></label
          >
          <div class="s3-vector">
            <span>姿势</span
            ><input
              type="number"
              v-for="(v, i) in joint.r"
              :aria-label="'姿势' + 'XYZ'[i]"
              :key="i"
              :value="+v.toFixed(2)"
              @change="fine(i, $event)"
            />
          </div>
          <div class="s3-row">
            <button @click="addIK(false)">＋ 手脚定位</button><button @click="addIK(true)">＋ 视线</button>
          </div>
          <section v-for="(track, index) in node.ik" :key="index" class="s3-clip">
            <div class="s3-row">
              <button :class="{ active: pin === index }" @click="emit('pin', pin === index ? -1 : index)">
                {{ track.tip }} · {{ track.gaze ? '视线' : '定位' }}</button
              ><button
                @click="
                  emit('pin', -1);
                  apply('移除约束', () => node.ik.splice(index, 1))
                "
              >
                移除
              </button>
            </div>
            <label v-if="!track.gaze"
              >关节数<input
                type="number"
                min="1"
                max="8"
                :value="track.chain"
                @change="apply('定位关节', () => (track.chain = Math.round(number($event, 1, 8))))"
            /></label>
            <div class="s3-vector">
              <span>目标</span
              ><input
                type="number"
                v-for="(v, i) in at(track, frame).p"
                :key="i"
                :aria-label="'目标' + 'XYZ'[i]"
                :value="+v.toFixed(3)"
                step=".01"
                @change="moveIK(track, i, $event)"
              />
            </div>
          </section>
        </template>
        <template v-if="faces.length">
          <div class="s3-row">
            <label>采集 fps<input type="number" min="1" max="240" v-model.number="captureRate" /></label>
            <button @click="captureFile.click()">导入表情 CSV</button>
            <input ref="captureFile" type="file" accept=".csv" hidden @change="captureFaces" />
          </div>
          <label
            >表情<select v-model="face">
              <option v-for="item in faces" :key="item">{{ item }}</option>
            </select></label
          >
          <label
            >权重<input
              type="range"
              min="0"
              max="1"
              step=".01"
              :value="at(node.faces?.[face] || { value: 0 }, frame).value"
              @change="expression"
          /></label>
        </template>
      </details>
      <CharacterPhysics v-if="node.kind==='model' && asset" :key="node.id + node.asset" :node="node"
        :asset="asset" :project="project" :motion-state="motionState" @issue="emit('issue',$event)" @change="emit('change',$event)" />
      <details v-if="node.kind === 'model' && bones.length">
        <summary>骨链与形变</summary>
        <label
          >起始骨骼<select v-model="bone">
            <option v-for="b in bones" :key="b">{{ b }}</option>
          </select></label
        >
        <button class="s3-wide" :disabled="!!node.secondary || node.springs?.some((r) => r.bone === bone)" @click="appendSpring">
          ＋ 动力骨链
        </button>
        <section class="s3-clip" v-for="(s, i) in node.springs" :key="s.bone">
          <div class="s3-row">
            <strong>{{ s.bone }}</strong
            ><button @click="apply('移除骨链', () => node.springs.splice(i, 1))">移除</button>
          </div>
          <label
            v-for="[k, l, min, max, step] in [
              ['length', '节数', 1, 16, 1],
              ['stiffness', '回弹', 0.01, 1, 0.01],
              ['damping', '阻尼', 0, 1, 0.01],
              ['gravity', '重力', 0, 30, 0.1],
              ['wind', '风力', -30, 30, 0.1],
            ]"
            :key="k"
          >
            {{ l
            }}<input
              :type="k === 'length' ? 'number' : 'range'"
              :min="min"
              :max="max"
              :step="step"
              :value="s[k]"
              @change="
                apply(
                  '骨链动力',
                  () => (s[k] = k === 'length' ? Math.round(number($event, min, max)) : number($event, min, max)),
                )
              "
            />
          </label>
        </section>
        <template v-if="faces.length">
          <label
            >形态键<select v-model="face">
              <option v-for="f in faces" :key="f">{{ f }}</option>
            </select></label
          >
          <button class="s3-wide" @click="appendDriver">＋ 关节驱动形变</button>
          <section class="s3-clip" v-for="(d, i) in node.drivers" :key="i">
            <div class="s3-row">
              <strong>{{ d.bone }} → {{ d.shape }}</strong
              ><button @click="apply('移除驱动', () => node.drivers.splice(i, 1))">移除</button>
            </div>
            <label
              >满幅角 °<input
                type="number"
                min="1"
                max="180"
                :value="d.angle"
                @change="apply('驱动角度', () => (d.angle = number($event, 1, 180)))"
            /></label>
            <label
              >权重<input
                type="range"
                min="0"
                max="1"
                step=".01"
                v-model.number="d.weight"
                @change="emit('change', '驱动权重')"
            /></label>
          </section>
        </template>
      </details>
    </fieldset>
    <WindField :shot="shot" @change="emit('change', $event)" />
    <StageZones :node="node" :shot="shot" @edit="emit('edit', $event)"
      @mix="apply('分区布光', () => (shot.lightMix = $event))" />
    <details :open="!node">
      <summary>世界环境</summary>
      <label>天空<input type="color" v-model="shot.sky" @change="emit('change', '天空')" /></label>
      <label
        >HDRI<select v-model="shot.environment" @change="emit('change', '环境光')">
          <option value="">无</option>
          <option v-for="a in assets.filter((a) => a.type === 'environment')" :key="a.id" :value="a.id">
            {{ a.name }}
          </option>
        </select></label
      >
      <label
        v-for="[k, l, step, min, max] in [
          ['ambient', '环境强度', 0.05, 0],
          ['skyYaw', '环境旋转 °', 1, -360, 360],
          ['skyEV', '背景曝光', 0.1, -10, 10],
          ['fog', '雾密度', 0.0001, 0],
          ['fogHeight', '雾层高度 m', 0.5, 0, 20000],
          ['exposure', '曝光', 0.1, -10],
          ['bloom', '辉光', 0.1, 0],
          ['volume', '体积密度', 0.001, 0, 1],
          ['volumeRange', '体积范围 m', 1, 0.1, 3000],
          ['wear', '磨损', 0.05, 0, 1],
        ]"
        :key="k"
        >{{ l
        }}<input
          type="number"
          :value="shot[k] ?? (k === 'volumeRange' ? 50 : 0)"
          :min="min"
          :max="max ?? 100"
          :step="step"
          @change="apply(l, () => (shot[k] = number($event, min, max ?? 100)))"
      /></label>
      <label
        >雾色<input
          type="color"
          :value="shot.haze || shot.sky"
          @change="apply('雾色', () => (shot.haze = $event.target.value))"
      /></label>
      <label>运动模糊<input type="checkbox" v-model="shot.blur" @change="emit('change', '运动模糊')" /></label>
      <label v-if="shot.blur"
        >快门角 °<input
          type="number"
          min="1"
          max="360"
          :value="shot.shutter ?? 151.2"
          @change="apply('快门角', () => (shot.shutter = number($event, 1, 360)))"
      /></label>
    </details>
    <details>
      <summary>光照预览</summary>
      <label>光追反弹
        <select
          :value="shot.rayBounces ?? ''"
          @change="apply('光追反弹', () => (shot.rayBounces = $event.target.value === '' ? undefined : Number($event.target.value)))"
        >
          <option value="">自动</option>
          <option value="0">仅直接光</option>
          <option v-for="n in 4" :key="n" :value="n">{{ n }} 次</option>
        </select>
      </label>
      <label
        >时序抗锯齿
        <input
          type="checkbox"
          :checked="shot.temporalAA"
          @change="apply('时序抗锯齿', () => (shot.temporalAA = $event.target.checked))"
        />
      </label>
      <label
        >平面反射
        <select :value="shot.mirror || ''" @change="apply('平面反射', () => (shot.mirror = $event.target.value))">
          <option value="">关闭</option>
          <option v-for="m in reflectors" :key="m.id" :value="m.id">{{ m.name }}</option>
        </select>
      </label>
      <label
        v-for="[key, title, max] in [
          ['sunBounce', '日光反弹', 4],
          ['probeGI', '动态间接光', 4],
          ['indirect', '屏幕间接光', 4],
          ['contact', '环境遮蔽', 3],
          ['reflections', '屏幕反射', 3],
        ]"
        :key="key"
      >
        {{ title
        }}<input
          type="range"
          min="0"
          :max="max"
          step=".05"
          :value="shot[key] || 0"
          @change="apply(title, () => (shot[key] = number($event, 0, max)))"
        />
      </label>
      <label v-if="shot.probeGI > 0"
        >探针范围 (m)
        <input type="number" min="2" max="80" :value="shot.probeSpan ?? 12"
          @change="apply('探针范围', () => (shot.probeSpan = number($event, 2, 80)))"
      /></label>
      <label v-if="shot.sunBounce > 0"
        >反弹次数
        <select :value="shot.sunBounces ?? 1" @change="apply('反弹次数', () => (shot.sunBounces = Number($event.target.value)))">
          <option v-for="n in 3" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
    </details>
  </div>
</template>
