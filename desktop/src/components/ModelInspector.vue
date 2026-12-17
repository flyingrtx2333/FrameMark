<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import StoryCloseIcon from './StoryCloseIcon.vue'

const props = defineProps({ model: { type: Object, required: true } })
const emit = defineEmits(['close'])
const dialog = ref(), canvas = ref(), view = shallowRef(null)
const error = ref(''), index = ref(-1), playing = ref(false), time = ref(0)
const lines = ref(false), bones = ref(false)
const clip = computed(() => view.value?.clips[index.value])
const controller = new AbortController()

onMounted(async () => {
  dialog.value.showModal()
  const { signal } = controller
  try {
    const { inspectModel } = await import('@/stage/modelInspection.js')
    if (!signal.aborted) view.value = await inspectModel(canvas.value, props.model, signal, t => { time.value = t })
  } catch (e) {
    if (!signal.aborted) error.value = '无法检视模型 · ' + e.message
  }
})
onBeforeUnmount(() => {
  controller.abort()
  dialog.value?.close()
})
function changeClip(event) {
  index.value = Number(event.target.value)
  playing.value = !!clip.value
  view.value.select(index.value)
}
function togglePlay() {
  playing.value = !playing.value
  view.value.play(playing.value)
}
function seek(event) {
  playing.value = false
  view.value.seek(Number(event.target.value))
}
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="model-inspector" :aria-label="'检视 ' + model.name"
      @cancel.prevent="emit('close')" @keydown.stop @click.self="emit('close')">
      <header>
        <strong :title="model.name">{{ model.name }}</strong>
        <slot />
        <button type="button" aria-label="关闭检视" @click="emit('close')"><StoryCloseIcon /></button>
      </header>
      <div class="model-inspector__viewport" :class="{ 'model-inspector__viewport--cel': view?.character }">
        <canvas ref="canvas" aria-label="三维模型" @dblclick="view?.focus('front')" />
        <div v-if="!view" :role="error ? 'alert' : 'status'">{{ error || '正在载入 GLB…' }}</div>
        <nav v-else aria-label="模型视角">
          <button v-if="view.character" type="button" @click="view.focus('portrait')">斜侧</button>
          <button type="button" @click="view.focus('front')">正面</button>
          <button type="button" @click="view.focus('side')">侧面</button>
          <button type="button" @click="view.focus('back')">背面</button>
          <button v-if="view.hasHead" type="button" @click="view.focus('head')">头部</button>
        </nav>
      </div>
      <footer v-if="view">
        <select v-if="view.clips.length" aria-label="模型动作" :value="index" @change="changeClip">
          <option value="-1">初始姿势</option>
          <option v-for="(a, i) in view.clips" :key="i" :value="i">{{ a.name || '动作 ' + (i + 1) }}</option>
        </select>
        <template v-if="clip">
          <button type="button" @click="togglePlay">{{ playing ? '暂停' : '播放' }}</button>
          <input type="range" aria-label="动作进度" min="0" :max="clip.duration" step="any" :value="time" @input="seek" />
          <output>{{ time.toFixed(2) }} / {{ clip.duration.toFixed(2) }} s</output>
        </template>
        <span v-else>{{ view.character ? '赛璐璐　' : '' }}三角面 {{ view.triangles.toLocaleString() }}　材质 {{ view.materials }}</span>
        <button v-if="view.hasBones" type="button" :aria-pressed="bones" @click="bones = !bones; view.display(lines, bones)">骨骼</button>
        <button type="button" :aria-pressed="lines" @click="lines = !lines; view.display(lines, bones)">线框</button>
      </footer>
    </dialog>
  </Teleport>
</template>
