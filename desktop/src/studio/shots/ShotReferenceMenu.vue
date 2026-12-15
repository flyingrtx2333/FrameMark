<script setup>
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { inject } from 'vue'
import StorySelect from '@/components/StorySelect.vue'
import { sessionKey, draftsKey, pickersKey, shotsKey, castKey, rolesKey, framesKey, promptKey, assetsKey, catalogKey, referencesKey } from '@/studio/keys.js'

defineProps({ segment: { type:Object, required:true } })
const { wb, notice, jobRunning, segments } = inject(sessionKey)
const { segmentDrafts, savingSegmentId, segmentDraftChanged, segmentSettings, supportsVideoReference,
  hasNamedCharacters, savingSegmentDurationId } = inject(draftsKey)
const { shotSettingsOpen } = inject(pickersKey)
const { openFrameConfirmation, saveSegment, shotDurationOptions, updateSegmentDuration,
  addingSegmentAfterId, addSegment, segmentMerge, canMergeSegment, openSegmentMerge,
  openSegmentRemoval } = inject(shotsKey)
const { openSegmentCharacterPicker } = inject(castKey)
const { openContinuityFramePicker } = inject(rolesKey)
const { setShotImageReference } = inject(framesKey)
const { supportsAutodlReferenceInputs, autodlInputsDisabled, toggleReferenceActionMenu,
  addPromptReferenceImage, openAutodlReferenceInput, onVideoReferenceChange } = inject(promptKey)
const { openSegmentScenePicker } = inject(assetsKey)
const { referenceActionMenuSegmentId } = inject(catalogKey)
const { openVideoReferencePicker } = inject(referencesKey)

function addPromptReferenceScene(segment) {
  referenceActionMenuSegmentId.value = ''
  openSegmentScenePicker(segment)
}

async function addPromptPreviousFrame(segment) {
  referenceActionMenuSegmentId.value = ''
  notice.value = `正在读取分镜 ${wb.shotLabel(segment)} 之前的视频画面`
  await openContinuityFramePicker(segment)
}

async function addPromptGeneratedFrame(segment) {
  referenceActionMenuSegmentId.value = ''
  if (segment.frame_url) return setShotImageReference(segment, true)
  notice.value = `正在准备分镜 ${wb.shotLabel(segment)} 的帧生成设置`
  openFrameConfirmation(segment)
}

function addPromptVideoReference(segment) {
  referenceActionMenuSegmentId.value = ''
  notice.value = `正在读取分镜 ${wb.shotLabel(segment)} 的可用参考视频`
  openVideoReferencePicker(segment)
}
</script>

