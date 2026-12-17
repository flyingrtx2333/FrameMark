<script setup>
import PersonReplacement from './PersonReplacement.vue'
import { useEscape } from '@/studio/session/useEscape.js'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import FilmSourceInfo from '@/components/FilmSourceInfo.vue'
import VideoVersionDetails from '@/components/VideoVersionDetails.vue'
import { formatVideoTime } from '@/composables/studio/useFilmstripDragDrop.js'
import { formatVideoEditSecond } from '@/composables/studio/useVideoHistoryAndEdit.js'
import { inject } from 'vue'
import { statusLabel } from '@/utils/labels.js'
import { statusKey, sessionKey, filmKey, historyKey } from '@/studio/keys.js'

const { videoHistory, videoHasPlayableOutput, videoEdit, batchUpscaling, videoUpscaleTarget,
  videoHistoryPlayer, videoHistoryLoading, segmentVideoPoster, videoEditDragging,
  videoEditActiveHandle, selectingVideoId, videoEditTrack, videoHistoryList } = inject(statusKey)
const { wb } = inject(sessionKey)
const { rifeBusy, exportRunning, rifeTask } = inject(filmKey)
const { interpolateHistoryVideo, videoUpscaleTargets, submitVideoUpscale, closeVideoHistory,
  onVideoEditTimeUpdate, seekVideoEditTo, videoEditOutputDuration, onVideoEditTrackPointerDown,
  videoEditPercent, startVideoEditDrag, nudgeVideoEditHandle, previewVideoEditSelection,
  videoEditValid, submitVideoEdit, previewVideoVersion, selectVideoVersion } = inject(historyKey)

useEscape(() => {
  if (!videoHistory.value) return false
  if (!videoEdit.value?.saving) closeVideoHistory()
  return true
})
</script>

