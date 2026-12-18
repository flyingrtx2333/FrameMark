<script setup>
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { computed, inject } from 'vue'
import { statusLabel } from '@/utils/labels.js'
import { shotSceneKey } from '../../../desktop/shot-numbers.mjs'
import { sessionKey, pickersKey, stripKey, shotsKey, draftsKey, statusKey } from '@/studio/keys.js'

const { currentShot, segments, filteredSegments, wb, jobRunning, selectWorkbenchShot } = inject(sessionKey)
const { filmstripDrag, filmstripDropIndex, canSortFilmstrip, shotStrip } = inject(pickersKey)
const { scrollFilmstrip, allowFilmstripDrop, leaveFilmstrip, dropFilmstripShot, filmstripVideo,
  filmstripImageUrl, startFilmstripDrag, finishFilmstripDrag, onShotPosterError,
  setFilmstripCanvas } = inject(stripKey)
const { addingSegmentAfterId, savingSceneLayout, addSegment, openSegmentRemoval,
  splitSceneBefore, mergeSceneBefore } = inject(shotsKey)
const { shotDurationLabel } = inject(draftsKey)
const { shotVideoProcessing, shotVideoTask, timelinePreview, videoHasPlayableOutput, videoErrors } = inject(statusKey)

const sceneMetaById = computed(() => {
  const seen = new Map()
  const map = new Map()
  segments.value.forEach((segment, index) => {
    const key = String(shotSceneKey(segment) || '')
    const prevKey = index > 0 ? String(shotSceneKey(segments.value[index - 1]) || '') : ''
    const isSceneStart = index === 0 || key !== prevKey
    if (!seen.has(key)) seen.set(key, seen.size + 1)
    map.set(segment.id, {
      isSceneStart,
      sceneNumber: seen.get(key),
      location: String(segment.location || '').trim(),
      canSplit: !isSceneStart,
      canMerge: isSceneStart && index > 0,
    })
  })
  return map
})
</script>

<template>
  <section v-if="currentShot" ref="shotStrip" class="workbench-filmstrip" aria-label="分镜列表"
    :class="{ 'is-sorting': filmstripDrag?.order }" @wheel="scrollFilmstrip"
    @dragover="allowFilmstripDrop" @dragleave="leaveFilmstrip" @drop="dropFilmstripShot">
    <div v-for="(segment, index) in filteredSegments" :key="segment.id" class="wb-filmstrip-cell"
      :class="{ 'is-drop-slot': filmstripDropIndex === index, 'is-dragged': filmstripDrag?.id === segment.id, 'is-scene-start': sceneMetaById.get(segment.id)?.isSceneStart && index > 0 }">
      <button v-if="index > 0" class="wb-filmstrip-insert" type="button" :aria-label="`在分镜 ${wb.shotLabel(filteredSegments[index - 1])} 后新增`" title="新增分镜" :disabled="jobRunning || Boolean(addingSegmentAfterId)" @click="addSegment(filteredSegments[index - 1])"><WorkbenchIcon name="plus" /></button>
      <div class="wb-filmstrip-card">
        <div class="wb-filmstrip-scene-head" :class="{ 'is-empty': !sceneMetaById.get(segment.id)?.isSceneStart }">
          <template v-if="sceneMetaById.get(segment.id)?.isSceneStart">
            <span class="wb-filmstrip-scene-tag">第 {{ sceneMetaById.get(segment.id).sceneNumber }} 幕</span>
            <small v-if="sceneMetaById.get(segment.id).location" :title="sceneMetaById.get(segment.id).location">{{ sceneMetaById.get(segment.id).location }}</small>
          </template>
        </div>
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
          <button v-if="sceneMetaById.get(segment.id)?.canSplit" type="button" :aria-label="`从分镜 ${wb.shotLabel(segment)} 新开一幕`" title="从此镜新开一幕" :disabled="jobRunning || wb.busy || savingSceneLayout" @click="splitSceneBefore(segment)"><WorkbenchIcon name="scissors" /></button>
          <button v-else-if="sceneMetaById.get(segment.id)?.canMerge" type="button" :aria-label="`将分镜 ${wb.shotLabel(segment)} 并入上一幕`" title="并入上一幕" :disabled="jobRunning || wb.busy || savingSceneLayout" @click="mergeSceneBefore(segment)"><WorkbenchIcon name="link" /></button>
          <button type="button" :aria-label="`复制分镜 ${wb.shotLabel(segment)}`" title="复制分镜" :disabled="jobRunning || wb.busy" @click="wb.copyShot(segment)"><WorkbenchIcon name="copy" /></button>
          <button type="button" :aria-label="`删除分镜 ${wb.shotLabel(segment)}`" title="删除分镜" :disabled="jobRunning || segments.length <= 1" @click="openSegmentRemoval(segment)"><WorkbenchIcon name="trash" /></button>
        </div>
      </div>
    </div>
    <div class="wb-filmstrip-cell wb-filmstrip-tail" :class="{ 'is-drop-slot': filmstripDropIndex === filteredSegments.length }">
      <button class="wb-filmstrip-insert" type="button" aria-label="在末尾新增分镜" title="新增分镜" :disabled="jobRunning || Boolean(addingSegmentAfterId)" @click="addSegment(filteredSegments.at(-1))"><WorkbenchIcon name="plus" /></button>
    </div>
  </section>
</template>
