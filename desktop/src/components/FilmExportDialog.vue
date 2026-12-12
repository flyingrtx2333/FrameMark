<script setup>
import { onMounted, ref } from 'vue'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
import StoryVideoPlayer from './StoryVideoPlayer.vue'
import { storyApi } from '@/api/story.js'

const props = defineProps({ episodeId: String, film: Object, output: Object, busy: Boolean, error: String })
defineEmits(['close', 'confirm'])
const info = ref(null)
const failure = ref('')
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
        <div><dt>帧率</dt><dd>{{ info.fps ? info.fps + ' FPS' : '未知' }}</dd></div>
        <div><dt>格式</dt><dd>{{ info.format }}<template v-if="info.codec"> · {{ info.codec }}</template></dd></div>
        <div v-if="info.crf"><dt>视频码率</dt><dd>动态 · CRF {{ info.crf }}</dd></div>
        <div v-else-if="info.videoKbps"><dt>视频码率</dt><dd>{{ (info.videoKbps / 1000).toFixed(2) }} Mbps</dd></div>
        <div v-if="info.size && info.duration"><dt>总平均码率</dt><dd>{{ (info.size * 8 / info.duration / 1e6).toFixed(2) }} Mbps</dd></div>
        <div><dt>音频</dt><dd>{{ info.audio || '无' }}<template v-if="info.sampleRate"> · {{ info.sampleRate / 1000 }} kHz</template></dd></div>
        <div><dt>时长</dt><dd>{{ Number(info.duration.toFixed(2)) }} 秒</dd></div>
        <div v-if="info.clipCount"><dt>片段</dt><dd>{{ info.clipCount }} 个</dd></div>
        <div><dt>字幕</dt><dd>{{ output?.burned_subtitle_url ? '已嵌入' : info.subtitleCount ? '嵌入画面' : '无' }}</dd></div>
        <div v-if="info.size"><dt>文件大小</dt><dd>{{ (info.size / 1e6).toFixed(1) }} MB</dd></div>
      </dl>
      <div v-else-if="failure" class="film-export-error">
        <p role="alert" class="wb-error">{{ failure }}</p>
        <button type="button" @click="readInfo">重试</button>
      </div>
      <p v-else role="status">正在读取导出参数…</p>
    </div>
    <p v-if="error" role="alert" class="wb-error">{{ error }}</p>
    <template #footer>
      <button type="button" :disabled="busy" @click="$emit('close')">取消</button>
      <button type="button" class="primary" :disabled="busy || (!info && !output)" @click="$emit('confirm')">
        {{ busy ? '正在提交…' : output ? '下载视频' : '开始导出' }}
      </button>
    </template>
  </WorkbenchOverlay>
</template>