<template>
  <div v-if="videoHistory" class="cost-modal video-history-modal" :class="{'wb-video-history-drawer':videoHistory.mode==='history'}">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="video-history-title">
      <header>
        <div class="video-history-heading">
          <span class="video-history-badge">分镜 {{ wb.shotLabel(videoHistory.segment) }}</span>
          <h2 id="video-history-title">{{ videoHistory.mode==='history' ? '历史记录' : '播放与剪辑' }}</h2>
        </div>
        <div class="video-history-upscale-actions">
          <PersonReplacement v-if="videoHasPlayableOutput(videoHistory.preview)" :key="videoHistory.preview.id"
            :segment="videoHistory.segment" :video="videoHistory.preview" :start="videoEdit?.startSeconds || 0"
            :disabled="videoHistoryLoading || videoEdit?.saving || exportRunning || !!videoHistory.segment.pending_local_video" />
          <FilmSourceInfo v-if="videoHasPlayableOutput(videoHistory.preview)" compact
            :url="videoHistory.preview.output_url" :video-id="videoHistory.preview.id" :history-only="!videoHistory.preview.is_current"
            :disabled="rifeBusy || videoEdit?.saving || Boolean(batchUpscaling) || videoUpscaleTarget !== null || exportRunning"
            :progress="rifeTask?.current_video_id === videoHistory.preview.id ? rifeTask.clip_progress : undefined"
            @pause="videoHistoryPlayer?.pause()" @interpolate="interpolateHistoryVideo" />
          <button v-for="target in videoUpscaleTargets(videoHistory.preview)" :key="target" class="video-history-upscale"
            type="button" :disabled="videoUpscaleTarget !== null" @click="submitVideoUpscale(target)">
            {{ videoUpscaleTarget === target ? `${target}P 超分中…` : `超分到 ${target}P` }}
          </button>
        </div>
        <button type="button" :aria-label="videoHistory.mode==='history' ? '关闭历史记录' : '关闭播放与剪辑'" @click="closeVideoHistory"><StoryCloseIcon /></button>
        <p v-if="videoHistory.upscaleStatus" class="video-history-upscale-status"
          :role="videoHistory.upscaleStatus.failed ? 'alert' : 'status'">{{ videoHistory.upscaleStatus.message }}</p>
      </header>
      <div v-if="videoHistoryLoading" class="video-history-empty">正在加载</div>
      <div v-else-if="!videoHistory.items.length" class="video-history-empty">暂无生成记录</div>
      <div v-else class="video-history-layout">
        <div class="video-history-preview">
          <video v-if="videoHasPlayableOutput(videoHistory.preview)" ref="videoHistoryPlayer" :key="videoHistory.preview.id" :src="videoHistory.preview.output_url" :poster="segmentVideoPoster(videoHistory.preview, videoHistory.segment) || undefined" controls playsinline preload="metadata" @timeupdate="onVideoEditTimeUpdate"></video>
          <div v-else><strong>{{ statusLabel(videoHistory.preview?.status) }}</strong><span>{{ videoHistory.preview?.error_message || '该版本暂无可播放视频' }}</span></div>
        </div>
        <section v-if="videoHistory.mode!=='history' && videoEdit && videoHasPlayableOutput(videoHistory.preview)" class="video-simple-editor">
          <header>
            <div class="video-edit-summary">
              <span>简易剪辑</span>
              <button class="video-edit-dot-pill is-start" type="button" title="定位到起点" @click="seekVideoEditTo(videoEdit.startSeconds)"><i></i>起点 {{ formatVideoEditSecond(videoEdit.startSeconds) }}s</button>
              <button class="video-edit-dot-pill is-end" type="button" title="定位到终点" @click="seekVideoEditTo(videoEdit.endSeconds)"><i></i>终点 {{ formatVideoEditSecond(videoEdit.endSeconds) }}s</button>
            </div>
            <em>剪辑后 {{ formatVideoEditSecond(videoEditOutputDuration()) }}s / 总长 {{ formatVideoEditSecond(videoEdit.duration) }}s · 原版保留</em>
          </header>
          <div ref="videoEditTrack" class="video-edit-timeline" @pointerdown="onVideoEditTrackPointerDown">
            <div class="video-edit-track">
              <div
                class="video-edit-range"
                :class="videoEdit.mode === 'KEEP_RANGE' ? 'is-keep' : 'is-remove'"
                :style="{ left: `${videoEditPercent(videoEdit.startSeconds)}%`, width: `${Math.max(0, videoEditPercent(videoEdit.endSeconds) - videoEditPercent(videoEdit.startSeconds))}%` }"
              ></div>
              <i class="video-edit-playhead" :style="{ left: `${videoEditPercent(videoEdit.playhead)}%` }" aria-hidden="true"></i>
            </div>
            <button
              type="button"
              class="video-edit-handle is-start"
              :class="{ active: videoEditDragging === 'start' }"
              :style="{ left: `${videoEditPercent(videoEdit.startSeconds)}%`, zIndex: videoEditActiveHandle === 'start' ? 4 : 3 }"
              :disabled="videoEdit.saving"
              :aria-label="`拖动起点，当前 ${formatVideoEditSecond(videoEdit.startSeconds)} 秒`"
              @pointerdown.stop="startVideoEditDrag('start', $event)"
              @keydown="nudgeVideoEditHandle('start', $event)"
            ></button>
            <button
              type="button"
              class="video-edit-handle is-end"
              :class="{ active: videoEditDragging === 'end' }"
              :style="{ left: `${videoEditPercent(videoEdit.endSeconds)}%`, zIndex: videoEditActiveHandle === 'end' ? 4 : 3 }"
              :disabled="videoEdit.saving"
              :aria-label="`拖动终点，当前 ${formatVideoEditSecond(videoEdit.endSeconds)} 秒`"
              @pointerdown.stop="startVideoEditDrag('end', $event)"
              @keydown="nudgeVideoEditHandle('end', $event)"
            ></button>
          </div>
          <div class="video-edit-actions">
            <div class="video-edit-modes">
              <button :class="{ active: videoEdit.mode === 'REMOVE_RANGE' }" type="button" @click="videoEdit.mode = 'REMOVE_RANGE'">删除选中片段</button>
              <button :class="{ active: videoEdit.mode === 'KEEP_RANGE' }" type="button" @click="videoEdit.mode = 'KEEP_RANGE'">仅保留选中片段</button>
            </div>
            <button type="button" :disabled="videoEdit.saving" @click="previewVideoEditSelection">{{ videoEdit.previewing ? '预览中' : '预览选区' }}</button>
            <button class="primary" :disabled="!videoEditValid()" type="button" @click="submitVideoEdit">{{ videoEdit.saving ? `${videoEdit.message || '剪辑中'} ${videoEdit.progress}%` : '生成剪辑版本' }}</button>
          </div>
          <p v-if="videoEdit.error" class="video-edit-error">{{ videoEdit.error }}</p>
        </section>
        <div ref="videoHistoryList" class="video-history-list">
          <article v-for="video in videoHistory.items" :key="video.id" :class="{ active: videoHistory.preview?.id === video.id, current: video.is_current }">
            <button class="video-history-thumb" type="button" @click="previewVideoVersion(video)"><img v-if="segmentVideoPoster(video, videoHistory.segment)" :src="segmentVideoPoster(video, videoHistory.segment)" alt="" /><span v-else>{{ statusLabel(video.status) }}</span></button>
            <VideoVersionDetails :video="video" :time="formatVideoTime(video.created_at)" />
            <button class="video-history-select" :disabled="!videoHasPlayableOutput(video) || selectingVideoId === video.id || (video.is_current && video.status === 'SUCCEEDED')" type="button" @click="selectVideoVersion(video)">{{ video.is_current && video.status === 'SUCCEEDED' ? '当前使用' : (selectingVideoId === video.id ? '切换中' : '设为当前') }}</button>
          </article>
        </div>
      </div>
    </section>
  </div>
</template>
