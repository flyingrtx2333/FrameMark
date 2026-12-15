// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { recognizePromptMentions } from '../../../desktop/prompt-mentions.mjs'
import { hasShotImageMention, shotImageMentionNameFor } from '../../../desktop/shot-image-mention.mjs'
import { characterReferenceUrl, characterLookOptions } from '../../../desktop/character-reference.mjs'
import { useDialogFocus } from '@/composables/useDialogFocus.js'
import { computed, ref, watch } from 'vue'
import { storyApi } from '@/api/story.js'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'catalog' | 'assets' | 'pickers' | 'inputs' | 'frames' | 'prompt'>} deps */
export function useShotCast({ session, drafts, catalog, assets, pickers, inputs, frames, prompt }) {
  const { wb, projectCast, notice, error, currentShot, segments } = session
  const { shotImages, shotImageKey } = pickers
  const { promptImageReferenceToken } = inputs
  const { storyboardPromptText, segmentDrafts, segmentSettings } = drafts
  const { availableScenes, savingSegmentCharacterId, referenceActionMenuSegmentId, segmentCharacterPicker,
    segmentCharacterSearch } = catalog
  const { setShotImageReference } = frames
  const { onVideoReferenceChange } = prompt
  const { bindSegmentScene } = assets

  /** @param {T.Shot} segment */
  function promptMentionReferences(segment, boundOnly = false) {
    const characters = segment.characters || []
    const linkedProps = wb.propRefs(segment)
    const imageMentions = shotImages(segment).map(image => {
      const picture = promptImageReferenceToken(segment, shotImageKey(image)).match(/^图片 (\d+)$/)?.[1]
      const name = shotImageMentionNameFor(image.number)
      return { id: `shot-image:${image.number}`, name, label: picture ? `参考分镜图 ${picture}` : name,
        url: image.url, kind: '图', bound: Boolean(picture), explicitOnly: true, shotImageNumber: image.number }
    })
    const bound = [
      ...characters.map(item => ({ id: item.id, name: item.extracted_name, url: characterReferenceUrl(item), kind: '角', bound: true })),
      ...(segment.scene ? [{ id: segment.scene_version_id, name: segment.scene.name || segment.location, url: segment.scene.reference_url, kind: '景', bound: true }] : []),
      ...linkedProps.map(item => ({ id: item.id, name: item.name, url: item.url, kind: '物', bound: true })),
      ...imageMentions.filter(item => item.bound),
    ]
    if (boundOnly) return bound
    return [
      ...bound,
      ...imageMentions.filter(item => !item.bound),
      ...(!segment.frame_url && hasShotImageMention(storyboardPromptText(segment))
        ? [{ id: segment.id, name: shotImageMentionNameFor(1), label: '参考分镜图', kind: '图', explicitOnly: true }] : []),
      ...projectCast.value.map(item => ({ id: item.id, name: item.extracted_name, url: characterReferenceUrl(item), kind: '角' })),
      ...availableScenes.value.map(item => ({ id: item.id, name: item.sceneName, url: item.reference_url, kind: '景' })),
      ...wb.props.map(item => ({ id: item.id, name: item.name, url: item.url, kind: '物' })),
    ].filter((item, index, items) => item.name && items.findIndex(value => value.name === item.name) === index)
  }

  /** @param {T.Shot} segment */
  function recognizeShotReferences(segment) {
    const draft = segmentDrafts.value[segment.id]
    if (!draft) return
    const next = recognizePromptMentions(draft.videoPrompt, promptMentionReferences(segment, true))
    const changed = next !== draft.videoPrompt
    draft.videoPrompt = next
    notice.value = changed ? '已识别本镜素材引用，保存后生效' : '本镜素材引用已识别'
  }

  /** @param {T.Shot} segment @param {{id:string, kind:string, shotImageNumber?:number}} reference */
  async function bindPromptMention(segment, reference) {
    try {
      if (reference.kind === '图') {
        await setShotImageReference(segment, true, reference.shotImageNumber || 1)
      } else if (reference.kind === '角') {
        const linked = segmentCharacterLink(segment, reference.id)
        if (!linked) {
          const result = await storyApi.addSegmentCharacter(segment.id, reference.id)
          segment.characters = result.characters || []
        }
        const settings = segmentSettings.value[segment.id]
        if (settings && (!linked || !settings.useCharacterReferences)) {
          settings.useCharacterReferences = true
          await onVideoReferenceChange(segment.id)
        }
      } else if (reference.kind === '景' && segment.scene_version_id !== reference.id) {
        await bindSegmentScene(segment, reference.id)
      } else if (reference.kind === '物' && !wb.propRefs(segment).some(item => item.id === reference.id)) {
        await wb.toggleProp(segment, wb.props.find(item => item.id === reference.id))
      }
    } catch (requestError) { error.value = requestError.message }
  }

  const shotLooks = computed(() => {
    const shot = currentShot.value
    /** @typedef {ReturnType<typeof characterLookOptions>} Looks */
    /** @type {Record<string,{character:T.Cast, options:Looks, selected:Looks[number], label:string, index:number}>} */
    const byCharacter = {}
    for (const character of shot?.characters || []) {
      const base = projectCast.value.find(item => item.id === character.id)
      if (!base?.looks?.length) continue
      const options = characterLookOptions(base)
      if (options.length < 2) continue
      const lookId = shot.character_look_ids?.[character.id]
      const url = character.video_identity_url || character.full_body_url || characterReferenceUrl(character)
      const selected = options.find(item => item.lookId === lookId) || options.find(item => item.url === url)
      const label = `切换${character.extracted_name}造型 · ${selected?.name || '未选择'}`
      byCharacter[character.id] = { character, options, selected, label, index: options.indexOf(selected) + 1 }
    }
    return byCharacter
  })
  const lookPickerId = ref('')
  const lookPicker = computed(() => shotLooks.value[lookPickerId.value])
  const lookPanel = ref(null)
  const lookError = ref('')
  watch(() => currentShot.value?.id, () => { lookPickerId.value = '' })

  /** @param {T.Cast} character */
  function openLookPicker(character) {
    lookError.value = ''
    lookPickerId.value = character.id
  }

  function closeLookPicker() {
    if (!savingSegmentCharacterId.value) lookPickerId.value = ''
  }

  const lookKeydown = useDialogFocus(lookPanel, {
    close: closeLookPicker, busy: () => Boolean(savingSegmentCharacterId.value),
  })

  /** @param {{lookId?:string}} option */
  async function selectShotLook(option) {
    const shot = currentShot.value
    const picker = lookPicker.value
    if (!shot || !picker || savingSegmentCharacterId.value) return
    if (option === picker.selected) return closeLookPicker()
    const id = picker.character.id
    const characterLookIds = { ...shot.character_look_ids }
    if (option.lookId) characterLookIds[id] = option.lookId
    else delete characterLookIds[id]
    savingSegmentCharacterId.value = id
    lookError.value = ''
    try {
      const saved = await storyApi.updateSegment(shot.id, { characterLookIds })
      const target = segments.value.find(item => item.id === shot.id)
      if (target) {
        target.character_look_ids = saved.character_look_ids
        target.characters = saved.characters
        target.updated_at = saved.updated_at
      }
      lookPickerId.value = ''
    } catch (requestError) {
      lookError.value = requestError.message || '切换造型失败'
    } finally {
      savingSegmentCharacterId.value = ''
    }
  }

  /** @param {T.Shot} segment */
  function openSegmentCharacterPicker(segment) {
    referenceActionMenuSegmentId.value = ''
    segmentCharacterPicker.value = segment
    segmentCharacterSearch.value = ''
  }

  function closeSegmentCharacterPicker() {
    if (savingSegmentCharacterId.value) return
    segmentCharacterPicker.value = null
    segmentCharacterSearch.value = ''
  }

  /** @param {T.Shot} segment @param {string} characterId */
  function segmentCharacterLink(segment, characterId) {
    return (segment?.characters || []).find((character) => character.id === characterId) || null
  }

  /** @param {T.Cast} character */
  async function toggleSegmentCharacter(character) {
    const segment = segmentCharacterPicker.value
    if (!segment || savingSegmentCharacterId.value) return
    const currentLink = segmentCharacterLink(segment, character.id)
    if (currentLink && currentLink.link_source !== 'MANUAL') return
    savingSegmentCharacterId.value = character.id
    error.value = ''
    try {
      const result = currentLink
        ? await storyApi.removeSegmentCharacter(segment.id, character.id)
        : await storyApi.addSegmentCharacter(segment.id, character.id)
      segment.characters = result.characters || []
      const settings = segmentSettings.value[segment.id]
      if (!currentLink && settings) {
        settings.useCharacterReferences = true
        await onVideoReferenceChange(segment.id)
      }
      notice.value = currentLink
        ? `分镜 ${wb.shotLabel(segment)} 已移除角色 ${character.extracted_name}`
        : `分镜 ${wb.shotLabel(segment)} 已添加角色 ${character.extracted_name}`
    } catch (requestError) {
      error.value = requestError.message
    } finally {
      savingSegmentCharacterId.value = ''
    }
  }

  /** @param {T.Shot} segment @param {T.Cast} character */
  async function removePromptCharacterReference(segment, character) {
    if (savingSegmentCharacterId.value) return
    savingSegmentCharacterId.value = character.id
    error.value = ''
    try {
      const result = await storyApi.removeSegmentCharacter(segment.id, character.id)
      Object.assign(segment, result)
      notice.value = `已取消关联${character.extracted_name || character.name}`
    } catch (requestError) {
      error.value = requestError.message
    } finally {
      savingSegmentCharacterId.value = ''
    }
  }

  return {
    openSegmentCharacterPicker, removePromptCharacterReference, shotLooks, openLookPicker,
    recognizeShotReferences, promptMentionReferences, bindPromptMention, lookPicker, lookKeydown,
    closeLookPicker, selectShotLook, lookError, closeSegmentCharacterPicker, segmentCharacterLink,
    toggleSegmentCharacter, lookPanel,
  }
}
