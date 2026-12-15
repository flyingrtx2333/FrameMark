// @ts-check
/** @import * as W from './types' */
import { computed } from 'vue'
import { storyApi } from '@/api/story.js'

/** @param {W.Session} session @param {W.DocumentActions['persist']} persist */
export function useAssetEditor({ state, context, episodeId, projectId, guard, ask }, persist) {
  const selectedAsset = computed(() => state.asset)

  /** @param {W.AssetKind} kind @param {W.Asset} [asset] */
  function openAsset(kind, asset = null) {
    state.assetKind = kind
    state.asset = asset
    state.assetVariantName = ''
    state.assetName = asset?.extracted_name || asset?.name || asset?.location || ''
    state.assetPrompt = asset?.description || asset?.sceneDescription || asset?.prompt || ''
    state.assetMedia = null
    state.modal = 'asset'
    state.menu = state.error = ''
  }

  /** @returns {W.Variant[]} */
  function assetVariants() {
    const asset = state.asset
    if (!asset) return state.assetMedia ? [state.assetMedia] : []
    const items = state.assetKind === 'character' ? state.data.cast?.[asset.id]?.variants : asset.variants
    const original = {
      id:asset.face_media_id || asset.mediaId || asset.selectedScene?.reference_media_id,
      sceneVersionId:asset.selectedScene?.id, sceneId:asset.selectedScene?.sceneId,
      url:asset.face_url || asset.url || asset.selectedScene?.reference_url,
      characterVersionId:asset.character_version_id, name:'当前素材', prompt:asset.description || asset.prompt || '',
      sourceVideoId:asset.sourceVideoId, sourceTimeSeconds:asset.sourceTimeSeconds,
    }
    const values = [...(items || []), original, state.assetMedia].filter(item => item?.url)
    return values.filter((item,index) => values.findIndex(value => value.url === item.url) === index)
  }

  /** @param {W.Variant} item */
  function chooseAssetVariant(item) {
    state.assetMedia = item
    state.assetVariantName = item.name || ''
    if (item.prompt) state.assetPrompt = item.prompt
  }

  function editPropVariants(keepOnly = false) {
    if (state.assetKind !== 'prop' || state.busy) return
    const variants = assetVariants()
    const selectedUrl = state.assetMedia?.url || state.asset?.url
    const selected = variants.find(item => item.url === selectedUrl)
    if (!selected) return
    ask(keepOnly ? '仅保留此版本' : '删除此版本', '保存后从道具候选中移除，已有分镜和视频不变。', () => {
      const remaining = variants.filter(item => keepOnly ? item.url === selectedUrl : item.url !== selectedUrl)
      const current = keepOnly ? selected : remaining[0]
      state.asset = { ...(state.asset || { id:crypto.randomUUID() }), variants:remaining,
        mediaId:current?.id || null, url:current?.url || '', sourceVideoId:current?.sourceVideoId || null,
        sourceTimeSeconds:current?.sourceTimeSeconds ?? null }
      state.assetMedia = current || null
      state.assetVariantName = current?.name || ''
      state.assetPrompt = current?.prompt || state.assetPrompt
    }, true)
  }

  function newAssetVariant() {
    state.assetMedia = assetVariants()[0] || null
    state.assetVariantName = ''
    state.assetPrompt = state.asset?.description || ''
  }

  /** @param {W.Variant[]} variants */
  async function saveCharacter(variants) {
    const id = state.asset?.id, media = state.assetMedia, project = projectId()
    const name = state.assetName.trim()
    if (!id) {
      await storyApi.createProjectCast(project, { castName:name, description:state.assetPrompt, roleType:'SUPPORTING',
        ...(media ? {faceMediaId:media.id} : {}) })
      return
    }
    await storyApi.renameProjectCast(project, id, name, state.assetPrompt)
    if (media?.characterVersionId) await storyApi.bindCast(project, id, media.characterVersionId)
    else if (media?.id) await storyApi.updateProjectCast(project, id, {faceMediaId:media.id})
    if (variants.length) {
      const { data } = state
      await persist({ ...data, cast:{ ...data.cast, [id]:{ ...data.cast?.[id], variants } } })
    }
  }

  /** @param {W.Variant[]} variants */
  async function saveScene(variants) {
    const { asset, assetMedia:media, assetPrompt:description } = state
    const name = state.assetName.trim()
    let selectedScene = asset?.selectedScene || null
    if (media) {
      let {sceneVersionId, sceneId} = media
      if (!sceneVersionId) {
        const created = await storyApi.createLibraryScene({ name, description, prompt:description || name,
          referenceMediaId:media.id, source:'UPLOAD', aspectRatio:context.episode().project.aspect_ratio })
        sceneId = created.id
        sceneVersionId = created.versions?.[0]?.id || created.id
        await storyApi.lockScene(sceneVersionId)
        context.invalidateScenes()
        // A save retry can reuse the already locked version.
        state.assetMedia = { ...media, sceneId, sceneVersionId }
      }
      if (asset?.segments?.length) context.applyChanges(await storyApi.bindEpisodeSegmentScenes(episodeId(), asset.segments.map(item => item.id), sceneVersionId))
      selectedScene = { id:sceneVersionId, sceneId, sceneName:name, reference_url:media.url }
    }
    const sceneKey = asset?.sceneKey || `custom:${crypto.randomUUID()}`
    const scene = { sceneKey, name, location:name, description, selectedScene, variants, custom:asset?.custom || !asset }
    await persist({ ...state.data, scenes:{ ...state.data.scenes, [sceneKey]:scene } })
  }

  /** @param {W.Variant[]} variants */
  async function saveProp(variants) {
    const { asset, assetMedia:media, data } = state
    const props = [...(data.props || [])]
    const index = props.findIndex(item => item.id === asset?.id)
    const value = { ...asset, id:asset?.id || crypto.randomUUID(), name:state.assetName.trim(),
      description:state.assetPrompt, variants, url:asset?.url || '',
      ...(media ? {mediaId:media.id, url:media.url, sourceVideoId:media.sourceVideoId || null,
        sourceTimeSeconds:media.sourceTimeSeconds ?? null} : {}) }
    if (index < 0) props.push(value)
    else props[index] = value
    await persist({ ...data, props })
  }

  async function saveAsset() {
    await guard(async () => {
      if (!state.assetName.trim()) throw new Error('请填写素材名称')
      const variants = assetVariants().filter(item => item.id || item.characterVersionId || item.sceneVersionId)
        .map((item,index) => {
          const name = item.name || `版本 ${index+1}`
          return state.assetMedia && item.url === state.assetMedia.url
            ? { ...item, prompt:state.assetPrompt, name:state.assetVariantName || name } : { ...item, name }
        })
      await ({ character:saveCharacter, scene:saveScene, prop:saveProp })[state.assetKind](variants)
      if (state.assetKind === 'character') await context.refreshCast(state.asset?.id)
      state.modal = ''
      context.notice('素材已保存')
    })
  }

  /** @param {W.AssetKind} kind @param {W.Asset} asset */
  function removeAsset(kind, asset) {
    ask('删除素材', `确定删除“${asset.extracted_name || asset.name || asset.location}”？`, async () => {
      if (kind === 'character') await storyApi.deleteProjectCast(projectId(), asset.id)
      else if (kind === 'prop') {
        const data = state.data, shotAssets = { ...data.shotAssets }
        for (const [id,refs] of Object.entries(shotAssets)) {
          if (refs.props?.includes(asset.id)) shotAssets[id] = { ...refs, props:refs.props.filter(key => key !== asset.id) }
        }
        await persist({ ...data, props:(data.props || []).filter(item => item.id !== asset.id), shotAssets })
      } else {
        if (asset.segments?.length) context.applyChanges(await storyApi.bindEpisodeSegmentScenes(episodeId(), asset.segments.map(item => item.id), null))
        const scenes = { ...state.data.scenes }
        scenes[asset.sceneKey] = { ...scenes[asset.sceneKey], hidden:true }
        await persist({ ...state.data, scenes })
      }
      if (kind === 'character') await context.refreshCast(asset.id)
      context.notice('素材已删除')
    }, true)
  }

  /** @param {File} file */
  async function uploadAsset(file) {
    if (!file) return
    await guard(async () => {
      const type = {character:'character_face',scene:'scene_reference',prop:'segment_custom_reference'}[state.assetKind]
      state.assetMedia = await storyApi.uploadMedia(file, type, projectId())
    })
  }

  async function downloadAsset() {
    await guard(async () => {
      const url = state.assetMedia?.url || state.asset?.face_url || state.asset?.url || state.asset?.selectedScene?.reference_url
      if (!url) return
      const blob = await storyApi.workbenchImageSource(episodeId(), url)
      const local = URL.createObjectURL(blob), link = document.createElement('a')
      link.href = local
      link.download = `${state.assetName || '素材'}.png`
      link.click()
      setTimeout(() => URL.revokeObjectURL(local),1000)
    })
  }

  return { selectedAsset, openAsset, assetVariants, chooseAssetVariant, editPropVariants, newAssetVariant,
    saveAsset, removeAsset, uploadAsset, downloadAsset }
}
