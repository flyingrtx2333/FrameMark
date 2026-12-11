<script setup>
import WorkbenchIcon from './WorkbenchIcon.vue'
import { ref } from 'vue'
const props = defineProps({ wb: { type: Object, required: true }, items: { type: Array, default: () => [] }, kind: { type: String, required: true }, generationBusy: Boolean })
const emit = defineEmits(['generate-character', 'preview-look'])
const upload = ref(null)
let uploadTarget = null
function name(item) { return item.extracted_name || item.name || item.location || '未命名素材' }
function url(item) { return item.face_url || item.url || item.selectedScene?.reference_url || '' }
function selectUpload(item) { props.wb.openAsset(props.kind, item); uploadTarget = item; upload.value.click() }
function selectCharacterFromLibrary(item) {
  const { wb } = props
  wb.openAsset('character', item)
  wb.libraryScope = 'all'
  wb.libraryCategory = 'character'
  wb.librarySearch = ''
  wb.openLibrary()
}
async function onUpload(event) {
  const file = event.target.files[0]
  if (!file || !uploadTarget) return
  await props.wb.uploadAsset(file)
  if (props.wb.assetMedia) await props.wb.saveAsset()
  event.target.value = ''
}
</script>
<template>
  <div class="wb-asset-grid"><input ref="upload" type="file" accept="image/jpeg,image/png,image/webp" hidden @change="onUpload" />
    <article v-for="item in items" :key="item.id || item.sceneKey" class="wb-asset-card">
      <div class="wb-asset-card-media" :class="{ 'is-empty': !url(item), 'is-character': kind === 'character' }">
        <button class="wb-asset-open" type="button" :aria-label="`编辑${name(item)}`" @click="wb.openAsset(kind, item)">
          <img v-if="url(item)" :src="url(item)" :alt="name(item)" /><span v-else>▧</span>
        </button>
        <button v-if="kind === 'character'" class="wb-character-library-button" type="button" title="从资产库选择"
          :aria-label="`为${name(item)}从资产库选择素材`" :disabled="wb.busy" @click="selectCharacterFromLibrary(item)">
          <WorkbenchIcon name="library" />
        </button>
        <div class="wb-asset-card-tools" data-wb-menu>
          <button v-if="kind === 'character' && item.role_type !== 'EXTRA'" type="button" :aria-label="`生成${name(item)}设定图`" :disabled="wb.busy || generationBusy" @click="emit('generate-character', item)"><WorkbenchIcon name="sparkles" /></button>
          <button v-if="url(item)" type="button" aria-label="图片编辑" @click="wb.imageEditor = { asset: item, kind, url: url(item), name: name(item) }"><WorkbenchIcon name="image" /></button>
          <button v-else-if="kind !== 'character'" type="button" :aria-label="`创作${name(item)}`" @click="wb.openAsset(kind, item)">✧</button>
          <button v-if="kind === 'character'" type="button" title="本地上传" :aria-label="`上传${name(item)}图片`" :disabled="wb.busy" @click="selectUpload(item)"><WorkbenchIcon name="upload" /></button>
          <button v-else type="button" :aria-label="`上传${name(item)}图片`" :aria-expanded="wb.menu === `asset-upload-${item.id || item.sceneKey}`" @click="wb.toggleMenu(`asset-upload-${item.id || item.sceneKey}`)"><WorkbenchIcon name="upload" /></button>
          <button class="wb-asset-delete" type="button" :aria-label="`删除${name(item)}`" @click="wb.removeAsset(kind, item)"><WorkbenchIcon name="trash" /></button>
          <div v-if="kind !== 'character' && wb.menu === `asset-upload-${item.id || item.sceneKey}`" class="wb-dropdown" role="menu">
            <button type="button" role="menuitem" @click="selectUpload(item)">⇧ 本地上传</button>
            <button type="button" role="menuitem" @click="wb.asset = item; wb.assetKind = kind; wb.openLibrary()">▱ 资产库</button>
          </div>
        </div>
      </div>
      <footer><div><span v-if="kind === 'character'" class="wb-role-label">{{ item.role_type === 'MAJOR' || item.role_type === 'PROTAGONIST' ? '主角' : item.role_type === 'EXTRA' ? '群演' : '配角' }}</span><strong>{{ name(item) }}</strong><button type="button" :aria-label="`编辑${name(item)}名称`" @click="wb.openAsset(kind, item)"><WorkbenchIcon name="edit" /></button></div><button v-if="kind === 'character'" class="wb-voice-trigger" type="button" @click="wb.openVoice(item)"><WorkbenchIcon name="mic" />{{ wb.data.voices?.[item.id]?.name ? `音色库 | ${wb.data.voices[item.id].name}` : '配置音色' }}</button></footer>
      <ul v-if="kind === 'character' && item.looks?.length" class="wb-character-looks" aria-label="角色造型">
        <li v-for="look in item.looks" :key="look.id">
          <button v-if="look.face_url" class="wb-character-look-preview" type="button"
            :aria-label="`查看${look.name}三视图`" @click="emit('preview-look',look)">
            <img :src="look.face_url" alt="" />
          </button>
          <span class="wb-character-look-name" :title="look.name">{{ look.name }}</span>
          <button type="button" :disabled="wb.busy || generationBusy" :aria-label="`生成${look.name}三视图`"
            @click="emit('generate-character',{...item,lookId:look.id,lookName:look.name})">
            <WorkbenchIcon name="sparkles" /><span v-if="!look.face_url">生成</span>
          </button>
        </li>
      </ul>
    </article>
    <button class="wb-add-asset" :aria-label="`添加${kind === 'character' ? '角色' : kind === 'scene' ? '场景' : '道具'}`" type="button" @click="wb.openAsset(kind)"><span>＋</span>添加{{ kind === 'character' ? '角色' : kind === 'scene' ? '场景' : '道具' }}</button>
  </div>
</template>
