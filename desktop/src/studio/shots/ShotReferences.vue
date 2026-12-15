<script setup>
import { characterReferenceUrl } from '../../../desktop/character-reference.mjs'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { continuityFrameSourceLabel, continuityFrameTimeLabel } from '@/composables/studio/useContinuityFrameModal.js'
import { openCreativeAgent } from '@/composables/creativeAgent.js'
import { computed, inject } from 'vue'
import AutodlVideoInputs from '@/components/AutodlVideoInputs.vue'
import { sessionKey, draftsKey, pickersKey, castKey, uploadsKey, rolesKey, framesKey, inputsKey, promptKey, assetsKey, catalogKey, referencesKey, executionKey } from '@/studio/keys.js'

const props = defineProps({ segment: { type:Object, required:true } })
const { wb, jobRunning, imagePreview } = inject(sessionKey)
const { segmentSettings, supportsFrameInputs } = inject(draftsKey)
const { addingFilmstripFrame, shotSettingsOpen, promptPreviousFrameReferences, savingShotImageReference,
  shotImageKey } = inject(pickersKey)
const { removePromptCharacterReference, shotLooks, openLookPicker } = inject(castKey)
const { openCustomReferencePreview } = inject(uploadsKey)
const { setContinuityMode, frameRoleActive, setPromptFrameRole, canSetPromptLastFrame } = inject(rolesKey)
const { pendingAddedShotImage, isWashingShotImage, setShotImageReference } = inject(framesKey)
const { shotSceneReferenced, shotCharacterReferences, promptExtraImageCards, hasPromptReferenceMaterial,
  shotFrameReferenced, promptImageReferenceToken, detachedFrameInputs, showingShotFrameChoices,
  shotImageUsage, promptCharacterUrl, videoReferenceCount } = inject(inputsKey)
const { openPromptFramePreview, removePromptPreviousFrame, removePromptCustomReference,
  removePromptSceneReference, openPromptCharacterPreview, removePromptVideoReference,
  supportsAutodlReferenceInputs, autodlInputsDisabled } = inject(promptKey)
const { openSegmentScenePreview } = inject(assetsKey)
const { bindingSceneId, savingSegmentCharacterId } = inject(catalogKey)
const { openVideoReferencePicker } = inject(referencesKey)
const { videoInputSummary } = inject(executionKey)
const previousCards = computed(() => {
  const settings = segmentSettings.value[props.segment.id]
  return promptPreviousFrameReferences(props.segment).filter(frame => shotSettingsOpen.value || !frame.defaultTail ||
    (showingShotFrameChoices.value && [settings.firstFrameKey, settings.lastFrameKey].includes(`previous:${frame.id}`)))
})
</script>

