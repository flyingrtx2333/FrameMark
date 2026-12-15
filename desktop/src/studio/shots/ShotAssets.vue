<script setup>
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { formatVideoEditSecond } from '@/composables/studio/useVideoHistoryAndEdit.js'
import { inject } from 'vue'
import { sessionKey, castKey, catalogKey, localKey, pickersKey, framesKey, stripKey, inputsKey, promptKey,
    shotsKey, assetsKey, statusKey } from '@/studio/keys.js'

const { currentShot, wb, imagePreview, segments, projectVideoStats } = inject(sessionKey)
const { openSegmentCharacterPicker, removePromptCharacterReference, shotLooks, openLookPicker } = inject(castKey)
const { savingSegmentCharacterId, sceneGroups } = inject(catalogKey)
const { useWorkbenchVoice } = inject(localKey)
const { shotImageTabLabel, shotImageTab, shotImageBusy, shotImageUrl, draggingShotImage, selectedShotImage,
  savingShotImageReference, shotImageUsageLabels, shotImageGenerateLabel, currentShotImages,
  extraShotImageReferences, selectedShotImageNumber } = inject(pickersKey)
const { chooseWorkbenchShotImage, openShotFrameLibrary, setShotImageReference, createWorkbenchShotImage,
  deleteWorkbenchShotFrame, currentShotImageTask, isWashingShotImage, pendingAddedShotImage } = inject(framesKey)
const { startShotImageDrag } = inject(stripKey)
const { selectedShotImageUsage, shotFrameReferenced, shotImageUsage } = inject(inputsKey)
const { addPromptReferenceImage } = inject(promptKey)
const { openFrameConfirmation } = inject(shotsKey)
const { openSegmentScenePicker, processShotScene } = inject(assetsKey)
const { projectPlannedSeconds, projectYieldLabel } = inject(statusKey)
</script>

