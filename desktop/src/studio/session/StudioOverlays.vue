<script setup>
import { useEscape } from '@/studio/session/useEscape.js'
import StoryVideoPlayer from '@/components/StoryVideoPlayer.vue'
import StoryPromptEditor from '@/components/StoryPromptEditor.vue'
import StoryTaskStatus from '@/components/StoryTaskStatus.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import WorkbenchVideoRegion from '@/components/WorkbenchVideoRegion.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import WorkbenchDialogs from '@/components/WorkbenchDialogs.vue'
import FrameLibraryGrid from '@/components/FrameLibraryGrid.vue'
import { defineAsyncComponent, inject } from 'vue'
import { storyApi } from '@/api/story.js'
import ImagePreviewModal from '@/components/ImagePreviewModal.vue'
import { jobLabel } from '@/utils/labels.js'
import { sessionKey, framesKey, localKey, draftsKey, scriptKey, libraryKey, pickersKey, shotsKey, castKey,
    stripKey, uploadsKey, catalogKey, assetsKey } from '@/studio/keys.js'

const StoryboardPreview = defineAsyncComponent(() => import('@/components/StoryboardPreview.vue'))
const WorkbenchVoice = defineAsyncComponent(() => import('@/components/WorkbenchVoice.vue'))
const WorkbenchImageEditor = defineAsyncComponent(() => import('@/components/WorkbenchImageEditor.vue'))
const { storyboardPreviewOpen, activeStep, episode, wb, editPreviewShot, currentShot, agentPanel, error,
  jobRunning, segments, project, showCreativeLoading, preparingJob, activeJob, backgroundJobId,
  loadingJobKey, imagePreview } = inject(sessionKey)
const { uploadWorkbenchShotImage, shotFramePicker, imagePickerBusy, closeImagePicker,
  selectedLibrarySceneUrl, selectLibraryImage, shotImageUpload } = inject(framesKey)
const { importLocalVideo, localVideoInput } = inject(localKey)
const { videoOptions, savingSegmentId, segmentDrafts } = inject(draftsKey)
const { generateCharacterDraft } = inject(scriptKey)
const { reextractWorkbench, generateWorkbenchBatch, insertWorkbenchPresets, selectWorkbenchModel,
  selectWorkbenchLibrary, saveWorkbenchImage, workbenchImageAi, libraryVideoPreview,
  locateLibraryShot, referenceLibraryVideoToShot } = inject(libraryKey)
const { pastingPromptImages } = inject(pickersKey)
const { saveSegment, segmentRemoval, confirmSegmentRemoval, segmentMerge, confirmSegmentMerge } = inject(shotsKey)
const { promptMentionReferences, bindPromptMention } = inject(castKey)
const { allowPromptReferenceDrop, dropPromptReference } = inject(stripKey)
const { pastePromptImages } = inject(uploadsKey)
const { scenePicker } = inject(catalogKey)
const { applyScenePickerSelection, openSceneGenerator } = inject(assetsKey)

useEscape(() => {
  if (scenePicker.value || shotFramePicker.value) closeImagePicker()
  else if (segmentRemoval.value) {
    if (!segmentRemoval.value.saving) segmentRemoval.value = null
  } else if (segmentMerge.value) {
    if (!segmentMerge.value.saving) segmentMerge.value = null
  } else return false
  return true
})
</script>

