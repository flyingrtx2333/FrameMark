<script setup>
import { computed, onMounted, ref } from 'vue'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
import StoryVideoPlayer from './StoryVideoPlayer.vue'
import { filmTargetKbps, rifeRates } from '../../desktop/film-target.mjs'
import { storyApi } from '@/api/story.js'

const props = defineProps({ episodeId: String, film: Object, output: Object, busy: Boolean, error: String, position: Number, focus: Object, clipLabels: Object, lastComparison: Object })
const emit = defineEmits(['close', 'confirm', 'seek', 'selectRange', 'timing', 'compare'])
const info = ref(null)
const rifeFps = ref(null)
const exportMode = ref('quality')
const focusIndex = computed(() => info.value?.clipIds?.indexOf(props.focus?.id) ?? -1)
const focusRange = computed(() => {
  const index = focusIndex.value
  if (index < 0 || !info.value.clipRates?.[index]) return null
  const ends = info.value.clipEnds
  return {start: ends[index-1] || 0, end: ends[index]}
})
function selectFocus() {
  const {start,end} = focusRange.value
  fields.value = [clock(start),clock(end)]
  emit('seek',start)
}
const failure = ref('')
const fields = ref(['', ''])
const labels = ['起点', '终点']
function clock(seconds) {
  const ms = Math.round(seconds * 1000)
  return String(Math.floor(ms/60000)).padStart(2,'0') + ':' + (ms%60000/1000).toFixed(3).padStart(6,'0')
}
function seconds(text) {
  const parts = text.trim().match(/^(?:(\d+)[:：]([0-5]?\d(?:\.\d+)?)|(\d+(?:\.\d+)?))$/)
  return parts ? Number(parts[3] ?? Number(parts[1])*60 + Number(parts[2])) : NaN
}
const bounds = computed(() => fields.value.map(seconds))
const range = computed(() => {
  if (!info.value || props.output) return null
  const {fps,duration} = info.value
  const [a,b] = bounds.value
  const start = Math.round(a*fps)/fps, end = Math.round(b*fps)/fps
  if (!(start >= 0 && end > start && b <= duration + .0005)) return null
  return {start,end}
})
const partial = computed(() => range.value && (range.value.start > 0 || range.value.end < info.value.duration))
const clipChoices = computed(() => {
  const ids = info.value?.clipIds || []
  const ends = info.value?.clipEnds || []
  return ends.map((end, index) => ({
    index,
    id: ids[index] || String(index),
    start: index > 0 ? ends[index - 1] : 0,
    end,
    label: props.clipLabels?.[ids[index]] || `分镜 ${index + 1}`,
  }))
})
const selectedClipRange = computed(() => {
  const clips = clipChoices.value
  if (!clips.length) return { from: 0, to: 0, exact: false }
  const current = range.value
  if (!current || !info.value?.fps) return { from: 0, to: clips.length - 1, exact: true }
  const tol = 0.5 / info.value.fps + 1e-4
  const foundFrom = clips.findIndex((clip) => clip.end > current.start + tol)
  const from = foundFrom >= 0 ? foundFrom : clips.length - 1
  let to = clips.length - 1
  for (let i = clips.length - 1; i >= from; i -= 1) {
    if (clips[i].start < current.end - tol) {
      to = i
      break
    }
  }
  const exact = Math.abs(clips[from].start - current.start) <= tol
    && Math.abs(clips[to].end - current.end) <= tol
  return { from, to, exact }
})
function selectShotRange(fromIndex, toIndex) {
  const clips = clipChoices.value
  if (!clips.length) return
  const startIdx = Math.max(0, Math.min(clips.length - 1, fromIndex))
  const endIdx = Math.max(startIdx, Math.min(clips.length - 1, toIndex))
  const start = clips[startIdx].start
  const end = clips[endIdx].end
  fields.value = [clock(start), clock(end)]
  emit('seek', start)
}
function selectShotStart(nextFrom) {
  selectShotRange(nextFrom, Math.max(nextFrom, selectedClipRange.value.to))
}
function selectShotEnd(nextTo) {
  selectShotRange(Math.min(selectedClipRange.value.from, nextTo), nextTo)
}
const outputFps = computed(() => rifeFps.value || info.value?.fps)
const rifeCount = computed(() => {
  if (!range.value || !rifeFps.value) return 0
  const {clipEnds,clipRates} = info.value
  return clipRates.filter((rate,i) => rate > 0 && rate < rifeFps.value - .001
    && clipEnds[i] > range.value.start && (clipEnds[i-1] || 0) < range.value.end).length
})
const duration = computed(() => {
  if (!range.value) return info.value.duration
  const fps = outputFps.value
  return (Math.round(range.value.end * fps) - Math.round(range.value.start * fps)) / fps
})
function confirm(compareRife = false) {
  const selection = partial.value || compareRife ? range.value : null
  emit('confirm',selection,{exportMode:exportMode.value,...(rifeFps.value ? {rifeFps:rifeFps.value,compareRife} : {})})
}
const specs = computed(() => {
  if (!partial.value) return info.value
  const {start,end} = range.value
  const {clipEnds,cueRanges} = info.value
  const subtitleCount = cueRanges.filter(([a,b])=>a<end && b>start).length
  return {subtitleCount, crf:subtitleCount ? info.value.crf : info.value.baseCrf,
    clipCount:clipEnds.filter((t,i)=>t>start+1e-7 && (clipEnds[i-1] || 0)<end-1e-7).length}
})
function reset() {
  fields.value = [clock(0),clock(info.value.duration)]
}
function mark(index, time, seek = true) {
  const {fps,duration} = info.value
  if (!Number.isFinite(time) || time > duration+.0005) return
  const value = Math.round(time*fps)/fps
  fields.value[index] = clock(value)
  if (seek) emit('seek', Math.max(0,value - index/fps))
}
async function readInfo() {
  failure.value = ''
  try {
    if (props.output) {
      const file = await storyApi.videoInfo(props.output.output_url)
      info.value = {
        ...file,
        clipCount: props.output.timeline?.length, subtitleCount: props.output.subtitle_cue_count,
      }
    } else {
      info.value = await storyApi.previewFilmExport(props.episodeId, props.film)
      exportMode.value = info.value.exportMode || 'quality'
      emit('timing',info.value.clipEnds)
      reset()
    }
  } catch (reason) {
    failure.value = reason.message
  }
}
onMounted(readInfo)
</script>

