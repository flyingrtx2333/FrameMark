<script setup>
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import WorkbenchProjectOptions from '@/components/WorkbenchProjectOptions.vue'
import { computed, inject, ref, watch } from 'vue'
import WorkbenchCoverPanel from '@/components/WorkbenchCoverPanel.vue'
import { roleLabel } from '@/utils/labels.js'
import { sessionKey, scriptKey, catalogKey, assetsKey, filmKey, deliveryKey, libraryKey } from '@/studio/keys.js'

const { project, projectAspectOptions, segments, imagePreview, wb, router, route, episode, jobRunning,
  projectCast } = inject(sessionKey)
const { savingProjectAspect, savingProjectTitle, updateProjectAspectRatio, updateProjectTitle, scriptOverview, focusScriptScene, showPlan,
  scriptMode, originalIdea, scriptDraft, saveScript, durationPlanValid, targetDuration,
  plannedSegmentCount, segmentDuration, customSegmentCount, minCustomSegmentCount,
  maxCustomSegmentCount, storyBrief, confirmScriptCreation } = inject(scriptKey)
const { currentStyle, sceneGroups, selectedVersionIds, lockedVersions } = inject(catalogKey)
const { openStylePicker, toggleVersion } = inject(assetsKey)
const { latestCoverPoster, completedExport } = inject(filmKey)
const { openCoverDesigner } = inject(deliveryKey)
const { confirmScriptAnalysis } = inject(libraryKey)

const projectTitleDraft = ref(project.value?.title || '')
watch(() => project.value?.title, (value) => { projectTitleDraft.value = value || '' }, { immediate: true })
const projectTitleDirty = computed(() => {
  const next = projectTitleDraft.value.trim()
  return Boolean(next) && next !== String(project.value?.title || '').trim()
})

async function commitProjectTitle() {
  const next = projectTitleDraft.value.trim()
  if (!next) {
    projectTitleDraft.value = project.value?.title || ''
    return
  }
  if (next === String(project.value?.title || '').trim()) {
    projectTitleDraft.value = next
    return
  }
  const saved = await updateProjectTitle(next)
  if (saved) projectTitleDraft.value = project.value?.title || next
}

function resetProjectTitle(event) {
  projectTitleDraft.value = project.value?.title || ''
  event?.currentTarget?.blur?.()
}
</script>

