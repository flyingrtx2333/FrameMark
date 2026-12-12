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
const file = computed(() => '/media/' + props.master.id + '-' + frameLabel(current.value - 1) + '.exr')
const size = computed(() => manifest.value?.frames.reduce((s, f) => s + f.bytes, 0) || props.master.bytes)
let timer,
  disposed = false
function position() {
  if (player.value) player.value.currentTime = (current.value - 1) / rate.value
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
  frame.value = Math.min(props.master.count, Math.max(1, 1 + Math.floor((props.time || 0) * rate.value + 0.0001)))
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
      action,
      action === 'repair'
        ? {}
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
          @timeupdate="frame = Math.min(master.count, Math.floor($event.target.currentTime * rate + 0.0001) + 1)"
        ></video>
      </div>
      <div class="master-actions">
        <button v-if="output" type="button" @click="original = !original">{{ original ? '看调色' : '看原片' }}</button>
        <label
          >帧 <input type="number" min="1" :max="master.count" step="1" v-model.number="frame" @change="go"
        /></label>
        <a :href="file" download>单帧 EXR</a><a :href="sequence" download>完整序列</a>
        <a :href="'/media/' + master.id + '.json'" download>清单</a>
        <button :disabled="working" type="button" @click="run('repair')">校验修复</button>
      </div>
      <template v-if="manifest">
        <div class="master-tags">
          {{ manifest.resolution.join(' × ') }} · {{ manifest.color }} · {{ manifest.view }} · {{ manifest.device }} ·
          {{ manifest.blender }} <br />合成{{ master.passes.map((k) => ' · ' + passes[k]).join('') }}
        </div>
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
