<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { storyApi as api } from '@/api/story.js'
import { clock, rates, frameLabel, passes } from '../../desktop/stage/delivery.mjs'

const props = defineProps(['episodeId', 'master', 'proxy', 'time'])
const emit = defineEmits(['task', 'open'])
const panel = ref()
const viewing = ref(false)
const manifest = shallowRef()
const selected = ref(''),
  material = ref(-1),
  ev = ref(0),
  tint = ref('#ffffff')
const layer = ref('Composite')
const refineTransmission = ref(false)
const refine = computed(() => layer.value === 'Composite' && refineTransmission.value &&
  manifest.value?.auxiliary?.includes('Filtered.Trans.R'))
const offset = computed(() => original.value || !output.value ? props.master.offset || 0 : 0)
const frame = ref(1),
  working = ref(false),
  message = ref(''),
  error = ref('')
const output = ref(''),
  original = ref(false),
  player = ref()
const url = computed(() => (original.value || !output.value ? manifest.value?.proxy || props.proxy : output.value))
const objects = computed(() => Object.entries(manifest.value?.objects || {}))
const entry = computed(() => manifest.value?.objects?.[selected.value])
const rate = computed(() => clock(props.master.rate).fps)
const sequence = computed(
  () => '/api/story/episodes/' + props.episodeId + '/stage3d/masters/' + props.master.id + '/archive',
)
const current = computed(() => Math.max(1, Math.min(props.master.count, Math.round(Number(frame.value) || 1))))
const usage = computed(() => manifest.value?.frames[current.value - 1]?.sampleUsage)
const pixels = computed(() => manifest.value?.resolution[0] * manifest.value?.resolution[1])
const percent = (part, total) => (100 * part / total).toFixed(1) + '%'
const file = computed(() => '/media/' + props.master.id + '-' + frameLabel(current.value - 1) + '.exr')
const size = computed(() => manifest.value?.frames.reduce((s, f) => s + f.bytes + (f.aux?.bytes || 0), 0) || props.master.bytes)
let timer,
  disposed = false