<template>
  <header class="workspace-header workbench-script-heading">
    <h1>项目设置</h1>
    <WorkbenchProjectOptions :ratio="project.aspect_ratio" :ratio-options="projectAspectOptions"
      :aspect-saving="savingProjectAspect" :style-name="currentStyle?.style_name" :style-image="currentStyle?.reference_url"
      @update:ratio="updateProjectAspectRatio" @select-style="openStylePicker">
      <template #leading>
        <div class="workbench-project-option workbench-project-title">
          <span>项目名称</span>
          <input
            v-model="projectTitleDraft"
            class="workbench-project-title-input"
            type="text"
            maxlength="120"
            aria-label="项目名称"
            placeholder="输入项目名称"
            :disabled="savingProjectTitle"
            @keydown.enter.prevent="commitProjectTitle"
            @keydown.esc.prevent="resetProjectTitle"
            @blur="commitProjectTitle"
          />
          <button
            v-if="projectTitleDirty || savingProjectTitle"
            class="workbench-project-title-save"
            type="button"
            :disabled="savingProjectTitle || !projectTitleDirty"
            @mousedown.prevent
            @click="commitProjectTitle"
          >
            {{ savingProjectTitle ? '保存中…' : '保存' }}
          </button>
        </div>
      </template>
    </WorkbenchProjectOptions>
  </header>
  <div class="workbench-script-layout">
    <div class="workbench-script-sidebar">
      <WorkbenchCoverPanel :ratio="project.aspect_ratio" :poster="latestCoverPoster" :project-cover="project.cover_url" :output="completedExport"
        :fallback-frame="segments[0]?.frame_url" @preview="imagePreview = $event" @design="openCoverDesigner" />
      <aside class="workbench-directory">
        <header>
          <strong>剧本正文</strong>
          <button type="button" aria-label="＋ 新建剧集" @click="wb.newEpisode"><WorkbenchIcon name="plus" /><span>新建剧集</span></button>
        </header>
        <button :class="{ active: scriptOverview }" type="button" @click="router.replace({ query: { ...route.query, view: 'overview' } })">
          <WorkbenchIcon name="file" /><span>剧本总览</span>
        </button>
        <template v-for="item in project.episodes?.length ? project.episodes : [episode]" :key="item.id">
          <button :class="{ active: !scriptOverview && item.id === episode.id }" type="button"
            @click="item.id === episode.id ? focusScriptScene({ location: '' }) : router.push({ name: 'studio', params: { episodeId: item.id }, query: { step: 'script' } })">
            <WorkbenchIcon name="file" /><span>{{ item.title || `第${item.episode_no}集` }}</span>
            <small v-if="item.status === 'APPROVED' || (item.id === episode.id && segments.length)">已确认</small>
          </button>
          <template v-if="!scriptOverview && item.id === episode.id">
            <button v-for="group in sceneGroups" :key="group.sceneKey" class="workbench-directory-scene" type="button" @click="focusScriptScene(group)">
              • 场次 {{ group.sceneOrder }} · {{ group.location }}
            </button>
          </template>
        </template>
        <button v-if="!scriptOverview" class="workbench-directory-divider" type="button" :aria-expanded="showPlan" @click="showPlan = !showPlan">时长与拆分设置 {{ showPlan ? '−' : '+' }}</button>
        <button v-if="!scriptOverview && segments.length" type="button" :disabled="jobRunning" :aria-pressed="scriptMode === 'AI_CREATE'"
          @click="scriptMode = scriptMode === 'AI_CREATE' ? 'IMPORT' : 'AI_CREATE'">{{ scriptMode === 'AI_CREATE' ? '返回剧本' : 'AI 创作' }}</button>
      </aside>
    </div>
    <section class="workbench-script-content">
      <header class="workbench-script-controls">
        <h2>{{ scriptOverview ? '剧本总览' : episode.title || `第 ${episode.episode_no} 集` }}</h2>
        <button v-if="!scriptOverview" type="button" @click="wb.openHistory('script')"><WorkbenchIcon name="history" />历史版本</button>
      </header>
      <article v-if="scriptOverview" class="wb-script-overview" aria-label="剧本总览"><p v-if="originalIdea && episode.script" class="wb-script-overview-text">{{ episode.script }}</p><template v-else><p>【剧本】<br />{{ project.title }}</p><p>【剧情概述】<br />{{ project.summary || '暂无剧情概述' }}</p><p>【人物介绍】<br /><template v-for="item in projectCast" :key="item.id">{{ item.extracted_name }}：{{ item.description || roleLabel(item.role_type) }}<br /></template></p></template></article>
      <template v-else>
        <div v-if="!segments.length" class="mode-switch"><button :class="{ active: scriptMode === 'IMPORT' }" type="button" @click="scriptMode = 'IMPORT'">导入现有剧本</button><button :class="{ active: scriptMode === 'AI_CREATE' }" type="button" @click="scriptMode = 'AI_CREATE'">从角色库 AI 创作</button></div>

        <div class="workbench-script-body" :class="{ 'has-plan': showPlan }">
          <div v-if="scriptMode === 'IMPORT'" class="script-stage">
            <div class="script-editor-panel">
              <div class="panel-heading"><span>剧本内容</span><small>{{ [...scriptDraft].length.toLocaleString() }} 字</small></div>
              <textarea v-model="scriptDraft" aria-label="剧本正文" placeholder="粘贴完整剧本，AI 将识别角色、场景和对白，并按所选时长拆分分镜。"></textarea>
              <div class="editor-actions"><span class="workbench-script-meta">{{ sceneGroups.length }} 个场次 · {{ [...scriptDraft].length.toLocaleString() }} 字 · {{ scriptDraft === episode.script ? '草稿已保存' : '尚未保存' }}</span><button type="button" :disabled="!scriptDraft.trim() || scriptDraft === episode.script || jobRunning" @click="saveScript">保存草稿</button><button class="primary" :disabled="!scriptDraft.trim() || !durationPlanValid || jobRunning" type="button" @click="confirmScriptAnalysis">{{ segments.length ? '重新确认剧本' : '确认并拆分剧本' }}</button></div>
            </div>
          </div>

          <div v-else class="ai-script-stage">
            <div class="story-brief-panel"><div class="panel-heading"><span>故事要求</span></div><textarea v-model="storyBrief" placeholder="填写故事类型、主要冲突、转折、结局和情绪节奏。"></textarea><div class="editor-actions"><span>角色 {{ selectedVersionIds.length ? `已选 ${selectedVersionIds.length} 个` : '未选择' }}</span><label class="inline-segment-count"><span>分镜数</span><input v-model.number="customSegmentCount" type="number" :min="minCustomSegmentCount" :max="maxCustomSegmentCount" step="1" placeholder="AI 自动" /><small>每段自动 4–15 秒</small></label><button class="primary" :disabled="!storyBrief.trim() || !durationPlanValid || jobRunning" type="button" @click="confirmScriptCreation">生成分镜</button></div></div>
            <aside class="cast-picker"><div class="panel-heading"><span>角色库（可选）</span><button type="button" @click="router.push({ name: 'characters', query: { project: project.id } })">管理角色库</button></div><button v-for="version in lockedVersions" :key="version.id" :class="{ active: selectedVersionIds.includes(version.id) }" type="button" @click="toggleVersion(version.id)"><img v-if="version.face_url" :src="version.face_url" alt="" /><span v-else>{{ version.characterName.slice(0,1) }}</span><div><strong>{{ version.characterName }}</strong><small>第 {{ version.version_no }} 版 · {{ roleLabel(version.role_type) }}</small></div><i>✓</i></button><p v-if="!lockedVersions.length">暂无可用角色版本。</p></aside>
          </div>

          <aside v-if="showPlan" class="duration-panel"><h3>{{ targetDuration }} 秒 · 预计 {{ plannedSegmentCount || '—' }} 个分镜</h3><div class="target-duration-options"><button v-for="item in [30,60,90]" :key="item" :class="{ active: targetDuration === item }" type="button" @click="targetDuration = item">{{ item }} 秒</button></div><section class="segment-duration-control"><span>建议平均时长</span><div><button v-for="item in [5,8,10,12,15]" :key="item" :class="{ active: segmentDuration === item }" type="button" @click="segmentDuration = item">{{ item }} 秒</button></div></section><label>指定分镜数（可选）<input v-model.number="customSegmentCount" type="number" :min="minCustomSegmentCount" :max="maxCustomSegmentCount" step="1" placeholder="AI 自动决定" /></label><p class="duration-panel-hint">AI 会按剧情在 4–15 秒间自由搭配，每段时间可继续修改</p><label>自定义总时长<input v-model.number="targetDuration" type="number" min="4" max="600" step="1" /></label><small v-if="!durationPlanValid">总时长需在 4–600 秒之间</small></aside>
        </div>
      </template>
    </section>
  </div>
</template>
