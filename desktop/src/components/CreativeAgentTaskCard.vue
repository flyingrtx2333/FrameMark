<script setup>
import { computed, ref, watch } from 'vue'
import { roleLabel } from '@/utils/labels.js'
import WorkbenchIcon from './WorkbenchIcon.vue'

const props = defineProps({
  action: { type: Object, required: true },
  statusLabel: { type: String, default: '' },
  busy: Boolean,
})
const emit = defineEmits(['open-shot', 'use-prompt', 'select-portraits'])
const expanded = ref(false)
const promptView = ref('after')
const stageNames = {
  create_story: ['写剧本', '拆分镜'],
  import_script: ['保存原文', '拆分镜'],
  comic: ['导入画格', '创建分镜'],
}
const icons = {
  create_story: 'file', import_script: 'import', apply_script: 'file', storyboard: 'batch',
  insert_shots: 'batch', replace_storyboard: 'batch', apply_shot_prompt: 'edit', polish_prompt: 'sparkles', create_project: 'plus',
  comic: 'image', quick_video: 'play', video: 'play', character: 'image', create_character: 'image',
  cast: 'batch', shot_image: 'image', image: 'image', scene: 'image', add_shot_image: 'image',
}
const tool = computed(() => props.action.tool)
const promptChange = computed(() => ['polish_prompt', 'apply_shot_prompt'].includes(tool.value))
const rewritten = computed(() => props.action.rewrittenPrompt || (tool.value === 'apply_shot_prompt' ? props.action.text : ''))
const before = computed(() => props.action.promptBefore || props.action.text)
const script = computed(() => props.action.scriptText || (['apply_script', 'import_script'].includes(tool.value) ? props.action.text : ''))
const shots = computed(() => Array.isArray(props.action.shots) ? props.action.shots : [])
const shownShots = computed(() => expanded.value ? shots.value : shots.value.slice(0, 4))
const stages = computed(() => stageNames[tool.value] || [])
const active = computed(() => props.action.status === 'RUNNING' || props.action.autoStarting)
const currentStage = computed(() => {
  if (props.action.status === 'DONE') return stages.value.length
  if (props.action.phase?.includes('分镜') || props.action.phase?.includes('画格')) return 1
  return 0
})
const meta = computed(() => [
  props.action.aspectRatio,
  props.action.targetDuration ? `${props.action.targetDuration} 秒` : '',
  props.action.inputCount ? `${props.action.inputCount} ${tool.value === 'comic' ? '页漫画' : '个参考素材'}` : '',
].filter(Boolean))
const portraitCandidates = computed(() => props.action.portraitCandidates || [])
const portraitIds = computed(() => portraitCandidates.value.map(person => person.id))
const chosenPortraits = ref([])
watch(() => portraitIds.value.join('|'), () => {
  chosenPortraits.value = [...portraitIds.value]
}, { immediate: true })
const allPortraitsSelected = computed(() => chosenPortraits.value.length === portraitIds.value.length)
const partialPortraitSelection = computed(() => chosenPortraits.value.length > 0 && !allPortraitsSelected.value)
const badge = computed(() => portraitIds.value.length ? '待选择角色' : active.value ? '处理中'
  : props.statusLabel || (props.action.status === 'PROPOSED' ? '待确认' : ''))
const copyStatus = ref('')
async function copyPrompt() {
  try { await navigator.clipboard.writeText(rewritten.value); copyStatus.value = '已复制' }
  catch { copyStatus.value = '复制失败' }
}
</script>

