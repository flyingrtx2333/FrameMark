// @ts-check
/** @import * as T from '@/studio/ports' */
import { storyApi } from '@/api/story.js'
import { isFavorite } from '@/composables/assetFavorites.js'
import { lockedStyleVersions } from '@/utils/styleVersions.js'
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { roleLabel } from '@/utils/labels.js'

/** @param {Pick<T.Modules, 'session' | 'drafts'>} deps */
export function useAssetCatalog({ session, drafts }) {
  const { error, activeStep, sceneFilter, projectCast, filteredSegments, episode, project, segments } = session

  /** @type {import('vue').Ref<T.LibraryItem[]>} */
  const characters = ref([])

  const selectedVersionIds = ref([])

  /** @type {import('vue').Ref<T.LibraryItem[]>} */
  const styleLibrary = ref([])
  const stylePicker = ref(false)
  const bindingStyleVersionId = ref(null)
  /** @type {import('vue').Ref<T.LibraryItem[]>} */
  const sceneLibrary = ref([])
  /** @type {import('vue').Ref<Record<string,string>>} */
  const sceneSelections = ref({})
  const bindingSceneId = ref('')
  const sceneGenerator = ref(null)
  const scenePicker = ref(null)
  const referenceActionMenuSegmentId = ref('')
  /** @type {import('vue').Ref<T.Data>} */
  const shotImageTask = ref(null)
  const creatingCastAssetId = ref('')

  const castPicker = ref(null)
  const castSearch = ref('')
  const castFavoritesOnly = ref(false)
  const bindingCastId = ref('')
  const segmentCharacterPicker = ref(null)
  const segmentCharacterSearch = ref('')
  const segmentCharacterFavoritesOnly = ref(false)
  const savingSegmentCharacterId = ref('')

  const assetTab = ref('characters')

  const filteredCast = computed(() => {
    if (!sceneFilter.value) return projectCast.value
    const ids = new Set(filteredSegments.value.flatMap(segment => (segment.characters || []).map(character => character.id)))
    return projectCast.value.filter(character => ids.has(character.id))
  })
  const filteredSceneGroups = computed(() => sceneFilter.value ? sceneGroups.value.filter(group => String(group.segments[0]?.scene_key || group.location) === sceneFilter.value) : sceneGroups.value)

  const sceneFilterOptions = computed(() => [{ value: '', label: '全部场次' }, ...sceneGroups.value.map(group => ({ value: String(group.segments[0]?.scene_key || group.location), label: `第 ${group.sceneOrder} 场 · ${group.location}` }))])

  const currentStyle = computed(() => (episode.value?.styles || []).find((item) => item.id === project.value.active_style_version_id) || null)
  // A failed optional library must not block the editor. Retry on the next open.
  const revision = ref(0), sceneRevision = ref(0)
  function invalidateScenes() { sceneRevision.value++ }
  function invalidateLibraries() { revision.value++; invalidateScenes() }

  /** @param {import('vue').Ref<T.LibraryItem[]>} target @param {() => boolean} needed @param {() => Promise<T.LibraryItem[]>} fetchItems */
  function loadWhenNeeded(target, needed, fetchItems, version = revision) {
    let requested = -1
    const load = async () => {
      const stamp = requested = version.value
      try {
        const items = await fetchItems()
        if (requested === stamp) target.value = items
      } catch (reason) {
        if (requested !== stamp) return
        requested = -1
        error.value = reason.message
      }
    }
    watch([version, needed], ([stamp, visible]) => {
      if (visible && requested !== stamp) void load()
    }, { flush:'post' })
    onBeforeUnmount(() => { requested = -1 })
  }

  loadWhenNeeded(characters, () => Boolean(castPicker.value), storyApi.characters)
  loadWhenNeeded(styleLibrary, () => Boolean(stylePicker.value || drafts.videoConfirmation.value), storyApi.styleLibrary)
  loadWhenNeeded(sceneLibrary, () => ['shots', 'assets'].includes(activeStep.value)
    || Boolean(scenePicker.value || sceneGenerator.value || session.wb.fullPrompt), storyApi.sceneLibrary, sceneRevision)

  const styleVersions = computed(() => lockedStyleVersions(styleLibrary.value))
  const videoStyleOptions = computed(() => [
    { value: '', label: currentStyle.value?.style_name ? `项目默认 · ${currentStyle.value.style_name}` : '项目默认' },
    ...styleVersions.value.filter(version => version.id !== currentStyle.value?.id).map(version => ({
      value: version.id,
      label: version.version_no > 1 ? `${version.styleName} · V${version.version_no}` : version.styleName,
    })),
  ])
  const availableScenes = computed(() => sceneLibrary.value.flatMap((scene) =>
    (scene.versions || []).filter(version=>version.status==='LOCKED' && version.reference_url)
      .sort((a,b)=>b.version_no-a.version_no)
      .map(version=>({...version,sceneId:scene.id,sceneName:scene.name,sceneDescription:version.description || scene.description || ''}))
  ))

  const plannedScenesByKey = computed(() => {
    const scenes = episode.value?.script_record?.ai_metadata_json?.scenes
    const byKey = new Map()
    for (const scene of Array.isArray(scenes) ? scenes : []) {
      const key = String(scene?.scene_id || scene?.scene_key || '').replace(/\s+/g, '').toLocaleLowerCase('zh-CN')
      if (key) byKey.set(key, scene)
    }
    return byKey
  })

  const sceneGroups = computed(() => {
    /** @type {Map<string, Pick<T.SceneGroup,'sceneKey'|'sceneOrder'|'location'|'timeOfDay'|'segments'>>} */
    const groupsByKey = new Map()
    for (const segment of segments.value) {
      const sceneKey = String(segment.scene_key || '').trim() || `scene-order:${segment.scene_order || segment.segment_index}`
      if (!groupsByKey.has(sceneKey)) {
        groupsByKey.set(sceneKey, {
          sceneKey,
          sceneOrder: groupsByKey.size + 1,
          location: segment.location || '未命名场景',
          timeOfDay: segment.time_of_day || '',
          segments: [],
        })
      }
      groupsByKey.get(sceneKey).segments.push(segment)
    }
    return [...groupsByKey.values()].map((group) => {
      const plannedScene = plannedScenesByKey.value.get(
        String(group.sceneKey || '').replace(/\s+/g, '').toLocaleLowerCase('zh-CN'),
      ) || {}
      const ids = [...new Set(group.segments.map((segment) => segment.scene_version_id).filter(Boolean))]
      const versionId = ids.length === 1 ? ids[0] : ''
      return {
        ...group,
        sceneDescription: String(plannedScene.description || '').trim(),
        sceneImagePrompt: String(plannedScene.image_prompt || plannedScene.visual_prompt || '').trim(),
        versionId,
        mixed: ids.length > 1,
        selectedScene: availableScenes.value.find((scene) => scene.id === versionId) || null,
      }
    })
  })
  watch(sceneFilterOptions, (options) => {
    if (sceneFilter.value && (options.length < 3 || !options.some(option => option.value === sceneFilter.value))) {
      sceneFilter.value = ''
    }
  })
  const lockedVersions = computed(() =>
    characters.value.flatMap((character) =>
      (character.versions || [])
        .filter((version) => version.status === 'LOCKED')
        .map((version) => ({ ...version, characterId: character.id, characterName: character.name, description: character.description })),
    ),
  )
  const filteredCastVersions = computed(() => {
    const query = castSearch.value.trim().toLocaleLowerCase('zh-CN')
    return lockedVersions.value
      .filter(version => !castFavoritesOnly.value || isFavorite('character', version.characterId))
      .filter((version) => !query || [
      version.characterName,
      version.description,
      roleLabel(version.role_type),
      `第 ${version.version_no} 版`,
    ].some((value) => String(value || '').toLocaleLowerCase('zh-CN').includes(query)))
  })

  const filteredSegmentCharacters = computed(() => {
    const query = segmentCharacterSearch.value.trim().toLocaleLowerCase('zh-CN')
    return projectCast.value
      .filter((character) => character.role_type !== 'EXTRA' && character.character_version_id)
      .filter(character => !segmentCharacterFavoritesOnly.value || isFavorite('character', character.character_id))
      .filter((character) => !query || [
        character.extracted_name,
        character.library_name,
        character.description || character.library_description || character.identity_prompt,
      ].some((value) => String(value || '').toLocaleLowerCase('zh-CN').includes(query)))
  })

  return {
    selectedVersionIds, castPicker, castSearch, bindingCastId, creatingCastAssetId, stylePicker,
    bindingStyleVersionId, styleVersions, sceneSelections, bindingSceneId, availableScenes,
    scenePicker, referenceActionMenuSegmentId, sceneGenerator, sceneGroups, sceneLibrary,
    currentStyle, savingSegmentCharacterId, segmentCharacterPicker, segmentCharacterSearch,
    shotImageTask, invalidateLibraries, invalidateScenes, assetTab, filteredCast, filteredSceneGroups,
    lockedVersions, sceneFilterOptions, videoStyleOptions, segmentCharacterFavoritesOnly,
    filteredSegmentCharacters, castFavoritesOnly, filteredCastVersions,
  }
}
