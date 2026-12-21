<script setup>
import { computed, ref, watch } from 'vue'
import { roleLabel, formatSeconds } from '@/utils/labels.js'
import { postControls } from '../../desktop/film-post.mjs'
import WorkbenchIcon from './WorkbenchIcon.vue'
import QuickVideoProgress from './QuickVideoProgress.vue'

const props = defineProps({
  action: { type: Object, required: true },
  busy: Boolean,
  submitting: Boolean,
})
const emit = defineEmits(['open-shot', 'use-prompt', 'select-portraits', 'preview', 'remove-reference', 'confirm', 'cancel'])
const expanded = ref(false)
const requirementsOpen = ref(false)
const promptView = ref('after')
const stageNames = {
  create_story: ['写剧本', '拆分镜'],
  import_script: ['保存原文', '拆分镜'],
  comic: ['导入画格', '创建分镜'],
}
const icons = {
  post_shot:'sparkles', inspect_shot_appearance:'play', score_film:'audio', transcribe_subtitles:'file', align_subtitles:'file', add_scene_title:'file', edit_scene_title:'edit', delete_scene_title:'file',
  create_prop:'image', bind_prop:'link',
  create_story: 'file', import_script: 'import', apply_script: 'file', storyboard: 'batch',
  revise_scene: 'batch', remove_shots: 'batch', regroup_shots: 'batch', insert_shots: 'batch', replace_storyboard: 'batch', rewrite_shot_prompts: 'batch', apply_shot_prompt: 'edit', polish_prompt: 'sparkles', create_project: 'plus',
  comic: 'image', quick_video: 'play', video: 'play', edit_film: 'play', produce_film: 'play', upscale_video: 'sparkles', character: 'image', create_character: 'image',
  cast: 'batch', shot_image: 'image', image: 'image', scene: 'image', add_shot_image: 'image',
}
const tool = computed(() => props.action.tool)
const inputStates = {sending:'发送中',accepted:'接口已返回',failed:'请求失败'}
const inputKinds = {speech:'听写',source:'原片',motion:'动态',screen:'成片',mix:'混音',music:'配乐',effect:'音效',original:'原声',track:'已有音轨'}
function inputSummary(input) {
  const items = input.attachments || []
  return Object.entries(inputKinds).flatMap(([kind,title])=>{
    const group=items.filter(item=>item.kind===kind)
    if(!group.length)return []
    const seconds=group.reduce((n,p)=>n+(p.seconds||0),0)
    return [title+' '+(seconds?Number(seconds.toFixed(3))+' 秒':group.reduce((n,p)=>n+p.frames,0)+' 帧')]
  }).join(' · ')
}
const postValues = computed(() => {
  const post = props.action.post
  if (!post) return ''
  const values = postControls
    .filter(([key]) => post[key] && (key !== 'radius' || post.blur || post.shade || post.protect))
    .map(([key, label]) => label + ' ' + Math.round(post[key] * 100) + '%')
  if (post.points?.length) values.push(post.points.length + ' 个焦点关键帧')
  return values.join(' · ')
})
const promptChange = computed(() => ['polish_prompt', 'apply_shot_prompt'].includes(tool.value))
const rewritten = computed(() => props.action.rewrittenPrompt || (tool.value === 'apply_shot_prompt' ? props.action.text : ''))
const before = computed(() => tool.value === 'apply_shot_prompt'
  ? props.action.sourcePrompt || props.action.promptBefore : props.action.promptBefore || props.action.text)
