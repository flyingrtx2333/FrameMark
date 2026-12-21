<script setup>
import FilmAdjustmentFields from '@/components/FilmAdjustmentFields.vue'
import FilmAdjustmentOverlay from '@/components/FilmAdjustmentOverlay.vue'
import {layerAt,monitorLook,monitorEdges} from '../../../desktop/film-adjustment.mjs'
import {computed,ref} from 'vue'
import StoryVideoPlayer from '@/components/StoryVideoPlayer.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import FilmUpscaleButton from '@/components/FilmUpscaleButton.vue'
import FilmTimelineTracks from '@/components/FilmTimelineTracks.vue'
import FilmPreviewCaptions from '@/components/FilmPreviewCaptions.vue'
import FilmTimelineRuler from '@/components/FilmTimelineRuler.vue'
import { defaultFilmEdge, defaultFilmFps, filmFrameRates, filmResolutions, filmTargetEdge } from '../../../desktop/film-target.mjs'
import FilmQualityWarning from '@/components/FilmQualityWarning.vue'
import FilmSourceInfo from '@/components/FilmSourceInfo.vue'
import FilmRifeButton from '@/components/FilmRifeButton.vue'
import { formatVideoEditSecond } from '@/composables/studio/useVideoHistoryAndEdit.js'
import FilmClipTrimHandles from '@/components/FilmClipTrimHandles.vue'
import { filmDurationLimit } from '@/utils/filmClipTrim.js'
import { filmSpeedPresets, filmTransitionInfo } from '@/utils/filmTimeline.js'
import { defineAsyncComponent, inject } from 'vue'
import StorySelect from '@/components/StorySelect.vue'
import { sessionKey, catalogKey, filmKey, timelineKey, statusKey, historyKey, rifeKey, localKey,
    deliveryKey, stripKey } from '@/studio/keys.js'

const MasterPanel = defineAsyncComponent(() => import('@/stage/MasterPanel.vue'))
const FilmLookFields = defineAsyncComponent(() => import('@/components/FilmLookFields.vue'))
const FilmPostFields = defineAsyncComponent(() => import('@/components/FilmPostFields.vue'))
const FilmTransitionFields = defineAsyncComponent(() => import('@/components/FilmTransitionFields.vue'))
const { sceneFilter, segments, jobRunning, wb, project, openWorkbenchStep, episode } = inject(sessionKey)
const { sceneFilterOptions } = inject(catalogKey)
const { currentFilmClip, visibleFilmClips, previewExport, filmExportInfo, completedExport, rifeBusy,
  subtitleBurning, exportRunning, rifeTask, startingRife, quickFilmSaving, filmTrim,
  canAddFilmSubtitles, addFilmSubtitlesLabel, latestCoverPoster, filmTimeline, subtitleBurnError,
  productionPreview, exportScreen, proxySource, proxyFallback, nextFilmVideo,
  currentFilmPlaceholder, exportConfirmation, filmTrack, inlineFilmEnabled,
  recordFilmSourceDuration, filmPlayback, quickFilmLook, activeFilmDraftClips, filmExportTime,
  proxyEnabled, proxyStatus, missingFilmClipIds, filmSourceTime, filmPlayer, quickFilmSpeed,
  quickFilmCutId, currentFilmClipHasPost, gradeChoices, filmFocusMonitor, filmShotVideoId,
  shotRifeProgress, quickFilmError, filmSeekRevision, postClipIds, hasFilmSourceDuration,
  filmSound } = inject(filmKey)
const { filmClipTitle, filmMotion, displayLook, filmDissolve, updateFilmPreview, seekFilmPreview,
  advanceFilmPreview, filmActiveCaptions, filmPlayheadOffset, syncFilmSound, openFilmInsert,
  setInlineFilmDuration, editFilmShot, toggleFilmLookPanel, toggleInlineFilmMirror, lookPreview,
  editInlineFilmLook, setInlineFilmSpeed, quickFilmCut, editInlineFilmCut, previewInlineFilmCut,
  removeFilmItems, selectFilmClip, filmSceneScoped, filmSceneOffset, filmTrackEditDuration, filmTrackEditPosition, saveQuickFilm,
  seekFilmRuler, startFilmScrub, finishFilmScrub, visibleFilmCuts, selectInlineFilmCut,
  startFilmTrim, previewFilmTrim, finishFilmTrim } = inject(timelineKey)