<template>
  <section class="agent-task-card" :data-tool="tool" :data-state="active ? 'RUNNING' : action.status">
    <div class="agent-task-heading">
      <span class="agent-task-icon"><WorkbenchIcon :name="icons[tool] || 'settings'" /></span>
      <div class="agent-task-heading-text">
        <strong>{{ action.label }}</strong>
        <small v-if="action.scope" :title="action.scope">{{ action.scope }}</small>
      </div>
      <span v-if="badge" class="creative-agent-status" :data-status="active ? 'RUNNING' : action.status"
        :data-review="portraitIds.length ? 'PENDING' : action.reviewStatus">{{ badge }}</span>
    </div>

    <ul v-if="meta.length" class="agent-task-meta" aria-label="任务规格"><li v-for="item in meta" :key="item">{{ item }}</li></ul>
    <ol v-if="stages.length" class="agent-task-stages" aria-label="任务阶段">
      <li v-for="(stage, index) in stages" :key="stage" :class="{ 'is-done': index < currentStage, 'is-active': active && index === currentStage }"
        :aria-current="active && index === currentStage ? 'step' : undefined">
        <span aria-hidden="true">{{ index < currentStage ? '✓' : '' }}</span>{{ stage }}
      </li>
    </ol>
    <div v-if="active" class="agent-task-running" role="status">
      <span class="agent-task-spinner" aria-hidden="true"></span>
      <span>{{ action.phase && action.phase !== '正在处理' ? action.phase : '正在处理任务' }}</span>
    </div>

    <div v-if="promptChange && (before || rewritten)" class="agent-task-prompt">
      <nav v-if="before && rewritten" class="agent-task-prompt-tabs" aria-label="提示词版本">
        <button type="button" :aria-pressed="promptView === 'before'" @click="promptView = 'before'">原稿</button>
        <button type="button" :aria-pressed="promptView === 'after'" @click="promptView = 'after'">改写后</button>
      </nav>
      <p tabindex="0">{{ promptView === 'before' || !rewritten ? before : rewritten }}</p>
      <div v-if="rewritten" class="agent-task-prompt-actions">
        <button type="button" @click="copyPrompt"><WorkbenchIcon name="copy" />{{ copyStatus || '复制' }}</button>
        <button v-if="tool === 'polish_prompt'" type="button" @click="emit('use-prompt', action)">用于快速生成</button>
      </div>
    </div>
    <details v-else-if="script" class="agent-task-script">
      <summary><WorkbenchIcon name="file" />剧本正文 <small>{{ script.length.toLocaleString('zh-CN') }} 字</small></summary>
      <p tabindex="0">{{ script }}</p>
    </details>
    <details v-else-if="action.text && (action.status === 'PROPOSED' || action.retryToken) && !shots.length" class="agent-task-script">
      <summary>查看要求</summary><p tabindex="0">{{ action.text }}</p>
    </details>
    <section v-if="shots.length" class="agent-task-storyboard" aria-label="分镜预览">
      <strong>{{ shots.length }} 个分镜{{ action.storyboardDraft ? '草稿' : '' }}</strong>
      <ol>
        <li v-for="(shot, index) in shownShots" :key="shot.id || index">
          <button type="button" :disabled="!shot.id || !action.episodeId" @click="emit('open-shot', shot.id)">
            <span class="agent-task-shot-thumb">
              <img v-if="shot.image" :src="shot.image" alt="" loading="lazy" />
              <WorkbenchIcon v-else name="image" />
            </span>
            <span class="agent-task-shot-content">
              <strong>镜头 {{ shot.number || index + 1 }}</strong>
              <span>{{ shot.text }}</span>
            </span>
            <small v-if="shot.seconds">{{ Number(shot.seconds) }} 秒</small>
          </button>
        </li>
      </ol>
      <button v-if="shots.length > 4" class="agent-task-expand" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
        {{ expanded ? '收起分镜' : `查看全部 ${shots.length} 镜` }}<WorkbenchIcon name="chevron" />
      </button>
    </section>
    <fieldset v-if="portraitCandidates.length" class="agent-portrait-choice" :disabled="busy">
      <legend>要生成哪些角色的设定图？</legend>
      <label v-if="portraitCandidates.length > 1" class="agent-portrait-choice-all">
        <input type="checkbox" :checked="allPortraitsSelected" :indeterminate="partialPortraitSelection"
          @change="chosenPortraits = $event.target.checked ? [...portraitIds] : []" />
        <span>全选</span>
      </label>
      <div class="agent-portrait-choice-grid">
        <label v-for="person in portraitCandidates" :key="person.id" class="agent-portrait-choice-item">
          <input v-model="chosenPortraits" type="checkbox" :value="person.id" :aria-label="person.name" />
          <span><strong>{{ person.name }}</strong><small>{{ roleLabel(person.role) }}{{ person.outfit ? ' · 换装' : '' }}</small></span>
        </label>
      </div>
      <footer>
        <button type="button" @click="emit('select-portraits', [])">暂不生成</button>
        <button class="primary" type="button" :disabled="!chosenPortraits.length"
          @click="emit('select-portraits', [...chosenPortraits])">生成 {{ chosenPortraits.length }} 个角色图</button>
      </footer>
    </fieldset>
    <section v-if="action.portraits?.length" class="agent-task-portraits" aria-label="角色设定图">
      <strong>角色设定图</strong>
      <ul>
        <li v-for="(person, index) in action.portraits" :key="`${person.name}-${index}`">
          <span class="agent-task-shot-thumb">
            <img v-if="person.url" :src="person.url" alt="" loading="lazy" />
            <WorkbenchIcon v-else name="image" />
          </span>
          <span>{{ person.name }}<small v-if="person.status !== 'DONE'" :title="person.error">{{ person.status === 'FAILED' ? '生成失败' : '正在生成' }}</small></span>
        </li>
      </ul>
    </section>
    <slot />
  </section>
</template>