<template>
  <aside v-if="currentShot" class="workbench-shot-assets"><h2>镜头号 {{ wb.shotLabel(currentShot) }}</h2><section><header><h3>出镜角色</h3><button type="button" aria-label="添加出镜角色" @click="openSegmentCharacterPicker(currentShot)"><WorkbenchIcon name="plus" /></button></header>
              <article v-for="character in currentShot.characters || []" :key="character.id" class="wb-shot-character">
                <img v-if="character.face_url" :src="character.face_url" alt="" />
                <b v-else>{{ (character.extracted_name || '角').slice(0,1) }}</b>
                <button class="wb-shot-character-name" type="button" :title="character.extracted_name" @click="openSegmentCharacterPicker(currentShot)">
                  <span>{{ character.extracted_name }}</span><WorkbenchIcon name="chevron" />
                </button>
                <button class="wb-shot-character-remove" type="button" :aria-label="`移除${character.extracted_name}`" @click="removePromptCharacterReference(currentShot, character)"><WorkbenchIcon name="trash" /></button>
                <button v-if="shotLooks[character.id]" class="wb-shot-look" type="button" aria-haspopup="dialog"
                  :aria-label="shotLooks[character.id].label" :title="shotLooks[character.id].label"
                  :disabled="Boolean(savingSegmentCharacterId)" @click="openLookPicker(character)">
                  <WorkbenchIcon name="library" /><span>{{ shotLooks[character.id].selected?.name || '选择造型' }}</span><WorkbenchIcon name="chevron" />
                </button>
                <button class="wb-shot-character-voice" type="button" @click="wb.openVoice(character)"><WorkbenchIcon name="play" /><span>{{ wb.data.voices?.[character.id]?.name || '选择音色' }}</span></button>
                <button v-if="wb.data.voices?.[character.id]?.url" class="wb-shot-character-audio" type="button" @click="useWorkbenchVoice(currentShot,character)">{{ wb.data.shotAssets?.[currentShot.id]?.voiceIds?.includes(character.id) ? '已引用音频' : '引用音频' }}</button>
              </article>
              <button v-if="!currentShot.characters?.length" type="button" @click="openSegmentCharacterPicker(currentShot)">选择角色</button></section>
              <section class="wb-shot-previz-card">
                <header>
                  <h3>{{ shotImageTabLabel }}</h3>
                  <div class="wb-menu-wrap wb-shot-image-header-actions" data-wb-menu
                    @keydown.esc.stop="$event.currentTarget.querySelector('[aria-expanded=true]')?.focus(); wb.menu = ''">
                    <button v-if="shotImageTab === 'frame'" class="wb-shot-image-add" type="button" aria-label="新增分镜图"
                      aria-haspopup="menu" :aria-expanded="wb.menu === 'add-shot-image'" :disabled="shotImageBusy"
                      @click="wb.toggleMenu('add-shot-image')"><WorkbenchIcon name="plus" /><span>新增</span></button>
                    <div v-if="shotImageTab === 'frame' && wb.menu === 'add-shot-image'" class="wb-menu" role="menu" aria-label="新增分镜图">
                      <button type="button" role="menuitem" :disabled="shotImageBusy" @click="wb.menu = ''; chooseWorkbenchShotImage(currentShot, 'frame')">上传图片</button>
                      <button type="button" role="menuitem" :disabled="shotImageBusy" @click="wb.menu = ''; openShotFrameLibrary(currentShot)">从资产库添加</button>
                    </div>
                    <button type="button" aria-label="更多分镜图片" aria-haspopup="menu" :aria-expanded="wb.menu === 'shot-images'" @click="wb.toggleMenu('shot-images')">···</button>
                    <div v-if="wb.menu === 'shot-images'" class="wb-menu" role="menu">
                      <button type="button" role="menuitem" @click="shotImageTab = shotImageTab === 'frame' ? 'position' : 'frame'; wb.menu = ''">
                        {{ shotImageTab === 'frame' ? '站位图' : '返回分镜图' }}
                      </button>
                    </div>
                  </div>
                </header>
                <div class="wb-shot-previz">
                  <button class="wb-shot-previz-preview" type="button" :aria-label="`查看${shotImageTabLabel}`" :disabled="!shotImageUrl"
                    :draggable="shotImageTab === 'frame' && Boolean(shotImageUrl) && !shotImageBusy"
                    :title="shotImageTab === 'frame' && shotImageUrl ? '拖到提示词引用分镜图' : undefined"
                    @dragstart="startShotImageDrag" @dragend="draggingShotImage = false"
                    @click="imagePreview = { src: shotImageUrl, title: shotImageTabLabel }">
                    <img v-if="shotImageUrl" :src="shotImageUrl" :alt="shotImageTabLabel" draggable="false" />
                  </button>
                  <button v-if="shotImageTab === 'frame' && selectedShotImage" type="button"
                    class="wb-shot-image-usage wb-shot-image-reference" :data-usage="selectedShotImageUsage"
                    :aria-pressed="selectedShotImageUsage !== 'preview'" aria-label="引用分镜图"
                    :title="selectedShotImageUsage === 'preview' ? '引用分镜图' : '取消引用分镜图'"
                    :disabled="shotImageBusy || Boolean(savingShotImageReference)"
                    @click="setShotImageReference(currentShot, selectedShotImageUsage === 'preview', selectedShotImage.number)">
                    {{ selectedShotImageUsage === 'preview' ? '引用分镜图' : shotImageUsageLabels[selectedShotImageUsage] }}
                  </button>
                  <div class="wb-shot-previz-actions" :class="{ 'is-frame': shotImageTab === 'frame' }">
                    <button v-if="shotImageTab === 'frame'" type="button" aria-label="从库里添加" title="从库里添加"
                      :disabled="shotImageBusy" @click="openShotFrameLibrary(currentShot)"><WorkbenchIcon name="image" /></button>
                    <button type="button" :aria-label="shotImageGenerateLabel" :title="shotImageGenerateLabel"
                      :disabled="shotImageBusy" @click="createWorkbenchShotImage"><WorkbenchIcon :name="shotImageTab === 'frame' ? 'sparkles' : 'image'" /></button>
                    <button type="button" :aria-label="`上传${shotImageTabLabel}`" :title="`上传${shotImageTabLabel}`"
                      :disabled="shotImageBusy" @click="chooseWorkbenchShotImage(currentShot, shotImageTab)"><WorkbenchIcon name="upload" /></button>
                    <button v-if="shotImageTab === 'frame'" type="button" aria-label="删除分镜图" title="删除分镜图"
                      :disabled="shotImageBusy || !shotImageUrl" @click="deleteWorkbenchShotFrame(currentShot)"><WorkbenchIcon name="trash" /></button>
                  </div>
                </div>
                <div v-if="shotImageTab === 'frame' && (currentShotImages.length > 1 || selectedShotImage?.number > 1 || currentShotImageTask)" class="wb-shot-image-strip" role="group" aria-label="分镜图列表">
                  <button v-for="image in currentShotImages" :key="image.number" type="button"
                    :aria-label="`查看分镜图 ${image.number}`" :aria-pressed="image.number === selectedShotImage.number"
                    :aria-busy="isWashingShotImage(image.number)"
                    :data-reference="image.number === 1 ? shotFrameReferenced : extraShotImageReferences(currentShot).some(item => item.media_id === image.media_id)"
                    @click="selectedShotImageNumber = image.number">
                    <img :src="image.url" alt="" loading="lazy" draggable="false" />
                    <i v-if="isWashingShotImage(image.number)" class="prompt-reference-card__spinner" aria-hidden="true"></i>
                    <span>{{ image.number }}</span>
                  </button>
                  <button v-if="pendingAddedShotImage" type="button" disabled aria-busy="true" :aria-label="`分镜图 ${pendingAddedShotImage.number} 生成中`">
                    <i class="prompt-reference-card__spinner" aria-hidden="true"></i>
                    <span>{{ pendingAddedShotImage.number }}</span>
                  </button>
                </div>
              </section><section><header><h3>分镜道具</h3><button type="button" aria-label="添加分镜道具" @click="wb.toggleMenu('props')"><WorkbenchIcon name="plus" /></button></header><div v-if="wb.menu === 'props'" class="wb-prop-picker"><button v-for="item in wb.props" :key="item.id" :class="{ active: wb.propRefs(currentShot).some(value => value.id === item.id) }" type="button" @click="wb.toggleProp(currentShot,item)">{{ item.name }}</button><button type="button" @click="wb.openAsset('prop')">＋ 新建道具</button></div><article v-for="item in wb.propRefs(currentShot)" :key="item.id"><img v-if="item.url" :src="item.url" alt="" /><span>{{ item.name }}</span><button type="button" :aria-label="`移除${item.name}`" @click="wb.toggleProp(currentShot,item)"><StoryCloseIcon /></button></article></section><section class="wb-other-references"><header><h3>其他关联</h3></header><div><button type="button" @click="addPromptReferenceImage(currentShot)"><WorkbenchIcon name="plus" /><span>上传</span></button><button type="button" @click="openFrameConfirmation(currentShot)"><WorkbenchIcon name="plus" /><span>创作</span></button></div></section>
              <section :class="{ 'is-empty-binding': !currentShot.scene?.reference_url }">
                <header><h3>分镜场景</h3><button type="button" aria-label="选择分镜场景" @click="openSegmentScenePicker(currentShot)"><WorkbenchIcon name="plus" /></button></header>
                <template v-if="currentShot.scene?.reference_url">
                  <div class="wb-shot-scene-preview">
                    <button class="workbench-scene-image" type="button" aria-label="更换分镜场景图" @click="openSegmentScenePicker(currentShot)"><img :src="currentShot.scene.reference_url" alt="" /></button>
                    <span v-if="shotImageUsage.scene" class="wb-shot-image-usage" :data-usage="shotImageUsage.scene">{{ shotImageUsageLabels[shotImageUsage.scene] }}</span>
                  </div>
                  <strong>{{ currentShot.location }}</strong>
                  <button type="button" @click="openSegmentScenePicker(currentShot)">更换场景</button>
                  <button type="button" @click="processShotScene(currentShot)">AI 处理场景</button>
                </template>
              </section>
              <section class="wb-project-video-stats" aria-label="项目视频统计">
                <header><h3>项目视频统计</h3></header>
                <dl>
                  <div><dt>场次</dt><dd>{{ sceneGroups.length }} 个</dd></div>
                  <div><dt>镜头</dt><dd>{{ segments.length }} 个</dd></div>
                  <div><dt>累计生成</dt><dd>{{ projectVideoStats.count }} 次</dd></div>
                  <div><dt>累计时长</dt><dd>{{ formatVideoEditSecond(projectVideoStats.durationSeconds) }} 秒</dd></div>
                  <div><dt>设计总时长</dt><dd>{{ formatVideoEditSecond(projectPlannedSeconds) }} 秒</dd></div>
                  <div title="已出片镜头的设计时长 ÷ 累计生成时长"><dt>出片率</dt><dd>{{ projectYieldLabel }}</dd></div>
                </dl>
              </section></aside>
</template>