function position() {
  if (player.value) player.value.currentTime = (current.value - 1 + offset.value) / rate.value
}
function go() {
  frame.value = current.value
  if (output.value.endsWith('.png')) original.value = true
  position()
}
watch(selected, () => (material.value = -1))
async function load() {
  manifest.value = await api.stageMaster(props.episodeId, props.master.id)
  if (!entry.value) selected.value = objects.value[0]?.[0] || ''
}
async function open() {
  emit('open')
  frame.value = Math.min(props.master.count, Math.max(1, 1 - (props.master.offset || 0) + Math.floor((props.time || 0) * rate.value + 0.0001)))
  viewing.value = true
  original.value = true
  panel.value.showModal()
  error.value = ''
  try {
    await load()
  } catch (e) {
    error.value = e.message
  }
}
async function run(action, preview = false) {
  if (working.value) return
  working.value = true
  error.value = ''
  message.value = '等待处理'
  try {
    const job = await api.processMaster(
      props.episodeId,
      props.master.id,
      action === 'layer' ? 'grade' : action,
      action === 'repair'
        ? {}
        : action === 'layer' ? {
            layer: layer.value,
            frame: preview ? current.value - 1 : undefined,
            refineTransmission: refine.value || undefined,
          }
        : {
            object: selected.value,
            material: material.value < 0 ? undefined : material.value,
            tint: tint.value,
            ev: ev.value,
            frame: preview ? current.value - 1 : undefined,
          },
    )
    emit('task', job)
    await refresh(job.id)
  } catch (e) {
    error.value = e.message
    working.value = false
    message.value = ''
  }
}
async function refresh(id) {
  try {
    const job = await api.job(id)
    if (disposed) return
    message.value = job.message
    if (['RUNNING', 'PENDING'].includes(job.status)) {
      timer = setTimeout(() => refresh(id), 1200)
      return
    }
    working.value = false
    emit('task', job)
    if (job.status === 'FAILED') error.value = job.error_message
    if (job.status !== 'DONE') return
    if (job.result_json.output_url) {
      output.value = job.result_json.output_url
      original.value = false
      message.value = job.result_json.video_id ? '已保存为候选版本' : '预览完成'
    } else await load()
  } catch (e) {
    working.value = false
    error.value = e.message
  }
}
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
})
</script>
<template>
  <button type="button" @click.stop="open">EXR 母版</button>
  <Teleport to="body">
    <dialog ref="panel" class="master-review" aria-label="EXR 母版" @close="viewing = false" @keydown.stop>
      <header>
        <strong>EXR 母版</strong
        ><span>{{ master.count }} 帧 · {{ rates[master.rate] }} fps · {{ (size / 2 ** 20).toFixed(1) }} MiB</span>
        <button type="button" @click="panel.close()">关闭</button>
      </header>
      <div v-if="viewing && (manifest || error)" class="master-screen">
        <img v-if="url.endsWith('.png')" :src="url" alt="母版审片" />
        <video
          v-else
          ref="player"
          :src="url"
          controls
          preload="metadata"
          @loadedmetadata="position"
          @timeupdate="frame = Math.max(1,Math.min(master.count, Math.floor($event.target.currentTime * rate + 0.0001) + 1 - offset))"
        ></video>
      </div>
      <div class="master-actions">
        <button v-if="output" type="button" @click="original = !original">{{ original ? '看结果' : '看原片' }}</button>
        <label
          >帧 <input type="number" min="1" :max="master.count" step="1" v-model.number="frame" @change="go"
        /></label>
        <template v-if="master.layout === 'cinema41'">
          <span>源帧 {{ current + (manifest?.snapshot?.settings?.frame ?? master.first) }}</span>
          <select v-model="layer" aria-label="母版图层">
            <option value="ViewLayer">原始</option><option value="Spatial">空间降噪</option>
            <option value="Temporal">时域重建</option><option value="Composite">最终合成</option>
          </select>
          <label v-if="layer === 'Composite' && manifest?.auxiliary?.includes('Filtered.Trans.R')">
            <input v-model="refineTransmission" type="checkbox" />透射降噪
          </label>
          <button type="button" :disabled="working" @click="run('layer',true)">{{ refine ? '预览当前帧' : '查看图层' }}</button>
          <button v-if="refine && master.count > 1" type="button" :disabled="working" @click="run('layer')">生成区间候选</button>
          <a :href="'/media/'+master.id+'-a-'+frameLabel(current-1)+'.exr'" download>辅助 EXR</a>
        </template>
        <a :href="file" download>单帧 EXR</a><a :href="sequence" download>完整序列</a>
        <a :href="'/media/' + master.id + '.json'" download>清单</a>
        <button :disabled="working" type="button" @click="run('repair')">校验修复</button>
      </div>
      <template v-if="manifest">
        <div class="master-tags">
          {{ manifest.resolution.join(' × ') }} · {{ manifest.color }} · {{ manifest.view }} · {{ manifest.device }} ·
          {{ manifest.blender }} <br />合成{{ master.passes.map((k) => ' · ' + passes[k]).join('') }}
        </div>
        <details v-if="usage" class="master-samples">
          <summary>本帧采样 · 平均 {{ (usage.samples / pixels).toFixed(1) }} · {{ percent(usage.capped, pixels) }} 像素达到上限 {{ usage.maximum }}</summary>
          <table aria-label="本帧采样量最高的对象">
            <thead>
              <tr><th>主要可见对象</th><th>画面占比</th><th>采样占比</th><th>平均采样</th><th>达上限像素</th></tr>
            </thead>
            <tbody>
              <tr v-for="o in usage.objects" :key="o.id">
                <th scope="row">{{ manifest.objects[o.id]?.name || o.id }}</th>
                <td>{{ percent(o.pixels, pixels) }}</td>
                <td>{{ percent(o.samples, usage.samples) }}</td>
                <td>{{ (o.samples / o.pixels).toFixed(1) }}</td>
                <td>{{ percent(o.capped, o.pixels) }}</td>
              </tr>
            </tbody>
          </table>
        </details>
        <fieldset v-if="objects.length" :disabled="working">
          <legend>局部调色</legend>
          <label
            >对象<select v-model="selected">
              <option v-for="([id, n], i) in objects" :key="id" :value="id">{{ i + 1 }} · {{ n.name }}</option>
            </select></label
          >
          <label
            >材质<select v-model="material">
              <option :value="-1">全部</option>
              <option v-for="(_, i) in entry?.materials" :key="i" :value="i">材质 {{ i + 1 }}</option>
            </select></label
          >
          <label
            >曝光 {{ ev.toFixed(1) }} EV <input type="range" min="-6" max="6" step=".1" v-model.number="ev"
          /></label>
          <label>色调<input type="color" v-model="tint" /></label>
          <div class="master-actions">
            <button
              type="button"
              @click="
                tint = '#ffffff';
                ev = 0
              "
            >
              重置
            </button>
            <button v-if="master.count > 1" type="button" @click="run('grade', true)">预览当前帧</button>
            <button type="button" class="master-apply" @click="run('grade')">
              {{ manifest.delivery.still ? '生成单帧' : '生成候选版本' }}
            </button>
          </div>
        </fieldset>
      </template>
      <footer v-if="message || error" role="status" :class="{ problem: error }">{{ error || message }}</footer>
    </dialog>
  </Teleport>
</template>
