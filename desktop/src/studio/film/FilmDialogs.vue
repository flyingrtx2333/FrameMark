<script setup>
import StoryVideoPlayer from '@/components/StoryVideoPlayer.vue'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import { defineAsyncComponent, inject } from 'vue'
import { formatSeconds } from '@/utils/labels.js'
import { sessionKey, filmKey, timelineKey, deliveryKey, historyKey, statusKey } from '@/studio/keys.js'

const FilmClipPicker = defineAsyncComponent(() => import('@/components/FilmClipPicker.vue'))
const WorkbenchFilmEditor = defineAsyncComponent(() => import('@/components/WorkbenchFilmEditor.vue'))
const FilmExportDialog = defineAsyncComponent(() => import('@/components/FilmExportDialog.vue'))
const { episode, wb, project, jobRunning } = inject(sessionKey)
const { filmInsert, shotMedia, filmAssets, filmLibraryLoading, filmLibraryError, filmTrack,
  exportConfirmation, rifeComparison, lastRifeComparison, productionPreview, completedExport,
  subtitleBurnError, canAddFilmSubtitles, subtitleBurning, exportRunning, addFilmSubtitlesLabel,
  latestCoverPoster, coverDesigner, exportScreen, coverDesignerVideo } = inject(filmKey)
const { insertFilmClip, filmPlayheadOffset, seekFilmPreview } = inject(timelineKey)
const { showExportPreview, saveRifeComparison, reviewRifeComparison, selectExportRange, closeExportPreview,
  confirmVideoExport, closeProductionPreview, addFilmSubtitles, openCoverDesigner,
  exportedFilmDownloadUrl, openProductionPreview, closeCoverDesigner, onCoverVideoLoaded,
  onCoverVideoTimeUpdate, updateCoverFrame, useCurrentCoverFrame, generateEpisodeCover } = inject(deliveryKey)
const { openVideoHistory } = inject(historyKey)
const { completedVideoSegments } = inject(statusKey)
</script>