<template>
  <label v-if="!shotSettingsOpen && hasNamedCharacters(segment) && segmentSettings[segment.id]?.useCharacterReferences === false
    && segmentSettings[segment.id].continuityMode !== 'STRICT_FIRST_FRAME'" class="audio-switch prompt-character-reference-toggle">
    <input v-model="segmentSettings[segment.id].useCharacterReferences" type="checkbox" aria-label="采用角色素材" @change="onVideoReferenceChange(segment.id)" />
    <span>引用角色图</span>
  </label>
  <div v-if="shotSettingsOpen" class="shot-prompt-toolbar" role="region" aria-label="镜头设置">
    <div class="shot-prompt-leading-actions">
      <div class="prompt-reference-menu-wrap">
        <button class="prompt-reference-add-button" :class="{ active: referenceActionMenuSegmentId === segment.id }" :disabled="jobRunning" type="button" aria-label="添加参考素材" :aria-expanded="referenceActionMenuSegmentId === segment.id" @click="toggleReferenceActionMenu(segment.id)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
        <div v-if="referenceActionMenuSegmentId === segment.id" class="prompt-reference-menu" role="menu">
          <button type="button" role="menuitem" @click="openSegmentCharacterPicker(segment)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M5 21a7 7 0 0 1 14 0M19 8v6M16 11h6" /></svg>
            <span>添加角色</span>
          </button>
          <button type="button" role="menuitem" @click="addPromptReferenceImage(segment)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m3 16 5-5 4 4 3-3 6 6M16.5 8h.01" /></svg>
            <span>添加参考图片</span>
          </button>
          <button type="button" role="menuitem" @click="addPromptReferenceScene(segment)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V7l8-4 8 4v13M8 20v-6h8v6M9 9h.01M15 9h.01" /></svg>
            <span>添加参考场景</span>
          </button>
          <button type="button" role="menuitem" title="从当前账号任意项目的已完成视频中选择画面" @click="addPromptPreviousFrame(segment)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v12H4zM8 10v4M12 8v8M16 10v4" /></svg>
            <span>添加视频帧</span>
          </button>
          <button type="button" role="menuitem" @click="addPromptGeneratedFrame(segment)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m12 7 1.05 3.05L16 11l-2.95 1.05L12 15l-1.05-2.95L8 11l2.95-.95L12 7Z" /></svg>
            <span>{{ segment.frame_url ? '添加生成帧' : '生成帧' }}</span>
          </button>
          <button :disabled="!supportsVideoReference(segmentSettings[segment.id])" type="button" role="menuitem" title="视频参考仅支持 MiniMax H3" @click="addPromptVideoReference(segment)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h12v14H4zM16 9l4-2v10l-4-2zM8 9l4 3-4 3z" /></svg>
            <span>添加参考视频</span>
          </button>
          <template v-if="supportsAutodlReferenceInputs(segment)">
            <button type="button" role="menuitem" :disabled="autodlInputsDisabled(segment)" @click="openAutodlReferenceInput(segment, 'audio')">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l11-2v13M9 8l11-2" /><ellipse cx="6" cy="18" rx="3" ry="2" /><ellipse cx="17" cy="16" rx="3" ry="2" /></svg><span>添加参考音频</span>
            </button>
            <button type="button" role="menuitem" :disabled="autodlInputsDisabled(segment)" @click="openAutodlReferenceInput(segment, 'seed')">
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 8h.01M16 16h.01M12 12h.01" /></svg><span>设置随机种子</span>
            </button>
          </template>
        </div>
      </div>
      <label v-if="hasNamedCharacters(segment) && segmentSettings[segment.id]" class="audio-switch prompt-character-reference-toggle">
        <input v-model="segmentSettings[segment.id].useCharacterReferences" type="checkbox" aria-label="采用角色素材" @change="onVideoReferenceChange(segment.id)" />
        <span>角色素材</span>
      </label>
      <label class="shot-planned-duration" :class="{ saving: savingSegmentDurationId === segment.id }">
        <span>{{ savingSegmentDurationId === segment.id ? '保存中' : '时长' }}</span>
        <StorySelect
          :model-value="segmentSettings[segment.id]?.durationSeconds ?? Number(segment.duration_seconds)"
          :disabled="Boolean(savingSegmentDurationId)"
          :options="shotDurationOptions(segment)"
          aria-label="调整分镜时长"
          @update:model-value="updateSegmentDuration(segment, $event)"
        />
      </label>
    </div>
    <div class="shot-prompt-actions" data-wb-menu @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('.shot-actions-trigger')?.focus()">
      <button type="button" aria-label="收起镜头设置" @click="shotSettingsOpen = false"><WorkbenchIcon name="batch" /></button><div class="wb-menu-wrap">
        <button class="shot-actions-trigger" type="button" aria-label="分镜操作" title="分镜操作" aria-haspopup="menu" :aria-expanded="wb.menu === 'shot-actions'" @click="wb.toggleMenu('shot-actions')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3" stroke-linecap="round" /></svg></button>
        <div v-if="wb.menu === 'shot-actions'" class="wb-menu shot-prompt-segment-actions" role="menu" aria-label="分镜操作">
          <button class="add" :class="{ 'segment-add-loading': addingSegmentAfterId === segment.id }" :disabled="jobRunning || Boolean(addingSegmentAfterId)" type="button" role="menuitem" @click="wb.menu = ''; addSegment(segment)">
            <i v-if="addingSegmentAfterId === segment.id" class="segment-add-spinner" aria-hidden="true"></i><svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            <span>{{ addingSegmentAfterId === segment.id ? '新增中' : '后面新增' }}</span>
          </button>
          <button class="merge" :disabled="jobRunning || Boolean(segmentMerge) || !canMergeSegment(segment, 'PREVIOUS')" type="button" role="menuitem" title="移除当前分镜，并把提示词追加到上一分镜" @click="wb.menu = ''; openSegmentMerge(segment, 'PREVIOUS')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6 8 12l6 6M9 12h11M3 5h5M3 19h5" /></svg>
            <span>合并到上一分镜</span>
          </button>
          <button class="merge" :disabled="jobRunning || Boolean(segmentMerge) || !canMergeSegment(segment, 'NEXT')" type="button" role="menuitem" title="移除当前分镜，并把提示词追加到下一分镜" @click="wb.menu = ''; openSegmentMerge(segment, 'NEXT')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6 6 6-6 6M15 12H4M21 5h-5M21 19h-5" /></svg>
            <span>合并到下一分镜</span>
          </button>
          <button class="remove" :disabled="segments.length <= 1 || jobRunning" type="button" role="menuitem" @click="wb.menu = ''; openSegmentRemoval(segment)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M18 7l-1 13H7L6 7M10 11v5M14 11v5" /></svg>
            <span>移除</span>
          </button>
        </div>
      </div>
      <button
        class="prompt-save-button"
        aria-label="保存修改"
        :class="{ 'has-changes': segmentDraftChanged(segment) }"
        :disabled="savingSegmentId === segment.id || !segmentDrafts[segment.id].videoPrompt.trim()"
        type="button"
        :title="savingSegmentId === segment.id ? '正在保存' : (segmentDraftChanged(segment) ? '保存未保存的修改' : '当前没有未保存的修改')"
        @click="saveSegment(segment)"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6.5 10.5 12 5l5.5 5.5" /></svg>
        <span>{{ savingSegmentId === segment.id ? '保存中' : '保存' }}</span>
      </button>
    </div>
  </div>
</template>
