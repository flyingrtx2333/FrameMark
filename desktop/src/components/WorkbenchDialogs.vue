<script setup>
import { shotNumbers } from '../../desktop/shot-numbers.mjs'
import WorkbenchIcon from './WorkbenchIcon.vue'
import AssetFavoriteButton from './AssetFavoriteButton.vue'
import { isFavorite, libraryFavoriteId } from '@/composables/assetFavorites.js'
import StoryLoading from './StoryLoading.vue'
import { computed, ref, watch } from 'vue'
import WorkbenchOverlay from './WorkbenchOverlay.vue'
import StorySelect from './StorySelect.vue'
import { shotPresets } from '@/utils/shotPresets.js'
import { videoModelOption } from '@/utils/labels.js'
import VideoModelMark from '@/components/VideoModelMark.vue'
const props = defineProps({ wb: { type: Object, required: true }, episode: { type: Object, required: true }, shot: { type: Object, default: null }, models: { type: Array, default: () => [] }, generationBusy: Boolean })
const emit = defineEmits(['reextract', 'batch', 'insert-preset', 'select-model', 'apply-media', 'select-library', 'generate-character'])
const libraryScopes = [
  { key: 'all', label: '素材库' }, { key: 'project', label: '项目素材' },
  { key: 'mine', label: '我的素材' }, { key: 'favorites', label: '收藏' },
]
const libraryCategories = [
  { key: 'all', label: '全部' }, { key: 'character', label: '角色' }, { key: 'scene', label: '场景' },
  { key: 'prop', label: '道具' }, { key: 'storyboard', label: '分镜图' },
]
const visibleLibrary = computed(() => {
  const { library, libraryFavorites, libraryScope, librarySearch, libraryCategory } = props.wb
  const query = librarySearch.trim().toLocaleLowerCase('zh-CN')
  return (libraryScope === 'favorites' ? libraryFavorites : library).filter(item =>
    (!query || item.title?.toLocaleLowerCase('zh-CN').includes(query))
    && (libraryScope !== 'favorites' || isFavorite(item.category, libraryFavoriteId(item)))
    && (libraryScope !== 'project' || item.project_title === props.episode.project.title)
    && (libraryScope !== 'mine' || item.owned)
    && (libraryCategory === 'all' || item.category === libraryCategory))
})
const uploadInput = ref(null)
const importInput = ref(null)
const presets = computed(() => (shotPresets[props.wb.presetTab] || []).filter(item => item[0].includes(props.wb.presetSearch)))
const assetUrl = computed(() => props.wb.assetMedia?.url || props.wb.asset?.url || props.wb.asset?.face_url || props.wb.asset?.selectedScene?.reference_url || '')
const assetVariants = computed(() => props.wb.assetVariants())
const kindName = computed(() => ({ character: '角色', scene: '场景', prop: '道具' })[props.wb.assetKind] || '素材')
const currentModels = computed(() => props.models.filter(item => `${item.display_name || item.model_name}`.toLowerCase().includes(props.wb.modelSearch.toLowerCase())))
const historyFilm = computed(() => props.wb.historyPreview?.workbench?.data?.film || props.wb.historyPreview?.data?.document?.data?.film)
const historySegments = computed(() => props.wb.historyPreview?.data?.segments || props.wb.historyPreview?.snapshot?.segments || [])
const historyLabels = computed(() => shotNumbers(historySegments.value))
const appearanceGroups = computed(() => Object.values(props.episode.segments.reduce((groups,item)=>{ const key=item.scene_order || 1; (groups[key] ||= {id:key,name:item.location || `第 ${key} 场`,ids:[]}).ids.push(item.id);return groups },{})))
const batchGroups = computed(() => {
  if (props.wb.batchType === 'asset') return [{ key: 'assets', name: '', items: props.wb.batchAssets }]
  const groups = new Map()
  for (const item of props.episode.segments) {
    const key = item.scene_key || item.scene_order || item.location || 'scene'
    if (!groups.has(key)) groups.set(key, { key, name: `场次${groups.size + 1}：${item.location || '未命名场景'}`, items: [] })
    groups.get(key).items.push(item)
  }
  return [...groups.values()]
})
const directorStyle = ref('通用风格')
const planMode = ref('duration')
const targetDuration = ref(0)
const speed = ref('标准')
const adaptive = ref(false)
watch(() => props.wb.modal, modal => {
  if (modal !== 'reextract') return
  targetDuration.value = Number(props.episode.project.target_duration_seconds || 60)
})
function onDrop(event, action) { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) action(file) }
function selectPreset(item) { const index = props.wb.presetSelection.findIndex(value => value[0] === item[0]); if (index >= 0) props.wb.presetSelection.splice(index, 1); else props.wb.presetSelection.push(item) }
</script>
<template>
  <WorkbenchOverlay v-if="wb.modal === 'episode'" title="新建剧集" width="440px" :busy="wb.busy" @close="wb.close"><label class="wb-field">剧集名称<input v-model="wb.assetName" autofocus maxlength="100" placeholder="输入剧集名称" @keydown.enter.prevent="wb.createEpisode" /><small class="wb-character-counter">{{ wb.assetName.length }} / 100</small></label><p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p><template #footer><button type="button" @click="wb.close">取消</button><button class="primary" type="button" :disabled="wb.busy || !wb.assetName.trim()" @click="wb.createEpisode">{{ wb.busy ? '创建中' : '创建剧集' }}</button></template></WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'reextract'" title="重新提取分镜脚本" width="760px" :busy="wb.busy" @close="wb.close"><div class="wb-reextract-content"><section class="wb-method-card active"><strong>AI 拆解分镜</strong><span>旧分镜将保存在历史版本。</span></section><section class="wb-setting-section"><header><strong>导演风格</strong></header><div class="wb-choice-grid"><button v-for="style in ['通用风格','古装宅斗','现代都市','现实年代']" :key="style" :class="{ active: directorStyle === style }" type="button" @click="directorStyle = style">{{ style }}</button></div></section><section class="wb-setting-section"><nav class="wb-tabs"><button :class="{ active: planMode === 'speed' }" type="button" @click="planMode = 'speed'">镜头速度</button><button :class="{ active: planMode === 'duration' }" type="button" @click="planMode = 'duration'">本集目标时长</button></nav><div v-if="planMode === 'duration'" class="wb-choice-grid"><button v-for="value in [0,120,180]" :key="value" :class="{ active: targetDuration === value }" type="button" @click="targetDuration = value">{{ value ? `${value / 60}分钟` : '自动规划' }}</button><input v-model.number="targetDuration" type="number" min="4" max="600" aria-label="自定义本集时长" /></div><div v-else class="wb-choice-grid"><button v-for="value in ['舒缓','标准','紧凑','快节奏']" :key="value" :class="{ active: speed === value }" type="button" @click="speed = value">{{ value }}</button></div></section><div class="wb-settings-columns"><section class="wb-setting-section"><strong>出片模型档</strong><span>{{ models[0]?.display_name || '通用档' }}</span></section><section class="wb-setting-section"><strong>镜头时长模式</strong><div class="wb-choice-grid"><button :class="{ active: !adaptive }" type="button" @click="adaptive = false">标准分镜</button><button :class="{ active: adaptive }" type="button" @click="adaptive = true">自适应分镜</button></div></section></div><p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p></div><template #footer><button type="button" @click="wb.close">取消</button><button class="primary" type="button" :disabled="wb.busy" @click="$emit('reextract', { directorStyle, targetDuration, speed, adaptive, planMode })">确认</button></template></WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'import'" title="导入分镜脚本" width="600px" :busy="wb.busy" @close="wb.close"><div class="wb-template-download"><WorkbenchIcon name="batch" /><div><strong>分镜导入模板</strong><small>镜号、时长、分镜脚本</small></div><a href="/api/story/workbench/import-template" download>↓ 下载模板</a></div><input ref="importInput" type="file" hidden accept=".xlsx,.xls" @change="wb.previewImport($event.target.files[0])" /><button class="wb-dropzone" type="button" :disabled="wb.busy" @click="importInput.click()" @dragover.prevent @drop="onDrop($event, wb.previewImport)"><WorkbenchIcon name="upload" /><strong>{{ wb.busy ? '正在读取分镜表…' : wb.importFilename || '拖拽 Excel 文件到此，或点击此区域选择' }}</strong><small>支持 .xlsx / .xls</small></button><div v-if="wb.importRows.length" class="wb-import-preview"><table><thead><tr><th>镜号</th><th>时长</th><th>分镜脚本</th></tr></thead><tbody><tr v-for="row in wb.importRows" :key="row.shot"><td>{{ row.shot }}</td><td>{{ row.duration }}s</td><td>{{ row.prompt }}</td></tr></tbody></table></div><ul class="wb-import-rules"><li>一行对应一条分镜，保留原文，不改写、不合并、不拆分。</li><li>镜号使用 1-1、2-3 格式，分别归入第 1、2 场。</li><li class="wb-consequence">导入会覆盖对应场次原有分镜，导入后可撤销。</li></ul><p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p><template v-if="wb.importRows.length" #footer><span>{{ wb.importRows.length }} 个镜头</span><button type="button" @click="wb.close">取消</button><button class="primary" type="button" :disabled="wb.busy" @click="wb.importShots">导入</button></template></WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'history'" :title="({script:'场次历史版本',shots:'分镜历史版本',film:'剪辑历史版本',assets:'素材历史版本',canvas:'画布历史版本'})[wb.historyScope]" kind="drawer" width="800px" @close="wb.close"><div v-if="wb.historyLoading" class="wb-empty" role="status">正在加载历史版本…</div><div v-else-if="!wb.history.length" class="wb-empty">暂无历史版本</div><div v-else class="wb-history-layout"><nav><button v-for="item in wb.history" :key="item.id" :class="{ active: wb.historyPreview?.id === item.id }" type="button" @click="wb.previewHistory(item)"><strong>{{ item.label || `第 ${item.version_no} 版` }}</strong><time>{{ new Date(item.created_at).toLocaleString('zh-CN') }}</time></button></nav><article v-if="wb.historyPreview"><pre v-if="wb.historyScope === 'script'">{{ wb.historyPreview.script }}</pre><div v-else-if="wb.historyScope==='film'" class="wb-revision-film"><strong>{{ historyFilm?.ratio || '默认画幅' }}</strong><p>{{ historyFilm?.text }}</p><ol><li v-for="(clip,index) in historyFilm?.clips || []" :key="clip.id">片段 {{ index+1 }} · {{ clip.start }}—{{ clip.end }} 秒</li></ol></div><div v-else class="wb-revision-shots"><section v-for="item in historySegments" :key="item.id"><strong>镜头 {{ historyLabels.get(item.id) }} · {{ item.duration_seconds }}s</strong><p>{{ item.video_prompt }}</p></section></div><button class="primary" type="button" @click="wb.restoreHistory(wb.historyPreview)">恢复此版本</button></article><div v-else class="wb-empty">选择一个历史版本</div></div><p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p></WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'batch'" :title="`批量生成${wb.batchType === 'asset' ? '素材' : wb.batchType === 'video' ? '视频' : wb.batchType === 'position' ? '站位图' : wb.batchType === 'frame' ? '分镜图' : '故事板'}`" width="660px" :busy="wb.busy" @close="wb.close"><header class="wb-selection-heading"><span>选择{{ wb.batchType === 'asset' ? '素材' : '镜头' }}（已选择 {{ wb.selected.length }} 个）</span><button type="button" @click="wb.selected = (wb.batchType === 'asset' ? wb.batchAssets : episode.segments).map(item => item.id || item.sceneKey)">全选</button><button type="button" @click="wb.selected = []">取消选择</button></header><div class="wb-batch-shots"><section v-for="group in batchGroups" :key="group.key"><h3 v-if="group.name">{{ group.name }}</h3><label v-for="item in group.items" :key="item.id || item.sceneKey"><input :checked="wb.selected.includes(item.id || item.sceneKey)" type="checkbox" @change="wb.toggleSelection(item.id || item.sceneKey)" /><strong>{{ wb.batchType === 'asset' ? (item.extracted_name || item.name || item.location) : `镜头 ${wb.shotLabel(item)}` }}</strong><small>{{ item.location }}</small><span>{{ (wb.batchType === 'asset' ? (item.face_url || item.url || item.selectedScene?.reference_url) : wb.batchType === 'video' ? item.video?.output_url : item.frame_url) ? '已生成' : '未生成' }}</span></label></section></div><p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p><template #footer><StorySelect v-if="wb.batchType === 'video'" v-model="wb.modelName" placeholder="沿用各镜头模型" :options="models.map(videoModelOption)" aria-label="批量生成模型" /><span>{{ wb.selected.length }} 个镜头</span><button v-if="wb.pendingJobs.length" type="button" @click="wb.cancelPending">取消生成</button><button class="primary" type="button" :disabled="wb.busy || !wb.selected.length || (wb.batchType === 'asset' && wb.batchAssetKind === 'character' && generationBusy)" @click="$emit('batch', wb.batchType)"><span>下一步</span><WorkbenchIcon name="upload" /></button></template></WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'asset'" :title="wb.assetName || `新增${kindName}`" kind="drawer"
    width="min(960px,80vw)" :busy="wb.busy" @close="wb.close">
    <template #heading>
      <button v-if="wb.pendingJobs.some(job => job.job_type !== 'CHARACTER_IMAGE')" type="button" @click="wb.cancelPending">取消生成</button>
      <button v-if="wb.assetKind === 'character' && wb.asset?.id" type="button" @click="wb.openAppearances">编辑出镜场次</button>
      <button v-if="assetUrl" type="button" :disabled="wb.busy" @click="wb.downloadAsset">下载</button>
      <button v-if="assetUrl" type="button" @click="wb.imageEditor = { asset: wb.asset, kind: wb.assetKind, url: assetUrl, name: wb.assetName }">图片编辑</button>
    </template>
    <div class="wb-asset-editor">
      <div class="wb-asset-image-layout" :class="{ 'is-empty': !assetUrl }">
        <div class="wb-asset-editor-preview">
          <img v-if="assetUrl" :src="assetUrl" :alt="wb.assetName" />
          <span v-else aria-hidden="true">▧</span>
          <button type="button" aria-label="上传素材图片" @click="uploadInput.click()">⇧</button>
        </div>
        <aside class="wb-asset-variants">
          <strong>素材版本</strong>
          <button type="button" @click="wb.newAssetVariant">＋ 新建{{ wb.assetKind === 'character' ? '造型' : wb.assetKind === 'scene' ? '视角' : '状态' }}</button>
          <div v-if="assetVariants.length" class="wb-asset-variant-list">
            <button v-for="(item, index) in assetVariants" :key="item.url" :class="{ active: assetUrl === item.url }"
              type="button" @click="wb.chooseAssetVariant(item)">
              <img :src="item.url" :alt="item.name || `版本 ${index + 1}`" />
              <span>{{ item.name || `版本 ${index + 1}` }}</span>
            </button>
          </div>
        </aside>
      </div>
      <div v-if="wb.assetKind === 'prop' && assetVariants.length" class="wb-prop-version-actions">
        <button type="button" :disabled="wb.busy || assetVariants.length < 2" @click="wb.editPropVariants(true)">仅保留此版本</button>
        <button type="button" :disabled="wb.busy" @click="wb.editPropVariants(false)">删除此版本</button>
      </div>
      <input ref="uploadInput" type="file" hidden accept="image/jpeg,image/png,image/webp" @change="wb.uploadAsset($event.target.files[0])" />
      <div class="wb-asset-editor-form">
        <label class="wb-field">{{ kindName }}名称<input v-model="wb.assetName" maxlength="100" /></label>
        <label class="wb-field">版本名称<input v-model="wb.assetVariantName" maxlength="100" placeholder="可选" /></label>
        <label class="wb-field wb-asset-description">{{ kindName }}描述
          <textarea v-model="wb.assetPrompt" rows="4" :placeholder="`描述${kindName}的外观、材质和细节`"></textarea>
        </label>
        <p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p>
      </div>
    </div>
    <template #footer>
      <div class="wb-asset-editor-actions">
        <button type="button" @click="wb.openLibrary">＋ 素材参考图</button>
        <button type="button" :disabled="!wb.assetPrompt.trim() || wb.busy || (wb.assetKind === 'character' && generationBusy)"
          @click="wb.assetKind === 'character' ? emit('generate-character') : wb.ask('生成素材图片', '将根据当前设定出图，费用由图像服务商结算。', wb.generateAsset)">{{ wb.busy ? '生成中…' : (wb.assetKind === 'character' ? '生成三视图' : '生成图片 ↑') }}</button>
      </div>
      <div class="wb-asset-editor-actions">
        <button type="button" @click="wb.close">取消</button>
        <button class="primary" type="button" :disabled="wb.busy || !wb.assetName.trim()" @click="wb.saveAsset">确认{{ kindName }}</button>
      </div>
    </template>
  </WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'appearances'" title="编辑出镜场次" width="760px" :busy="wb.busy" @close="wb.modal='asset'"><header class="wb-selection-heading"><strong>{{ wb.assetName }}</strong><button type="button" @click="wb.appearanceSelection=episode.segments.map(item=>item.id)">全选</button><button type="button" @click="wb.appearanceSelection=[]">清空</button></header><div class="wb-import-preview"><table><thead><tr><th>出镜剧集</th><th v-for="group in appearanceGroups" :key="group.id">第 {{ group.id }} 场</th></tr></thead><tbody><tr><th><label><input type="checkbox" :checked="!!episode.segments.length && wb.appearanceSelection.length===episode.segments.length" :indeterminate="wb.appearanceSelection.length>0 && wb.appearanceSelection.length<episode.segments.length" @change="wb.toggleAppearances(episode.segments.map(item=>item.id),$event.target.checked)" />{{ episode.title }}</label></th><td v-for="group in appearanceGroups" :key="group.id"><label><input type="checkbox" :checked="group.ids.every(id=>wb.appearanceSelection.includes(id))" :indeterminate="group.ids.some(id=>wb.appearanceSelection.includes(id)) && !group.ids.every(id=>wb.appearanceSelection.includes(id))" @change="wb.toggleAppearances(group.ids,$event.target.checked)" />{{ group.name }}</label></td></tr></tbody></table></div><p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p><template #footer><button type="button" @click="wb.modal='asset'">取消</button><button class="primary" type="button" :disabled="wb.busy" @click="wb.saveAppearances">确认</button></template></WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'library'" title="选择素材" width="1000px" @close="wb.close">
    <header class="wb-library-toolbar">
      <nav class="wb-tabs" aria-label="素材范围">
        <button v-for="item in libraryScopes" :key="item.key" :class="{ active: wb.libraryScope === item.key }"
          type="button" :aria-pressed="wb.libraryScope === item.key" :disabled="wb.busy"
          @click="wb.selectLibraryScope(item.key)">{{ item.label }}</button>
      </nav>
      <input v-model="wb.librarySearch" type="search" placeholder="搜索素材名称" aria-label="搜索素材名称" />
    </header>
    <nav v-if="!wb.libraryFocus" class="wb-library-categories" aria-label="素材类型">
      <button v-for="item in libraryCategories" :key="item.key" :class="{ active: wb.libraryCategory === item.key }"
        type="button" :aria-pressed="wb.libraryCategory === item.key" @click="wb.libraryCategory = item.key">{{ item.label }}</button>
    </nav>
    <template v-if="wb.libraryFocus">
      <button type="button" @click="wb.libraryFocus = null">← {{ wb.libraryFocus.title }}</button>
      <div class="wb-library-grid">
        <button v-for="item in wb.libraryFocus.variants" :key="item.id" type="button"
          @click="$emit('select-library', { ...wb.libraryFocus, variantId: item.id })">
          <img :src="item.url" :alt="item.title" /><strong>{{ item.title }}</strong>
        </button>
      </div>
    </template>
    <div v-else-if="visibleLibrary.length" class="wb-library-grid">
      <article v-for="item in visibleLibrary" :key="`${item.sourceCategory || item.category}:${item.id}`" class="asset-favorite-card">
        <button type="button" @click="item.variants?.length > 1 ? wb.libraryFocus = item : $emit('select-library', item)">
          <img :src="item.url" :alt="item.title" loading="lazy" />
          <strong>{{ item.title }}{{ item.variants?.length > 1 ? ` · ${item.variants.length}个素材` : '' }}</strong>
        </button>
        <AssetFavoriteButton v-if="['character', 'scene', 'storyboard'].includes(item.category)"
          :kind="item.category" :asset-id="libraryFavoriteId(item)" :title="item.title" />
      </article>
    </div>
    <div v-else-if="!wb.error" class="wb-empty">{{ wb.busy ? '正在加载素材…' : wb.libraryScope === 'favorites' ? '暂无匹配的收藏' : '暂无素材' }}</div>
    <p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}
      <button v-if="wb.libraryScope === 'favorites'" type="button" :disabled="wb.busy" @click="wb.loadLibraryFavorites">重试</button>
    </p>
    <template v-if="wb.libraryScope !== 'favorites' && !wb.libraryFocus && wb.libraryOffset < wb.libraryTotal" #footer>
      <button type="button" :disabled="wb.busy" @click="wb.loadMoreLibrary">{{ wb.busy ? '正在加载…' : '加载更多素材' }}</button>
    </template>
  </WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'presets'" title="镜头预设" width="1040px" @close="wb.close">
    <header class="wb-library-toolbar">
      <nav class="wb-tabs">
        <button v-for="tab in Object.keys(shotPresets)" :key="tab" :class="{ active: wb.presetTab === tab }"
          :aria-pressed="wb.presetTab === tab" type="button" @click="wb.presetTab = tab">{{ tab }}</button>
      </nav>
      <input v-model="wb.presetSearch" type="search" placeholder="搜索预设" aria-label="搜索预设" />
    </header>
    <div class="wb-preset-grid">
      <button v-for="item in presets" :key="item[2]" :aria-pressed="wb.presetSelection.some(value => value[0] === item[0])"
        :title="item[1]" type="button" @click="selectPreset(item)">
        <img :src="`/shot-presets/${item[2]}.gif`" alt="" width="384" height="216" loading="lazy" decoding="async" />
        <strong>{{ item[0] }}</strong>
      </button>
    </div>
    <template #footer>
      <span>已选 {{ wb.presetSelection.map(item => item[0]).join('、') || '暂未选择' }}</span>
      <button type="button" @click="wb.close">取消</button>
      <button class="primary" type="button" :disabled="!wb.presetSelection.length" @click="$emit('insert-preset', wb.presetSelection)">插入到提示词</button>
    </template>
  </WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'models'" title="视频模型" width="580px" @close="wb.close"><input v-model="wb.modelSearch" class="wb-model-search" type="search" placeholder="搜索模型" /><div class="wb-model-list"><button v-for="model in currentModels" :key="model.model_name" :class="{ active: wb.modelName === model.model_name }" type="button" @click="$emit('select-model', model)"><div><strong class="model-option-label"><VideoModelMark :model="model" /><span>{{ model.display_name || model.model_name }}</span></strong><small>{{ (model.resolutions || []).join(' / ') }}</small></div><i>{{ wb.modelName === model.model_name ? '✓' : '›' }}</i></button></div><div v-if="!currentModels.length" class="wb-empty">暂无匹配模型</div></WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.modal === 'mediaResult'" title="素材处理结果" width="800px" @close="wb.close"><div class="wb-media-result"><audio v-if="wb.assetMedia?.kind === 'audio' || wb.assetMedia?.mime_type?.startsWith('audio/')" :src="wb.assetMedia.url" controls></audio><video v-else :src="wb.assetMedia?.url" controls playsinline></video><a :href="wb.assetMedia?.url" target="_blank" rel="noopener" download>下载素材</a></div><template v-if="wb.assetMedia?.kind === 'video'" #footer><button type="button" @click="wb.close">关闭</button><button class="primary" type="button" :disabled="wb.busy" @click="wb.applyMedia">应用至当前镜头</button></template></WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.pendingJobs.length && !['asset','batch'].includes(wb.modal) && !wb.confirm" title="素材处理中" kind="loading" :busy="true"><StoryLoading :message="wb.pendingJobs[0]?.message || '正在处理素材…'" :progress="wb.pendingJobs.length === 1 ? wb.pendingJobs[0].progress : null" :jobs="wb.pendingJobs" :action-label="wb.pendingJobs.some(job => job.job_type === 'CHARACTER_IMAGE') ? '' : '取消生成'" @action="wb.cancelPending" /></WorkbenchOverlay>

  <WorkbenchOverlay v-if="wb.confirm" :title="wb.confirm.title" :busy="(wb.busy && !wb.confirm.allowWhileBusy) || wb.confirming" @close="wb.confirm = null"><p class="wb-confirm-message">{{ wb.confirm.message }}</p><p v-if="wb.error" class="wb-error" role="alert">{{ wb.error }}</p><template #footer><button type="button" :disabled="(wb.busy && !wb.confirm.allowWhileBusy) || wb.confirming" @click="wb.confirm = null">取消</button><button :class="wb.confirm.danger ? 'danger' : 'primary'" type="button" :disabled="(wb.busy && !wb.confirm.allowWhileBusy) || wb.confirming" @click="wb.confirmAction">{{ (wb.busy && !wb.confirm.allowWhileBusy) || wb.confirming ? '处理中…' : (wb.confirm.confirmLabel || '确认') }}</button></template></WorkbenchOverlay>
</template>
