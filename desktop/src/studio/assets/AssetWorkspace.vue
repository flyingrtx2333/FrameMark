<script setup>
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { defineAsyncComponent, inject } from 'vue'
import StorySelect from '@/components/StorySelect.vue'
import { sessionKey, catalogKey, libraryKey, scriptKey } from '@/studio/keys.js'

const WorkbenchMediaLibraryGrid = defineAsyncComponent(() => import('@/components/WorkbenchMediaLibraryGrid.vue'))
const WorkbenchAssetGrid = defineAsyncComponent(() => import('@/components/WorkbenchAssetGrid.vue'))
const { sceneFilter, projectCast, wb, segments, currentShot, episode, imagePreview, agentPanel } = inject(sessionKey)
const { sceneFilterOptions, assetTab, currentStyle } = inject(catalogKey)
const { workbenchScenes, filteredLibraryFrames, filteredLibraryVideos, isMediaLibraryTab,
  openWorkbenchAssetBatch, openWorkbenchImageEditor, libraryProjectOnly, libraryFavoritesOnly,
  librarySearch, libraryMediaLoading, libraryHasMore, moreLibraryMedia, referencingLibraryItem, referenceLibraryFrameToShot,
  locateLibraryShot, libraryVideoPreview, referenceLibraryVideoToShot, workbenchAssets,
  workbenchAssetKind } = inject(libraryKey)
const { generateCharacterImages } = inject(scriptKey)
</script>

<template>
  <header class="workbench-toolbar"><div class="workbench-toolbar-start"><StorySelect v-model="sceneFilter" :options="sceneFilterOptions" aria-label="筛选场次" /><nav class="workbench-asset-tabs" aria-label="资料库类型"><button v-for="tab in [{key:'characters',label:'角色',count:projectCast.length},{key:'scenes',label:'场景',count:workbenchScenes.length},{key:'props',label:'道具',count:wb.props.length},{key:'frames',label:'分镜图',count:assetTab==='frames' ? filteredLibraryFrames.length+(libraryHasMore?'+':'') : ''},{key:'videos',label:'分镜视频',count:assetTab==='videos' ? filteredLibraryVideos.length+(libraryHasMore?'+':'') : ''}]" :key="tab.key" :class="{ active: assetTab === tab.key }" type="button" @click="assetTab = tab.key"><span>{{ tab.label }}</span><small>{{ tab.count }}</small></button></nav></div><div class="workspace-header-actions"><template v-if="!isMediaLibraryTab"><button type="button" @click="wb.modal = 'reextract'" aria-label="↶ 重新提取"><WorkbenchIcon name="reset" /><span>重新提取</span></button><button type="button" @click="openWorkbenchAssetBatch" aria-label="☷ 批量生成"><WorkbenchIcon name="batch" /><span>批量生成</span></button><button type="button" @click="openWorkbenchImageEditor">画布编辑</button></template><template v-else><nav class="wb-tabs" aria-label="资料范围"><button :class="{ active: libraryProjectOnly }" type="button" @click="libraryProjectOnly = true">本项目</button><button :class="{ active: !libraryProjectOnly }" type="button" @click="libraryProjectOnly = false">全部项目</button></nav><button class="asset-favorite-filter" type="button" :aria-pressed="libraryFavoritesOnly" @click="libraryFavoritesOnly = !libraryFavoritesOnly">收藏</button>
        <input v-model="librarySearch" class="wb-library-search" type="search" :placeholder="assetTab === 'videos' ? '搜索镜头、模型或提示词' : '搜索镜头或场景'" aria-label="搜索资料库" /></template></div></header>
  <p v-if="!isMediaLibraryTab" class="workbench-style-label">● 风格：{{ currentStyle?.style_name || '未指定风格' }}</p>
  <WorkbenchMediaLibraryGrid v-if="assetTab === 'frames'" :wb="wb" kind="frame" :more="libraryHasMore" @more="moreLibraryMedia" :items="filteredLibraryFrames" :favorites-only="libraryFavoritesOnly"
    :shots="segments" :current-shot="currentShot" :episode-id="episode?.id || ''" :loading="libraryMediaLoading" :busy="referencingLibraryItem"
    @preview="item => imagePreview = { src: item.url, title: item.title || '分镜图', meta: item.location || item.project_title || '' }"
    @edit="item => wb.imageEditor = { asset: null, kind: 'scene', url: item.url, name: item.title || '分镜图' }"
    @reference="referenceLibraryFrameToShot" @locate="locateLibraryShot" />
  <WorkbenchMediaLibraryGrid v-else-if="assetTab === 'videos'" :wb="wb" kind="video" :more="libraryHasMore" @more="moreLibraryMedia" :items="filteredLibraryVideos" :favorites-only="libraryFavoritesOnly"
    :shots="segments" :current-shot="currentShot" :episode-id="episode?.id || ''" :loading="libraryMediaLoading" :busy="referencingLibraryItem"
    @preview="item => libraryVideoPreview = item"
    @reference="referenceLibraryVideoToShot" @locate="locateLibraryShot" />
  <WorkbenchAssetGrid v-else :wb="wb" :items="workbenchAssets" :kind="workbenchAssetKind"
    @generate-character="generateCharacterImages([$event])" :generation-busy="agentPanel?.shortcutBusy" @preview-look="look => imagePreview={src:look.face_url,title:look.name,meta:'角色三视图'}" />
</template>