const selectedPrompt = computed(() => (promptView.value === 'before' || !rewritten.value ? before.value : rewritten.value) || '')
const promptExpanded = ref(false)
const excerpt = computed(() => Array.from(selectedPrompt.value).slice(0, 180).join(''))
const script = computed(() => props.action.scriptText || (['apply_script', 'import_script'].includes(tool.value) ? props.action.text : ''))
const shots = computed(() => Array.isArray(props.action.shots) ? props.action.shots : [])
const shownShots = computed(() => expanded.value ? shots.value : shots.value.slice(0, 4))
const stages = computed(() => stageNames[tool.value] || [])
const active = computed(() => props.action.status === 'RUNNING' || props.action.autoStarting)
const proposed = computed(() => props.action.status === 'PROPOSED' && !props.action.autoStarting)
const hasRequirements = computed(() => props.action.text && !script.value && !promptChange.value && !shots.value.length)
const references = computed(() => {
  const a = props.action
  if (a.coverReferenceAssets?.length) return a.coverReferenceAssets
  if (a.asset && !a.editReferenceAsset && !a.sceneReferenceAsset) return []
  return [a.sourceAsset, a.editReferenceAsset, a.sceneReferenceAsset].filter(Boolean)
})
const inlineRequirements = computed(() => proposed.value && hasRequirements.value && references.value.length === 1 && !requirementsOpen.value)
const currentStage = computed(() => {
  if (props.action.status === 'DONE') return stages.value.length
  if (props.action.phase?.includes('分镜') || props.action.phase?.includes('画格')) return 1
  return 0
})
function durationLabel(seconds, before) {
  const current = formatSeconds(seconds)
  const previous = before ? formatSeconds(before) : ''
  return before && previous !== current ? `${previous} → ${current} 秒` : `${current} 秒`
}
const continuityLabel = computed(() => {
  const source = props.action.continuity
  if (!source) return ''
  const shot = source.version ? `${source.number} · V${source.version}` : source.number
  const reference = Number.isFinite(source.seconds) ? `取帧 ${formatSeconds(source.seconds)} 秒处` : '画面参考'
  const usage = source.locationPhoto ? '场景参考' : source.mode === 'first' ? '沿用末帧' : source.mode === 'reference' ? reference : '切镜'
  return `衔接 ${shot} · ${usage}`
})
const meta = computed(() => {
  if (props.action.autoReview === 'held' && tool.value !== 'video') return []
  if (['held', 'accepted'].includes(props.action.autoReview)) {
    return [props.action.takeVersion && 'V' + props.action.takeVersion,
      props.action.resolution?.toUpperCase(), props.action.targetDuration && durationLabel(props.action.targetDuration)].filter(Boolean)
  }
  return [
    props.action.titleRanges && props.action.status === 'DONE'
      ? (props.action.subtitleCount ? props.action.titleRanges.map(r => `${r.start.toFixed(2)}–${r.end.toFixed(2)} 秒`).join('、') : '已存在相同题字') : '',
    tool.value === 'transcribe_subtitles' && props.action.status === 'DONE'
      ? (props.action.subtitleCount ? `已添加 ${props.action.subtitleCount} 条字幕` : '未添加新字幕') : '',
    tool.value === 'align_subtitles' && props.action.status === 'DONE'
      ? (props.action.subtitleCount ? `已调整 ${props.action.subtitleCount} 条` : '未改动时间') : '',
    props.action.soundtrack,
    props.action.unmatchedCount ? `${props.action.unmatchedCount} 条未匹配` : '',
    tool.value === 'video' && proposed.value && props.action.segmentId && !props.action.candidateOnly && (props.action.localVideo ? '审片后采用 · 最多返修 1 次' : '审片后采用 · 不自动重拍'),
    props.action.modelName,
    ...(props.action.selectedLooks || []).map(({name,look})=>name+' · '+look),
    props.action.sourceVersion ? 'V' + props.action.sourceVersion + (props.action.postVersion ? ' → V' + props.action.postVersion : '') : '',
    props.action.lightCut && `蓝光转场 · ${props.action.lightCut.startFrame}–${props.action.lightCut.endFrame - 1} 帧`,
    props.action.aspectRatio,
    props.action.resolution?.toUpperCase(),
    props.action.targetDuration ? durationLabel(props.action.targetDuration, props.action.durationBefore) : '',
    continuityLabel.value,
    props.action.inputCount ? `${props.action.inputCount} ${tool.value === 'comic' ? '页漫画' : '个参考素材'}` : '',
  ].filter(Boolean)
})
const portraitCandidates = computed(() => props.action.portraitCandidates || [])
const portraitIds = computed(() => portraitCandidates.value.map(person => person.id))
const chosenPortraits = ref([])
watch(() => portraitIds.value.join('|'), () => {
  chosenPortraits.value = [...portraitIds.value]
}, { immediate: true })
const allPortraitsSelected = computed(() => chosenPortraits.value.length === portraitIds.value.length)
const partialPortraitSelection = computed(() => chosenPortraits.value.length > 0 && !allPortraitsSelected.value)
const statusLabels = { RUNNING: '处理中', DONE: '已完成', CANCELLED: '已取消', FAILED: '失败' }
const actionStatusLabel = action => action.reviewIncomplete ? action.phase : action.autoReview === 'held' ? (action.tool === 'produce_film' ? '已停止' : '未采用')
  : action.autoReview === 'accepted' ? '已采用' : action.status === 'DONE'
    ? (action.upscale?.failures.length ? '部分完成' : action.coverId ? '已设为封面' : action.reviewStatus === 'REJECTED' ? '已拒绝' : action.tool === 'apply_shot_prompt' ? '已应用' : action.reviewStatus === 'ACCEPTED' ? '已接受' : action.canReview ? '待确认结果' : '已完成')
    : statusLabels[action.status] || ''
