<script setup>
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { inject } from 'vue'
import { statusLabel } from '@/utils/labels.js'
import { sessionKey, pickersKey, stripKey, shotsKey, draftsKey, statusKey } from '@/studio/keys.js'

const { currentShot, segments, wb, jobRunning, selectWorkbenchShot } = inject(sessionKey)
const { filmstripDrag, filmstripDropIndex, canSortFilmstrip, shotStrip } = inject(pickersKey)
const { scrollFilmstrip, allowFilmstripDrop, leaveFilmstrip, dropFilmstripShot, filmstripVideo,
  filmstripImageUrl, startFilmstripDrag, finishFilmstripDrag, onShotPosterError,
  setFilmstripCanvas } = inject(stripKey)
const { addingSegmentAfterId, addSegment, openSegmentRemoval } = inject(shotsKey)
const { shotDurationLabel } = inject(draftsKey)
const { shotVideoProcessing, shotVideoTask, timelinePreview, videoHasPlayableOutput, videoErrors } = inject(statusKey)
</script>

<template>
  <section v-if="currentShot" ref="shotStrip" class="workbench-filmstrip" aria-label="分镜列表"
    :class="{ 'is-sorting': filmstripDrag?.order }" @wheel="scrollFilmstrip"
    @dragover="allowFilmstripDrop" @dragleave="leaveFilmstrip" @drop="dropFilmstripShot">
    <div v-for="(segment, index) in segments" :key="segment.id" class="wb-filmstrip-cell"
      :class="{ 'is-drop-slot': filmstripDropIndex === index, 'is-dragged': filmstripDrag?.id === segment.id }">
      <button v-if="index > 0" class="wb-filmstrip-insert" type="button" :aria-label="`在分镜 ${wb.shotLabel(segments[index - 1])} 后新增`" title="新增分镜" :disabled="jobRunning || Boolean(addingSegmentAfterId)" @click="addSegment(segments[index - 1])"><WorkbenchIcon name="plus" /></button>
      <div class="wb-filmstrip-card">
        <button class="wb-filmstrip-select" :aria-pressed="currentShot.id === segment.id" :aria-label="`镜头 ${wb.shotLabel(segment)} · ${shotDurationLabel(segment)}`"
          :aria-description="videoErrors.get(segment.id)?.message || (shotVideoProcessing(segment) ? statusLabel(shotVideoTask(segment).status) : undefined)"
          :draggable="canSortFilmstrip || Boolean(filmstripVideo(segment) || filmstripImageUrl(segment))"
          :title="(filmstripVideo(segment) || filmstripImageUrl(segment)) ? (canSortFilmstrip ? '拖动排序 · 拖到提示词或创作助手添加参考' : '拖到提示词或创作助手添加参考') : (canSortFilmstrip ? '拖动排序' : undefined)"
          @dragstart="startFilmstripDrag(segment, $event)" @dragend="finishFilmstripDrag"
          type="button" @click="selectWorkbenchShot(segment)">
          <span class="wb-filmstrip-thumbnail">
            <span v-if="shotVideoProcessing(segment)" class="wb-filmstrip-processing">
              <i aria-hidden="true"></i>{{ statusLabel(shotVideoTask(segment).status) }}
            </span>
            <template v-else>
              <img v-if="timelinePreview(segment)" :src="timelinePreview(segment)" draggable="false" alt="" loading="lazy" @error="onShotPosterError" />
              <WorkbenchIcon v-else name="image" />
              <canvas v-if="videoHasPlayableOutput(segment.video)" :key="segment.video.id"
                :ref="canvas => setFilmstripCanvas(segment.id, canvas)" hidden aria-hidden="true"></canvas>
            </template>
            <span v-if="videoErrors.has(segment.id)" class="wb-filmstrip-error" :title="videoErrors.get(segment.id).message">
              <WorkbenchIcon name="warning" />
            </span>
          </span>
          <span class="wb-filmstrip-caption"><strong>{{ wb.shotLabel(segment) }}</strong><small>{{ shotDurationLabel(segment) }}</small><span v-if="segment.film_bypassed" class="wb-filmstrip-reserve">备用</span></span>
        </button>
        <div class="wb-filmstrip-card-actions">
          <button type="button" :aria-label="`复制分镜 ${wb.shotLabel(segment)}`" title="复制分镜" :disabled="jobRunning || wb.busy" @click="wb.copyShot(segment)"><WorkbenchIcon name="copy" /></button>
          <button type="button" :aria-label="`删除分镜 ${wb.shotLabel(segment)}`" title="删除分镜" :disabled="jobRunning || segments.length <= 1" @click="openSegmentRemoval(segment)"><WorkbenchIcon name="trash" /></button>
        </div>
      </div>
    </div>
    <div class="wb-filmstrip-cell wb-filmstrip-tail" :class="{ 'is-drop-slot': filmstripDropIndex === segments.length }">
      <button class="wb-filmstrip-insert" type="button" aria-label="在末尾新增分镜" title="新增分镜" :disabled="jobRunning || Boolean(addingSegmentAfterId)" @click="addSegment(segments.at(-1))"><WorkbenchIcon name="plus" /></button>
    </div>
  </section>
</template>
