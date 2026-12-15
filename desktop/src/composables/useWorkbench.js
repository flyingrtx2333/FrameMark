import { computed, reactive } from 'vue'
import { storyApi } from '@/api/story.js'
import { isFavorite, libraryFavoriteId } from '@/composables/assetFavorites.js'
import { shotNumbers } from '../../desktop/shot-numbers.mjs'

export function useWorkbench(context) {
  const state = reactive({
    data: /** @type {import('../../shared/types/studio').WorkbenchData} */ ({}), revision: 0, ready: false, busy: false, confirming: false, error: '', modal: '', menu: '',
    historyScope: 'shots', history: [], historyPreview: null, historyLoading: false,
    batchAssetKind: '', batchAssets: [], importRows: [], importFilename: '', importUndoId: '', selected: [], batchType: 'video',
    asset: null, assetKind: 'character', assetVariantName: '', assetName: '', assetPrompt: '', assetMedia: null,
    voiceTab: 'library', voiceSearch: '', voiceGender: '', voiceAge: '', voiceSelection: null,
    presetTab: '光影', presetSearch: '', presetSelection: [],
    imageEditor: null, filmEditor: false, fullPrompt: false, confirm: null,
    library: [], libraryFavorites: [], libraryFocus: null, libraryCategory: 'all', librarySearch: '', libraryScope: 'project', libraryOffset: 0, libraryTotal: 0,
    modelSearch: '', modelTab: 'all', modelName: '', resolution: '', duration: 8,
    sceneScope: '', pendingJobs: [], appearanceSelection: [],
  })
  let loadRequest = 0
  async function guard(action) {
    if (state.busy) return
    state.busy = true
    state.error = ''
    try { return await action() } catch (error) { if(error.message==='用户已取消')context.notice('生成已取消');else{state.error = error.message; context.error(error.message)} }
    finally { state.busy = false }
  }
  function attachDocument(result) {
    if (result.episode_id !== context.episode()?.id) return
    ++loadRequest
    state.data = result.data
    state.revision = result.revision
    state.ready = true
  }
  async function loadDocument() {
    const id = context.episode()?.id
    if (!id) return
    const request = ++loadRequest
    state.ready = false
    try {
      const result = await storyApi.workbench(id)
      if (request !== loadRequest) return
      attachDocument(result)
    } catch (error) { if (request === loadRequest) context.error(`工作台数据加载失败：${error.message}`) }
  }
  const props = computed(() => state.data.props || [])
  const cast = computed(() => context.episode()?.cast || [])
  const selectedAsset = computed(() => state.asset)
  const episodeId = () => context.episode().id
  const projectId = () => context.episode().project.id
  let saveQueue = Promise.resolve()
  async function persist(next = state.data, {filmOnly = false} = {}) {
    if (!state.ready) throw new Error('工作台数据尚未加载，请重试')
    const target = episodeId(), snapshot = JSON.parse(JSON.stringify(filmOnly ? next.film : next))
    state.data = next
    const operation = saveQueue.catch(() => {}).then(async () => {
      if (episodeId() !== target) throw new Error('已切换剧集，请返回原剧集完成保存')
      const result = filmOnly
        ? await storyApi.saveFilm(target, state.revision, snapshot)
        : await storyApi.saveWorkbench(target, { revision: state.revision, data: snapshot })
      if (episodeId() !== target) throw new Error('原剧集已保存，请返回查看')
      state.revision = Math.max(state.revision,result.revision)
      return result
    })
    saveQueue = operation
    return operation
  }

  function close() { if (!state.busy) { state.modal = ''; state.menu = ''; state.error = ''; state.confirm = null } }
  function toggleMenu(menu) { state.menu = state.menu === menu ? '' : menu }
  function ask(title, message, action, danger = false) { state.confirm = { title, message, action, danger }; state.menu = '' }
  async function confirm() {
    const action = state.confirm?.action
    if (!action || state.confirming) return
    state.confirming = true; state.error = ''
    try { await action(); if (!state.error) state.confirm = null } catch (error) { state.error = error.message; context.error(error.message) }
    finally { state.confirming = false }
  }
  async function downloadAsset() { await guard(async () => { const url=state.assetMedia?.url || state.asset?.face_url || state.asset?.url || state.asset?.selectedScene?.reference_url; if(!url)return; const blob=await storyApi.workbenchImageSource(episodeId(),url),local=URL.createObjectURL(blob),link=document.createElement('a');link.href=local;link.download=`${state.assetName||'素材'}.png`;link.click();setTimeout(()=>URL.revokeObjectURL(local),1000) }) }
  async function saveRevision(scope, label) { return storyApi.saveWorkbenchRevision(episodeId(), {scope,label}) }
  let historyRequest = 0
  async function openHistory(scope = 'shots') {
    const request = ++historyRequest
    state.historyScope = scope; state.modal = 'history'; state.menu = ''; state.history = []; state.historyPreview = null; state.historyLoading = true
    try {
      const result = await storyApi.workbenchHistory(episodeId(), scope)
      if (request === historyRequest) state.history = result.items || []
    } catch (error) { if (request === historyRequest) state.error = error.message }
    finally { if (request === historyRequest) state.historyLoading = false }
  }
  async function previewHistory(item) {
    const request = ++historyRequest
    state.historyPreview = null
    state.error = ''
    try {
      const detail = await storyApi.workbenchRevision(episodeId(), item.id)
      if (request !== historyRequest) return
      state.historyPreview = state.historyScope === 'script' ? {...detail, script:detail.content} : detail
    } catch (error) { if (request === historyRequest) state.error = error.message }
  }
  function restoreHistory(item) {
    ask('恢复历史版本', item.scene_layout ? '仅恢复分场和镜号，保留当前镜头内容和剪辑。' : '将当前内容替换为所选版本？当前分镜会先保存到历史版本。', async () => {
      await storyApi.restoreWorkbenchRevision(episodeId(), item.id); await context.reload(); await loadDocument(); state.modal = ''; context.notice('历史版本已恢复')
    })
  }
  async function previewImport(file) {
    if (!file) return
    await guard(async () => { const result = await storyApi.previewShotImport(episodeId(), file); state.importRows = result.rows; state.importFilename = file.name })
  }
  function importShots() {
    ask('导入分镜脚本', `将覆盖对应场次原有分镜，共 ${state.importRows.length} 个镜头。`, async () => {
      const result = await storyApi.importShots(episodeId(), state.importRows); state.importUndoId = result.undoRevisionId; await context.reload(); state.modal = ''; context.notice('分镜已导入，可撤销本次导入')
    })
  }
  async function undoImport() { await guard(async () => { await storyApi.restoreWorkbenchRevision(episodeId(), state.importUndoId); state.importUndoId = ''; await context.reload(); await loadDocument(); context.notice('已撤销导入') }) }
  function newEpisode() {
    state.assetName = ''; state.modal = 'episode'
  }
  async function createEpisode() { await guard(async () => { const result = await storyApi.createEpisode(projectId(), state.assetName.trim()); state.modal = ''; context.openEpisode(result.id) }) }
  async function copyShot(shot) { await guard(async () => { const result = await storyApi.copySegment(shot.id); await context.reload(); context.selectShot(result.id); state.menu = ''; context.notice('镜头已复制') }) }
  const shotLabels = computed(() => shotNumbers(context.episode()?.segments || []))
  function shotLabel(shot) {
    return shotLabels.value.get(shot.id) || `${shot.scene_order || 1}-${shot.segment_index || 1}`
  }
  function openAsset(kind, asset = null) {
    state.assetKind = kind; state.asset = kind === 'prop' && asset ? JSON.parse(JSON.stringify(asset)) : asset; state.assetVariantName = ''; state.assetName = asset?.extracted_name || asset?.name || asset?.location || ''
    state.assetPrompt = asset?.description || asset?.sceneDescription || asset?.prompt || ''
    state.assetMedia = null; state.modal = 'asset'; state.menu = ''; state.error = ''
  }
  function assetVariants() {
    const asset = state.asset
    if (!asset) return state.assetMedia ? [state.assetMedia] : []
    const items = state.assetKind === 'character' ? state.data.cast?.[asset.id]?.variants || [] : asset.variants || []
    const original = { id: asset.face_media_id || asset.mediaId || asset.selectedScene?.reference_media_id, sceneVersionId: asset.selectedScene?.id, sceneId: asset.selectedScene?.sceneId, url: asset.face_url || asset.url || asset.selectedScene?.reference_url, characterVersionId: asset.character_version_id, name: '当前素材', prompt: asset.description || asset.prompt || '', sourceVideoId: asset.sourceVideoId, sourceTimeSeconds: asset.sourceTimeSeconds }
    const values = [...items,original,state.assetMedia].filter(item => item?.url)
    return values.filter((item,index) => values.findIndex(value => value.url === item.url) === index)
  }
  function chooseAssetVariant(item) { state.assetMedia = item; state.assetVariantName = item.name || ''; if (item.prompt) state.assetPrompt = item.prompt }
  function editPropVariants(keepOnly = false) {
    if (state.assetKind !== 'prop' || state.busy) return
    const variants = assetVariants()
    const selectedUrl = state.assetMedia?.url || state.asset?.url
    const selected = variants.find(item => item.url === selectedUrl)
    if (!selected) return
    ask(keepOnly ? '仅保留此版本' : '删除此版本', '保存后从道具候选中移除，已有分镜和视频不变。', () => {
      const remaining = variants.filter(item => keepOnly ? item.url === selectedUrl : item.url !== selectedUrl)
      const current = keepOnly ? selected : remaining[0]
      state.asset = { ...(state.asset || { id: crypto.randomUUID() }), variants: remaining, mediaId: current?.id || null, url: current?.url || '',
        sourceVideoId: current?.sourceVideoId || null, sourceTimeSeconds: current?.sourceTimeSeconds ?? null }
      state.assetMedia = current || null
      state.assetVariantName = current?.name || ''
      state.assetPrompt = current?.prompt || state.assetPrompt
    }, true)
  }
  function newAssetVariant() { const original = assetVariants()[0]; state.assetMedia = original || null; state.assetVariantName = ''; state.assetPrompt = state.asset?.description || ''; }
  async function saveAsset() {
    await guard(async () => {
      const kind = state.assetKind, asset = state.asset
      const variants = assetVariants().filter(item => item.id || item.characterVersionId || item.sceneVersionId).map((item,index) => ({...item,name:item.name || `版本 ${index+1}`}))
      if (state.assetMedia) { const index=variants.findIndex(item=>item.url===state.assetMedia.url); if(index>=0) variants[index] = {...variants[index],prompt:state.assetPrompt,name:state.assetVariantName || variants[index].name} }
      if (!state.assetName.trim()) throw new Error('请填写素材名称')
      if (kind === 'character') {
        if (asset?.id) {
          await storyApi.renameProjectCast(projectId(), asset.id, state.assetName.trim(), state.assetPrompt)
          if (state.assetMedia?.characterVersionId) await storyApi.bindCast(projectId(),asset.id,state.assetMedia.characterVersionId)
          else if (state.assetMedia?.id) await storyApi.updateProjectCast(projectId(), asset.id, { faceMediaId: state.assetMedia.id })
          if (variants.length) { const next=JSON.parse(JSON.stringify(state.data));next.cast ||= {};next.cast[asset.id]={...next.cast[asset.id],variants};await persist(next) }
        } else await storyApi.createProjectCast(projectId(), { castName: state.assetName.trim(), description: state.assetPrompt, roleType: 'SUPPORTING', ...(state.assetMedia ? { faceMediaId: state.assetMedia.id } : {}) })
      } else if (kind === 'scene') {
        let selectedScene = asset?.selectedScene || null
        if (state.assetMedia?.sceneVersionId) {
          if (asset?.segments?.length) await storyApi.bindEpisodeSegmentScenes(episodeId(),asset.segments.map(item=>item.id),state.assetMedia.sceneVersionId)
          selectedScene={id:state.assetMedia.sceneVersionId,sceneId:state.assetMedia.sceneId,sceneName:state.assetName,reference_url:state.assetMedia.url}
        } else if (state.assetMedia) {
          const created = await storyApi.createLibraryScene({ name: state.assetName.trim(), description: state.assetPrompt, prompt: state.assetPrompt || state.assetName, referenceMediaId: state.assetMedia.id, source: 'UPLOAD', aspectRatio: context.episode().project.aspect_ratio })
          const version = created.versions?.[0] || created
          await storyApi.lockScene(version.id)
          if (asset?.segments?.length) await storyApi.bindEpisodeSegmentScenes(episodeId(), asset.segments.map(item => item.id), version.id)
          selectedScene = { id: version.id, sceneId: created.id, sceneName: state.assetName.trim(), reference_url: state.assetMedia.url }
        }
        const next = JSON.parse(JSON.stringify(state.data)); next.scenes ||= {}
        const key = asset?.sceneKey || `custom:${crypto.randomUUID()}`
        next.scenes[key] = { sceneKey: key, name: state.assetName.trim(), location: state.assetName.trim(), description: state.assetPrompt, selectedScene, variants, custom: asset?.custom || !asset }
        await persist(next)
      } else {
        const next = structuredClone(JSON.parse(JSON.stringify(state.data)))
        next.props ||= []
        const index = next.props.findIndex(item => item.id === asset?.id)
        const value = { ...(asset || { id: crypto.randomUUID() }), name: state.assetName.trim(), description: state.assetPrompt, variants, ...(state.assetMedia ? { mediaId: state.assetMedia.id, url: state.assetMedia.url, sourceVideoId: state.assetMedia.sourceVideoId || null, sourceTimeSeconds: state.assetMedia.sourceTimeSeconds ?? null } : {}) }
        if (index < 0) next.props.push(value); else next.props[index] = value
        await persist(next)
      }
      await context.reload(); state.modal = ''; context.notice('素材已保存')
    })
  }
  function removeAsset(kind, asset) {
    ask('删除素材', `确定删除“${asset.extracted_name || asset.name || asset.location}”？`, async () => {
      if (kind === 'character') await storyApi.deleteProjectCast(projectId(), asset.id)
      else if (kind === 'prop') { const next = JSON.parse(JSON.stringify(state.data)); next.props = (next.props || []).filter(item => item.id !== asset.id); for (const refs of Object.values(next.shotAssets || {})) refs.props = (refs.props || []).filter(id => id !== asset.id); await persist(next) }
      else {
        if (asset.segments?.length) await storyApi.bindEpisodeSegmentScenes(episodeId(), asset.segments.map(item => item.id), null)
        const next = JSON.parse(JSON.stringify(state.data)); next.scenes ||= {}; next.scenes[asset.sceneKey] = { ...next.scenes[asset.sceneKey], hidden: true }; await persist(next)
      }
      await context.reload(); context.notice('素材已删除')
    }, true)
  }
  async function uploadAsset(file) {
    if (!file) return
    await guard(async () => {
      const type = state.assetKind === 'character' ? 'character_face' : state.assetKind === 'scene' ? 'scene_reference' : 'segment_custom_reference'
      state.assetMedia = await storyApi.uploadMedia(file, type, projectId())
    })
  }
  async function generateAsset() {
      const job = await storyApi.workbenchMedia(episodeId(), { operation: 'image', name:state.assetName,prompt: state.assetPrompt, target: state.asset?.id || state.assetName, targetKind: state.assetKind, aspectRatio: context.episode().project.aspect_ratio, referenceVersionId:state.assetKind==='scene' ? state.asset?.selectedScene?.id : undefined,referenceMediaIds: state.assetMedia?.id ? [state.assetMedia.id] : [], idempotencyKey: crypto.randomUUID(), confirm: true })
      const result = await waitJob(job)
      state.assetMedia = result
  }
  async function waitJob(job) {
    const targetEpisode = context.episode()?.id
    state.pendingJobs.push(job)
    // The server accepted the job; release its submission confirmation so
    // progress and the separate cancellation confirmation stay usable.
    state.confirm = null
    state.confirming = false
    try {
      while (['PENDING', 'RUNNING'].includes(job.status)) {
        if (context.episode()?.id !== targetEpisode) throw new Error('已切换剧集，原剧集的任务仍在后台执行')
        await new Promise(resolve => setTimeout(resolve, 1200)); job = await storyApi.job(job.id)
        const index = state.pendingJobs.findIndex(item => item.id === job.id); if (index >= 0) state.pendingJobs[index] = job
      }
      if (context.episode()?.id !== targetEpisode) throw new Error('任务已完成，请返回原剧集查看结果')
      if (job.status === 'CANCELLED') throw new Error('用户已取消')
      if (job.status !== 'DONE') throw new Error(job.error_message || '素材处理失败')
      return job.result_json || {}
    } finally { state.pendingJobs = state.pendingJobs.filter(item => item.id !== job.id) }
  }
  function cancelPending(){
    const ids=state.pendingJobs.filter(item=>['PENDING','RUNNING'].includes(item.status)).map(item=>item.id),target=episodeId()
    state.confirm={title:'取消生成',message:'停止本次生成？已提交给模型的任务可能继续计费。',allowWhileBusy:true,action:async()=>{for(const id of ids)await storyApi.cancelWorkbenchMedia(target,id)}}
  }
  function openBatch(type = 'video') { state.batchType = type; state.selected = (context.episode()?.segments || []).filter(item => type === 'video' ? !item.video?.output_url : !item.frame_url).map(item => item.id); state.modal = 'batch'; state.menu = '' }
  function toggleSelection(id) { state.selected = state.selected.includes(id) ? state.selected.filter(item => item !== id) : [...state.selected, id] }
  async function openLibrary() {
    state.modal = 'library'; state.menu = ''; state.libraryFocus = null; state.libraryFavorites = []; state.libraryOffset = 0; state.libraryTotal = 0
    state.library = [
      ...cast.value.filter(item=>item.face_url).map(item=>({id:item.id,favorite_id:item.character_id,category:'character',sourceCategory:'project-character',media_type:'image',url:item.face_url,title:item.extracted_name,project_title:context.episode().project.title,owned:true})),
      ...props.value.filter(item=>item.mediaId&&item.url).map(item=>({...item,title:item.name,category:'prop',sourceCategory:'media',sourceId:item.mediaId,media_type:'image',project_title:context.episode().project.title,owned:true}))
    ]
    if (state.libraryScope === 'favorites') await loadLibraryFavorites()
    else await loadMoreLibrary()
  }
  async function selectLibraryScope(scope) {
    if (state.libraryScope === scope) return
    state.libraryScope = scope
    state.libraryFocus = null
    if (scope === 'favorites') await loadLibraryFavorites()
    else if (state.libraryOffset === 0) await loadMoreLibrary()
  }
  async function loadLibraryFavorites() {
    await guard(async () => {
      const target = episodeId()
      const items = (await storyApi.assets({ category: 'image-library' })).items
      if (target !== episodeId() || state.modal !== 'library') return
      state.libraryFavorites = items.filter(item => item.url && isFavorite(item.category, libraryFavoriteId(item)))
    })
  }
  async function loadMoreLibrary() {
    await guard(async () => {
      const target = episodeId()
      const [result, images] = await Promise.all([
        storyApi.assets({ limit: 48, offset: state.libraryOffset, category: 'all' }),
        storyApi.assets({ category: 'image-library' }),
      ])
      if(target!==episodeId()||state.modal!=='library')return
      const items=result.items || [],keys=new Set(state.library.map(item=>`${item.sourceCategory || item.category}:${item.id}`))
      state.library.push(...[...(images.items || []), ...items].filter(item=>item.media_type!=='video'&&item.url&&!keys.has(`${item.sourceCategory || item.category}:${item.id}`)))
      state.libraryOffset += items.length; state.libraryTotal = Number(result.total || state.libraryOffset)
    })
  }
  function propRefs(shot) { const ids = state.data.shotAssets?.[shot?.id]?.props || []; return props.value.filter(item => ids.includes(item.id)) }
  async function toggleProp(shot, prop) {
    await guard(async () => {
      const next = JSON.parse(JSON.stringify(state.data)); next.shotAssets ||= {}; next.shotAssets[shot.id] ||= { props: [] }
      const ids = next.shotAssets[shot.id].props || []
      next.shotAssets[shot.id].props = ids.includes(prop.id) ? ids.filter(id => id !== prop.id) : [...ids, prop.id]
      await persist(next)
    })
  }
  function openVoice(cast) { state.asset = cast; state.voiceTab = 'library'; state.modal = 'voice'; state.voiceSelection = state.data.voices?.[cast.id] || null }
  async function saveVoice() { await guard(async () => { const next = JSON.parse(JSON.stringify(state.data)); next.voices ||= {}; next.voices[state.asset.id] = state.voiceSelection; await persist(next); state.modal = ''; context.notice('角色音色已保存') }) }
  function openAppearances() {
    state.appearanceSelection = (context.episode()?.segments || []).filter(item=>(item.characters || []).some(character=>character.id===state.asset.id)).map(item=>item.id)
    state.modal = 'appearances'
  }
  function toggleAppearances(ids, selected) {
    const values=new Set(state.appearanceSelection)
    ids.forEach(id=>selected?values.add(id):values.delete(id));state.appearanceSelection=[...values]
  }
  async function saveAppearances() {
    await guard(async()=>{
      await saveQueue
      const target=episodeId(),result=await storyApi.saveWorkbenchAppearances(target,state.asset.id,{revision:state.revision,segmentIds:state.appearanceSelection})
      if(episodeId()!==target)return
      state.data=result.data;state.revision=result.revision
      await context.reload();state.modal='asset';context.notice('出镜场次已保存')
    })
  }
  async function cancelVideo(segmentId, videoId) {
    await guard(async () => {
      try {
        await storyApi.cancelVideo(projectId(), segmentId, videoId)
        context.notice('视频生成已取消')
      } finally {
        await context.reload()
      }
    })
  }
  async function mediaOperation(operation, shot, extra = {}) {
    await guard(async () => {
      const job = await storyApi.workbenchMedia(episodeId(), { operation, segmentId: shot.id, videoId: shot.video?.id, target: shot.id, idempotencyKey: crypto.randomUUID(), confirm: true, ...extra })
      const result = await waitJob(job); state.assetMedia = result; state.modal = 'mediaResult'
    })
  }
  async function applyMedia() { await guard(async () => { await storyApi.applyWorkbenchMedia(episodeId(), state.assetMedia.id); await context.reload(); state.modal = ''; context.notice('已应用处理结果，原视频保留在历史版本中') }) }
  return reactive(Object.assign(state, { cancelPending, openAppearances, toggleAppearances, saveAppearances, applyMedia, assetVariants, chooseAssetVariant, newAssetVariant, editPropVariants, props, cast, selectedAsset, guard, persist, loadDocument, attachDocument, close, toggleMenu, ask, confirmAction: confirm, downloadAsset, saveRevision, openHistory, previewHistory, restoreHistory, previewImport, importShots, undoImport, newEpisode, createEpisode, copyShot, shotLabel, openAsset, saveAsset, removeAsset, uploadAsset, generateAsset, waitJob, openBatch, toggleSelection, openLibrary, selectLibraryScope, loadLibraryFavorites, loadMoreLibrary, propRefs, toggleProp, openVoice, saveVoice, cancelVideo, mediaOperation }))
}
