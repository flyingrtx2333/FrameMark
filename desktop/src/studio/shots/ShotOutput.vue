<script setup>
import StoryVideoPlayer from '@/components/StoryVideoPlayer.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import FilmSourceInfo from '@/components/FilmSourceInfo.vue'
import { localH3ProgressLabel } from '@/utils/videoProgress.js'
import { inject } from 'vue'
import { statusLabel } from '@/utils/labels.js'
import { sessionKey, draftsKey, stripKey, executionKey, confirmationKey, statusKey, historyKey } from '@/studio/keys.js'

defineProps({ segment: { type:Object, required:true } })
const { wb, jobRunning, project } = inject(sessionKey)
const { segmentSettings } = inject(draftsKey)
const { drawFilmstripFrame } = inject(stripKey)
const { videoGenerationBlockReason } = inject(executionKey)
const { openVideoConfirmation } = inject(confirmationKey)
const { videoHasPlayableOutput, segmentVideoPoster, batchUpscaling, shotVideoDownloadName, shotVideoTask,
  canCancelShotVideo, confirmCancelShotVideo, videoErrors } = inject(statusKey)
const { videoUpscaleTargets, runBatchUpscale, openVideoHistory } = inject(historyKey)

function taskLabel(video) {
  if (!video) return '等待生成'
  if (video.cloud_h3_provider && video.status === 'PENDING') return '准备提交'
  return statusLabel(video.status)
}
</script>

<template>
  <aside v-if="segmentSettings[segment.id]" class="shot-video-column">
    <div v-if="!segment.pending_local_video && videoHasPlayableOutput(segment.video)" class="shot-video-preview">
      <FilmSourceInfo :url="segment.video.output_url" />
      <StoryVideoPlayer :key="segment.video.id" class="shot-video-player" :src="segment.video.output_url" :poster="segmentVideoPoster(segment.video, segment) || undefined" film compact track-frames @frame="(media, time) => drawFilmstripFrame(segment, media, time)">
        <div class="wb-video-tools" role="group" aria-label="分镜视频操作">
          <button v-if="videoUpscaleTargets(segment.video).length" type="button"
            :aria-label="`超分到 ${videoUpscaleTargets(segment.video)[0]}P`"
            :title="`超分到 ${videoUpscaleTargets(segment.video)[0]}P`"
            :disabled="Boolean(batchUpscaling) || jobRunning"
            @click="wb.ask(`超分到 ${videoUpscaleTargets(segment.video)[0]}P`, `将镜头 ${wb.shotLabel(segment)} 当前视频超分辨率到 ${videoUpscaleTargets(segment.video)[0]}P，并自动设为当前采用版本？`, () => { void runBatchUpscale([segment], videoUpscaleTargets(segment.video)[0]) })">
            <WorkbenchIcon name="sparkles" />
          </button>
          <button type="button" aria-label="去除字幕" title="去除字幕" @click="wb.videoRegion = segment"><WorkbenchIcon name="erase" /></button>
          <button type="button" aria-label="剪辑视频" title="剪辑视频" @click="openVideoHistory(segment)"><WorkbenchIcon name="scissors" /></button>
          <button type="button" aria-label="提取音频片段" title="提取音频片段" @click="wb.ask('提取音频片段', '提取当前分镜开头最多 5 秒的音频？', () => wb.mediaOperation('extract_audio', segment))"><WorkbenchIcon name="audio" /></button>
          <button type="button" aria-label="重新生成视频" :title="videoGenerationBlockReason(segment) || '重新生成视频'" :disabled="Boolean(videoGenerationBlockReason(segment))" @click="openVideoConfirmation(segment)"><WorkbenchIcon name="reset" /></button>
          <button type="button" aria-label="查看历史版本" :title="'历史版本 · 第 ' + segment.video.version_no + ' 版'" @click="openVideoHistory(segment, 'history')"><WorkbenchIcon name="history" /></button>
          <a :href="segment.video.output_url" :download="shotVideoDownloadName(segment)" aria-label="下载分镜视频" title="下载分镜视频"><WorkbenchIcon name="download" /></a>
        </div>
      </StoryVideoPlayer>
    </div>
    <div v-else class="video-state" :class="[`status-${(shotVideoTask(segment)?.status || 'idle').toLowerCase()}`, `ratio-${project.aspect_ratio.replace(':','-')}`]">
      <button class="video-history-icon" type="button" aria-label="查看历史版本" title="历史版本" @click="openVideoHistory(segment,'history')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></svg>
      </button>
      <i></i><strong>{{ taskLabel(shotVideoTask(segment)) }}</strong>
      <span v-if="localH3ProgressLabel(shotVideoTask(segment))">{{ localH3ProgressLabel(shotVideoTask(segment)) }}</span>
      <span v-if="shotVideoTask(segment)?.error_message && !videoErrors.has(segment.id)">{{ shotVideoTask(segment).error_message }}</span>
      <button v-if="canCancelShotVideo(shotVideoTask(segment))" class="video-state__cancel" type="button" @click="confirmCancelShotVideo(segment)">取消生成</button>
    </div>

  </aside>
</template>
