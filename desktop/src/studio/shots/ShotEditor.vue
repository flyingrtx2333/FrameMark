<script setup>
import StoryPromptEditor from '@/components/StoryPromptEditor.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { usesArkCharacterAssets } from '@/utils/videoCharacterReferences.js'
import { inject } from 'vue'
import { statusLabel } from '@/utils/labels.js'
import { shotSceneKey } from '../../../desktop/shot-numbers.mjs'
import { sessionKey, draftsKey, pickersKey, stripKey, shotsKey, jobsKey, castKey, libraryKey, localKey, uploadsKey, executionKey } from '@/studio/keys.js'
import ShotReferences from './ShotReferences.vue'
import ShotReferenceMenu from './ShotReferenceMenu.vue'
import ShotGeneration from './ShotGeneration.vue'
import ShotOutput from './ShotOutput.vue'

const { visibleShots, segments, wb, jobRunning, agentPanel, imagePreview, creatingAllCharacterAssets } = inject(sessionKey)
const { recentlyAiWritten, segmentDrafts, aiWritingScope, savingSegmentId, savingFilmParticipation,
  storyboardPromptText, aiPromptHistory, segmentDraftChanged, segmentTimeline, segmentSettings,
  segmentMissingReferenceCharacters, shotPromptEditor } = inject(draftsKey)
const { addingFilmstripFrame, draggingShotImage, pastingPromptImages, shotSettingsOpen } = inject(pickersKey)
const { acceptsFilmstripReference, allowPromptReferenceDrop, dropPromptReference } = inject(stripKey)
const { toggleShotFilmParticipation, adjustShotPrompt, saveSegment, savingSceneLayout,
  splitSceneBefore, mergeSceneBefore } = inject(shotsKey)

function sceneActionFor(segment) {
  const index = segments.value.findIndex((item) => item.id === segment.id)
  if (index <= 0) return ''
  const sameAsPrev = String(shotSceneKey(segment) || '') === String(shotSceneKey(segments.value[index - 1]) || '')
  return sameAsPrev ? 'split' : 'merge'
}
const { openAiPromptProposal } = inject(jobsKey)
const { recognizeShotReferences, promptMentionReferences, bindPromptMention,
  removePromptCharacterReference } = inject(castKey)
const { restoreWorkbenchPrompt } = inject(libraryKey)
const { localVideoInput } = inject(localKey)
const { pastePromptImages } = inject(uploadsKey)
const { createCurrentAccountCharacterAssets } = inject(executionKey)
</script>