<template>
  <div v-if="segmentSettings[segment.id]?.usePreviousTail || segmentSettings[segment.id]?.continuityMode === 'STRICT_FIRST_FRAME'" class="prompt-continuity-mode" aria-label="视频画面使用模式">
    <span>画面模式</span>
    <button class="continuity-mode-reference" :class="{ active: segmentSettings[segment.id].continuityMode !== 'STRICT_FIRST_FRAME' }" :aria-pressed="segmentSettings[segment.id].continuityMode !== 'STRICT_FIRST_FRAME'" :disabled="jobRunning" type="button" title="作为普通参考图，可与角色和场景参考一起使用" @click="setContinuityMode(segment.id, 'REFERENCE')">参考素材</button>
    <button class="continuity-mode-strict" :class="{ active: segmentSettings[segment.id].continuityMode === 'STRICT_FIRST_FRAME' }" :aria-pressed="segmentSettings[segment.id].continuityMode === 'STRICT_FIRST_FRAME'" :disabled="jobRunning" type="button" title="首尾帧模式不能混用普通参考素材" @click="setContinuityMode(segment.id, 'STRICT_FIRST_FRAME')">{{ supportsFrameInputs(segmentSettings[segment.id]) ? '首尾帧' : '严格首帧' }}</button>
  </div>
  <div v-if="showingShotFrameChoices || pendingAddedShotImage || shotSceneReferenced || shotCharacterReferences.length || promptExtraImageCards.length || (segmentSettings[segment.id]?.useCurrentFrame && segment.frame_url) || (shotSettingsOpen ? hasPromptReferenceMaterial(segment) : (previousCards.length || segmentSettings[segment.id]?.useCustomReference || segmentSettings[segment.id]?.useVideoReference || shotFrameReferenced))" class="prompt-reference-strip" aria-label="参考素材">
    <article v-for="frame in previousCards" :key="`prompt-previous-${frame.id}`" class="prompt-reference-card" :class="{ loading: !frame.url }">
      <button class="prompt-reference-card__preview" :disabled="!frame.url" type="button" title="查看之前视频帧" @click="openPromptFramePreview(segment, 'previous', frame)">
        <img v-if="frame.url" :src="frame.url" alt="之前视频帧" />
        <i v-else class="prompt-reference-card__spinner" aria-hidden="true"></i>
        <span><small>{{ promptImageReferenceToken(segment, `previous:${frame.id}`) }}</small><strong>{{ frame.defaultTail ? '上一视频尾帧' : (frame.timeSeconds == null ? continuityFrameSourceLabel(frame) : `${continuityFrameSourceLabel(frame)} ${continuityFrameTimeLabel(frame.timeSeconds)}`) }}</strong></span>
      </button>
      <div v-if="frame.url && (!frame.defaultTail || supportsFrameInputs(segmentSettings[segment.id]))" class="prompt-frame-role-actions" aria-label="参考图操作">
        <button v-if="!frame.defaultTail" class="prompt-reference-assistant" type="button" :aria-label="`用 AI 处理${continuityFrameSourceLabel(frame)}参考图`" title="用 AI 处理参考图" @click="openCreativeAgent({ id: frame.id, url: frame.url, label: continuityFrameSourceLabel(frame) })"><WorkbenchIcon name="sparkles" /></button>
        <template v-if="supportsFrameInputs(segmentSettings[segment.id])">
        <button data-role="first_frame" :class="{ active: frameRoleActive(segment, `previous:${frame.id}`, 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, `previous:${frame.id}`, frame.url, 'first_frame')">首</button>
        <button data-role="last_frame" :class="{ active: frameRoleActive(segment, `previous:${frame.id}`, 'last_frame') }" :disabled="!frameRoleActive(segment, `previous:${frame.id}`, 'last_frame') && !canSetPromptLastFrame(segment, `previous:${frame.id}`)" type="button" :title="canSetPromptLastFrame(segment, `previous:${frame.id}`) ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, `previous:${frame.id}`, frame.url, 'last_frame')">尾</button>
        </template>
      </div>
      <button class="prompt-reference-card__remove" :disabled="addingFilmstripFrame === segment.id" type="button" aria-label="移除参考画面" title="移除参考画面" @click="removePromptPreviousFrame(segment, frame)"><StoryCloseIcon /></button>
    </article>
    <article v-for="frame in detachedFrameInputs(segment)" :key="`input:${frame.key}`" class="prompt-reference-card" :data-role="frame.role">
      <button class="prompt-reference-card__preview" type="button" :title="`查看${frame.label}`" @click="imagePreview = { src: frame.url, title: frame.label, meta: `分镜 ${wb.shotLabel(segment)}` }">
        <img :src="frame.url" :alt="frame.label" />
        <span><small>{{ promptImageReferenceToken(segment, frame.key) }}</small><strong>{{ frame.label }}</strong></span>
      </button>
      <button class="prompt-reference-card__remove" type="button" :aria-label="`取消${frame.label}`" @click="setPromptFrameRole(segment, frame.key, frame.url, frame.role)"><StoryCloseIcon /></button>
    </article>
    <article v-if="segment.frame_url && (shotFrameReferenced || segmentSettings[segment.id]?.useCurrentFrame)" class="prompt-reference-card" :class="{ loading: isWashingShotImage(1) }" :aria-busy="isWashingShotImage(1)">
      <button class="prompt-reference-card__preview" :disabled="isWashingShotImage(1)" type="button" title="查看分镜图" @click="openPromptFramePreview(segment, 'current')">
        <img :src="segment.frame_url" alt="分镜图" draggable="false" />
        <i v-if="isWashingShotImage(1)" class="prompt-reference-card__spinner" aria-hidden="true"></i>
        <span><small>{{ promptImageReferenceToken(segment, 'current') }}</small><strong>{{ isWashingShotImage(1) ? '分镜图 1 洗图中' : '分镜图' }}</strong></span>
      </button>
      <div v-if="supportsFrameInputs(segmentSettings[segment.id]) && !isWashingShotImage(1)" class="prompt-frame-role-actions" aria-label="设置生成帧用途">
        <button data-role="first_frame" :class="{ active: frameRoleActive(segment, 'current', 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, 'current', segment.frame_url, 'first_frame')">首</button>
        <button data-role="last_frame" :class="{ active: frameRoleActive(segment, 'current', 'last_frame') }" :disabled="!frameRoleActive(segment, 'current', 'last_frame') && !canSetPromptLastFrame(segment, 'current')" type="button" :title="canSetPromptLastFrame(segment, 'current') ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, 'current', segment.frame_url, 'last_frame')">尾</button>
      </div>
      <button v-if="!showingShotFrameChoices && !isWashingShotImage(1)" class="prompt-reference-card__remove" type="button" aria-label="取消引用分镜图" title="取消引用分镜图" :disabled="Boolean(savingShotImageReference)" @click="setShotImageReference(segment, false)"><StoryCloseIcon /></button>
    </article>
    <article v-for="image in promptExtraImageCards" :key="image.media_id" class="prompt-reference-card" :class="{ loading: isWashingShotImage(image.number) }" :aria-busy="isWashingShotImage(image.number)">
      <button class="prompt-reference-card__preview" type="button" :title="`查看分镜图 ${image.number}`" :disabled="isWashingShotImage(image.number)"
        @click="imagePreview = { src: image.url, title: `分镜图 ${image.number}` }">
        <img :src="image.url" alt="" />
        <i v-if="isWashingShotImage(image.number)" class="prompt-reference-card__spinner" aria-hidden="true"></i>
        <span><small>{{ promptImageReferenceToken(segment, shotImageKey(image)) }}</small><strong>分镜图 {{ image.number }}{{ isWashingShotImage(image.number) ? ' 洗图中' : '' }}</strong></span>
      </button>
      <div v-if="supportsFrameInputs(segmentSettings[segment.id]) && !isWashingShotImage(image.number)" class="prompt-frame-role-actions" :aria-label="`设置分镜图 ${image.number} 的用途`">
        <button data-role="first_frame" :class="{ active: frameRoleActive(segment, shotImageKey(image), 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, shotImageKey(image), image.url, 'first_frame')">首</button>
        <button data-role="last_frame" :class="{ active: frameRoleActive(segment, shotImageKey(image), 'last_frame') }" :disabled="!frameRoleActive(segment, shotImageKey(image), 'last_frame') && !canSetPromptLastFrame(segment, shotImageKey(image))" type="button" :title="canSetPromptLastFrame(segment, shotImageKey(image)) ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, shotImageKey(image), image.url, 'last_frame')">尾</button>
      </div>
      <button v-if="!showingShotFrameChoices && !isWashingShotImage(image.number)" class="prompt-reference-card__remove" type="button" :aria-label="`取消引用分镜图 ${image.number}`"
        :disabled="Boolean(savingShotImageReference)" @click="setShotImageReference(segment, false, image.number)"><StoryCloseIcon /></button>
    </article>
    <article v-if="pendingAddedShotImage" class="prompt-reference-card loading" role="status">
      <div class="prompt-reference-card__preview">
        <i class="prompt-reference-card__spinner" aria-hidden="true"></i>
        <span><strong>分镜图 {{ pendingAddedShotImage.number }} 生成中</strong></span>
      </div>
    </article>
    <article v-if="segmentSettings[segment.id]?.useCustomReference && segmentSettings[segment.id]?.customReferenceUrl" class="prompt-reference-card">
      <button class="prompt-reference-card__preview" type="button" title="查看参考图片" @click="openCustomReferencePreview(segment)">
        <img :src="segmentSettings[segment.id].customReferenceUrl" alt="参考图片" />
        <span><small>{{ promptImageReferenceToken(segment, 'custom') }}</small><strong>自定义图片</strong></span>
      </button>
      <div class="prompt-frame-role-actions" aria-label="参考图操作">
        <button v-if="segmentSettings[segment.id].customReferenceAssetId" class="prompt-reference-assistant" type="button" aria-label="用 AI 处理自定义参考图" title="用 AI 处理参考图" @click="openCreativeAgent({ id: segmentSettings[segment.id].customReferenceAssetId, url: segmentSettings[segment.id].customReferenceUrl, label: '自定义参考图' })"><WorkbenchIcon name="sparkles" /></button>
        <template v-if="supportsFrameInputs(segmentSettings[segment.id])">
        <button data-role="first_frame" :class="{ active: frameRoleActive(segment, 'custom', 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, 'custom', segmentSettings[segment.id].customReferenceUrl, 'first_frame')">首</button>
        <button data-role="last_frame" :class="{ active: frameRoleActive(segment, 'custom', 'last_frame') }" :disabled="!frameRoleActive(segment, 'custom', 'last_frame') && !canSetPromptLastFrame(segment, 'custom')" type="button" :title="canSetPromptLastFrame(segment, 'custom') ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, 'custom', segmentSettings[segment.id].customReferenceUrl, 'last_frame')">尾</button>
        </template>
      </div>
      <button class="prompt-reference-card__remove" type="button" aria-label="移除参考图片" title="移除参考图片" @click="removePromptCustomReference(segment)"><StoryCloseIcon /></button>
    </article>
    <article v-if="shotSceneReferenced" class="prompt-reference-card">
      <button class="prompt-reference-card__preview" type="button" :title="`查看${segment.scene.name || ''}场景参考图`" @click="openSegmentScenePreview(segment)">
        <img :src="segment.scene.reference_url" :alt="`${segment.scene.name || '当前场景'}参考图`" />
        <span><small>{{ promptImageReferenceToken(segment, shotImageUsage.scene === 'shared' ? 'current' : 'scene') }}</small><strong>{{ segment.scene.name || '当前场景' }}</strong></span>
      </button>
      <div v-if="supportsFrameInputs(segmentSettings[segment.id])" class="prompt-frame-role-actions" aria-label="设置场景图片用途">
        <button data-role="first_frame" :class="{ active: frameRoleActive(segment, 'scene', 'first_frame') }" type="button" title="设为视频首帧" @click.stop="setPromptFrameRole(segment, 'scene', segment.scene.reference_url, 'first_frame')">首</button>
        <button data-role="last_frame" :class="{ active: frameRoleActive(segment, 'scene', 'last_frame') }" :disabled="!frameRoleActive(segment, 'scene', 'last_frame') && !canSetPromptLastFrame(segment, 'scene')" type="button" :title="canSetPromptLastFrame(segment, 'scene') ? '设为视频尾帧' : '请先选择另一张首帧'" @click.stop="setPromptFrameRole(segment, 'scene', segment.scene.reference_url, 'last_frame')">尾</button>
      </div>
      <button class="prompt-reference-card__remove" :disabled="bindingSceneId === segment.id" type="button" aria-label="关闭场景参考" title="关闭场景参考" @click="removePromptSceneReference(segment)"><StoryCloseIcon /></button>
    </article>
    <article v-for="character in shotCharacterReferences" :key="`prompt-character-${character.id}`" class="prompt-reference-card is-character" :class="{ inactive: segmentSettings[segment.id]?.continuityMode === 'STRICT_FIRST_FRAME' }">
      <button class="prompt-reference-card__preview" :disabled="!characterReferenceUrl(character)" type="button" :title="characterReferenceUrl(character) ? `查看${character.extracted_name}角色参考图` : `${character.extracted_name}使用方舟可信素材`" @click="openPromptCharacterPreview(segment, character)">
        <img v-if="characterReferenceUrl(character)" :src="promptCharacterUrl(segment, character)" :alt="`${character.extracted_name}角色参考图`" />
        <b v-else class="prompt-reference-card__placeholder">{{ character.extracted_name?.slice(0, 1) || '角' }}</b>
        <span><small>{{ promptImageReferenceToken(segment, `character:${character.id}`) }}</small><strong>{{ character.extracted_name }}</strong></span>
      </button>
      <button v-if="shotLooks[character.id]" class="prompt-look-button" type="button" aria-haspopup="dialog"
        :aria-label="shotLooks[character.id].label" :title="shotLooks[character.id].label"
        :disabled="Boolean(savingSegmentCharacterId)" @click="openLookPicker(character)">
        <WorkbenchIcon name="library" />{{ shotLooks[character.id].index || '–' }}/{{ shotLooks[character.id].options.length }}
      </button>
      <button class="prompt-reference-card__remove" :disabled="savingSegmentCharacterId === character.id" type="button" :aria-label="`移除角色${character.extracted_name}`" :title="`移除角色${character.extracted_name}`" @click="removePromptCharacterReference(segment, character)"><StoryCloseIcon /></button>
    </article>
    <article v-if="segmentSettings[segment.id]?.useVideoReference && segmentSettings[segment.id]?.videoReferenceUrl" class="prompt-reference-card">
      <button class="prompt-reference-card__preview" type="button" title="预览或更换视频参考" @click="openVideoReferencePicker(segment)">
        <video :src="segmentSettings[segment.id].videoReferenceUrl" muted playsinline preload="metadata"></video>
        <span><small>{{ segmentSettings[segment.id].continuityMode === 'STRICT_FIRST_FRAME' ? '未使用' : '视频 1' }}</small><strong>{{ segmentSettings[segment.id].videoReferenceLabel || '已选片段' }}</strong></span>
      </button>
      <button class="prompt-reference-card__remove" type="button" aria-label="移除视频参考" title="移除视频参考" @click="removePromptVideoReference(segment)"><StoryCloseIcon /></button>
    </article>
  </div>
  <AutodlVideoInputs v-if="shotSettingsOpen && supportsAutodlReferenceInputs(segment)" v-model:audio-urls="segmentSettings[segment.id].referenceAudioUrls" v-model:seed="segmentSettings[segment.id].seed" v-model:editor="segmentSettings[segment.id].autodlEditor" :disabled="autodlInputsDisabled(segment)" />
  <small v-if="shotSettingsOpen || videoReferenceCount(segment) > 9" class="prompt-reference-summary" :class="{ active: videoReferenceCount(segment) > 0, exceeded: videoReferenceCount(segment) > 9 }">{{ videoInputSummary(segment) }}</small>
</template>