const { completedVideoSegments, batchUpscaling, videoUpscaleTarget, bypassedFilmShots, shotVideoProcessing } = inject(statusKey)
const { batchUpscaleTargets, batchUpscaleHeight, batchUpscaleRows, confirmBatchUpscale } = inject(historyKey)
const { startRife } = inject(rifeKey)
const { exportWorkbenchDialogue } = inject(localKey)
const { addFilmSubtitles, openCoverDesigner, openExportConfirmation, exportedFilmDownloadUrl } = inject(deliveryKey)
const { onShotPosterError } = inject(stripKey)
const layerPreview=ref(undefined)
const activeLayer=computed(()=>layerAt(layerPreview.value===undefined?wb.data.film?.adjustment:layerPreview.value,currentFilmClip.value))
async function changeLayer(layer){
  await saveQuickFilm(draft=>{if(layer)draft.adjustment=layer;else delete draft.adjustment})
  layerPreview.value=undefined
}
const targetDisabled=computed(()=>!wb.ready||quickFilmSaving.value||Boolean(filmTrim.value)||Boolean(sceneFilter.value)||exportRunning.value)
async function changeFilmTarget(field,event){
  const select=event.target, value=Number(select.value)
  select.value=field==='fps'?wb.data.film?.fps??defaultFilmFps:filmTargetEdge(wb.data.film?.targetShortEdge)
  await saveQuickFilm(draft=>{
    draft[field]=value
    if(field==='targetShortEdge'&&value===defaultFilmEdge)draft.fps=defaultFilmFps
  })
}
</script>