<template>
  <article v-for="segment in visibleShots" :id="`shot-${segment.id}`" :key="segment.id" class="shot-row" :class="[`state-${segment.status.toLowerCase()}`, { 'ai-updated': recentlyAiWritten.includes(segment.id) }]">
    <header v-if="segment.status !== 'APPROVED'" class="shot-row__header">
      <div class="shot-row__actions">
        <i>{{ statusLabel(segment.status) }}</i>
      </div>
    </header>

    <div class="shot-row__body">
      <section v-if="segmentDrafts[segment.id]" class="shot-script-column">
        <div
          class="shot-prompt-composer"
          :class="{ 'is-generating': aiWritingScope === segment.id, 'is-saving': savingSegmentId === segment.id || addingFilmstripFrame === segment.id, 'is-filmstrip-drop': draggingShotImage || acceptsFilmstripReference(segment) }"
          :aria-busy="aiWritingScope === segment.id || savingSegmentId === segment.id"
          @dragover="allowPromptReferenceDrop(segment, $event)"
          @drop="dropPromptReference(segment, $event)"
        >
          <div class="wb-prompt-tools">
            <button class="wb-shot-preset-button" type="button" @click="wb.modal = 'presets'">
              <WorkbenchIcon name="settings" />镜头预设
            </button>
            <div class="wb-prompt-commands">
              <button type="button" class="shot-film-toggle" aria-label="参与剪辑" :aria-pressed="segment.film_bypassed !== true"
                :disabled="savingFilmParticipation.has(segment.id)" :title="segment.film_bypassed ? '恢复参与剪辑' : '在剪辑中跳过此分镜'"
                @click="toggleShotFilmParticipation(segment)"><WorkbenchIcon :name="segment.film_bypassed ? 'unlink' : 'link'" />{{ segment.film_bypassed ? '已跳过剪辑' : '参与剪辑' }}</button>
              <button type="button" :disabled="jobRunning || !agentPanel || agentPanel.shortcutBusy || !storyboardPromptText(segment)" @click="adjustShotPrompt(segment)"><WorkbenchIcon name="sparkles" />调整提示词</button>
              <button v-if="aiPromptHistory[segment.id]" type="button" @click="openAiPromptProposal(segment)">查看候选</button>
              <button type="button" :disabled="jobRunning" @click="recognizeShotReferences(segment)" title="把正文中的本镜素材名关联为 @ 引用">智能识别</button>
              <button v-if="segmentDraftChanged(segment)" class="wb-prompt-save" type="button" :disabled="savingSegmentId === segment.id || pastingPromptImages === segment.id" @click="saveSegment(segment)">{{ savingSegmentId === segment.id ? '保存中' : '保存' }}</button>
              <button class="wb-prompt-icon" type="button" aria-label="全屏编辑提示词" title="全屏编辑提示词" @click="wb.fullPrompt = true"><WorkbenchIcon name="expand" /></button>
              <div class="wb-menu-wrap" data-wb-menu @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('button')?.focus()">
                <button class="wb-prompt-icon" type="button" aria-label="更多镜头操作" title="更多镜头操作" :aria-expanded="wb.menu === 'prompt-more'" @click="wb.toggleMenu('prompt-more')"><WorkbenchIcon name="more" /></button>
                <div v-if="wb.menu === 'prompt-more'" class="wb-menu" role="menu">
                  <button v-if="segment.comic_original_frame_url" type="button" role="menuitem" @click="wb.menu = ''; imagePreview = { src: segment.comic_original_frame_url, title: '原始漫画画格' }">查看原始漫画画格</button>
                  <button v-if="sceneActionFor(segment) === 'split'" type="button" role="menuitem" :disabled="jobRunning || savingSceneLayout" @click="wb.menu = ''; splitSceneBefore(segment)">从此镜新开一幕</button>
                  <button v-else-if="sceneActionFor(segment) === 'merge'" type="button" role="menuitem" :disabled="jobRunning || savingSceneLayout" @click="wb.menu = ''; mergeSceneBefore(segment)">并入上一幕</button>
                  <button type="button" role="menuitem" @click="wb.menu = ''; restoreWorkbenchPrompt(segment)">恢复默认提示词</button>
                  <button type="button" role="menuitem" @click="shotSettingsOpen = !shotSettingsOpen; wb.menu = ''">镜头设置</button>
                  <button type="button" role="menuitem" @click="wb.menu = ''; localVideoInput.click()">导入本机视频</button>
                </div>
              </div>
            </div>
          </div>
          <div class="shot-video-prompt">
            <span class="shot-video-prompt__header">
              <strong class="shot-video-prompt__index">分镜 {{ wb.shotLabel(segment) }}</strong>
              <span class="shot-video-prompt__meta">
                <b>{{ segmentTimeline[segment.id]?.timecode || segment.timecode }}</b>
                <em>{{ segment.location }}</em><em>{{ segment.time_of_day }}</em><em>{{ segment.framing }}</em><em>智能多镜头</em>
              </span>
            </span>
            <StoryPromptEditor ref="shotPromptEditor" v-model="segmentDrafts[segment.id].videoPrompt" :references="promptMentionReferences(segment)" :disabled="jobRunning" placeholder="描述画面，输入 @ 引用素材" @paste-images="pastePromptImages(segment, $event)" @reference="bindPromptMention(segment, $event)" @unlink="removePromptCharacterReference(segment, $event)" />
          </div>
          <div v-if="segment.comic_dialogue?.length && shotSettingsOpen" class="shot-comic-dialogue">
            <strong>漫画原对白</strong><p>{{ segment.dialogue }}</p>
          </div>
          <ShotReferences :segment="segment" />
          <ShotReferenceMenu :segment="segment" />
          <ShotGeneration :segment="segment" />
        </div>
        <div v-if="usesArkCharacterAssets(segmentSettings[segment.id]?.modelName) && segmentSettings[segment.id]?.useCharacterReferences && segmentSettings[segment.id]?.continuityMode !== 'STRICT_FIRST_FRAME' && !segmentSettings[segment.id]?.firstFrameUrl && segmentMissingReferenceCharacters(segment).length" class="shot-cast-asset-warning"><span>当前方舟账号未入库：{{ segmentMissingReferenceCharacters(segment).map((item) => item.extracted_name).join('、') }}</span><button type="button" :disabled="creatingAllCharacterAssets" @click="createCurrentAccountCharacterAssets">{{ creatingAllCharacterAssets ? '入库中' : '一键入库' }}</button></div>
      </section>

      <ShotOutput :segment="segment" />
    </div>
  </article>
</template>
