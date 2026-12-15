// @ts-check
/** @import * as T from '@/studio/ports' */
/** @import {ShotQuery,ShotChanges} from '../../../shared/types/workbench' */
import { storyApi } from '@/api/story.js'
import { savedCharacterReferences } from '../shots/restoreShotDrafts.js'

/** @param {Pick<T.Modules, 'session'|'drafts'>} deps */
export function episodeChanges({session, drafts}) {
  const {episode,signal} = session
  const {segmentDrafts,segmentSettings} = drafts
  const stamps = new Map()
  let sequence = 0, full = 0

  /** @param {T.Shot} existing @param {T.Shot} updated */
  function merge(existing, updated) {
    const draft = segmentDrafts.value[existing.id]
    if (draft && draft.videoPrompt === existing.video_prompt) draft.videoPrompt = updated.video_prompt
    const settings = segmentSettings.value[existing.id]
    const useReferences = savedCharacterReferences(updated)
    if (settings && useReferences != null && settings.useCharacterReferences === (savedCharacterReferences(existing) ?? true)) {
      settings.useCharacterReferences = useReferences
    }
    if (settings && updated.duration_seconds > 0 && Number(settings.durationSeconds) === Number(existing.duration_seconds)) {
      settings.durationSeconds = Number(updated.duration_seconds)
    }
    // Optional fields absent from a serialized shot may have been removed.
    for (const key of ['pending_local_video','scene','scene_version_id','current_video_id','video','draft_video_reference']) {
      if (!Object.hasOwn(updated,key)) delete existing[key]
    }
    Object.assign(existing,updated)
    return existing
  }

  /** @param {ShotChanges} patch @param {number} [stamp] */
  function applyChanges(patch, stamp = ++sequence) {
    const current = episode.value
    if (signal.aborted || current?.id !== patch.id || stamp < full) return
    const byId = new Map(current.segments.map(shot => [shot.id,shot]))
    for (const shot of patch.segments) {
      const existing = byId.get(shot.id)
      if (!existing || stamp < stamps.get(shot.id)) continue
      stamps.set(shot.id,stamp)
      merge(existing,shot)
    }
    if (patch.cast && !(stamp < stamps.get('cast'))) {
      stamps.set('cast',stamp)
      current.cast = patch.cast
      current.project.cast = structuredClone(patch.cast)
    }
  }

  /** @param {ShotQuery} query */
  async function refreshChanges(query) {
    const target = episode.value
    if (!target || signal.aborted) return
    const stamp = ++sequence
    const patch = await storyApi.studioChanges(target.id,query)
    if (episode.value === target) applyChanges(patch,stamp)
  }

  /** @param {string} castId @param {string[]} [selected] */
  function refreshCast(castId, selected = []) {
    const ids = new Set(selected)
    for (const shot of episode.value.segments) {
      if (shot.characters?.some(item=>item.id === castId) || shot.character_ids?.includes(castId)) ids.add(shot.id)
    }
    return refreshChanges({segmentIds:[...ids], cast:true})
  }

  /** @param {T.EpisodeView} payload @param {number} [stamp] */
  function applyEpisodePayloadInPlace(payload, stamp = ++sequence) {
    const current = episode.value
    if (signal.aborted || !payload || current?.id !== payload.id || stamp < full) return
    full = stamp
    const byId = new Map(current.segments.map(shot=>[shot.id,shot]))
    const segments = payload.segments.map(shot=>{
      const existing = byId.get(shot.id)
      if (!existing) return shot
      return stamp < stamps.get(shot.id) ? existing : merge(existing,shot)
    })
    const cast = stamp < stamps.get('cast') ? current.cast : payload.cast
    const project = Object.assign(current.project,payload.project,{cast})
    Object.assign(current,payload,{segments,project,cast})
    for (const [key,version] of stamps) if (version <= full) stamps.delete(key)
  }

  async function refreshEpisodeInPlace() {
    const target = episode.value
    if (!target || signal.aborted) return
    const stamp = ++sequence
    const payload = await storyApi.studioEpisode(target.id)
    if (episode.value === target) applyEpisodePayloadInPlace(payload,stamp)
  }
  return {refreshChanges,refreshCast,applyChanges,applyEpisodePayloadInPlace,refreshEpisodeInPlace}
}
