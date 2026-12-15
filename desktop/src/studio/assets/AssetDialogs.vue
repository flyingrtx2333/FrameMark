<script setup>
import { useEscape } from '@/studio/session/useEscape.js'
import { characterReferenceUrl } from '../../../desktop/character-reference.mjs'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { defineAsyncComponent, inject } from 'vue'
import SceneGenerationModal from '@/components/SceneGenerationModal.vue'
import { roleLabel } from '@/utils/labels.js'
import { castKey, catalogKey, sessionKey, assetsKey } from '@/studio/keys.js'

const StylePickerDialog = defineAsyncComponent(() => import('@/components/StylePickerDialog.vue'))
const { lookPicker, lookKeydown, closeLookPicker, selectShotLook, lookError, closeSegmentCharacterPicker,
  segmentCharacterLink, toggleSegmentCharacter, lookPanel } = inject(castKey)
const { savingSegmentCharacterId, segmentCharacterPicker, segmentCharacterFavoritesOnly,
  segmentCharacterSearch, filteredSegmentCharacters, castPicker, castFavoritesOnly, castSearch,
  filteredCastVersions, bindingCastId, lockedVersions, stylePicker, styleVersions,
  bindingStyleVersionId, sceneGenerator } = inject(catalogKey)
const { wb, projectCast, project, creatorProfile } = inject(sessionKey)
const { closeCastPicker, selectCastVersion, bindProjectStyle, closeStylePicker, handleProjectSceneCreated } = inject(assetsKey)

useEscape(() => {
  if (stylePicker.value) closeStylePicker()
  else if (castPicker.value) castPicker.value = null
  else if (segmentCharacterPicker.value) segmentCharacterPicker.value = null
  else return false
  return true
})
</script>