<template>
  <header class="workbench-toolbar film-workbench-toolbar">
    <div class="workbench-toolbar-start">
      <StorySelect v-model="sceneFilter" :options="sceneFilterOptions" menu-auto-width aria-label="短片筛选场次" />
      <span class="film-toolbar-meta">{{ currentFilmClip ? filmClipTitle(currentFilmClip) : '镜头 —' }} / 共 {{ visibleFilmClips.length }} 个</span>
      <span class="film-toolbar-chip">{{ completedVideoSegments.length }}/{{ segments.length }} 已完成</span>
      <span v-if="previewExport" class="film-toolbar-chip" :title="filmExportInfo">{{ filmExportInfo }}</span>
      <span v-else-if="completedExport" class="film-toolbar-chip is-warn" role="status">成片待更新</span>
    </div>
    <div class="workspace-header-actions film-workbench-actions">
      <FilmUpscaleButton v-if="batchUpscaleTargets.length || batchUpscaling" :height="batchUpscaleHeight"
        :targets="batchUpscaleRows" :progress="batchUpscaling"
        :disabled="rifeBusy || Boolean(batchUpscaling) || subtitleBurning || exportRunning || jobRunning" @confirm="confirmBatchUpscale" />
      <FilmRifeButton :clips="visibleFilmClips" :task="rifeTask" @interpolate="startRife"
        :disabled="startingRife || !wb.ready || quickFilmSaving || Boolean(filmTrim || batchUpscaling || videoUpscaleTarget) || subtitleBurning || exportRunning || jobRunning" />
      <button type="button" :disabled="quickFilmSaving" @click="wb.filmEditor = true" aria-label="✂ 剪辑"><WorkbenchIcon name="scissors" /><span>剪辑</span></button>
      <div class="wb-menu-wrap" data-wb-menu @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('button')?.focus()">
        <button type="button" aria-label="更多成片操作" aria-haspopup="menu" :aria-expanded="wb.menu === 'film-more'" @click="wb.toggleMenu('film-more')"><span>更多</span><WorkbenchIcon name="chevron" /></button>
        <div v-if="wb.menu === 'film-more'" class="wb-menu film-more-menu" role="menu" aria-label="更多成片操作">
          <button type="button" role="menuitem" @click="wb.menu = ''; exportWorkbenchDialogue()">导出台词</button>
          <template v-if="completedExport">
            <button v-if="canAddFilmSubtitles" type="button" role="menuitem" :disabled="subtitleBurning || exportRunning || jobRunning" @click="wb.menu = ''; addFilmSubtitles()">{{ addFilmSubtitlesLabel }}</button>
            <button v-if="previewExport" type="button" role="menuitem" @click="wb.menu = ''; openCoverDesigner()">{{ latestCoverPoster ? '更新封面' : '生成封面' }}</button>
            <button v-if="previewExport" type="button" role="menuitem" :disabled="!filmTimeline.clips.length || subtitleBurning || exportRunning || jobRunning" @click="wb.menu = ''; openExportConfirmation()">重新合并</button>
            <a v-else :href="exportedFilmDownloadUrl(completedExport)" target="_blank" rel="noopener" role="menuitem" @click="wb.menu = ''">下载已保存视频</a>
          </template>
        </div>
      </div>
      <button class="primary" :disabled="!wb.ready || quickFilmSaving || (!previewExport && !activeFilmDraftClips.length) || subtitleBurning || exportRunning || jobRunning" type="button" @click="openExportConfirmation(previewExport)">{{ exportRunning && !subtitleBurning ? '正在导出' : previewExport?.burned_subtitle_url ? '下载带字幕视频' : '导出视频' }}</button>
    </div>
  </header>
  <p v-if="subtitleBurnError && !productionPreview" class="wb-error" role="alert">{{ subtitleBurnError }}</p>
  <div class="film-stage">
    <aside class="film-inline-tools film-tool-panel" aria-label="片段工具">
      <header class="film-tool-panel__header">
        <strong>片段工具</strong>
        <span v-if="currentFilmClip">{{ filmClipTitle(currentFilmClip) }}</span>
      </header>
      <div class="film-tool-panel__body">
        <section class="film-tool-group">
          <h3>成片目标</h3>
          <div class="film-tool-target">
            <label>分辨率
              <select aria-label="目标分辨率" :value="filmTargetEdge(wb.data.film?.targetShortEdge)" :disabled="targetDisabled" @change="changeFilmTarget('targetShortEdge', $event)">
                <option v-for="(label, edge) in filmResolutions" :key="edge" :value="edge">{{ label }}</option>
              </select>
            </label>
            <label>帧率
              <select aria-label="目标帧率" :value="wb.data.film?.fps ?? defaultFilmFps" :disabled="targetDisabled" @change="changeFilmTarget('fps', $event)">
                <option v-for="rate in filmFrameRates" :key="rate" :value="rate">{{ rate }} fps</option>
              </select>
            </label>
          </div>
        </section>
        <FilmAdjustmentFields :value="wb.data.film?.adjustment" :disabled="!wb.ready||quickFilmSaving||!!filmTrim||exportRunning" @preview="layerPreview=$event" @change="changeLayer" />
        <section class="film-tool-group">
          <h3>片段</h3>
          <div class="film-tool-actions">
            <button type="button" :disabled="!wb.ready || quickFilmSaving || Boolean(filmTrim)" @click="openFilmInsert"><WorkbenchIcon name="plus" />添加片段</button>
            <button v-if="inlineFilmEnabled" type="button" :aria-pressed="proxyEnabled" :disabled="filmPlayback.playing" @click="proxyEnabled = !proxyEnabled">{{ proxyStatus }}</button>
            <button type="button" :disabled="!filmTrack?.canDeleteSelection" @click="filmTrack?.deleteSelection()">{{ filmTrack?.deleteLabel || '删除所选' }}</button>
            <button v-if="missingFilmClipIds.size" type="button" :disabled="!wb.ready || quickFilmSaving || Boolean(filmTrim)"
              @click="removeFilmItems({ video: [...missingFilmClipIds] }, true)">清理全部缺失片段（{{ missingFilmClipIds.size }}）</button>
          </div>
          <template v-if="inlineFilmEnabled && currentFilmClip && !missingFilmClipIds.has(currentFilmClip.id) && (!filmTrack?.selectionKind || filmTrack.selectionKind === 'video')">
            <div class="film-tool-inline">
              <label class="film-inline-duration">时长
                <input type="number" :value="Number(currentFilmClip.duration.toFixed(2))" min=".04" :max="formatVideoEditSecond(filmDurationLimit(currentFilmClip))" step=".01"
                  :disabled="!wb.ready || quickFilmSaving" @change="setInlineFilmDuration($event.target.valueAsNumber, $event.target)" @keydown.enter="$event.target.blur()" />
                <span v-if="currentFilmClip.videoUrl && currentFilmClip.source?.duration > 0"
                  :title="`素材原长 ${formatVideoEditSecond(currentFilmClip.source.duration)} 秒`">/ {{ formatVideoEditSecond(filmDurationLimit(currentFilmClip)) }}</span>
                秒
              </label>
              <button v-if="currentFilmClip.segment" type="button" @click="editFilmShot">编辑分镜</button>
              <MasterPanel v-if="currentFilmClip.source?.stage_master" :key="currentFilmClip.videoUrl"
                :episode-id="episode.id" :master="currentFilmClip.source.stage_master" :proxy="currentFilmClip.videoUrl"
                :time="filmSourceTime" @open="filmPlayer?.pause()" />
            </div>
          </template>
        </section>
        <template v-if="inlineFilmEnabled && currentFilmClip && !missingFilmClipIds.has(currentFilmClip.id) && (!filmTrack?.selectionKind || filmTrack.selectionKind === 'video')">
          <section class="film-tool-group">
            <h3>画面</h3>
            <div class="film-tool-grid">
              <button type="button" :aria-expanded="quickFilmSpeed" :disabled="!wb.ready || quickFilmSaving" @click="quickFilmSpeed = !quickFilmSpeed; quickFilmCutId = ''; quickFilmLook = false">变速 · {{ Number((currentFilmClip.speed || 1).toFixed(3)) }}×</button>
              <button type="button" :aria-expanded="quickFilmLook === 'filter'" :disabled="!wb.ready || quickFilmSaving" @click="toggleFilmLookPanel('filter')">滤镜</button>
              <button v-if="currentFilmClip.videoUrl || currentFilmClip.kind==='image'" type="button" :aria-expanded="quickFilmLook === 'post'"
                :class="{ 'film-post-applied': currentFilmClipHasPost }" :title="currentFilmClipHasPost ? '已应用后期' : undefined"
                :disabled="!wb.ready || quickFilmSaving" @click="toggleFilmLookPanel('post')">后期</button>
              <button v-if="currentFilmClip.videoUrl" type="button" :aria-pressed="currentFilmClip.mirrorX === true"
                :disabled="!wb.ready || quickFilmSaving || Boolean(filmTrim)" @click="toggleInlineFilmMirror">左右镜像</button>
            </div>
            <FilmLookFields v-if="quickFilmLook === 'filter'" :look="displayLook" :clip-start="currentFilmClip.trimStart || 0" :clip-end="currentFilmClip.end" :speed="currentFilmClip.speed || 1" :disabled="quickFilmSaving" @preview="lookPreview = $event" @change="editInlineFilmLook" />
            <FilmPostFields v-if="quickFilmLook === 'post' && (currentFilmClip.videoUrl || currentFilmClip.kind==='image')" :key="currentFilmClip.id"
              :clip="gradeChoices.find(c=>c.id===currentFilmClip.id)" :choices="gradeChoices"
              :look="currentFilmClip.look" :source-time="filmSourceTime" :clip-start="currentFilmClip.trimStart || 0" :clip-end="currentFilmClip.end"
              :speed="currentFilmClip.speed" :monitor="filmFocusMonitor" :disabled="quickFilmSaving"
              @pause="filmPlayer?.pause()" @seek="seekFilmPreview(currentFilmClip.start + $event)"
              @preview="lookPreview = $event" @change="editInlineFilmLook" />
            <div v-if="quickFilmSpeed" class="film-inline-fields">
              <label>倍速 <input type="number" :value="Number((currentFilmClip.speed || 1).toFixed(3))" min=".25" max="4" step=".01" :disabled="quickFilmSaving" @change="setInlineFilmSpeed($event.target.valueAsNumber, $event.target)" @keydown.enter="$event.target.blur()" /> ×</label>
              <button v-for="speed in filmSpeedPresets" :key="speed" type="button" :disabled="quickFilmSaving" :aria-pressed="(currentFilmClip.speed || 1) === speed" @click="setInlineFilmSpeed(speed)">{{ speed }}×</button>
            </div>
            <div v-else-if="quickFilmCut" class="film-inline-fields">
              <FilmTransitionFields :effect="quickFilmCut.effect" :disabled="quickFilmSaving"
                @change="editInlineFilmCut" @preview="previewInlineFilmCut()" @remove="editInlineFilmCut(null)" />
            </div>
          </section>
        </template>
        <p v-if="quickFilmError" class="wb-error" role="alert">{{ quickFilmError }}</p>
      </div>
      <footer v-if="inlineFilmEnabled && currentFilmClip && !missingFilmClipIds.has(currentFilmClip.id) && (!filmTrack?.selectionKind || filmTrack.selectionKind === 'video')" class="film-tool-panel__footer">
        <FilmSourceInfo :url="currentFilmClip.videoUrl" :video-id="filmShotVideoId"
          :disabled="rifeBusy || !wb.ready || quickFilmSaving || Boolean(filmTrim || batchUpscaling || videoUpscaleTarget) || exportRunning" :progress="shotRifeProgress"
          @pause="filmPlayer?.pause()" @interpolate="startRife([{segmentId:currentFilmClip.segmentId,videoId:filmShotVideoId}],$event)" />
      </footer>
    </aside>
    <div class="film-stage-main">
  <div v-if="!previewExport" class="workbench-film-preview">
    <Teleport :to="exportScreen || 'body'" :disabled="!exportScreen">
    <StoryVideoPlayer v-if="currentFilmClip" ref="filmPlayer" window-fullscreen :src="proxySource || currentFilmClip.videoUrl" @error="proxyFallback" :still="currentFilmClip.kind === 'image' ? currentFilmClip.source?.url : undefined" :placeholder-aspect="wb.data.film?.ratio || project.aspect_ratio" :next-video="nextFilmVideo"
      :shot-placeholder="currentFilmPlaceholder" :poster="currentFilmClip.source?.poster || undefined" :clip-navigation="!exportConfirmation"
      @previous="filmTrack?.selectAdjacent(-1)" @next="filmTrack?.selectAdjacent(1)"
      :timeline="{ offset: currentFilmClip.start, duration: filmTimeline.duration, clip: inlineFilmEnabled ? { id: currentFilmClip.id, start: currentFilmClip.trimStart || 0, end: currentFilmClip.end, speed: currentFilmClip.speed || 1, muted: currentFilmClip.muted, volume: currentFilmClip.volume } : undefined }" :motion="filmMotion" :mirror-x="currentFilmClip.mirrorX === true" :look="monitorLook(displayLook,activeLayer,filmPlayheadOffset)" :dissolve="monitorEdges(filmDissolve,activeLayer,filmPlayheadOffset)" film
      @metadata="recordFilmSourceDuration" @timeupdate="updateFilmPreview" @playback="filmPlayback = $event" @seek="seekFilmPreview" @ended="advanceFilmPreview" v-slot="{ videoArea }">
      <FilmAdjustmentOverlay :layer="activeLayer" :position="filmPlayheadOffset" :fps="wb.data.film?.fps" :area="videoArea" :frame="displayLook?.frame" />
      <FilmPreviewCaptions :cues="filmActiveCaptions" :area="videoArea" :position="filmPlayheadOffset" :editing="filmPlayback.playing ? undefined : filmTrack?.captionEdit?.id" @move="filmTrack?.moveCaption($event)" />
      <div v-if="quickFilmLook === 'post' && videoArea" ref="filmFocusMonitor" class="film-post-monitor"
        :style="{left:videoArea.left+'px',top:videoArea.top+'px',width:videoArea.width+'px',height:videoArea.height+'px'}"></div>
    </StoryVideoPlayer>
    </Teleport>
    <audio v-if="currentFilmClip" ref="filmSound" src="/film-sfx/whip.wav" preload="auto" @loadedmetadata="syncFilmSound"></audio>
    <div v-else class="workbench-film-empty"><span>▷</span><strong>{{ bypassedFilmShots.size && !activeFilmDraftClips.length ? '没有参与剪辑的片段' : segments.length ? '暂无可播放镜头' : '暂无镜头' }}</strong><button type="button" @click="openWorkbenchStep('shots')">进入分镜制作</button></div>
  </div>
  <section v-if="previewExport" class="episode-export-result">
    <div class="episode-export-player" :class="`ratio-${project.aspect_ratio.replace(':','-')}`"><StoryVideoPlayer ref="filmPlayer" window-fullscreen :key="previewExport.output_url" :src="previewExport.output_url" film clip-navigation @previous="filmTrack?.selectAdjacent(-1)" @next="filmTrack?.selectAdjacent(1)" @timeupdate="filmExportTime = $event" v-slot="{ videoArea }">
        <FilmPreviewCaptions v-if="!previewExport.burned_subtitle_url" :cues="filmActiveCaptions" :area="videoArea" :position="filmPlayheadOffset" :editing="filmPlayback.playing ? undefined : filmTrack?.captionEdit?.id" @move="filmTrack?.moveCaption($event)" />
      </StoryVideoPlayer></div>
    <a v-if="latestCoverPoster" class="episode-cover-latest" :href="latestCoverPoster.url" target="_blank" rel="noopener"><img :src="latestCoverPoster.url" alt="最新成片封面" /><span><small>最新封面</small><strong>{{ latestCoverPoster.title }}</strong><em v-if="latestCoverPoster.frame_time_seconds != null">{{ Number(latestCoverPoster.frame_time_seconds).toFixed(2) }} 秒画面</em></span><b>查看大图</b></a>
  </section>
    </div>
  </div>
  <section class="episode-production-timeline">
    <FilmTimelineTracks ref="filmTrack" :remove-items="removeFilmItems" :key="episode.id" :episode-id="episode.id" :film="wb.data.film" :output="previewExport"
      :current-clip-id="currentFilmClip?.id" @select-clip="selectFilmClip" :clips="filmTimeline.clips" :movable="!sceneFilter" :duration="filmTimeline.duration" :edit-duration="filmTrackEditDuration"
      :scoped="filmSceneScoped" :time-offset="filmSceneOffset"
      :position="filmPlayheadOffset" :edit-position="filmTrackEditPosition"
      :playing="filmPlayback.playing" :muted="filmPlayback.muted" :seek-revision="filmSeekRevision"
      :editable="wb.ready && (inlineFilmEnabled || wb.data.film?.clips?.length === 0) && !quickFilmSaving && !sceneFilter" :trimming="Boolean(filmTrim)" :save="saveQuickFilm" @seek="seekFilmPreview">
      <template #default="{ inWindow, isSelected, pixelsPerSecond, videoShifts, snapping, snapPoints, snapTime, setSnapGuide, trackExtent }">
        <FilmTimelineRuler :extent="trackExtent" :duration="filmTimeline.duration" :position="filmPlayheadOffset" :pixels-per-second="pixelsPerSecond"
          :snap-time="snapTime" @snap-end="setSnapGuide(null)"
          @seek="seekFilmRuler" @scrub-start="startFilmScrub" @scrub-end="finishFilmScrub" />
        <i class="film-timeline-playhead" :style="{ '--timeline-offset': filmPlayheadOffset }" aria-hidden="true"></i>
        <div v-if="visibleFilmCuts.length" class="film-inline-cuts">
          <button v-for="cut in visibleFilmCuts" :key="cut.left.id" type="button" :style="{ '--timeline-offset': cut.time }" :class="{ applied: cut.effect }" :disabled="!wb.ready || quickFilmSaving"
            :aria-label="cut.effect ? `编辑${filmTransitionInfo(cut.effect)?.label || ''}转场` : '添加转场'" :title="cut.effect ? `编辑${filmTransitionInfo(cut.effect)?.label || ''}转场` : '添加转场'" :aria-pressed="quickFilmCut?.left.id === cut.left.id"
            @click="selectInlineFilmCut(cut)"><WorkbenchIcon :name="cut.effect && filmTransitionInfo(cut.effect)?.icon || 'plus'" /></button>
        </div>
        <button v-for="clip in visibleFilmClips" :key="clip.id"
          :class="{ ready: !!clip.source, current: currentFilmClip === clip }"
          data-film-kind="video" :data-film-id="clip.id" :data-film-selected="isSelected('video', clip.id)"
          :style="{ '--timeline-offset': clip.start, '--clip-duration': clip.duration, '--film-video-shift': videoShifts.get(clip.id) }" :aria-pressed="currentFilmClip === clip"
          :title="`${filmClipTitle(clip)} · ${formatVideoEditSecond(clip.duration)} 秒${postClipIds.has(clip.id) ? ' · 已应用后期' : ''}`" type="button" @click="selectFilmClip(clip)">
          <template v-if="currentFilmClip === clip || inWindow(clip.start, clip.duration) || videoShifts.has(clip.id)">
          <span :class="{ 'film-black-thumb': clip.kind === 'color' }">
            <img v-if="clip.source?.poster || clip.source?.kind === 'image'" :src="clip.source.poster || clip.source.url" :style="clip.mirrorX ? { transform: 'scaleX(-1)' } : undefined" alt="" @error="onShotPosterError" />
            <video v-else-if="clip.videoUrl" :src="clip.videoUrl" :style="clip.mirrorX ? { transform: 'scaleX(-1)' } : undefined" muted preload="metadata" playsinline></video>
            <b v-else-if="clip.segment" :class="{ 'is-generating': shotVideoProcessing(clip.segment) }">{{ shotVideoProcessing(clip.segment) ? '生成中' : '待生成' }}</b>
          </span>
          <i v-if="postClipIds.has(clip.id)" class="film-post-badge" role="img" aria-label="已应用后期"></i>
          <FilmQualityWarning v-if="clip.videoUrl || (!clip.kind && clip.segment?.video?.output_url)" :url="clip.videoUrl || clip.segment.video.output_url" :ratio="wb.data.film?.ratio || project.aspect_ratio" :edge="wb.data.film?.targetShortEdge" :fps="wb.data.film?.fps" />
          </template>
          <div><strong>{{ filmClipTitle(clip) }}</strong><em>{{ clip.speed && clip.speed !== 1 ? `${Number(Number(clip.speed).toFixed(3))}× · ` : '' }}{{ formatVideoEditSecond(clip.duration) }} 秒</em></div>
        </button>
        <FilmClipTrimHandles v-if="inlineFilmEnabled && currentFilmClip?.source && visibleFilmClips.includes(currentFilmClip)"
          :key="currentFilmClip.id" :clip="currentFilmClip" :label="filmClipTitle(currentFilmClip)"
          :source-duration="currentFilmClip.limit" :fps="wb.data.film?.fps || defaultFilmFps"
          :pixels-per-second="pixelsPerSecond" :track="filmTrack?.scrollContainer" :disabled="!wb.ready || quickFilmSaving || videoShifts.size > 0 || Boolean(currentFilmClip.segment && currentFilmClip.videoUrl && !hasFilmSourceDuration(currentFilmClip.segment))"
          :snapping="snapping" :snap-points="snapPoints" @snap="setSnapGuide"
          @start="startFilmTrim" @preview="previewFilmTrim" @finish="finishFilmTrim" />
      </template>
    </FilmTimelineTracks>
  </section>
</template>