<template>
  <StoryboardPreview v-if="storyboardPreviewOpen && activeStep === 'shots' && episode" :key="episode.id" :episode="episode" :wb="wb" @close="storyboardPreviewOpen = false" @edit-shot="editPreviewShot" />
  <input ref="shotImageUpload" type="file" hidden accept="image/jpeg,image/png,image/webp" @change="uploadWorkbenchShotImage" />
  <input ref="localVideoInput" type="file" hidden accept="video/mp4,video/webm" @change="importLocalVideo" /><WorkbenchDialogs v-if="episode" :wb="wb" :episode="episode" :shot="currentShot" :models="videoOptions.models" :generation-busy="agentPanel?.shortcutBusy" @generate-character="generateCharacterDraft" @reextract="reextractWorkbench" @batch="generateWorkbenchBatch" @insert-preset="insertWorkbenchPresets" @select-model="selectWorkbenchModel" @select-library="selectWorkbenchLibrary" />
  <WorkbenchVideoRegion v-if="wb.videoRegion" :shot="wb.videoRegion" :wb="wb" />
  <WorkbenchVoice v-if="episode && wb.modal === 'voice'" :wb="wb" :episode="episode" />
  <WorkbenchImageEditor v-if="wb.imageEditor" :source="wb.imageEditor" :busy="wb.busy" :fetch-image="url => storyApi.workbenchImageSource(episode.id,url)" :remove-background="file => storyApi.workbenchRemoveBackground(episode.id,file)" @close="wb.imageEditor = null" @save="saveWorkbenchImage" @ai="workbenchImageAi" />
  <WorkbenchOverlay v-if="wb.fullPrompt && currentShot" title="分镜脚本" kind="fullscreen" @close="wb.fullPrompt = false">
    <StoryPromptEditor v-model="segmentDrafts[currentShot.id].videoPrompt" class="wb-full-prompt" label="全屏分镜脚本"
      :references="promptMentionReferences(currentShot)" :disabled="jobRunning"
      @dragover="allowPromptReferenceDrop(currentShot, $event)" @drop="dropPromptReference(currentShot, $event)"
      @paste-images="pastePromptImages(currentShot, $event)" @reference="bindPromptMention(currentShot, $event)" />
    <template #footer>
      <span v-if="error" role="alert" class="wb-error">{{ error }}</span>
      <button type="button" @click="wb.fullPrompt = false">完成</button>
      <button class="primary" type="button" :disabled="pastingPromptImages === currentShot.id || savingSegmentId === currentShot.id" @click="saveSegment(currentShot)">保存修改</button>
    </template>
  </WorkbenchOverlay>
  <WorkbenchOverlay v-if="libraryVideoPreview" :title="libraryVideoPreview.segment_index ? `镜头 ${libraryVideoPreview.segment_index} · V${libraryVideoPreview.version_no || 1}` : (libraryVideoPreview.label || '历史分镜视频')" width="780px" @close="libraryVideoPreview = null">
    <div class="wb-library-video-preview">
      <StoryVideoPlayer :key="libraryVideoPreview.id" :src="libraryVideoPreview.url" :poster="libraryVideoPreview.thumbnail_url || undefined" film />
      <div v-if="libraryVideoPreview.model_name || libraryVideoPreview.duration_seconds || libraryVideoPreview.location" class="wb-library-video-meta">
        <span v-if="libraryVideoPreview.model_name">{{ libraryVideoPreview.model_name }}</span>
        <span v-if="libraryVideoPreview.duration_seconds">{{ Math.round(libraryVideoPreview.duration_seconds * 10) / 10 }}s</span>
        <span v-if="libraryVideoPreview.location">{{ libraryVideoPreview.location }}</span>
        <span v-if="libraryVideoPreview.is_current" class="is-current">当前采用版本</span>
      </div>
      <p v-if="libraryVideoPreview.prompt" class="wb-library-video-prompt">{{ libraryVideoPreview.prompt }}</p>
    </div>
    <template #footer>
      <button v-if="libraryVideoPreview.segment_id && segments.some(shot => shot.id === libraryVideoPreview.segment_id)" type="button" @click="locateLibraryShot(libraryVideoPreview)">前往该分镜</button>
      <button v-if="currentShot" type="button" class="primary" @click="referenceLibraryVideoToShot({ item: libraryVideoPreview, shot: currentShot })">引用到当前镜头（镜头 {{ wb.shotLabel(currentShot) }}）</button>
      <button type="button" @click="libraryVideoPreview = null">关闭</button>
    </template>
  </WorkbenchOverlay>
  <WorkbenchOverlay v-if="scenePicker || shotFramePicker" :title="scenePicker ? '选择素材' : '添加分镜图'" width="820px" :busy="imagePickerBusy" @close="closeImagePicker">
    <p v-if="scenePicker?.error || shotFramePicker?.error" class="wb-error" role="alert">{{ scenePicker?.error || shotFramePicker?.error }}</p>
    <FrameLibraryGrid :picker-category="scenePicker ? 'scene' : 'frame'" :project-id="project.id"
      :selected-id="scenePicker?.versionId" :selected-url="scenePicker ? selectedLibrarySceneUrl : ''"
      :busy="imagePickerBusy" @select="selectLibraryImage" />
    <template #footer>
      <button v-if="scenePicker && (scenePicker.versionId || scenePicker.mixed)" type="button" class="danger"
        :disabled="imagePickerBusy" @click="applyScenePickerSelection('')">取消绑定</button>
      <button type="button" :disabled="imagePickerBusy" @click="closeImagePicker">关闭</button>
      <button v-if="scenePicker" type="button" class="primary" :disabled="imagePickerBusy"
        @click="openSceneGenerator(scenePicker)">{{ scenePicker.versionId ? 'AI 处理场景' : 'AI 生成场景' }}</button>
    </template>
  </WorkbenchOverlay>

  <div v-if="segmentRemoval" class="cost-modal">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="segment-removal-title">
      <header><span>分镜 {{ wb.shotLabel(segmentRemoval.segment) }}</span><button :disabled="segmentRemoval.saving" type="button" aria-label="关闭移除分镜弹窗" @click="segmentRemoval = null"><StoryCloseIcon /></button></header>
      <h2 id="segment-removal-title">确认移除分镜</h2>
      <p>{{ segmentRemoval.saving ? '正在移除分镜并重排后续时间码，请稍候。' : '该分镜的首帧和视频记录会一并移除，后续时间码将自动重排。' }}</p>
      <p v-if="segmentRemoval.error" class="segment-merge-error" role="alert">{{ segmentRemoval.error }}</p>
      <footer class="cost-modal__actions"><button class="cost-modal__cancel" :disabled="segmentRemoval.saving" type="button" @click="segmentRemoval = null">取消</button><button class="cost-modal__confirm danger-confirm" :disabled="segmentRemoval.saving" type="button" @click="confirmSegmentRemoval"><i v-if="segmentRemoval.saving" class="segment-removal-spinner" aria-hidden="true"></i>{{ segmentRemoval.saving ? '正在移除' : '确认移除' }}</button></footer>
    </section>
  </div>

  <div v-if="segmentMerge" class="cost-modal">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="segment-merge-title">
      <header><span>分镜 {{ wb.shotLabel(segmentMerge.segment) }}</span><button :disabled="segmentMerge.saving" type="button" aria-label="关闭合并分镜弹窗" @click="segmentMerge = null"><StoryCloseIcon /></button></header>
      <h2 id="segment-merge-title">确认合并分镜</h2>
      <p>将移除当前分镜，并把视频提示词追加到分镜 {{ wb.shotLabel(segmentMerge.target) }}。</p>
      <p v-if="segmentMerge.error" class="segment-merge-error">{{ segmentMerge.error }}</p>
      <footer class="cost-modal__actions"><button class="cost-modal__cancel" :disabled="segmentMerge.saving" type="button" @click="segmentMerge = null">取消</button><button class="cost-modal__confirm" :disabled="segmentMerge.saving" type="button" @click="confirmSegmentMerge"><i v-if="segmentMerge.saving" class="segment-merge-spinner" aria-hidden="true"></i>{{ segmentMerge.saving ? '正在合并' : '确认合并' }}</button></footer>
    </section>
  </div>

  <WorkbenchOverlay v-if="showCreativeLoading" title="创作处理中" kind="loading" :busy="true"><StoryLoading :message="preparingJob ? '正在创建创作任务…' : activeJob.message || jobLabel(activeJob.job_type)" :progress="preparingJob ? null : activeJob.progress" action-label="后台运行" @action="backgroundJobId = loadingJobKey" /></WorkbenchOverlay>
  <StoryTaskStatus v-if="activeJob && ['PENDING','RUNNING'].includes(activeJob.status) && !showCreativeLoading && !error" :job="activeJob" :title="jobLabel(activeJob.job_type)" expandable @show="backgroundJobId = ''" />
  <ImagePreviewModal v-if="imagePreview" v-bind="imagePreview" @close="imagePreview = null" />
</template>
