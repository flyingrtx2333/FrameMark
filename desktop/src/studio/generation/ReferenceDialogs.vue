<script setup>
import { useEscape } from '@/studio/session/useEscape.js'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { formatVideoTime } from '@/composables/studio/useFilmstripDragDrop.js'
import { continuityFrameTimeLabel, continuityVideoPoster } from '@/composables/studio/useContinuityFrameModal.js'
import { computed, inject } from 'vue'
import StorySelect from '@/components/StorySelect.vue'
import { formatSeconds } from '@/utils/labels.js'
import { pickersKey, sessionKey, uploadsKey, continuityKey, rolesKey, draftsKey, referencesKey } from '@/studio/keys.js'

const { customReferenceUploader, continuityFramePicker, continuityFrameProjectOptions,
  videoReferencePicker, videoReferenceProjectOptions, shotImageBusy, customReferenceFileInput,
  continuityFrameVideo, videoReferenceFileInput, videoReferenceDialog, videoReferencePlayer } = inject(pickersKey)
const { wb, project, segments } = inject(sessionKey)
const frameSourceShots = computed(() => segments.value.map(shot => ({
  value: shot.id, label: `分镜 ${wb.shotLabel(shot)}`,
})))
const { onCustomReferenceFileChange, chooseCustomReferenceFile, dropCustomReferenceInModal,
  uploadCustomReference } = inject(uploadsKey)
const { closeContinuityFramePicker, onContinuityFrameProjectChange, queueContinuityFrameSearch,
  loadContinuityFrameVideos } = inject(continuityKey)
const { onContinuityVideoMetadata, onContinuityVideoTimeUpdate, seekContinuityFrame,
  selectContinuitySourceVideo, hasSelectedPreviousFrame, resetContinuityFrameSelection,
  confirmContinuityFrameSelection } = inject(rolesKey)
const { segmentSettings, previousSegment, supportsVideoReference } = inject(draftsKey)
const { onVideoReferenceFileChange, closeVideoReferencePicker, setVideoReferenceMode,
  dropVideoReferenceFile, onVideoReferenceMetadata, updateVideoReferenceFrame,
  onVideoReferenceTimeUpdate, chooseVideoReferenceFile, videoReferenceTimeLabel,
  seekVideoReferenceFrame, updateVideoReferenceRange, previewVideoReferenceClip,
  onVideoReferenceProjectChange, queueVideoReferenceSearch, loadVideoReferenceSources,
  loadShotFrameHistory, selectVideoReferenceSource, clearVideoReferenceAndClose, confirmVideoReferenceFrame,
  confirmVideoReferenceClip } = inject(referencesKey)

useEscape(() => {
  if (videoReferencePicker.value) {
    if (!videoReferencePicker.value.saving) closeVideoReferencePicker()
  } else if (continuityFramePicker.value) {
    if (!continuityFramePicker.value.saving) closeContinuityFramePicker()
  } else if (customReferenceUploader.value) {
    if (!customReferenceUploader.value.uploading) customReferenceUploader.value = null
  } else return false
  return true
})
</script>

