<script setup>
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import StorySelect from '@/components/StorySelect.vue'
import WorkbenchProjectOptions from '@/components/WorkbenchProjectOptions.vue'
import { openAiSettings } from '@/composables/aiSettings.js'
import { defineAsyncComponent, inject, ref } from 'vue'
import ShotStrip from '@/studio/shots/ShotStrip.vue'
import ShotEditor from '@/studio/shots/ShotEditor.vue'
import ShotAssets from '@/studio/shots/ShotAssets.vue'
import { sessionKey, deliveryKey, scriptKey, catalogKey, assetsKey, draftsKey, shotsKey, statusKey } from '@/studio/keys.js'

const SceneOrganizerDialog = defineAsyncComponent(() => import('@/components/SceneOrganizerDialog.vue'))
const { wb, segments, filteredSegments, sceneFilter, storyboardPreviewOpen, jobRunning, project, projectAspectOptions, splittingScript,
  openWorkbenchStep, episode } = inject(sessionKey)
const { copyEpisodeStoryboard } = inject(deliveryKey)
const { savingProjectAspect, updateProjectAspectRatio, scriptDraft, confirmInitialStoryboard } = inject(scriptKey)
const { currentStyle, sceneFilterOptions } = inject(catalogKey)
const { openStylePicker } = inject(assetsKey)
const { videoOptions } = inject(draftsKey)
const { savingSceneLayout, applySceneLayout } = inject(shotsKey)
const { timelinePreview } = inject(statusKey)
const sceneOrganizerOpen = ref(false)

async function submitSceneLayout(payload) {
  const ok = await applySceneLayout(payload)
  if (ok) sceneOrganizerOpen.value = false
}
</script>

<template>
  <div v-if="wb.importUndoId" class="wb-undo-import" role="status">分镜已导入<button type="button" :disabled="wb.busy" @click="wb.undoImport">撤销导入</button></div><header class="workspace-header shot-workspace-header">
    <div class="workspace-header-actions">
      <button type="button" :disabled="!segments.length || !wb.ready" @click="storyboardPreviewOpen = true"><WorkbenchIcon name="play" /><span>分镜预演</span></button>
      <button type="button" :disabled="!segments.length || jobRunning || savingSceneLayout" @click="sceneOrganizerOpen = true"><WorkbenchIcon name="library" /><span>编排场次</span></button>
      <button type="button" :disabled="!filteredSegments.length" @click="copyEpisodeStoryboard"><WorkbenchIcon name="copy" /><span>复制全部分镜</span></button>
      <StorySelect v-if="segments.length" v-model="sceneFilter" :options="sceneFilterOptions" menu-auto-width aria-label="分镜筛选场次" />
      <div class="wb-menu-wrap" data-wb-menu @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('button')?.focus()"><button type="button" :aria-expanded="wb.menu === 'batch'" aria-haspopup="menu" @click="wb.toggleMenu('batch')" aria-label="批量生成"><WorkbenchIcon name="batch" /><span>批量生成</span><WorkbenchIcon name="chevron" /></button><div v-if="wb.menu === 'batch'" class="wb-menu" role="menu"><button v-for="item in [{key:'video',label:'视频'},{key:'frame',label:'分镜图'},{key:'position',label:'站位图'}]" :key="item.key" type="button" role="menuitem" @click="wb.openBatch(item.key)">{{ item.label }}</button></div></div>
      <div class="wb-menu-wrap" data-wb-menu @keydown.esc.stop="wb.menu = ''; $event.currentTarget.querySelector('button')?.focus()"><button type="button" aria-label="更多分镜操作" title="更多分镜操作" aria-haspopup="menu" :aria-expanded="wb.menu === 'shots-more'" @click="wb.toggleMenu('shots-more')"><WorkbenchIcon name="more" /></button><div v-if="wb.menu === 'shots-more'" class="wb-menu shot-header-more" role="menu" aria-label="更多分镜操作">
        <button type="button" role="menuitem" @click="wb.menu = ''; wb.openImport()">导入分镜脚本</button>
        <button type="button" role="menuitem" @click="wb.menu = ''; wb.openHistory('shots')">历史版本</button>
        <div class="wb-menu-divider" role="separator"></div>
        <button type="button" role="menuitem" class="wb-menu-danger" :disabled="jobRunning" @click="wb.menu = ''; wb.modal = 'reextract'">重新提取分镜脚本</button>
      </div></div>
    </div>
    <WorkbenchProjectOptions :ratio="project.aspect_ratio" :ratio-options="projectAspectOptions"
      :aspect-saving="savingProjectAspect" :style-name="currentStyle?.style_name" :style-image="currentStyle?.reference_url"
      @update:ratio="updateProjectAspectRatio" @select-style="openStylePicker" />
  </header>

  <div v-if="!segments.length" class="empty-stage">
    <h2>{{ splittingScript ? '正在拆分剧本' : scriptDraft.trim() ? '剧本已就绪' : '请先填写剧本' }}</h2>
    <div v-if="!splittingScript" class="empty-stage-actions">
      <button v-if="scriptDraft.trim()" class="primary" type="button" :disabled="jobRunning" @click="confirmInitialStoryboard">生成分镜</button>
      <button type="button" @click="wb.openImport"><WorkbenchIcon name="import" /><span>导入分镜脚本</span></button>
      <button v-if="!scriptDraft.trim()" type="button" @click="openWorkbenchStep('script')">返回项目设置</button>
    </div>
  </div>
  <div v-else-if="!videoOptions.models?.length" class="shot-model-notice" role="status"><span>尚未配置视频模型</span><button type="button" class="ai-settings-link" @click="openAiSettings">配置 AI 接口</button></div>
  <div v-if="!episode.generation_gate?.ready" class="shot-gate"><strong>生成帧前还需完成</strong><span v-for="reason in episode.generation_gate?.reasons" :key="reason">{{ reason }}</span></div>

  <section v-if="segments.length" class="workbench-shot-stage">
    <ShotAssets />
    <div class="shot-list"><ShotEditor /></div>
    <ShotStrip />
  </section>
  <SceneOrganizerDialog
    v-if="sceneOrganizerOpen && segments.length"
    :segments="segments"
    :preview-url="timelinePreview"
    :busy="savingSceneLayout"
    @close="sceneOrganizerOpen = false"
    @apply="submitSceneLayout"
  />
</template>