const badge = computed(() => portraitIds.value.length ? '待确认生图' : active.value ? '处理中'
  : actionStatusLabel(props.action) || (props.action.status === 'PROPOSED' ? '待确认' : ''))
function referenceStatus({ name, libraryName, url }) {
  const status = url ? '已沿用' : '未匹配'
  return libraryName && libraryName.toLowerCase() !== name.toLowerCase() ? `${status} · ${libraryName}` : status
}
const copyStatus = ref('')
watch(selectedPrompt, () => { promptExpanded.value = false; copyStatus.value = '' })
async function copyPrompt() {
  try { await navigator.clipboard.writeText(selectedPrompt.value); copyStatus.value = '已复制' }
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
        :data-review="action.autoReview === 'held' ? 'HELD' : portraitIds.length ? 'PENDING' : action.reviewStatus">{{ badge }}</span>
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
      <template v-if="action.videoProgress">
        <span v-if="action.phase">{{ action.phase }}</span>
        <QuickVideoProgress :video="action.videoProgress" />
      </template>
      <span v-else>{{ action.phase && action.phase !== '正在处理' ? action.phase : '正在处理任务' }}</span>
      <button v-if="tool === 'produce_film' && action.status === 'RUNNING'" type="button" :disabled="busy" @click="emit('cancel')">停止制作</button>
    </div>
    <div v-if="action.upscale && active" class="agent-task-progress">
      <progress :value="action.progress" max="100" aria-label="超分进度"></progress>
      <span>{{ action.progress }}%</span>
    </div>
    <div v-if="action.upscale?.total > 1" class="agent-upscale-summary">
      <span>已完成 {{ action.upscale.completed }}/{{ action.upscale.total }}</span>
      <details v-if="action.upscale.failures.length">
        <summary>失败 {{ action.upscale.failures.length }} 个</summary>
        <ul>
          <li v-for="item in action.upscale.failures" :key="item.segmentId">{{ item.shot ? `镜头 ${item.shot}` : '已移除镜头' }} · {{ item.error }}</li>
        </ul>
      </details>
    </div>
    <details v-if="action.mediaInputs?.length" class="agent-task-script agent-media-report">
      <summary>视听输入 · {{ action.mediaInputs.length }} 次请求</summary>
      <details v-for="(input, i) in action.mediaInputs" :key="i">
        <summary>{{ input.stage }} · {{ input.images }} 张图 · {{ input.audioSeconds }} 秒音频 · {{ inputStates[input.status] }}</summary>
        <p>{{ input.model }} {{ input.code }}<template v-if="input.inputTokens"> · {{ input.inputTokens }} 输入词元</template></p>
        <p>{{ inputSummary(input) }}</p>
        <details v-if="input.attachments?.length">
          <summary>附件明细</summary>
          <p v-for="(part, j) in input.attachments" :key="j">{{ part.label }}</p>
        </details>
        <p v-if="input.requestId">{{ input.requestId }}</p>
      </details>
    </details>
    <details v-if="action.editReport" class="agent-task-script agent-media-report">
      <summary>成片审查 · {{ action.editReport.metrics.frames }} 帧</summary>
      <p v-if="action.editReport.metrics.blank">静黑 {{ action.editReport.metrics.blank }} 帧</p>
      <p v-if="action.editReport.metrics.visual">画幅异常 {{ action.editReport.metrics.apertureErrors }} 帧 · 低对比角标 {{ action.editReport.metrics.visual.low.length }} 处</p>
      <details v-if="action.editReport.metrics.alignment?.length">
        <summary>对白校时</summary>
        <p v-for="row in action.editReport.metrics.alignment" :key="row.index">{{ row.at ?? row.start }}s · {{ row.text }} · {{ { mix:'混音', source:'原声', review:'视听复核' }[row.evidence] }}</p>
      </details>
      <details v-if="action.editReport.sourceNotes">
        <summary>素材试听</summary><p>{{ action.editReport.sourceNotes }}</p>
      </details>
      <template v-for="(review, i) in action.editReport.reviews" :key="i">
        <p v-for="issue in review.issues" :key="issue">{{ issue }}</p>
        <p v-if="review.captionChanges?.length">已调整字幕 {{ review.captionChanges.join('、') }}</p>
        <details><summary>{{ i ? '返修画面' : '画面' }}</summary><p>{{ review.notes }}</p></details>
        <details v-if="review.audioNotes"><summary>{{ i ? '返修混音' : '混音' }}</summary><p>{{ review.audioNotes }}</p></details>
      </template>
      <p v-for="credit in action.editReport.credits" :key="credit">{{ credit }}</p>
    </details>
    <p v-if="action.autoReview === 'held' && !action.reviewIncomplete" class="agent-task-requirements">{{ action.phase }}</p>
    <details v-if="action.reviewedShots?.length" class="agent-task-script">
      <summary>逐镜审片</summary>
      <p v-for="shot in action.reviewedShots" :key="shot.id">
        <strong>{{ shot.number }}{{ shot.version ? ' · V' + shot.version : '' }} · {{ {keep:'沿用',accept:'通过',retake:'未通过',uncertain:'待核对'}[shot.verdict] }}</strong>
      </p>
    </details>
    <details v-if="postValues" class="agent-task-script">
      <summary>后期参数</summary>
      <p>{{ postValues }}</p>
    </details>
    <small v-if="action.inspection?.verdict === 'pending'" role="status">{{ action.tool==='post_shot' ? '正在对照原片' : '正在审看试拍版' }}</small>
    <p v-else-if="action.inspection" class="agent-task-requirements">
      <strong>{{ {accept:'审看通过',retake:action.tool==='post_shot'?'建议返修':'建议重拍',uncertain:'待核对'}[action.inspection.verdict] }}</strong>
      {{ action.inspection.note || [...(action.inspection.characters || []).map(c => c.name + ' · ' + c.observed), action.inspection.location?.observed].filter(Boolean).join('　') }}
    </p>

    <details v-if="action.inspection?.picture?.lighting" class="agent-task-script">
      <summary>摄影审片</summary>
      <template v-for="[key, label] in [['lighting','光影'],['physics','受力'],['focus','焦点'],['performance','表演'],['fix','建议']]" :key="key">
        <p v-if="action.inspection.picture[key]"><strong>{{ label }}</strong>　{{ action.inspection.picture[key] }}</p>
      </template>
    </details>
    <div v-if="promptChange && (before || rewritten)" class="agent-task-prompt">
      <div class="agent-task-prompt-toolbar">
        <nav v-if="before && rewritten && before !== rewritten" class="agent-task-prompt-tabs" aria-label="提示词版本">
          <button type="button" :aria-pressed="promptView === 'before'" @click="promptView = 'before'">原稿</button>
          <button type="button" :aria-pressed="promptView === 'after'" @click="promptView = 'after'">改写后</button>
        </nav>
        <button type="button" class="agent-task-prompt-copy" @click="copyPrompt"><WorkbenchIcon name="copy" />{{ copyStatus || '复制' }}</button>
      </div>
      <p :id="`agent-prompt-${action.id}`">{{ !promptExpanded && excerpt !== selectedPrompt ? excerpt.trimEnd() + '…' : selectedPrompt }}</p>
      <button v-if="excerpt !== selectedPrompt" type="button" class="agent-task-expand" :aria-expanded="promptExpanded"
        :aria-controls="`agent-prompt-${action.id}`" @click="promptExpanded = !promptExpanded">{{ promptExpanded ? '收起' : '展开全文' }}</button>
      <button v-if="rewritten && tool === 'polish_prompt'" type="button" class="agent-task-expand" @click="emit('use-prompt', action)">用于快速生成</button>
    </div>
    <details v-else-if="script" class="agent-task-script">
      <summary><WorkbenchIcon name="file" />剧本正文 <small>{{ script.length.toLocaleString('zh-CN') }} 字</small></summary>
      <p v-if="action.scriptStart">替换自「{{ action.scriptStart }}」{{ action.scriptUntil ? '至「' + action.scriptUntil + '」前' : '至剧本末尾' }}</p>
      <p tabindex="0">{{ script }}</p>
    </details>
    <details v-else-if="action.text && !proposed && action.retryToken && !shots.length && action.autoReview !== 'held'" class="agent-task-script">
      <summary>查看要求</summary><p tabindex="0">{{ action.text }}</p>
    </details>
    <ol v-if="action.sceneChanges?.length" class="agent-scene-changes" aria-label="镜号变更">
      <li v-for="change in action.sceneChanges" :key="change.id">
        <span>{{ change.from }}</span><span aria-hidden="true">→</span><strong>{{ change.to }}</strong>
      </li>
    </ol>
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
              <strong>镜头 {{ shot.number || index + 1 }}<small v-if="shot.added" class="agent-shot-new">新增</small></strong>
              <span>{{ shot.text }}</span>
            </span>
            <small v-if="shot.seconds">{{ durationLabel(shot.seconds, shot.durationBefore) }}</small>
          </button>
        </li>
      </ol>
      <button v-if="shots.length > 4" class="agent-task-expand" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
        {{ expanded ? '收起分镜' : `查看全部 ${shots.length} 镜` }}<WorkbenchIcon name="chevron" />
      </button>
    </section>
    <section v-if="action.castReferences?.length" class="agent-task-portraits">
      <strong>角色库设定图</strong>
      <ul>
        <li v-for="person in action.castReferences" :key="person.id">
          <button v-if="person.url" type="button" class="agent-task-shot-thumb" :aria-label="`查看${person.name}设定图`"
            @click="emit('preview', { url: person.url, label: person.libraryName || person.name })">
            <img :src="person.url" alt="" loading="lazy" />
          </button>
          <span>{{ person.name }}<small>{{ referenceStatus(person) }}</small></span>
        </li>
      </ul>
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
    <div v-if="references.length" class="agent-task-references" role="group" aria-label="参考素材">
      <div v-for="image in references" :key="image.referenceKey" class="agent-task-reference">
        <button type="button" class="agent-task-reference-preview" :aria-label="`查看${image.label}`"
          :title="image.usage || image.label" @click="emit('preview', image)">
          <span class="agent-task-reference-thumb"><img :src="image.url" alt="" loading="lazy" /></span>
          <span class="agent-task-reference-copy">
            <span class="agent-task-reference-name">{{ image.label }}</span>
            <span v-if="inlineRequirements" :id="`agent-requirements-${action.id}`" class="agent-task-requirements">{{ action.text }}</span>
          </span>
        </button>
        <button v-if="proposed && image.removable" class="creative-agent-remove-reference" type="button" :disabled="busy"
          :aria-label="`移除${image.label}`" :title="`移除${image.label}`" @click="emit('remove-reference', image.referenceKey)">
          <WorkbenchIcon name="close" />
        </button>
      </div>
    </div>
    <slot />
    <div v-if="proposed" class="agent-task-confirmation">
      <p v-if="hasRequirements && !inlineRequirements" :id="`agent-requirements-${action.id}`" class="agent-task-requirements"
        :class="{ 'is-open': requirementsOpen }" :tabindex="requirementsOpen ? 0 : undefined">{{ action.text }}</p>
      <footer class="agent-task-decision">
        <button v-if="hasRequirements" type="button" class="agent-task-disclosure" :aria-expanded="requirementsOpen"
          :aria-controls="`agent-requirements-${action.id}`" @click="requirementsOpen = !requirementsOpen">
          {{ requirementsOpen ? '收起要求' : '查看要求' }}<WorkbenchIcon name="chevron" />
        </button>
        <div class="agent-task-decision-buttons">
          <button type="button" :disabled="busy" @click="emit('cancel')">取消</button>
          <button type="button" class="primary" :disabled="busy" :aria-label="tool === 'apply_shot_prompt' ? action.label : `确认${action.label}`" @click="emit('confirm')">
            {{ submitting ? '正在提交…' : tool === 'apply_shot_prompt' ? '应用' : action.destination === 'episode_cover' ? '生成封面' : '确认' }}
          </button>
        </div>
      </footer>
    </div>
  </section>
</template>
