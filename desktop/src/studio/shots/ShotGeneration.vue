<script setup>
import VgenvCombat from '@/components/VgenvCombat.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { openAiSettings } from '@/composables/aiSettings.js'
import { computed, inject } from 'vue'
import StorySelect from '@/components/StorySelect.vue'
import { videoResolutionOptions } from '@/utils/labels.js'
import VideoModelMark from '@/components/VideoModelMark.vue'
import { sessionKey, draftsKey, shotsKey, libraryKey, promptKey, executionKey, confirmationKey, statusKey } from '@/studio/keys.js'

const props = defineProps({ segment: { type:Object, required:true } })
const { wb } = inject(sessionKey)
const { segmentSettings, savingSegmentDurationId, modelForSegment, savingCombatId, savingVideoModelId,
  modelLabel, videoOptions, promptOptimizationErrors } = inject(draftsKey)
const { shotDurationOptions, updateSegmentDuration, saveCombat } = inject(shotsKey)
const { toggleWorkbenchModelMenu, onWorkbenchModelKeydown, selectWorkbenchModel } = inject(libraryKey)
const { onVideoReferenceChange } = inject(promptKey)
const { videoGenerationBlockReason } = inject(executionKey)
const { videoQuoteLabel, openVideoConfirmation } = inject(confirmationKey)
const { videoHasPlayableOutput, videoErrors, setVideoError } = inject(statusKey)
const videoError = computed(() => videoErrors.get(props.segment.id)?.message)
</script>

<template>
  <div v-if="videoError" class="wb-generation-error" role="alert">
    <WorkbenchIcon name="warning" />
    <p :id="`video-error-${segment.id}`"><strong>分镜 {{ wb.shotLabel(segment) }}</strong>{{ videoError }}</p>
    <button type="button" aria-label="关闭生成提示" @click="setVideoError(segment.id)"><WorkbenchIcon name="close" /></button>
  </div>
  <div class="workbench-generation-controls">
    <VgenvCombat v-if="modelForSegment(segment.id)?.provider_key === 'vgenv'" :key="segment.id"
      :settings="segmentSettings[segment.id]" :tier="modelForSegment(segment.id).model_tier" :resolution="segmentSettings[segment.id].resolution"
      :disabled="Boolean(savingCombatId)" @change="saveCombat(segment, $event)" />
    <div class="wb-generation-spec">
      <div class="wb-menu-wrap" data-wb-menu @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('button')?.focus()">
        <button class="wb-model-trigger" type="button" :disabled="Boolean(savingVideoModelId)" aria-haspopup="menu" :aria-expanded="wb.menu === 'model'" :title="modelLabel(segmentSettings[segment.id].modelName)" @click="toggleWorkbenchModelMenu">
          <span class="model-option-label">
            <VideoModelMark :model="modelForSegment(segment.id)" />
            <span>{{ modelLabel(segmentSettings[segment.id].modelName) }}</span>
          </span>
          <WorkbenchIcon name="chevron" />
        </button>
        <div v-if="wb.menu === 'model'" class="wb-model-menu" role="menu" aria-label="视频模型" @keydown="onWorkbenchModelKeydown">
          <button v-for="model in videoOptions.models" :key="model.model_name" type="button" role="menuitemradio"
            :aria-checked="segmentSettings[segment.id].modelName === model.model_name" @click="selectWorkbenchModel(model); wb.menu = ''">
            <span class="model-option-label">
              <VideoModelMark :model="model" />
              <span>{{ model.display_name || model.label || model.model_name }}</span>
            </span>
            <span v-if="segmentSettings[segment.id].modelName === model.model_name" aria-hidden="true">✓</span>
          </button>
        </div>
      </div>
      <StorySelect v-model="segmentSettings[segment.id].resolution" aria-label="选择视频分辨率"
        :menu-min-width="modelForSegment(segment.id)?.provider_key === 'vgenv' ? 168 : 132"
        :options="videoResolutionOptions(modelForSegment(segment.id))" />
      <StorySelect :model-value="segmentSettings[segment.id].durationSeconds" aria-label="视频生成时长"
        :disabled="Boolean(savingSegmentDurationId)" :options="shotDurationOptions(segment)"
        @update:model-value="updateSegmentDuration(segment, $event)" />
    </div>
    <div class="wb-generation-actions">
      <div class="wb-generation-options" data-wb-menu
        @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('button')?.focus()">
        <button type="button" class="wb-generation-settings" aria-label="视频设置" title="视频设置"
          :aria-expanded="wb.menu === 'video-options'" @click="wb.toggleMenu('video-options')">
          <WorkbenchIcon name="settings" />
        </button>
        <div v-if="wb.menu === 'video-options'" class="wb-video-options" role="group" aria-label="视频设置">
          <label><input v-model="segmentSettings[segment.id].generateAudio" type="checkbox" />生成声音</label>
          <label><input v-model="segmentSettings[segment.id].usePreviousTail" type="checkbox" @change="onVideoReferenceChange(segment.id)" />衔接上一镜头尾帧</label>
        </div>
      </div>
      <span v-if="videoQuoteLabel !== '生成视频'" class="wb-generation-quote">{{ videoQuoteLabel }}</span>
      <button class="primary wb-generate-video" :aria-label="videoHasPlayableOutput(segment.video) ? '重新生成视频' : '生成视频'"
        :aria-describedby="videoError ? `video-error-${segment.id}` : undefined"
        :disabled="Boolean(videoGenerationBlockReason(segment))"
        :title="videoGenerationBlockReason(segment) || (videoHasPlayableOutput(segment.video) ? '重新生成视频' : '生成视频')"
        type="button" @click="openVideoConfirmation(segment)">
        <WorkbenchIcon name="sparkles" />
      </button>
    </div>
  </div>
  <p v-if="promptOptimizationErrors[segment.id]" class="wb-error wb-prompt-optimization-error" role="alert">
    {{ promptOptimizationErrors[segment.id] }}
    <button v-if="promptOptimizationErrors[segment.id].includes('AI 接口')" class="ai-settings-link" type="button" @click="openAiSettings()">打开 AI 接口</button>
  </p>
</template>