<template>
  <FilmClipPicker v-if="episode && filmInsert" :episode-id="episode.id" :anchor="filmInsert.anchor" :shots="shotMedia" :assets="filmAssets"
    :loading="filmLibraryLoading" :error="filmLibraryError" :insert="insertFilmClip" @upload="filmAssets.unshift($event)" @close="filmInsert = null" />
  <WorkbenchFilmEditor v-if="episode && wb.filmEditor" :wb="wb" :episode="episode" :read-subtitles="filmTrack?.readSubtitles" @close="wb.filmEditor = false" :previewing-export="Boolean(exportConfirmation)" @export="showExportPreview" @edit="openVideoHistory" />
  <WorkbenchOverlay v-if="rifeComparison" title="补帧对比" kind="rife-comparison" width="1160px" @close="rifeComparison = null">
    <StoryVideoPlayer :src="rifeComparison.comparison.output_url" film label="补帧同步对比" />
    <template #footer>
      <button type="button" @click="saveRifeComparison('before')">保存原剪辑</button>
      <button type="button" @click="saveRifeComparison('both')">保存对比</button>
      <button type="button" class="primary" @click="saveRifeComparison('after')">保存 {{ rifeComparison.fps }} FPS</button>
    </template>
  </WorkbenchOverlay>
  <FilmExportDialog v-if="exportConfirmation" :episode-id="exportConfirmation.episodeId"
    :focus="exportConfirmation.focus" :clip-labels="exportConfirmation.clipLabels" :last-comparison="lastRifeComparison" @compare="reviewRifeComparison"
    :film="exportConfirmation.film" :output="exportConfirmation.output" :busy="exportConfirmation.busy"
    :position="filmPlayheadOffset" @timing="exportConfirmation.clipEnds = $event" @seek="seekFilmPreview" @select-range="selectExportRange"
    :error="exportConfirmation.error" @close="closeExportPreview" @confirm="confirmVideoExport">
    <div ref="exportScreen" class="film-export-screen"></div>
  </FilmExportDialog>

  <div v-if="productionPreview" class="cost-modal production-preview-modal">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="production-preview-title">
      <header><span>成片预览</span><button type="button" aria-label="关闭成片预览" @click="closeProductionPreview"><StoryCloseIcon /></button></header>
      <template v-if="productionPreview.status === 'READY' && completedExport">
        <h2 id="production-preview-title">自动合成预览</h2>
        <p>已按当前分镜顺序合成为一条视频。</p>
        <div class="production-preview-player" :class="`ratio-${project.aspect_ratio.replace(':','-')}`">
          <video :key="completedExport.output_url" :src="completedExport.output_url" controls playsinline preload="metadata"></video>
        </div>
        <div class="production-preview-meta"><strong>{{ formatSeconds(completedExport.duration_seconds) }} 秒</strong><span>{{ completedVideoSegments.length }} 个已生成分镜<span v-if="completedExport.subtitle_status === 'READY'"> · {{ completedExport.subtitle_cue_count }} 条字幕<span v-if="completedExport.subtitle_proofread_status === 'APPLIED'"> · AI 校对 {{ completedExport.subtitle_proofread_change_count || 0 }} 处</span></span><span v-else-if="completedExport.subtitle_status === 'EMPTY'"> · 暂无字幕</span><span v-else-if="completedExport.subtitle_status === 'FAILED'"> · 字幕生成失败，可重试</span></span></div>
        <p v-if="subtitleBurnError" class="wb-error" role="alert">{{ subtitleBurnError }}</p>
        <footer class="cost-modal__actions">
          <button v-if="canAddFilmSubtitles" class="film-add-subtitles cost-modal__cancel" type="button"
            :disabled="subtitleBurning || exportRunning || jobRunning" @click="addFilmSubtitles">{{ addFilmSubtitlesLabel }}</button>
          <button class="cost-modal__cancel" type="button" @click="openCoverDesigner">{{ latestCoverPoster ? '重新生成封面' : '生成封面' }}</button>
          <a class="cost-modal__confirm" :href="exportedFilmDownloadUrl(completedExport)" target="_blank" rel="noopener">{{ completedExport.burned_subtitle_url ? '下载带字幕视频' : '下载视频' }}</a>
          <button class="cost-modal__cancel" type="button" @click="closeProductionPreview">关闭</button>
        </footer>
      </template>
      <template v-else-if="productionPreview.status === 'PREPARING'">
        <h2 id="production-preview-title">正在自动合成预览</h2>
        <p>正在按当前分镜顺序拼接视频，完成后自动显示成片。</p>
        <div class="production-preview-pending"><i aria-hidden="true"></i><span>{{ completedVideoSegments.length }} 个已生成分镜</span></div>
        <footer class="cost-modal__actions"><button class="cost-modal__cancel" type="button" @click="closeProductionPreview">取消</button></footer>
      </template>
      <template v-else-if="productionPreview.status === 'FAILED'">
        <h2 id="production-preview-title">自动合成失败</h2>
        <p>{{ productionPreview.error }}</p>
        <footer class="cost-modal__actions"><button class="cost-modal__confirm" type="button" @click="openProductionPreview">重试</button><button class="cost-modal__cancel" type="button" @click="closeProductionPreview">关闭</button></footer>
      </template>
      <template v-else>
        <h2 id="production-preview-title">暂无可预览视频</h2>
        <p>生成任意一个分镜视频后，即可自动合成为预览成片。</p>
        <footer class="cost-modal__actions"><button class="cost-modal__cancel" type="button" @click="closeProductionPreview">关闭</button></footer>
      </template>
    </section>
  </div>

  <div v-if="coverDesigner" class="cost-modal cover-designer-modal">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="cover-designer-title">
      <header><span>成片封面</span><button :disabled="coverDesigner.generating" type="button" aria-label="关闭封面生成弹窗" @click="closeCoverDesigner"><StoryCloseIcon /></button></header>
      <h2 id="cover-designer-title">选择画面并生成封面</h2>
      <div class="cover-designer-layout">
        <div class="cover-frame-workspace">
          <div class="cover-frame-player" :class="`ratio-${project.aspect_ratio.replace(':','-')}`"><video ref="coverDesignerVideo" :src="completedExport.output_url" controls playsinline preload="metadata" @loadedmetadata="onCoverVideoLoaded" @timeupdate="onCoverVideoTimeUpdate"></video></div>
          <div class="cover-frame-timeline"><div><strong>{{ Number(coverDesigner.timeSeconds || 0).toFixed(2) }} 秒</strong><span>拖动选择最适合作为封面的画面</span></div><input :value="coverDesigner.timeSeconds" type="range" min="0" :max="Math.max(0, Number(coverDesigner.durationSeconds || 0) - 0.05)" step="0.01" @input="updateCoverFrame" /><button type="button" @click="useCurrentCoverFrame">使用当前画面</button></div>
        </div>
        <aside class="cover-title-workspace">
          <label><span>封面标题</span><input v-model="coverDesigner.title" :disabled="coverDesigner.generating" type="text" maxlength="60" placeholder="输入短剧标题" /><small>{{ coverDesigner.title.length }}/60</small></label>
          <div class="cover-result-preview" :class="`ratio-${project.aspect_ratio.replace(':','-')}`"><img v-if="coverDesigner.result?.url" :src="coverDesigner.result.url" alt="生成的封面海报" /><div v-else><b aria-hidden="true">✦</b><strong>使用所选视频画面</strong><span>叠加封面标题</span></div></div>
          <p v-if="coverDesigner.error" class="cover-designer-error" role="alert">{{ coverDesigner.error }}</p>
        </aside>
      </div>
      <footer class="cost-modal__actions"><a v-if="coverDesigner.result?.url" class="cost-modal__cancel" :href="coverDesigner.result.url" target="_blank" rel="noopener">下载封面</a><button class="cost-modal__cancel" :disabled="coverDesigner.generating" type="button" @click="closeCoverDesigner">取消</button><button class="cost-modal__confirm" :disabled="coverDesigner.generating || !coverDesigner.title.trim()" type="button" @click="generateEpisodeCover"><i v-if="coverDesigner.generating" class="segment-removal-spinner" aria-hidden="true"></i>{{ coverDesigner.generating ? (coverDesigner.message || '正在生成封面') : (coverDesigner.result ? '重新生成' : '生成封面') }}</button></footer>
    </section>
  </div>
</template>
