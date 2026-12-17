// @ts-check
/** @import * as T from '@/studio/ports' */
import { characterReferenceUrl } from '../../../desktop/character-reference.mjs'
import { computed } from 'vue'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'script' | 'pickers' | 'roles'>} deps */
export function useVideoInputs({ session, drafts, script, pickers, roles }) {
  const { currentShot, wb } = session
  const { segmentSettings, modelForSegment, supportsFrameInputs, usesCompshareH3Direct, usesCloudVideo,
    segmentReferenceCharacters, characterReferenceCount, segmentDrafts, hasNamedCharacters } = drafts
  const { extraShotImageReferences, shotImageKey, selectedShotImage, promptPreviousFrameReferences } = pickers
  const { frameRoleActive, hasSelectedPreviousFrame, promptFrameInput } = roles
  const { aiInstruction } = script

  const shotImageUsage = computed(() => {
    const shot = currentShot.value
    const settings = shot && segmentSettings.value[shot.id]
    const model = settings && modelForSegment(shot.id)
    if (!model) return {}
    if (supportsFrameInputs(settings) && settings.continuityMode === 'STRICT_FIRST_FRAME' && settings.firstFrameUrl) {
      /** @param {string} key */
      const role = key => settings.firstFrameKey === key ? 'first'
        : settings.lastFrameKey === key && settings.lastFrameUrl ? 'last' : 'preview'
      return { scene: role('scene'), frame: role('current') }
    }
    const request = videoRequestSettings(shot, settings)
    const sceneUrl = shot.scene?.reference_url
    if (['local-h3','compshare','autodl','vgenv'].includes(model.provider_key) && !usesCompshareH3Direct(settings) && sceneUrl && sceneUrl === shot.frame_url
      && !shot.comic_source_asset_id) {
      return { scene: request.useCurrentFrame && request.useSceneReference ? 'shared' : 'preview',
        frame: request.useCurrentFrame ? 'reference' : 'preview' }
    }
    const directUrls = usesCompshareH3Direct(settings) ? directReferenceImageUrls(shot, settings) : null
    /** @param {boolean} enabled @param {string} url */
    const usage = (enabled, url) => enabled && (!directUrls || directUrls.includes(url)) ? 'reference' : 'preview'
    return {
      scene: usage(request.useSceneReference, sceneUrl),
      frame: usage(request.useCurrentFrame, shot.frame_url),
    }
  })

  const shotFrameReferenced = computed(() => ['reference','first','last'].includes(shotImageUsage.value.frame))
  const showingShotFrameChoices = computed(() => {
    const settings = segmentSettings.value[currentShot.value?.id]
    return supportsFrameInputs(settings) && settings?.continuityMode === 'STRICT_FIRST_FRAME' && Boolean(settings.firstFrameUrl)
  })
  const promptExtraImageCards = computed(() => {
    const shot = currentShot.value
    const settings = segmentSettings.value[shot?.id]
    if (!showingShotFrameChoices.value) return extraShotImageReferences(shot)
    return (shot?.shot_images || []).filter(image => settings.shotImageReferenceIds?.includes(image.media_id)
      || [settings.firstFrameKey, settings.lastFrameKey].includes(shotImageKey(image)))
  })
  const shotSceneReferenced = computed(() => Boolean(currentShot.value?.scene?.reference_url)
    && (segmentSettings.value[currentShot.value.id]?.useSceneReference
      || ['reference', 'shared', 'first', 'last'].includes(shotImageUsage.value.scene)))
  const shotCharacterReferences = computed(() => {
    const shot = currentShot.value
    // Keep selected assets visible when frame mode temporarily excludes them from the request.
    return shot ? promptReferenceCharacters(shot, { ...segmentSettings.value[shot.id], continuityMode: 'REFERENCE' }) : []
  })
  const selectedShotImageUsage = computed(() => {
    const image = selectedShotImage.value
    if (!image) return ''
    if (image.number === 1) return shotImageUsage.value.frame || 'preview'
    if (showingShotFrameChoices.value) {
      return frameRoleActive(currentShot.value, shotImageKey(image), 'first_frame') ? 'first'
        : frameRoleActive(currentShot.value, shotImageKey(image), 'last_frame') ? 'last' : 'preview'
    }
    return extraShotImageReferences(currentShot.value).some(item => item.media_id === image.media_id) ? 'reference' : 'preview'
  })

  /** @param {T.Shot} segment @param {T.Cast} character */
  function promptCharacterUrl(segment, character, settings = segmentSettings.value[segment.id]) {
    const h3 = usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3'
    return (h3 && character.video_identity_url) || characterReferenceUrl(character)
  }

  /** @param {T.Shot} segment */
  function hasPromptReferenceMaterial(segment) {
    const settings = segmentSettings.value[segment.id]
    return Boolean(
      promptPreviousFrameReferences(segment).length
      || detachedFrameInputs(segment).length
      || settings?.useCurrentFrame
      || extraShotImageReferences(segment, settings).length
      || (settings?.useCustomReference && settings?.customReferenceUrl)
      || usesSceneImage(segment, settings)
      || (settings?.useVideoReference && settings?.videoReferenceUrl),
    )
  }

  /** @param {T.Shot} segment @param {T.Settings} settings */
  function usesSceneImage(segment, settings) {
    const url = segment.scene?.reference_url
    const provider = modelForSegment(segment.id)?.provider_key
    return Boolean(settings?.useSceneReference && url && (segment.comic_source_asset_id
      || url !== segment.frame_url || usesCompshareH3Direct(settings) || !['local-h3','compshare','autodl','vgenv'].includes(provider)))
  }

  /** @param {T.Shot} segment */
  function promptReferenceCharacters(segment, settings = segmentSettings.value[segment.id]) {
    const canMixFrame = usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3'
    if (!settings?.useCharacterReferences || settings.continuityMode === 'STRICT_FIRST_FRAME' || (settings.useCurrentFrame && !canMixFrame)) return []
    if (usesCompshareH3Direct(settings)) return directReferenceCharacters(segment)
    if (usesCloudVideo(settings)) return (segment.characters || []).filter(item=>item.role_type!=='EXTRA' && characterReferenceUrl(item))
    return segmentReferenceCharacters(segment)
  }

  /** @param {T.Shot} segment */
  function promptImageReferenceDescriptors(segment, settings = segmentSettings.value[segment.id]) {
    if (!settings) return []
    const localH3 = modelForSegment(segment.id)?.provider_key === 'local-h3'
    if (localH3 || (usesCloudVideo(settings) && settings.continuityMode !== 'STRICT_FIRST_FRAME')) {
      const frames = promptPreviousFrameReferences(segment, settings)
        .filter(frame => !localH3 || !frame.defaultTail)
        .map(frame => ({key:`previous:${frame.id}`,url:frame.url}))
      const current = settings.useCurrentFrame ? [{key:'current',url:segment.frame_url}] : []
      const extras = extraShotImageReferences(segment, settings).map(image => ({key:shotImageKey(image),url:image.url}))
      const cast = promptReferenceCharacters(segment, settings)
        .map(character => ({key:`character:${character.id}`,url:promptCharacterUrl(segment, character, settings)}))
      const scene = usesSceneImage(segment, settings) ? [{key:'scene',url:segment.scene.reference_url}] : []
      const custom = settings.useCustomReference && settings.customReferenceAssetId ? [{key:'custom',url:settings.customReferenceUrl}] : []
      const ordered = !localH3 ? [...cast,...scene,...custom,...current,...frames,...extras] : segment.comic_source_asset_id
        ? [...frames,...current,...cast,...scene,...extras,...custom]
        : [...frames,...current,...scene,...cast,...extras,...custom]
      for (const prop of wb.propRefs(segment)) ordered.push({ key:'prop:' + prop.id, url:prop.url })
      const pictures = new Map()
      return ordered.filter(item=>item.url).map(({key,url})=>{
        const picture = pictures.get(url)
        if (picture) return {key, count:0, picture}
        pictures.set(url, pictures.size + 1)
        return {key, count:1, picture:pictures.size}
      })
    }
    /** @type {Array<{key:string, count:number, picture?:number}>} */
    const descriptors = []
    if (settings.continuityMode === 'STRICT_FIRST_FRAME'
      && supportsFrameInputs(settings)
      && settings.firstFrameKey
      && settings.firstFrameUrl) {
      descriptors.push({ key: settings.firstFrameKey, count: 1 })
      if (settings.lastFrameKey && settings.lastFrameUrl) descriptors.push({ key: settings.lastFrameKey, count: 1 })
      return descriptors
    }
    const previousFrames = promptPreviousFrameReferences(segment)
    if (previousFrames.length) {
      previousFrames.forEach((frame) => descriptors.push({ key: `previous:${frame.id}`, count: 1 }))
      if (settings.continuityMode === 'STRICT_FIRST_FRAME') return descriptors
    }
    if (settings.useCurrentFrame) {
      descriptors.push({ key: 'current', count: 1 })
      if (!usesCompshareH3Direct(settings)) return descriptors
    }
    if (settings.useCustomReference && settings.customReferenceUrl) descriptors.push({ key: 'custom', count: 1 })
    if (settings.useSceneReference && segment.scene?.reference_url) descriptors.push({ key: 'scene', count: 1 })
    promptReferenceCharacters(segment).forEach((character) => {
      descriptors.push({
        key: `character:${character.id}`,
        count: usesCompshareH3Direct(settings) ? 1 : Math.max(1, characterReferenceCount(character, settings.modelName)),
      })
    })
    for (const prop of wb.propRefs(segment)) {
      if (prop.url) descriptors.push({ key:'prop:' + prop.id, count:1 })
    }
    return descriptors
  }

  /** @param {T.Shot} segment */
  function detachedFrameInputs(segment) {
    const settings = segmentSettings.value[segment.id]
    if (!supportsFrameInputs(settings) || settings.continuityMode !== 'STRICT_FIRST_FRAME') return []
    const visible = new Map(promptPreviousFrameReferences(segment).map((frame) => [`previous:${frame.id}`, frame.url]))
    if (settings.useCurrentFrame || shotFrameReferenced.value) visible.set('current', segment.frame_url)
    for (const image of promptExtraImageCards.value) visible.set(shotImageKey(image), image.url)
    if (shotSceneReferenced.value) visible.set('scene', segment.scene?.reference_url)
    if (settings.useCustomReference) visible.set('custom', settings.customReferenceUrl)
    return [
      { key: settings.firstFrameKey, url: settings.firstFrameUrl, role: 'first_frame', label: '首帧画面' },
      { key: settings.lastFrameKey, url: settings.lastFrameUrl, role: 'last_frame', label: '尾帧画面' },
    ].filter((frame) => frame.key && frame.url && visible.get(frame.key) !== frame.url)
  }

  /** @param {T.Shot} segment @param {string} key */
  function promptImageReferenceToken(segment, key) {
    const settings = segmentSettings.value[segment.id]
    if (supportsFrameInputs(settings) && settings?.continuityMode === 'STRICT_FIRST_FRAME') {
      if (settings.firstFrameKey === key && settings.firstFrameUrl) return '首帧'
      if (settings.lastFrameKey === key && settings.lastFrameUrl) return '尾帧'
    }
    let cursor = 1
    for (const descriptor of promptImageReferenceDescriptors(segment)) {
      if (descriptor.key === key && descriptor.picture) return `图片 ${descriptor.picture}`
      const start = cursor
      const end = cursor + descriptor.count - 1
      if (descriptor.key === key) return start === end ? `图片 ${start}` : `图片 ${start}–${end}`
      cursor = end + 1
    }
    return '未使用'
  }

  /** @param {T.Shot} segment */
  function directReferenceCharacters(segment) {
    return (segment.characters || []).filter((item) => item.role_type !== 'EXTRA' && characterReferenceUrl(item))
  }

  /** @param {T.Shot} segment */
  function directMissingReferenceCharacters(segment) {
    return (segment.characters || []).filter((item) => item.role_type !== 'EXTRA' && !characterReferenceUrl(item))
  }

  /** @param {T.Shot} segment @param {T.Settings} settings */
  function directReferenceImageUrls(segment, settings) {
    const continuityFrames = promptPreviousFrameReferences(segment)
    if (continuityFrames.length && settings.continuityMode === 'STRICT_FIRST_FRAME') return []
    const urls = []
    if (continuityFrames.length && settings.continuityMode !== 'STRICT_FIRST_FRAME') {
      urls.push(...continuityFrames.map((frame) => frame.url))
    }
    if (settings.useCurrentFrame) urls.push(segment.frame_url || '')
    if (settings.useCustomReference) urls.push(settings.customReferenceUrl || '')
    if (settings.useSceneReference) urls.push(segment.scene?.reference_url || '')
    if (settings.useCharacterReferences) urls.push(...directReferenceCharacters(segment).map(characterReferenceUrl))
    urls.push(...wb.propRefs(segment).map(item => item.url).filter(Boolean))
    return [...new Set(urls.filter(Boolean))].slice(0, 9)
  }

  /** @param {T.Shot} segment @param {T.Settings} settings */
  function directReferenceAssets(segment, settings) {
    /** @typedef {T.Payload & {url:string, purpose:string, mediaType:string}} ReferenceAsset */
    /** @type {ReferenceAsset[]} */
    const assets = []
    /** @param {ReferenceAsset} asset */
    const add = (asset) => {
      if (!asset?.url) return
      const duplicate = assets.some((item) => item.purpose === asset.purpose && item.url === asset.url)
      if (!duplicate) assets.push(asset)
    }
    if (settings.continuityMode !== 'STRICT_FIRST_FRAME') {
      promptPreviousFrameReferences(segment).forEach((frame) => add({
        purpose: 'continuity_frame',
        url: frame.url,
        label: frame.defaultTail ? '上一视频尾帧' : '之前视频帧',
        mediaType: 'image',
        mediaAssetId: frame.id || null,
        sourceVideoId: frame.sourceVideoId || null,
        sourceSegmentIndex: Number(frame.sourceSegmentIndex || 0),
        sourceTimeSeconds: Number(frame.timeSeconds || 0),
      }))
    }
    if (settings.continuityMode !== 'STRICT_FIRST_FRAME') wb.propRefs(segment).forEach(item => add({purpose:'custom_reference',url:item.url,label:item.name,mediaType:'image',mediaAssetId:item.mediaId}))
    if (settings.useCurrentFrame && segment.frame_url) add({
      purpose: 'custom_reference',
      url: segment.frame_url,
      label: '生成帧',
      mediaType: 'image',
    })
    if (settings.useCustomReference && settings.customReferenceUrl) add({
      purpose: 'custom_reference',
      url: settings.customReferenceUrl,
      label: '自定义图片',
      mediaType: 'image',
      mediaAssetId: settings.customReferenceAssetId || null,
    })
    if (settings.useSceneReference && segment.scene?.reference_url) add({
      purpose: 'scene',
      url: segment.scene.reference_url,
      label: segment.scene.name || '场景参考图',
      mediaType: 'image',
    })
    if (settings.useCharacterReferences) {
      directReferenceCharacters(segment).forEach((character) => add({
        purpose: 'character',
        url: characterReferenceUrl(character),
        label: character.extracted_name || '角色参考图',
        mediaType: 'image',
        mediaAssetId: character.id || null,
      }))
    }
    if (settings.useVideoReference && settings.videoReferenceUrl) add({
      purpose: 'motion_reference',
      url: settings.videoReferenceUrl,
      label: settings.videoReferenceLabel || '参考视频',
      mediaType: 'video',
      mediaAssetId: settings.videoReferenceAssetId || null,
      sourceVideoId: settings.videoReferenceSourceVideoId || null,
      durationSeconds: Number(settings.videoReferenceDuration || 0),
    })
    const submittedImageUrls = new Set(directReferenceImageUrls(segment, settings))
    return assets
      .filter((asset) => asset.mediaType === 'video' || submittedImageUrls.has(asset.url))
      .slice(0, 12)
  }

  /** @param {T.Shot} segment @param {T.Settings} settings */
  function videoRequestSettings(segment, settings) {
    const provider = modelForSegment(segment.id)?.provider_key
    const localH3 = provider === 'local-h3'
    return {
      modelName: settings.modelName,
      resolution: settings.resolution,
      durationSeconds: Number(settings.durationSeconds),
      generateAudio: settings.generateAudio,
      ...(provider === 'vgenv' && { deoil: settings.deoil }),
      ...(provider === 'vgenv' && settings.combatEnhancement &&
        { combatEnhancement:true, motionSpeed:settings.motionSpeed }),
      usePreviousTail: !localH3 && Boolean(settings.usePreviousTail || promptPreviousFrameReferences(segment).length),
      continuityMode: localH3 ? 'REFERENCE' : settings.continuityMode,
      previousFrameAssetIds: localH3 || usesCloudVideo(settings) ? (settings.previousFrames || []).filter(frame => frame.id && frame.url).map(frame => frame.id)
        : (hasSelectedPreviousFrame(segment) ? settings.previousFrames.map(frame => frame.id) : []),
      previousFrameAssetId: !localH3 && hasSelectedPreviousFrame(segment) ? settings.previousFrameAssetId : null,
      useCurrentFrame: settings.useCurrentFrame,
      shotImageReferenceIds: extraShotImageReferences(segment, settings).map(image => image.media_id),
      useCharacterReferences: settings.useCharacterReferences,
      useSceneReference: settings.useSceneReference,
      customReferenceAssetId: settings.useCustomReference ? settings.customReferenceAssetId : null,
      videoReferenceAssetId: settings.continuityMode !== 'STRICT_FIRST_FRAME' && settings.useVideoReference ? settings.videoReferenceAssetId : null,
    }
  }

  /** @param {T.Shot} segment @param {T.Settings} settings */
  function shotVideoPromptRequest(segment, settings) {
    /** @type {ReturnType<typeof videoRequestSettings> & {prompt:string, instruction:string, referenceAudioUrls?:string[], seed?:number}} */
    const request = {
      ...videoRequestSettings(segment, settings),
      prompt: segmentDrafts.value[segment.id]?.videoPrompt ?? segment.video_prompt,
      instruction: aiInstruction.value.trim(),
    }
    if (usesCloudVideo(settings)) {
      const first = supportsFrameInputs(settings) && settings.continuityMode === 'STRICT_FIRST_FRAME' ? settings.firstFrameUrl : ''
      const last = first ? settings.lastFrameUrl : ''
      Object.assign(request, {
        firstFrameUrl: first || '', lastFrameUrl: last || '',
        firstFrameInput: first ? promptFrameInput(segment, settings.firstFrameKey, first, 'first_frame') : null,
        lastFrameInput: last ? promptFrameInput(segment, settings.lastFrameKey, last, 'last_frame') : null,
      })
      if (settings.modelName === 'AutoDL-MiniMax-H3') {
        const voices = (wb.data.shotAssets?.[segment.id]?.voiceIds || []).map(id => wb.data.voices?.[id]?.url).filter(Boolean)
        request.referenceAudioUrls = first ? [] : [...new Set([...(settings.referenceAudioUrls || []), ...voices])].slice(0,3)
        request.seed = first ? null : (settings.seed ?? null)
      }
    }
    return request
  }

  /** @param {T.Shot} segment */
  function videoReferenceCount(segment, settings = segmentSettings.value[segment.id]) {
    if (!settings) return 0
    if ((supportsFrameInputs(settings) && settings.firstFrameUrl) || (settings.usePreviousTail && settings.continuityMode === 'STRICT_FIRST_FRAME')) return 0
    if (usesCloudVideo(settings) || modelForSegment(segment.id)?.provider_key === 'local-h3') {
      return promptImageReferenceDescriptors(segment, settings).reduce((sum, item) => sum + item.count, 0)
    }
    if (usesCompshareH3Direct(settings)) return directReferenceImageUrls(segment, settings).length
    let count = 0
    count += promptPreviousFrameReferences(segment).length
    if (settings.useCharacterReferences && hasNamedCharacters(segment)) {
      count += segmentReferenceCharacters(segment).reduce((sum, item) => sum + characterReferenceCount(item, settings.modelName), 0)
    }
    if (settings.useSceneReference && segment.scene?.reference_url) count += 1
    if (settings.useCustomReference && settings.customReferenceAssetId) count += 1
    return count
  }

  return {
    promptImageReferenceToken, videoReferenceCount, promptCharacterUrl, shotVideoPromptRequest,
    promptReferenceCharacters, directReferenceCharacters, directMissingReferenceCharacters,
    usesSceneImage, directReferenceImageUrls, directReferenceAssets, videoRequestSettings,
    selectedShotImageUsage, shotFrameReferenced, shotImageUsage, shotSceneReferenced,
    shotCharacterReferences, promptExtraImageCards, hasPromptReferenceMaterial,
    detachedFrameInputs, showingShotFrameChoices, hasSelectedPreviousFrame, promptFrameInput,
  }
}