<template>
  <div v-if="customReferenceUploader" class="cost-modal custom-reference-modal">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="custom-reference-title">
      <header><span>分镜 {{ wb.shotLabel(customReferenceUploader.segment) }}</span><button :disabled="customReferenceUploader.uploading" type="button" aria-label="关闭自定义参考图上传" @click="customReferenceUploader = null"><StoryCloseIcon /></button></header>
      <h2 id="custom-reference-title">上传自定义参考图</h2>
      <input ref="customReferenceFileInput" multiple hidden type="file" accept="image/jpeg,image/png,image/webp" @change="onCustomReferenceFileChange" />
      <button class="custom-reference-dropzone" :class="{ dragging: customReferenceUploader.dragging, ready: customReferenceUploader.files.length }" type="button" @click="chooseCustomReferenceFile" @dragenter.prevent="customReferenceUploader.dragging = true" @dragover.prevent="customReferenceUploader.dragging = true" @dragleave.prevent="customReferenceUploader.dragging = false" @drop.prevent="dropCustomReferenceInModal">
        <img v-if="customReferenceUploader.previewUrl" :src="customReferenceUploader.previewUrl" alt="自定义参考图预览" />
        <span v-else><b aria-hidden="true">＋</b><strong>选择或拖入图片</strong><small>JPEG、PNG、WebP，最大 10MB</small></span>
        <em>{{ customReferenceUploader.dragging ? '松开即可选择' : (customReferenceUploader.files.length ? `已选 ${customReferenceUploader.files.length} 张` : '点击选择或拖拽上传') }}</em>
      </button>
      <p class="custom-reference-warning">手动上传的真人或高度写实人脸可能无法通过视频模型校验，建议使用场景、物体或可信 AI 素材。</p>
      <p v-if="customReferenceUploader.error" class="custom-reference-error">{{ customReferenceUploader.error }}</p>
      <footer class="cost-modal__actions"><button class="cost-modal__cancel" :disabled="customReferenceUploader.uploading" type="button" @click="customReferenceUploader = null">取消</button><button class="cost-modal__confirm" :disabled="customReferenceUploader.uploading || !customReferenceUploader.files.length" type="button" @click="uploadCustomReference">{{ customReferenceUploader.uploading ? '正在上传' : '上传并使用' }}</button></footer>
    </section>
  </div>

  <div v-if="continuityFramePicker" class="cost-modal continuity-frame-modal">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="continuity-frame-title">
      <header><span>分镜 {{ wb.shotLabel(continuityFramePicker.segment) }} · 选择衔接画面</span><button :disabled="continuityFramePicker.saving" type="button" aria-label="关闭视频选帧" @click="closeContinuityFramePicker"><StoryCloseIcon /></button></header>
      <div v-if="continuityFramePicker.loading" class="continuity-frame-loading"><i></i><span>正在读取可选视频</span></div>
      <div v-else class="continuity-frame-layout">
        <div class="continuity-frame-workspace">
          <h2 id="continuity-frame-title">从视频中选择画面</h2>
          <div class="continuity-frame-player" :class="`ratio-${project.aspect_ratio.replace(':','-')}`">
            <video v-if="continuityFramePicker.selectedVideo" :key="continuityFramePicker.selectedVideo.id" ref="continuityFrameVideo" :src="continuityFramePicker.selectedVideo.output_url" controls playsinline preload="auto" @loadedmetadata="onContinuityVideoMetadata" @timeupdate="onContinuityVideoTimeUpdate"></video>
          </div>
          <div class="continuity-frame-timeline">
            <input :value="continuityFramePicker.timeSeconds" type="range" min="0" :max="Math.max(0, continuityFramePicker.durationSeconds - 0.04)" step="0.04" aria-label="选择视频画面时间" @input="seekContinuityFrame" />
            <div><strong>{{ continuityFrameTimeLabel(continuityFramePicker.timeSeconds) }}</strong><span>{{ continuityFrameTimeLabel(continuityFramePicker.durationSeconds) }}</span></div>
          </div>
          <p>播放视频或拖动时间轴，停在需要衔接的画面后确认。</p>
          <div class="continuity-frame-warning"><b aria-hidden="true">!</b><span>若选择的不是紧邻上一视频的尾帧，所选画面必须不含人脸，否则可能无法通过视频模型校验。</span></div>
        </div>
        <aside class="continuity-video-panel">
          <header>
            <div class="continuity-video-heading"><span>选择视频</span><b>{{ continuityFramePicker.videos.length }}</b></div>
            <div class="continuity-video-filters">
              <StorySelect v-model="continuityFramePicker.projectId" :options="continuityFrameProjectOptions" aria-label="筛选视频所属项目" :menu-min-width="220" @change="onContinuityFrameProjectChange" />
              <label><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg><input v-model="continuityFramePicker.keyword" type="search" placeholder="搜索视频提示词" @input="queueContinuityFrameSearch" @keyup.enter="loadContinuityFrameVideos({ preserveSelection: true })" /></label>
            </div>
          </header>
          <div class="continuity-video-list">
            <button v-for="video in continuityFramePicker.videos" :key="video.id" :class="{ active: continuityFramePicker.selectedVideo?.id === video.id }" :disabled="continuityFramePicker.saving" type="button" @click="selectContinuitySourceVideo(video)">
              <span class="continuity-video-thumb"><img v-if="continuityVideoPoster(video)" :src="continuityVideoPoster(video)" alt="" /><i v-else aria-hidden="true">▶</i></span>
              <span class="continuity-video-copy"><strong>{{ video.source_project_title ? `${video.source_project_title} · ` : '' }}分镜 {{ video.source_segment_index }} · 第 {{ video.version_no }} 版</strong><small><template v-if="video.source_episode_no">第 {{ video.source_episode_no }} 集 · </template>{{ video.resolution?.toUpperCase() }} · {{ formatSeconds(video.duration_seconds) }} 秒</small><em>{{ video.is_current ? '当前使用' : formatVideoTime(video.created_at) }}</em></span>
              <i aria-hidden="true">✓</i>
            </button>
            <p v-if="continuityFramePicker.sourceLoading" class="continuity-video-loading">正在筛选视频</p>
            <p v-else-if="!continuityFramePicker.videos.length" class="continuity-video-empty">暂无匹配视频</p>
          </div>
        </aside>
      </div>
      <footer class="cost-modal__actions"><span class="continuity-frame-selected-count">已选 {{ segmentSettings[continuityFramePicker.segment.id]?.previousFrames?.length || 0 }}/9</span><button v-if="hasSelectedPreviousFrame(continuityFramePicker.segment) && previousSegment(continuityFramePicker.segment)" class="continuity-frame-default" :disabled="continuityFramePicker.saving" type="button" @click="resetContinuityFrameSelection">恢复默认尾帧</button><button class="cost-modal__cancel" :disabled="continuityFramePicker.saving" type="button" @click="closeContinuityFramePicker">完成</button><button class="cost-modal__confirm" :disabled="continuityFramePicker.saving || continuityFramePicker.loading || !continuityFramePicker.selectedVideo" type="button" @click="confirmContinuityFrameSelection"><i v-if="continuityFramePicker.saving" class="continuity-frame-spinner" aria-hidden="true"></i>{{ continuityFramePicker.saving ? '正在保存画面' : '添加当前画面' }}</button></footer>
    </section>
  </div>

  <input ref="videoReferenceFileInput" class="visually-hidden" type="file" accept="video/mp4" @change="onVideoReferenceFileChange" />
  <div v-if="videoReferencePicker" class="cost-modal video-reference-modal" :class="{ 'has-dragged-source': videoReferencePicker.dragged }">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section ref="videoReferenceDialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="video-reference-title">
      <header><span>{{ videoReferencePicker.dragged ? videoReferencePicker.selectedSource.label : `分镜 ${wb.shotLabel(videoReferencePicker.segment)} · ${videoReferencePicker.shotFrame ? '历史视频取帧' : '视频参考'}` }}</span><button :disabled="videoReferencePicker.saving" type="button" aria-label="关闭视频参考" @click="closeVideoReferencePicker"><StoryCloseIcon /></button></header>
      <div v-if="videoReferencePicker.loading" class="continuity-frame-loading"><i></i><span>正在读取视频</span></div>
      <div v-else class="video-reference-layout" :class="{ 'is-history': videoReferencePicker.shotFrame }">
        <div class="video-reference-workspace">
          <h2 id="video-reference-title">{{ videoReferencePicker.shotFrame ? '选取画面' : videoReferencePicker.dragged ? '如何参考这段视频？' : '选择参考片段' }}</h2>
          <div v-if="videoReferencePicker.dragged" class="video-reference-modes" role="group" aria-label="参考方式">
            <button :aria-pressed="videoReferencePicker.mode === 'frame'" :disabled="videoReferencePicker.saving" type="button" @click="setVideoReferenceMode('frame')">参考一帧</button>
            <button :aria-pressed="videoReferencePicker.mode === 'clip'" :disabled="videoReferencePicker.saving || !supportsVideoReference(segmentSettings[videoReferencePicker.segment.id])" :title="supportsVideoReference(segmentSettings[videoReferencePicker.segment.id]) ? undefined : '当前模型不支持视频参考'" type="button" @click="setVideoReferenceMode('clip')">参考视频</button>
          </div>
          <div
            class="video-reference-player"
            :class="[{ dragging: videoReferencePicker.dragging }, `ratio-${project.aspect_ratio.replace(':','-')}`]"
            @dragenter.prevent="videoReferencePicker.dragging = !videoReferencePicker.shotFrame && !videoReferencePicker.dragged && !videoReferencePicker.saving"
            @dragover.prevent="videoReferencePicker.dragging = !videoReferencePicker.shotFrame && !videoReferencePicker.dragged && !videoReferencePicker.saving"
            @dragleave.prevent="videoReferencePicker.dragging = false"
            @drop.prevent="dropVideoReferenceFile"
          >
            <video v-if="videoReferencePicker.selectedSource" :key="videoReferencePicker.selectedSource.id" ref="videoReferencePlayer" :src="videoReferencePicker.selectedSource.url" controls playsinline :preload="videoReferencePicker.mode === 'frame' ? 'auto' : 'metadata'"
              @loadedmetadata="onVideoReferenceMetadata" @loadeddata="updateVideoReferenceFrame" @seeking="updateVideoReferenceFrame" @seeked="updateVideoReferenceFrame" @timeupdate="onVideoReferenceTimeUpdate"
              @error="videoReferencePicker.frameReady = false; videoReferencePicker.error = '无法读取参考视频'"></video>
            <span v-else-if="videoReferencePicker.shotFrame">{{ videoReferencePicker.sourceLoading ? '正在读取视频' : '暂无可用视频' }}</span>
            <button v-else type="button" @click="chooseVideoReferenceFile"><b aria-hidden="true">+</b><span>上传 MP4</span></button>
          </div>
          <div v-if="videoReferencePicker.mode === 'frame' && videoReferencePicker.selectedSource" class="video-reference-range">
            <div><strong>{{ continuityFrameTimeLabel(videoReferencePicker.timeSeconds) }}</strong></div>
            <label><span>取帧</span><input :value="videoReferencePicker.timeSeconds" :disabled="videoReferencePicker.saving || !videoReferencePicker.durationSeconds" type="range" min="0" :max="Math.max(0, videoReferencePicker.durationSeconds - 0.001)" step="0.001" @input="seekVideoReferenceFrame" /></label>
          </div>
          <div v-else-if="videoReferencePicker.selectedSource" class="video-reference-range">
            <div><strong>{{ videoReferenceTimeLabel(videoReferencePicker.startSeconds) }}–{{ videoReferenceTimeLabel(videoReferencePicker.endSeconds) }}</strong><span>{{ (videoReferencePicker.endSeconds - videoReferencePicker.startSeconds).toFixed(1) }} 秒</span></div>
            <label><span>起点</span><input :value="videoReferencePicker.startSeconds" type="range" min="0" :max="Math.max(0, videoReferencePicker.durationSeconds - 2)" step="0.1" @input="updateVideoReferenceRange('startSeconds', $event)" /></label>
            <label><span>终点</span><input :value="videoReferencePicker.endSeconds" type="range" min="0" :max="videoReferencePicker.durationSeconds" step="0.1" @input="updateVideoReferenceRange('endSeconds', $event)" /></label>
            <button type="button" @click="previewVideoReferenceClip">{{ videoReferencePicker.previewing ? '预览中' : '预览片段' }}</button>
          </div>
          <p v-if="videoReferencePicker.error" class="video-reference-error">{{ videoReferencePicker.error }}</p>
        </div>
        <aside v-if="!videoReferencePicker.dragged" class="video-reference-sources">
          <header v-if="videoReferencePicker.shotFrame">
            <span>历史版本</span>
            <StorySelect v-model="videoReferencePicker.sourceShotId" :options="frameSourceShots" aria-label="来源分镜" :disabled="videoReferencePicker.saving" @change="loadShotFrameHistory" />
          </header>
          <header v-else>
            <div class="video-reference-source-heading"><span>选择视频</span><button :disabled="videoReferencePicker.saving" type="button" @click="chooseVideoReferenceFile"><b aria-hidden="true">+</b> 上传</button></div>
            <div class="video-reference-filters">
              <StorySelect v-model="videoReferencePicker.projectId" :options="videoReferenceProjectOptions" aria-label="筛选视频所属项目" :menu-min-width="220" @change="onVideoReferenceProjectChange" />
              <label><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg><input v-model="videoReferencePicker.keyword" type="search" placeholder="搜索视频提示词" @input="queueVideoReferenceSearch" @keyup.enter="loadVideoReferenceSources({ preserveSelection: true })" /></label>
            </div>
          </header>
          <div :key="videoReferencePicker.sourceShotId" class="video-reference-source-list">
            <button v-if="videoReferencePicker.selectedSource?.source_type === 'LOCAL'" class="active video-reference-source-card" type="button"><span class="video-reference-source-thumb"><i aria-hidden="true">↑</i></span><span><strong>{{ videoReferencePicker.selectedSource.label }}</strong><small>本地上传</small></span><i aria-hidden="true">✓</i></button>
            <button v-for="source in videoReferencePicker.sources" :key="`${source.source_type}-${source.id}`" class="video-reference-source-card" :class="{ active: videoReferencePicker.selectedSource?.source_type === source.source_type && videoReferencePicker.selectedSource?.id === source.id }" :disabled="videoReferencePicker.saving" type="button" @click="selectVideoReferenceSource(source)">
              <span class="video-reference-source-thumb"><img v-if="source.thumbnail_url" :src="source.thumbnail_url" loading="lazy" alt="" /><i v-else aria-hidden="true">▶</i></span>
              <span>
                <strong>{{ source.project_title ? `${source.project_title} · ` : '' }}{{ source.label }}</strong>
                <small>
                  <template v-if="source.resolution && videoReferencePicker.shotFrame">{{ String(source.resolution).toUpperCase() }} · </template>
                  {{ Number(source.duration_seconds || 0).toFixed(1) }} 秒<span v-if="source.is_default_previous"> · 上一分镜</span><span v-if="source.note"> · {{ source.note }}</span>
                </small>
              </span>
              <i aria-hidden="true">✓</i>
            </button>
            <button v-if="!videoReferencePicker.shotFrame && !videoReferencePicker.sourceLoading && !videoReferencePicker.sources.length && videoReferencePicker.selectedSource?.source_type !== 'LOCAL'" class="video-reference-empty" type="button" @click="chooseVideoReferenceFile">暂无匹配视频，上传 MP4</button>
            <p v-if="!videoReferencePicker.shotFrame && videoReferencePicker.sourceLoading" class="video-reference-source-loading">正在筛选视频</p>
          </div>
        </aside>
      </div>
      <footer class="cost-modal__actions">
        <button v-if="!videoReferencePicker.shotFrame && !videoReferencePicker.dragged && segmentSettings[videoReferencePicker.segment.id]?.videoReferenceAssetId" class="role-picker-unbind" :disabled="videoReferencePicker.saving" type="button" @click="clearVideoReferenceAndClose(videoReferencePicker.segment.id)">移除参考</button>
        <button class="cost-modal__cancel" :disabled="videoReferencePicker.saving" type="button" @click="closeVideoReferencePicker">取消</button>
        <button v-if="videoReferencePicker.mode === 'frame'" class="cost-modal__confirm" :disabled="videoReferencePicker.saving || !videoReferencePicker.frameReady || shotImageBusy" type="button" @click="confirmVideoReferenceFrame">{{ videoReferencePicker.saving ? '正在保存画面' : '添加为分镜图' }}</button>
        <button v-else class="cost-modal__confirm" :disabled="videoReferencePicker.saving || videoReferencePicker.loading || !videoReferencePicker.selectedSource || Math.round((videoReferencePicker.endSeconds - videoReferencePicker.startSeconds) * 100) < 200" type="button" @click="confirmVideoReferenceClip">{{ videoReferencePicker.saving ? '正在保存片段' : '使用该片段' }}</button>
      </footer>
    </section>
  </div>
</template>