<template>
  <WorkbenchOverlay title="导出预览" width="920px" kind="film-export" :busy="busy" @close="$emit('close')">
    <div class="film-export-layout">
      <StoryVideoPlayer v-if="output" :src="output.output_url" film label="成片预览" />
      <slot v-else />
      <dl v-if="info" class="film-export-specs">
        <div><dt>分辨率</dt><dd>{{ info.width }} × {{ info.height }}</dd></div>
        <div><dt>帧率</dt><dd>{{ outputFps ? outputFps + ' FPS' : '未知' }}</dd></div>
        <div v-if="!output && info.hardware" class="export-mode">
          <dt><label for="film-export-mode">编码</label></dt>
          <dd>
            <select id="film-export-mode" v-model="exportMode" :disabled="busy">
              <option value="fast">极速 · 硬件</option>
              <option value="quality">高画质</option>
            </select>
          </dd>
        </div>
        <div v-else-if="output?.encoder"><dt>编码</dt><dd>{{ output.encoder === 'copy' ? '原画直出' : output.encoder === 'libx264' ? '高画质' : '极速 · 硬件' }}</dd></div>
        <div v-if="!output" class="export-rife">
          <dt><label for="export-rife-rate">AI 补帧</label></dt>
          <dd>
            <span v-if="rifeFps && range">{{ rifeCount }} 段</span>
            <select id="export-rife-rate" v-model="rifeFps" :disabled="busy">
              <option :value="null">关闭</option>
              <option v-for="rate in rifeRates" :key="rate" :value="rate">RIFE · {{ rate }}</option>
            </select>
          </dd>
        </div>
        <div v-else-if="output.interpolation"><dt>AI 补帧</dt><dd>{{ output.interpolation.model }}</dd></div>
        <div><dt>格式</dt><dd>{{ info.format }}<template v-if="info.codec"> · {{ info.codec }}</template></dd></div>
        <div v-if="!output && exportMode === 'fast'"><dt>目标码率</dt><dd>{{ (filmTargetKbps(info.width,info.height,outputFps,specs.crf)/1000).toFixed(1) }} Mbps</dd></div>
        <div v-else-if="info.crf"><dt>视频码率</dt><dd>动态 · CRF {{ specs.crf }}</dd></div>
        <div v-else-if="info.videoKbps"><dt>视频码率</dt><dd>{{ (info.videoKbps / 1000).toFixed(2) }} Mbps</dd></div>
        <div v-if="info.size && info.duration"><dt>总平均码率</dt><dd>{{ (info.size * 8 / info.duration / 1e6).toFixed(2) }} Mbps</dd></div>
        <div><dt>音频</dt><dd>{{ info.audio || '无' }}<template v-if="info.sampleRate"> · {{ info.sampleRate / 1000 }} kHz</template></dd></div>
        <div><dt>时长</dt><dd>{{ Number(duration.toFixed(3)) }} 秒</dd></div>
        <div v-if="info.clipCount"><dt>片段</dt><dd>{{ specs.clipCount }} 个</dd></div>
        <div><dt>字幕</dt><dd>{{ output?.burned_subtitle_url ? '已嵌入' : specs.subtitleCount ? '嵌入画面' : '无' }}</dd></div>
        <div v-if="info.size"><dt>文件大小</dt><dd>{{ (info.size / 1e6).toFixed(1) }} MB</dd></div>
      </dl>
      <div v-else-if="failure" class="film-export-error">
        <p role="alert" class="wb-error">{{ failure }}</p>
        <button type="button" @click="readInfo">重试</button>
      </div>
      <p v-else role="status">正在读取导出参数…</p>
    </div>
    <div v-if="info && !output" class="export-range">
      <div class="export-range-bar" :style="{ '--from': (range?.start || 0)/info.duration*100+'%', '--to': (range?.end || 0)/info.duration*100+'%' }">
        <i :style="{left: Math.min(100,position/info.duration*100)+'%'}"></i>
        <input v-for="(label,i) in labels" :key="label" type="range" min="0" :max="Math.round(info.duration*info.fps)"
          :value="Math.round((bounds[i] || 0)*info.fps)" :aria-label="'拖动'+label" :disabled="busy"
          @input="mark(i,Number($event.target.value)/info.fps,false)" @change="mark(i,Number($event.target.value)/info.fps)" />
      </div>
      <div v-if="clipChoices.length > 1" class="export-range-shots">
        <span>分镜范围</span>
        <select aria-label="起始分镜" :value="selectedClipRange.from" :disabled="busy"
          @change="selectShotStart(Number($event.target.value))">
          <option v-for="clip in clipChoices" :key="clip.id" :value="clip.index">{{ clip.label }}</option>
        </select>
        <i>至</i>
        <select aria-label="结束分镜" :value="selectedClipRange.to" :disabled="busy"
          @change="selectShotEnd(Number($event.target.value))">
          <option v-for="clip in clipChoices" :key="clip.id" :value="clip.index">{{ clip.label }}</option>
        </select>
        <small v-if="selectedClipRange.exact">
          {{ partial ? `已选 ${selectedClipRange.to - selectedClipRange.from + 1} 个分镜` : `全片共 ${clipChoices.length} 个分镜` }}
        </small>
      </div>
      <div class="export-range-controls">
        <div v-for="(label,i) in labels" :key="label">
          <label>{{ label }} <input v-model="fields[i]" :disabled="busy" :aria-label="label" @change="mark(i,bounds[i])" @keydown.enter="$event.target.blur()" /></label>
          <button type="button" :disabled="busy" :aria-label="'将当前时间设为'+label" @pointerdown.prevent @click="mark(i,position,false)">用当前时间</button>
        </div>
        <div>
          <button v-if="focusRange" type="button" :disabled="busy" @click="selectFocus">仅{{ focus.label }}</button>
          <button type="button" :disabled="busy" @click="reset">全片</button>
        </div>
      </div>
      <p v-if="!range" role="alert" class="wb-error">请在片长内输入有效时间，终点至少晚于起点一帧</p>
      <p v-else-if="rifeFps && !rifeCount" role="alert" class="wb-error">所选范围没有需要补帧的视频</p>
    </div>
    <p v-if="error" role="alert" class="wb-error">{{ error }}</p>
    <template #footer>
      <button v-if="lastComparison" type="button" :disabled="busy" @click="$emit('compare',lastComparison)">上次对比</button>
      <button v-if="output" type="button" @click="$emit('selectRange')">选段导出</button>
      <button v-else-if="rifeCount && specs.clipCount === 1" type="button" :disabled="busy" @click="confirm(true)">补帧对比</button>
      <button type="button" :disabled="busy" @click="$emit('close')">取消</button>
      <button type="button" class="primary" :disabled="busy || (!range && !output) || (rifeFps && !rifeCount)" @click="confirm()">
        {{ busy ? '正在提交…' : output ? '下载视频' : partial ? '导出选段' : '开始导出' }}
      </button>
    </template>
  </WorkbenchOverlay>
</template>
