<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { openAiSettings } from '@/composables/aiSettings.js'
import { computed, defineAsyncComponent } from 'vue'
import CreatorAccount from '@/components/CreatorAccount.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'
import StorySelect from '@/components/StorySelect.vue'
import AssetDialogs from '@/studio/assets/AssetDialogs.vue'
import HistoryDialog from '@/studio/generation/HistoryDialog.vue'
import FilmDialogs from '@/studio/film/FilmDialogs.vue'
import ReferenceDialogs from '@/studio/generation/ReferenceDialogs.vue'
import StudioOverlays from '@/studio/session/StudioOverlays.vue'
import ShotWorkspace from '@/studio/shots/ShotWorkspace.vue'
import { useStudio } from '@/studio/useStudio.js'

const { session, timeline, shots, jobs, drafts, film, status, cast, catalog } = useStudio()
const ScriptWorkspace = defineAsyncComponent(() => import('@/studio/script/ScriptWorkspace.vue'))
const AssetWorkspace = defineAsyncComponent(() => import('@/studio/assets/AssetWorkspace.vue'))
const StageEditor = defineAsyncComponent(() => import('@/stage/StageEditor.vue'))
const FilmWorkspace = defineAsyncComponent(() => import('@/studio/film/FilmWorkspace.vue'))
const GenerationDialogs = defineAsyncComponent(() => import('@/studio/generation/GenerationDialogs.vue'))
const { activeStep, router, project, episode, workbenchSteps, openWorkbenchStep, creatorProfile, logout,
  loading, error, load, notice, jobRunning, comicPreparationPending, comicPreparation,
  selectedShotId, wb } = session
const alertText = computed(() => {
  const text = String(error.value || '')
  const separator = text.startsWith('分镜 ') ? text.indexOf(' · ') : -1
  return separator > 0 ? { shot: text.slice(0, separator), message: text.slice(separator + 3) } : { message: text }
})
const { filmKeyboard } = timeline
const { addingSegmentAfterId } = shots
const { retryComicPreparation } = jobs
const { frameConfirmation, aiPromptProposalDialog, videoConfirmation } = drafts
const { filmInsert, rifeComparison, exportConfirmation, productionPreview, coverDesigner } = film
const { videoHistory } = status
const { lookPicker } = cast
const { segmentCharacterPicker, castPicker, stylePicker, sceneGenerator } = catalog
</script>

<template>
  <main class="studio-page production-workbench" :class="`workbench-${activeStep}`" @keydown.capture="filmKeyboard">
    <header class="workbench-topbar">
      <div class="workbench-project"><button type="button" aria-label="返回我的项目" @click="router.push({ name: 'projects' })"><WorkbenchIcon name="back" /></button><strong>{{ project.title || '短剧项目' }}</strong><span v-if="activeStep === 'script' && (project.episodes?.length || 0) > 1" class="workbench-all-episodes">全部剧集</span><StorySelect v-else-if="(project.episodes?.length || 0) > 1" :model-value="episode?.id || ''" :options="(project.episodes || []).filter(Boolean).map(item => ({ value: item.id, label: item.title || `第 ${item.episode_no} 集` }))" aria-label="切换剧集" @update:model-value="router.push({ name: 'studio', params: { episodeId: $event }, query: { step: activeStep } })" /></div>
      <nav class="workbench-steps" aria-label="制作步骤"><button v-for="step in workbenchSteps" :key="step.key" :class="{ active: activeStep === step.key }" :aria-current="activeStep === step.key ? 'step' : undefined" type="button" @click="openWorkbenchStep(step.key)"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="step.icon" /></svg>{{ step.label }}</button></nav>
      <div class="workbench-account"><button class="workbench-recharge" type="button" @click="openAiSettings">AI 接口</button><ThemeToggle /><CreatorAccount compact :tenant-name="creatorProfile.tenant_name" @logout="logout" /></div>
    </header>

    <StoryLoading v-if="loading" compact class="studio-loading-character" message="正在加载制作数据" />
    <div v-else-if="!episode" class="fatal-state"><h1>无法打开项目</h1><p>{{ error }}</p><button type="button" @click="load({ showLoading: true })">重试</button></div>
    <div v-else class="studio-shell">
      <section class="studio-workspace">
        <Transition name="studio-toast" mode="out-in" appear>
          <div v-if="error" :key="`error:${error}`" class="studio-alert error" role="alert"><span class="studio-alert__icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 7v6m0 4h.01M10.3 3.5 2.6 17a2 2 0 0 0 1.74 3h15.32A2 2 0 0 0 21.4 17L13.7 3.5a2 2 0 0 0-3.4 0Z" /></svg></span><p><strong v-if="alertText.shot">{{ alertText.shot }}</strong>{{ alertText.message }}</p><button type="button" aria-label="关闭提示" @click="error = ''"><StoryCloseIcon /></button></div>
          <div v-else-if="notice && !jobRunning" :key="`notice:${notice}`" class="studio-alert" :class="addingSegmentAfterId ? 'pending' : 'success'" role="status" :aria-live="addingSegmentAfterId ? 'polite' : 'assertive'"><span class="studio-alert__icon" aria-hidden="true"><i v-if="addingSegmentAfterId" class="studio-alert__spinner"></i><svg v-else viewBox="0 0 24 24"><path d="m5 12 4.2 4.2L19 6.5" /></svg></span><p>{{ notice }}</p><button type="button" aria-label="关闭提示" @click="notice = ''"><StoryCloseIcon /></button></div>
        </Transition>

        <div v-if="wb.syncError" class="shot-model-notice" role="alert">
          <span>{{ wb.syncError }}</span><button type="button" @click="wb.loadDocument">重试</button>
        </div>
        <div v-if="comicPreparationPending" class="shot-model-notice" role="status">
          <span>{{ comicPreparation.message || '正在准备漫画' }}</span><progress :value="comicPreparation.progress || 0" max="100" aria-label="漫画解析进度"></progress>
        </div>
        <div v-else-if="comicPreparation?.status === 'FAILED'" class="shot-model-notice" role="alert">
          <span>{{ comicPreparation.error_message || '漫画解析失败' }}</span><button type="button" @click="retryComicPreparation">重试漫画解析</button>
        </div>

        <ScriptWorkspace v-if="activeStep === 'script'" />
        <AssetWorkspace v-else-if="activeStep === 'assets'" />
        <ShotWorkspace v-else-if="activeStep === 'shots'" />
        <StageEditor v-else-if="activeStep === 'stage3d'" :key="episode.id" :episode="episode" :selected="selectedShotId"
          :film="wb.data.film" @select="selectedShotId = $event" @reload="load()" @step="openWorkbenchStep" />
        <FilmWorkspace v-else-if="activeStep === 'film'" />
      </section>
    </div>
    <StudioOverlays />
    <GenerationDialogs v-if="frameConfirmation || aiPromptProposalDialog || videoConfirmation" />
    <ReferenceDialogs />
    <FilmDialogs v-if="filmInsert || wb.filmEditor || rifeComparison || exportConfirmation || productionPreview || coverDesigner" />
    <HistoryDialog v-if="videoHistory" />
    <AssetDialogs v-if="lookPicker || segmentCharacterPicker || castPicker || stylePicker || sceneGenerator" />
  </main>
</template>