<template>
  <div v-if="lookPicker" class="cost-modal shot-look-modal" @keydown="lookKeydown">
    <div class="cost-modal__backdrop" aria-hidden="true" @click="closeLookPicker"></div>
    <section ref="lookPanel" role="dialog" aria-modal="true" aria-labelledby="shot-look-title" tabindex="-1">
      <header>
        <h2 id="shot-look-title">{{ lookPicker.character.extracted_name }} · 选择造型</h2>
        <button type="button" aria-label="关闭造型选择" :disabled="Boolean(savingSegmentCharacterId)" @click="closeLookPicker"><StoryCloseIcon /></button>
      </header>
      <div class="shot-look-options">
        <button v-for="option in lookPicker.options" :key="option.url" type="button"
          :aria-pressed="option === lookPicker.selected" :autofocus="option === lookPicker.selected"
          :disabled="Boolean(savingSegmentCharacterId)" @click="selectShotLook(option)">
          <img :src="option.url" alt="" />
          <strong>{{ option.name }}</strong>
          <span v-if="option === lookPicker.selected">当前</span>
        </button>
      </div>
      <p v-if="lookError" role="alert" class="error">{{ lookError }}</p>
    </section>
  </div>

  <div v-if="segmentCharacterPicker" class="cost-modal role-picker-modal segment-character-picker-modal">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="segment-character-picker-title">
      <header><span>分镜 {{ wb.shotLabel(segmentCharacterPicker) }}</span><button type="button" aria-label="关闭角色选择" @click="closeSegmentCharacterPicker"><StoryCloseIcon /></button></header>
      <div class="role-picker-heading">
        <h2 id="segment-character-picker-title">添加角色</h2>
        <div class="role-picker-filters"><button class="asset-favorite-filter" type="button" :aria-pressed="segmentCharacterFavoritesOnly" @click="segmentCharacterFavoritesOnly = !segmentCharacterFavoritesOnly">收藏</button>
        <label class="role-picker-search"><span aria-hidden="true"></span><input v-model="segmentCharacterSearch" type="search" autocomplete="off" placeholder="搜索角色名称或描述" aria-label="搜索项目角色" /></label></div>
      </div>
      <div v-if="filteredSegmentCharacters.length" class="role-picker-grid">
        <button
          v-for="character in filteredSegmentCharacters"
          :key="character.id"
          :class="{ active: Boolean(segmentCharacterLink(segmentCharacterPicker, character.id)) }"
          :disabled="Boolean(savingSegmentCharacterId) || segmentCharacterLink(segmentCharacterPicker, character.id)?.link_source !== 'MANUAL' && Boolean(segmentCharacterLink(segmentCharacterPicker, character.id))"
          type="button"
          @click="toggleSegmentCharacter(character)"
        >
          <span class="role-picker-image"><img v-if="characterReferenceUrl(character)" :src="characterReferenceUrl(character)" :alt="character.extracted_name" /><b v-else>{{ character.extracted_name?.slice(0,1) || '角' }}</b></span>
          <span class="role-picker-copy"><strong>{{ character.extracted_name }}</strong><small>{{ roleLabel(character.role_type) }} · 第 {{ character.version_no || 1 }} 版</small><em>{{ character.description || character.library_description || character.identity_prompt || '暂无角色描述' }}</em></span>
          <i>{{ savingSegmentCharacterId === character.id ? '处理中' : (segmentCharacterLink(segmentCharacterPicker, character.id)?.link_source === 'MANUAL' ? '移除' : (segmentCharacterLink(segmentCharacterPicker, character.id) ? '已在本段' : '添加')) }}</i>
        </button>
      </div>
      <div v-else class="role-picker-empty">{{ segmentCharacterFavoritesOnly ? '没有匹配的收藏角色' : projectCast.length ? '没有找到可添加的角色' : '项目暂未绑定角色' }}</div>
      <footer class="cost-modal__actions"><button class="cost-modal__cancel" :disabled="Boolean(savingSegmentCharacterId)" type="button" @click="closeSegmentCharacterPicker">关闭</button></footer>
    </section>
  </div>

  <div v-if="castPicker" class="cost-modal role-picker-modal">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="role-picker-title">
      <header><span>剧本角色 · {{ castPicker.extracted_name }}</span><button type="button" aria-label="关闭角色选择" @click="closeCastPicker"><StoryCloseIcon /></button></header>
      <div class="role-picker-heading">
        <h2 id="role-picker-title">选择角色</h2>
        <div class="role-picker-filters"><button class="asset-favorite-filter" type="button" :aria-pressed="castFavoritesOnly" @click="castFavoritesOnly = !castFavoritesOnly">收藏</button>
        <label class="role-picker-search"><span aria-hidden="true"></span><input v-model="castSearch" type="search" autocomplete="off" placeholder="搜索角色名称或描述" aria-label="搜索角色" /></label></div>
      </div>
      <div v-if="filteredCastVersions.length" class="role-picker-grid">
        <button v-for="version in filteredCastVersions" :key="version.id" :class="{ active: castPicker.character_version_id === version.id }" :disabled="Boolean(bindingCastId)" type="button" @click="selectCastVersion(version.id)">
          <span class="role-picker-image"><img v-if="characterReferenceUrl(version)" :src="characterReferenceUrl(version)" :alt="version.characterName" /><b v-else>{{ version.characterName.slice(0,1) }}</b></span>
          <span class="role-picker-copy"><strong>{{ version.characterName }}</strong><small>第 {{ version.version_no }} 版 · {{ roleLabel(version.role_type) }}</small><em>{{ version.description || '暂无角色描述' }}</em></span>
          <i>{{ castPicker.character_version_id === version.id ? '当前角色' : '选择' }}</i>
        </button>
      </div>
      <div v-else class="role-picker-empty">{{ castFavoritesOnly ? '没有匹配的收藏角色' : lockedVersions.length ? '没有找到匹配的角色' : '角色库暂无可用角色' }}</div>
      <footer class="cost-modal__actions"><button v-if="castPicker.character_version_id" class="role-picker-unbind" :disabled="Boolean(bindingCastId)" type="button" @click="selectCastVersion('')">取消绑定</button><button class="cost-modal__cancel" :disabled="Boolean(bindingCastId)" type="button" @click="closeCastPicker">关闭</button></footer>
    </section>
  </div>

  <StylePickerDialog
    v-if="stylePicker"
    :versions="styleVersions"
    :selected-id="project.active_style_version_id || ''"
    :profile="creatorProfile"
    :busy="bindingStyleVersionId !== null"
    @select="bindProjectStyle"
    @close="closeStylePicker"
  />

  <SceneGenerationModal v-if="sceneGenerator" :project-id="project.id" :scene-id="sceneGenerator.sceneId"
    :reference-version-id="sceneGenerator.referenceVersionId" :aspect-ratio="project.aspect_ratio" :initial-name="sceneGenerator.name"
    :initial-description="sceneGenerator.description" :initial-prompt="sceneGenerator.prompt" @close="sceneGenerator = null" @created="handleProjectSceneCreated" />
</template>
