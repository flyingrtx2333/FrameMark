// @ts-check
/** @import {ProjectRecord, EpisodeView, CastMemberRecord} from '../../shared/types/domain.d.ts' */
/** @import {LibraryItem, LibraryVersion} from '../../shared/types/api.d.ts' */
/** @typedef {ProjectRecord & {episode?:EpisodeView, detail:ProjectRecord & {cast:CastMemberRecord[]}}} SourceProject */
/** @typedef {{character:LibraryItem, version:LibraryVersion, mode:string, outfit:string}} Character */
/** @typedef {{scene:LibraryItem, version:LibraryVersion}} Scene */
import { computed, ref } from 'vue'
import { useProjectCover } from './useProjectCover.js'

export function useCreativeResources() {
  const { projectCoverImage } = useProjectCover()
  /** @type {import('vue').Ref<SourceProject|null>} */
  const creativeSourceProject = ref(null)
  /** @type {import('vue').Ref<Character[]>} */
  const creativeCharacters = ref([])
  /** @type {import('vue').Ref<Scene[]>} */
  const creativeScenes = ref([])
  const creativeResources = computed(() => [
    ...(creativeSourceProject.value ? [{
      key: `project:${creativeSourceProject.value.id}`,
      typeLabel: '项目',
      label: creativeSourceProject.value.title,
      meta: '沿用人物、场景与风格',
      image: projectCoverImage(creativeSourceProject.value),
    }] : []),
    ...creativeCharacters.value.map((item) => ({
      key: `character:${item.character.id}`,
      typeLabel: '角色',
      label: item.character.name,
      meta: item.mode === 'variant' ? `换装：${item.outfit}` : `沿用第 ${item.version.version_no} 版`,
      image: item.version.face_url || '',
    })),
    ...creativeScenes.value.map((item) => ({
      key: `scene:${item.scene.id}`,
      typeLabel: '场景',
      label: item.scene.name,
      meta: `沿用第 ${item.version.version_no} 版`,
      image: item.version.reference_url || '',
    })),
  ])

  /** @param {string} key */
  function removeCreativeResource(key) {
    const [type, id] = String(key || '').split(':')
    if (type === 'project') {
      creativeSourceProject.value = null
    }
    if (type === 'character') creativeCharacters.value = creativeCharacters.value.filter((item) => item.character.id !== id)
    if (type === 'scene') creativeScenes.value = creativeScenes.value.filter((item) => item.scene.id !== id)
  }

  function clearCreativeResources() {
    creativeSourceProject.value = null
    creativeCharacters.value = []
    creativeScenes.value = []
  }

  function sourceProjectCharacterVersions() {
    const cast = creativeSourceProject.value?.detail?.cast || creativeSourceProject.value?.episode?.cast || []
    return cast
      .filter((item) => item.resolution_status === 'MATCHED' && item.character_version_id && item.version_status === 'LOCKED')
      .map((item) => ({
        characterId: item.character_id,
        characterVersionId: item.character_version_id,
        name: item.library_name || item.extracted_name,
        description: item.library_description || item.identity_prompt || '',
      }))
  }

  function sourceProjectScenes() {
    const seen = new Set()
    return (creativeSourceProject.value?.episode?.segments || []).flatMap((segment) => {
      const version = segment.scene
      if (!version?.id || !version.reference_url || seen.has(version.id)) return []
      seen.add(version.id)
      return [{
        scene: { id: version.scene_id, name: version.name, description: version.description || '' },
        version,
      }]
    })
  }

  /** @param {string} idea
   * @param {Array<{name:string, description:string}>} characterContexts
   * @param {Array<Scene | ReturnType<typeof sourceProjectScenes>[number]>} sceneContexts */
  function buildCreativeBrief(idea, characterContexts, sceneContexts) {
    const context = []
    const source = creativeSourceProject.value
    if (source) {
      context.push(`续作项目：${source.title}`)
      if (source.episode?.script) context.push(`前作剧情：${String(source.episode.script).slice(0, 7000)}`)
    }
    if (characterContexts.length) {
      context.push(`必须沿用角色：${characterContexts.map((item) => `${item.name}（${item.description || '保持既有人物身份与外貌'}）`).join('；')}`)
    }
    if (sceneContexts.length) {
      context.push(`可沿用场景：${sceneContexts.map((item) => `${item.scene.name}（${item.scene.description || item.version.prompt || ''}）`).join('；')}`)
    }
    if (!context.length) return idea
    return `${idea}\n\n连续创作约束：\n${context.join('\n')}\n沿用角色不得改名或改变身份；剧情需要新人物或新场景时才新增。`.slice(0, 20000)
  }

  /** @param {string} idea @param {boolean} imported */
  function creationContext(idea, imported) {
    const resources = new Map(sourceProjectCharacterVersions().map(item => [item.characterId || item.name, item]))
    for (const item of creativeCharacters.value) {
      const description = String(item.character.description || item.version.identity_prompt || '')
      resources.set(item.character.id, {
        characterId: item.character.id,
        characterVersionId: item.version.id,
        name: item.character.name,
        description: item.mode === 'variant' ? `${description}。本集造型：${item.outfit}` : description,
      })
    }
    const characterContexts = [...resources.values()].slice(0, 20)
    return {
      brief: imported ? '' : buildCreativeBrief(idea, characterContexts, [...sourceProjectScenes(), ...creativeScenes.value]),
      characterVersionIds: characterContexts.map(item => item.characterVersionId).filter(Boolean),
      characterOutfits: imported ? [] : creativeCharacters.value.filter(item => item.mode === 'variant').map(item => ({
        name: item.character.name, versionId: item.version.id, outfit: item.outfit,
      })).slice(0, 20),
    }
  }

  return { creativeSourceProject, creativeCharacters, creativeScenes, creativeResources,
    removeCreativeResource, clearCreativeResources, creationContext }
}
